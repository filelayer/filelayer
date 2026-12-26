// filelayer(options): the one entry point. Self-hosted with database and storage; Managed with apiKey.
import { randomBytes } from 'node:crypto';
import type { ActorContext, Settings } from './generated/api.ts';
import { Core, type SigningSecret, type FileAccess } from './core.ts';
export { migrate, signingSecretFrom, type SigningSecret, type JobsResult, type FileAccess, type FileAccessQuery, type FileAccessAction } from './core.ts';
import { FilelayerError } from './errors.ts';
import { bodyKind, createFetchHandler, errorResponse, isVisitorRequest, type ResolveActor } from './handler.ts';
import { resolveSettings } from './settings.ts';
import { expressAdapter } from './handler-express.ts';
import { ManagedCore } from './managed.ts';
export type { ExpressMiddleware, ExpressRequestLike } from './handler-express.ts';
import type { Database } from './db.ts';
import type { StorageAdapter } from './storage.ts';

export { FilelayerError } from './errors.ts';
export { MemoryStorage, type StorageAdapter } from './storage.ts';
export { DiskStorage } from './storage-disk.ts';
export { R2Storage, r2, type R2BucketLike } from './storage-r2.ts';
export { S3Storage, s3, COPY_PROBE_PREFIX, type S3Options } from './storage-s3.ts';
import { DiskStorage } from './storage-disk.ts';
import { MemoryStorage } from './storage.ts';

/** A directory on the local disk (Node). */
export const disk = (root: string): StorageAdapter => new DiskStorage(root);
/** Nothing survives the process: for tests and examples. */
export const memory = (): StorageAdapter => new MemoryStorage();
export type * from './generated/api.ts';

export interface FilelayerOptions {
  apiKey?: string;
  /** Managed: where the API is. Default https://api.filelayer.dev; FILELAYER_API_URL overrides. */
  apiUrl?: string;
  database?: Database;
  storage?: StorageAdapter;
  publicUrl?: string;
  /** The origins whose pages may change things through the handler. Default: publicUrl's origin. */
  allowedOrigins?: string[];
  mount?: string;
  resolveActor: ResolveActor;
  /**
   * Self-hosted: your own rule per file, asked once Filelayer's rules allow, on every way to a file
   * (the handler, server calls, listings, share links with actor null, public files with actor null).
   * Only true allows; false, { allow: false, reason }, a throw or no answer within fileAccessTimeoutMs
   * deny, as not_found, recorded with the reason (a row left out of a listing and a refused public file
   * are not recorded, as no listing row and no public read is). It can take access away, never give it.
   */
  fileAccess?: FileAccess;
  /** How long fileAccess may take, in milliseconds: 100 to 10000. Default 2000. */
  fileAccessTimeoutMs?: number;
  settings?: Settings;
  /**
   * Signs the short-lived upload and download URLs of stores that cannot sign. Set it when more than
   * one process serves the app. To rotate it without breaking URLs in flight: { current: "k2", keys:
   * { k1: old, k2: new } }, then drop k1 once the longest URL signed with it has expired.
   */
  signingSecret?: SigningSecret | undefined;
  /** auto (default): tables created or updated on first use. deploy: run migrate(database) at deploy; a database at an older version is refused, and one at a newer version unless it says it can work with this code. */
  migrations?: 'auto' | 'deploy';
}

type Method = (request: Request) => Promise<Response>;

const env = (name: string): string | undefined => (typeof process === 'undefined' ? undefined : process.env?.[name]);

// Errors about the environment (which key, which API, which database), not about the code. A build
// such as next build imports the setup file without the production environment, so these fail on the
// first call and every call after it, never at import. Errors in the code itself (no resolveActor, a
// setting of the wrong type) still fail at once.
const ENVIRONMENT_ERRORS: ReadonlySet<string> = new Set(['config_no_backend', 'config_api_key', 'config_api_url']);

