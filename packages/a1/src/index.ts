// filelayer(options): the one entry point. Self-hosted in this build; managed waits for its service.
import type { ActorContext, Settings } from './generated/api.ts';
import { Core } from './core.ts';
import { FilelayerError } from './errors.ts';
import { createFetchHandler, type ResolveActor } from './handler.ts';
import type { Database } from './db.ts';
import type { StorageAdapter } from './storage.ts';

export { FilelayerError } from './errors.ts';
export { DiskStorage, MemoryStorage, type StorageAdapter } from './storage.ts';
export type * from './generated/api.ts';

export interface FilelayerOptions {
  apiKey?: string;
  database?: Database;
  storage?: StorageAdapter;
  publicUrl?: string;
  mount?: string;
  resolveActor: ResolveActor;
  settings?: Settings;
  /** Signs the short-lived upload and download URLs of stores that cannot sign. Set it when more than one process serves the app. */
  signingSecret?: string;
}

type Method = (request: Request) => Promise<Response>;

export function filelayer(options: FilelayerOptions) {
  if (!options || typeof options.resolveActor !== 'function') throw new FilelayerError('config_no_resolve_actor');
  const apiKey = options.apiKey ?? (options.database || options.storage ? undefined : process.env['FILELAYER_API_KEY']);
  const selfHosted = Boolean(options.database && options.storage);
  if (apiKey && (options.database || options.storage)) throw new FilelayerError('config_no_backend');
  if (!apiKey && !selfHosted) throw new FilelayerError('config_no_backend');
  if (apiKey) throw new Error('Managed mode is not in this build yet. Pass database and storage to run self-hosted.');

  const mount = (options.mount ?? '/api/filelayer').replace(/\/+$/, '');
  const core = new Core({
    database: options.database!,
    storage: options.storage!,
    publicUrl: options.publicUrl ?? process.env['FILELAYER_PUBLIC_URL'] ?? '',
    mount,
    ...(options.settings ? { settings: options.settings } : {}),
    ...(options.signingSecret ? { signingSecret: options.signingSecret } : {}),
  });
  const fetch = createFetchHandler(core, options.resolveActor);
  const next: Record<'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD', Method> = { GET: fetch, POST: fetch, PUT: fetch, DELETE: fetch, HEAD: fetch };

  return {
    uploads: core.uploads,
    files: core.files,
    shares: core.shares,
    links: core.links,
    handlers: { fetch, next },
    /** What resolveActor returns for this request, for server code that then calls an operation. */
    actor: async (request: Request): Promise<ActorContext> => {
      const actor = await options.resolveActor(request);
      if (!actor) throw new FilelayerError('unauthenticated');
      return actor;
    },
    options: { mount, settings: core.settings },
    /** Create the tables now rather than on the first request. */
    ready: () => core.ready(),
  };
}