export function filelayer(options: FilelayerOptions) {
  if (!options || typeof options.resolveActor !== 'function') throw new FilelayerError('config_no_resolve_actor');
  const mount = (options.mount ?? '/api/filelayer').replace(/\/+$/, '');
  let core: Core | ManagedCore;
  let failure: FilelayerError | null = null;
  try {
    core = makeCore(options, mount);
  } catch (e) {
    if (!(e instanceof FilelayerError) || !ENVIRONMENT_ERRORS.has(e.code)) throw e;
    resolveSettings(options.settings);
    failure = e;
    core = unavailable(e, mount, options.settings ?? {});
  }
  const handle: (request: Request, asker?: unknown) => Promise<Response> = failure
    ? async (request) => errorResponse(new FilelayerError(failure!.code, failure!.message), `req_${randomBytes(12).toString('base64url')}`, isVisitorRequest(mount, request))
    : createFetchHandler(core, options.resolveActor);
  const fetch: Method = (request) => handle(request);
  const next: Record<'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD', Method> = { GET: fetch, POST: fetch, PUT: fetch, DELETE: fetch, HEAD: fetch };
  // Express: mount with app.use(fl.options.mount, fl.handlers.express), before any body parser.
  const express = expressAdapter(handle, (method, pathname) => bodyKind(mount, method, pathname));

  return {
    uploads: core.uploads,
    files: core.files,
    shares: core.shares,
    links: core.links,
    jobs: core.jobs,
    /** Empty the project's trash for good; the app's server only. */
    trash: core.trash,
    /** The audit trail: list for an admin's screen (also through the handler), export for the app's server only. */
    audit: core.auditTrail,
    handlers: { fetch, next, express },
    /**
     * What resolveActor returns, for server code that then calls an operation. The request is passed
     * to resolveActor as given: leave it out when resolveActor reads the session without it (Clerk's
     * or Auth.js's auth() in a Next.js Server Component).
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the framework's own request
    actor: async (request?: any): Promise<ActorContext> => {
      const actor = await options.resolveActor(request);
      if (!actor) throw new FilelayerError('unauthenticated');
      return actor;
    },
    options: { mount, settings: core.settings },
    /** Create the tables now rather than on the first request. */
    ready: () => core.ready(),
  };
}

function makeCore(options: FilelayerOptions, mount: string): Core | ManagedCore {
  const apiKey = options.apiKey ?? (options.database || options.storage ? undefined : env('FILELAYER_API_KEY'));
  const selfHosted = Boolean(options.database && options.storage);
  if (apiKey && (options.database || options.storage)) throw new FilelayerError('config_no_backend');
  // D167: a rule that is not run would leave files open; Managed does not run it, so it is refused.
  if (apiKey && options.fileAccess !== undefined) throw new FilelayerError('invalid_argument', 'fileAccess runs self-hosted only: with an API key (Managed) it would not be asked. Remove it, or run self-hosted with database and storage.', { param: 'fileAccess' });
  if (!apiKey && !selfHosted) throw new FilelayerError('config_no_backend');

  // Set and empty (or only spaces and commas) is the same as not set: publicUrl's origin alone.
  const allowedOrigins = (options.allowedOrigins ?? env('FILELAYER_ALLOWED_ORIGINS')?.split(',') ?? []).map((o) => o.trim()).filter(Boolean);
  const publicUrl = options.publicUrl ?? env('FILELAYER_PUBLIC_URL') ?? '';
  const apiUrl = options.apiUrl ?? env('FILELAYER_API_URL');
  return apiKey ? new ManagedCore({
    apiKey,
    ...(apiUrl ? { apiUrl } : {}),
    publicUrl,
    ...(allowedOrigins.length ? { allowedOrigins } : {}),
    mount,
    ...(options.settings ? { settings: options.settings } : {}),
  }) : new Core({
    database: options.database!,
    storage: options.storage!,
    ...(options.fileAccess !== undefined ? { fileAccess: options.fileAccess } : {}),
    ...(options.fileAccessTimeoutMs !== undefined ? { fileAccessTimeoutMs: options.fileAccessTimeoutMs } : {}),
    publicUrl,
    ...(allowedOrigins.length ? { allowedOrigins } : {}),
    mount,
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.signingSecret !== undefined ? { signingSecret: options.signingSecret } : {}),
    ...(options.migrations ? { migrations: options.migrations } : {}),
  });
}

/**
 * In place of a core the environment did not allow: each operation, under each namespace, rejects
 * with that error when called. Reading fl.files or fl.options at import works.
 */
function unavailable(cause: FilelayerError, mount: string, settings: Settings): Core {
  // A new error per call, with the message of the one that set this up (its stack is from setup).
  const fail = async (): Promise<never> => { throw new FilelayerError(cause.code, cause.message); };
  const namespace = new Proxy({}, { get: (_t, name) => (typeof name === 'string' && name !== 'then' ? fail : undefined) });
  const fields: Record<string, unknown> = { mount, settings, ready: fail };
  return new Proxy({}, { get: (_t, name) => (typeof name !== 'string' || name === 'then' ? undefined : name in fields ? fields[name] : namespace) }) as Core;
}
