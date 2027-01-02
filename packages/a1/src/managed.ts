// Managed mode (M2): the same operations, answered by the Filelayer API over HTTPS with the
// project's key. The handler mounted in the app is the same one as self-hosted (origin rule,
// resolveActor, role check, body checks); only what answers each operation changes. The browser
// never calls the API: its cookies, Authorization and Filelayer-* headers never leave the app.
import type { Core, Delivery, JobsResult } from './core.ts';
import { FilelayerError } from './errors.ts';
import { ERRORS, ROUTES, type ActorContext, type ErrorCode, type OperationName, type Settings } from './generated/api.ts';
import { apiKeyFormat, isAccountToken } from './keys.ts';
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { decodeId } from './ids.ts';
import { resolveSettings } from './settings.ts';
import { nextRetryWait, sleep } from './retry.ts';
import { checkPart, hasLoneSurrogate } from './validate.ts';

// True while a call is being made on behalf of the mounted handler, which is proxying a request from
// a browser or another client. That outer client is the one layer that waits out a 429 (client.ts),
// so the SDK does not wait here as well -- it forwards the 429 with its Retry-After and lets the
// client retry once. A direct SDK call (server code calling an operation) runs outside this and is
// itself that one layer, so it waits (N256).
const servingHandler = new AsyncLocalStorage<true>();

export interface ManagedOptions {
  apiKey: string;
  /** Where the API is. Default https://api.filelayer.dev; FILELAYER_API_URL overrides. */
  apiUrl?: string;
  publicUrl: string;
  allowedOrigins?: string[];
  mount: string;
  settings?: Settings;
  /** For tests: the fetch that reaches the API. */
  fetch?: typeof fetch;
}

type Meta = { idempotencyKey?: string };
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

// Response headers worth passing on from the API to the browser. Nothing else crosses.
const PASSED_ON = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'location', 'etag', 'last-modified', 'cache-control', 'retry-after'];

export class ManagedCore {
  readonly mount: string;
  readonly settings: Settings;
  readonly #key: string;
  readonly #api: string;
  readonly #publicUrl: string;
  readonly #allowedOrigins: string[] | undefined;
  readonly #fetch: typeof fetch;

  constructor(options: ManagedOptions) {
    // Checked here, before any network call. filelayer() turns this into a failure of every call, not of the import.
    if (isAccountToken(options.apiKey)) {
      // The token of `filelayer login` reaches the account, not the files: refused here, never sent.
      throw new FilelayerError('config_api_key', 'This is an account token (fl_acct_), from filelayer login. It creates projects and keys; it does not reach files. Nothing was sent.');
    }
    if (!apiKeyFormat(options.apiKey)) throw new FilelayerError('config_api_key');
    this.#key = options.apiKey;
    const api = (options.apiUrl ?? 'https://api.filelayer.dev').replace(/\/+$/, '');
    const u = URL.canParse(api) ? new URL(api) : null;
    // The key travels only over https (plain http only to this machine, for local tests).
    if (!u || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.includes(u.hostname)))) throw new FilelayerError('config_api_url');
    this.#api = api;
    this.mount = options.mount;
    // Checked here as self-hosted checks them; the service may lower them to the plan.
    resolveSettings(options.settings);
    this.settings = options.settings ?? {};
    this.#publicUrl = options.publicUrl.replace(/\/+$/, '');
    this.#allowedOrigins = options.allowedOrigins;
    this.#fetch = options.fetch ?? fetch;
  }

  get publicUrl(): string {
    const u = this.#publicUrl;
    if (!u || !URL.canParse(u)) throw new FilelayerError('config_public_url');
    const parsed = new URL(u);
    if (!/^https?:$/.test(parsed.protocol) || parsed.search || parsed.hash || u.includes('?') || u.includes('#')) throw new FilelayerError('config_public_url');
    return u;
  }

  /** The same rule as self-hosted: publicUrl's origin and the listed ones. */
  allowedOrigins(): string[] | null {
    let own: string[] = [];
    try { own = [new URL(this.publicUrl).origin]; } catch { /* no publicUrl */ }
    if (!this.#allowedOrigins?.length) return own.length ? own : null;
    const listed = this.#allowedOrigins.map((raw) => {
      const value = raw.trim().replace(/\/$/, '');
      if (!URL.canParse(value)) throw new FilelayerError('config_allowed_origins');
      const u = new URL(value);
      if (!/^https?:$/.test(u.protocol) || u.pathname !== '/' || u.search || u.hash || value.includes('?') || value.includes('#') || u.username || u.password) throw new FilelayerError('config_allowed_origins');
      if (u.protocol === 'http:' && !LOCAL.includes(u.hostname)) throw new FilelayerError('config_allowed_origins');
      return u.origin;
    });
    return [...new Set([...own, ...listed])];
  }

  inRequest<T>(fn: () => Promise<T>): Promise<T> {
    return servingHandler.run(true, fn);
  }

  async beforeRequest(): Promise<void> {}

  /** The service runs the jobs. */
  maybeRunJobs(): void {}

  async ready(): Promise<void> {}

  // Managed stores sign their own URLs: the byte routes of stores that cannot are never served.
  async receive(): Promise<void> {
    throw new FilelayerError('not_found');
  }
  async serveSigned(): Promise<Delivery> {
    throw new FilelayerError('not_found');
  }

  // settings.register (spec): the settings and the app's public base, registered once at start,
  // by content hash. The service keeps them per project and hash and may lower them to what the
  // account allows. Every other call names that hash in Filelayer-Settings-Hash (S1), so the
  // settings in force are the ones of the code making the call.
  #registered: Promise<string> | null = null;

  #register(budget: RetryBudget): Promise<string> {
    this.#registered ??= (async () => {
      const publicBase = `${this.publicUrl}${this.mount}`;
      const hash = settingsHash(publicBase, this.settings);
      const put = () => this.#send(`/settings/${hash}`, { method: 'PUT', headers: { authorization: `Bearer ${this.#key}`, 'content-type': 'application/json', 'filelayer-public-base': publicBase }, body: JSON.stringify(this.settings) });
      // The registration is waited out on a 429 like any call (N250): it is the first request a
      // process sends, so a rate_limited here would otherwise fail the call it was made for at once.
      // It spends the budget of the call that made it, so the call waits ten seconds in all, not
      // ten for the registration and ten more for the operation. A call that joins a registration
      // already under way counts that wait too, since its budget is measured from its own start.
      const r = await waitOutRateLimit(await put(), put, budget);
      if (r.status >= 400) throw await apiError(r);
      return hash;
    })().catch((e) => {
      this.#registered = null;
      throw e;
    });
    return this.#registered;
  }

  async #send(path: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(`${this.#api}/v1${path}`, { ...init, redirect: 'manual' });
    } catch {
      throw new FilelayerError('storage_unavailable', 'The Filelayer API did not answer.');
    }
  }

  /** One operation over HTTPS. The actor goes in Filelayer-* headers; the key only in Authorization. */
  async #call(op: OperationName, params: Record<string, unknown>, options: unknown, meta: Meta = {}, deliver?: { range: string | null; method?: 'GET' | 'HEAD' }): Promise<Response> {
    const route = ROUTES[op];
    // Managed's path, not the handler's: a share link's secret goes in a header and a public file's
    // name is not sent, so neither is in the service's log of request paths.
    const path = route.managedPath.replace(/\{(\w+)\}/g, (_m, k: string) => encodeURIComponent(checkedParam(k, params[k])));
    const { actor, ...rest } = (options && typeof options === 'object' ? options : {}) as { actor?: ActorContext } & Record<string, unknown>;
    const headers: Record<string, string> = { authorization: `Bearer ${this.#key}` };
    for (const [k, header] of Object.entries(route.managedHeaders as Record<string, string>)) headers[header] = checkedParam(k, params[k]);
    if (actor !== undefined || route.actor === 'required') {
      // The same checks as self-hosted, before anything is sent.
      if (actor && typeof actor === 'object' && !Array.isArray(actor) && (actor as { role?: unknown }).role === undefined) throw new FilelayerError('actor_role_missing');
      checkPart('actor', actor, 'actor');
      headers['filelayer-user'] = encodedHeader(String(actor!.user), 'actor.user');
      headers['filelayer-workspace'] = encodedHeader(String(actor!.workspace), 'actor.workspace');
      // role is a closed enum (viewer | member | admin | owner, or none): ASCII, so it is sent as is.
      headers['filelayer-role'] = actor!.role === null ? 'none' : String(actor!.role);
      // Declares that the actor ids (and the Filelayer-Query-* ids) are percent-encoded, so the
      // service decodes them once and never reads a raw non-ASCII id by mistake. The service rejects
      // a call that carries an actor without this header, which catches an SDK too old to send it (N242).
      headers['filelayer-actor-encoding'] = 'percent';
    }
    // An id-valued query filter (uploadedBy, user) moves to a Filelayer-Query-* header, percent-
    // encoded like the actor's, so a non-ASCII id survives the hop and never collides with the
    // actor's own Filelayer-User; it is taken out of the query string the service would otherwise
    // read back inexactly (N229). The service reads it with decodeURIComponent, once.
    for (const [k, header] of Object.entries(route.managedQueryHeaders as Record<string, string>)) {
      const value = rest[k];
      if (value !== undefined && value !== null) {
        headers[header] = encodedHeader(String(value), `query.${k}`);
        delete rest[k];
      }
    }
    if (meta.idempotencyKey) headers['idempotency-key'] = meta.idempotencyKey;
    if (deliver?.range) headers['range'] = deliver.range;
    const method = deliver?.method ?? route.method;
    let url = path;
    let body: string | undefined;
    if (method === 'POST' || method === 'PUT') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(rest);
    } else {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null) q.set(k, String(v));
      if ([...q].length) url += `?${q}`;
    }
    // One retry budget for the whole call: the registration, a second registration after a 409 and
    // the operation all wait out their 429s from it (N250).
    const budget: RetryBudget = { start: Date.now(), attempt: 0 };
    const send = async () => this.#send(url, { method, headers: { ...headers, 'filelayer-settings-hash': await this.#register(budget) }, ...(body !== undefined ? { body } : {}) });
    let response = await send();
    // The service has none for this project (a new project, or forgotten): register again, once.
    if (response.status === 409 && (await peekCode(response)) === ('settings_not_registered' satisfies ErrorCode)) {
      this.#registered = null;
      response = await send();
    }
    // Rate limited (429): waited out here, except through the mounted handler (waitOutRateLimit, N256).
    response = await waitOutRateLimit(response, send, budget);
    if (response.status >= 400) throw await apiError(response);
    return response;
  }

  async #json<T>(op: OperationName, params: Record<string, unknown>, options: unknown, meta?: Meta): Promise<T> {
    const r = await this.#call(op, params, options, meta);
    if (r.status === 204) return undefined as T;
    return (await r.json()) as T;
  }

  async #deliver(op: OperationName, params: Record<string, unknown>, options: unknown, range: string | null, method?: 'GET' | 'HEAD'): Promise<Delivery> {
    const r = await this.#call(op, params, options, {}, { range, ...(method ? { method } : {}) });
    // A delivery from the API is a redirect to the content domain, a 304, or a HEAD. Bytes from the
    // API itself are not expected and not passed on (M2-1).
    const redirect = r.status >= 300 && r.status < 400;
    if (!redirect && !((method ?? 'GET') === 'HEAD' && r.status < 300)) {
      release(r);
      throw new FilelayerError('internal');
    }
    const headers: Record<string, string> = {};
    for (const h of PASSED_ON) {
      const v = r.headers.get(h);
      if (v !== null) headers[h] = v;
    }
    release(r);
    return { status: r.status as Delivery['status'], headers, body: null };
  }

  readonly uploads: Core['uploads'] = {
    create: (options: unknown, meta: Meta = {}) => this.#json('uploads.create', {}, options, meta),
    get: (uploadId: unknown, options: unknown) => this.#json('uploads.get', { uploadId }, options),
    signParts: (uploadId: unknown, options: unknown) => this.#json('uploads.signParts', { uploadId }, options),
    complete: (uploadId: unknown, options: unknown) => this.#json('uploads.complete', { uploadId }, options),
    abort: (uploadId: unknown, options: unknown) => this.#json('uploads.abort', { uploadId }, options),
  };

  readonly files: Core['files'] = {
    list: (options: unknown) => this.#json('files.list', {}, options),
    get: (fileId: unknown, options: unknown) => this.#json('files.get', { fileId }, options),
    downloadUrl: (fileId: unknown, options: unknown) => this.#json('files.downloadUrl', { fileId }, options),
    content: (fileId: unknown, options: unknown, range: string | null) => this.#deliver('files.content', { fileId }, options, range),
    delete: (fileId: unknown, options: unknown) => this.#json('files.delete', { fileId }, options),
    restore: (fileId: unknown, options: unknown) => this.#json('files.restore', { fileId }, options),
    setAccess: (fileId: unknown, options: unknown) => this.#json('files.setAccess', { fileId }, options),
  };

  readonly shares: Core['shares'] = {
    link: (fileId: unknown, options: unknown, meta: Meta = {}) => this.#json('shares.link', { fileId }, options, meta),
    list: (fileId: unknown, options: unknown) => this.#json('shares.list', { fileId }, options),
    revoke: (shareId: unknown, options: unknown) => this.#json('shares.revoke', { shareId }, options),
  };

  readonly links: Core['links'] = {
    resolve: (secret: string, method: 'GET' | 'HEAD', range: string | null) => this.#deliver('links.content', { secret }, {}, range, method),
  };

  readonly public = {
    // The name is checked as before, so the app answers a malformed one the same way, but it is not
    // sent: Managed's API is asked for the id alone (GET /p/{fileId}).
    content: async (fileId: unknown, range: string | null, method: 'GET' | 'HEAD', name = '') => {
      checkedParam('name', name);
      return this.#deliver('public.content', { fileId }, {}, range, method);
    },
  };

  // Emptying the trash is the service's: it runs the purge, and the app's key does not reach it.
  readonly trash: Core['trash'] = {
    empty: async () => {
      throw new FilelayerError('forbidden', 'In Managed, the trash is emptied by the service, not from the app.');
    },
  };

  // The service runs the jobs on its own schedule; calling them from the app does nothing.
  readonly jobs = {
    run: async (): Promise<JobsResult> => ({ purged: 0, expired: 0, orphans: 0, audit: 0, bytesRemoved: 0, storeFailures: 0, more: false, oldestPendingAt: null }),
  };

  readonly auditTrail: Core['auditTrail'] = {
    list: (options: unknown) => this.#json('audit.list', {}, options),
    // NDJSON from the API, one event per line, read as it arrives. Only from the app's server: the
    // handler never routes it (ROUTES['audit.export'].handler is false).
    export: (options: unknown = {}) => {
      const self = this;
      return {
        async *[Symbol.asyncIterator]() {
          if (!options || typeof options !== 'object' || Array.isArray(options)) throw new FilelayerError('invalid_argument', 'The options object is required.', { param: 'options' });
          checkPart('audit.export.query', options, 'query');
          const r = await self.#call('audit.export', {}, options);
          if (!r.body) return;
          const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (value) buffer += value;
            let nl: number;
            while ((nl = buffer.indexOf('\n')) >= 0) {
              const line = buffer.slice(0, nl).trim();
              buffer = buffer.slice(nl + 1);
              if (line) yield JSON.parse(line);
            }
            if (done) break;
          }
          if (buffer.trim()) yield JSON.parse(buffer);
        },
      };
    },
  };
}

/**
 * A value bound for a Filelayer-* request header. An AppId may hold any non-control character -- an
 * accent, Japanese, an emoji, a leading or trailing space -- so it is percent-encoded before it
 * goes in a header: a header carries only a narrow byte range, and fetch trims edge whitespace, so
 * without this "ana" and " ana", or an NFC and an NFD spelling of the same id, would reach the
 * service as the same bytes and could not be told apart (N229, N242). The service reads it back
 * with decodeURIComponent, once. A lone (unpaired) surrogate is not well-formed text and would make
 * encodeURIComponent throw; that is the app's bad argument, not an internal fault, so it is
 * invalid_argument -- and the value never enters the message or a log (N244).
 */
function encodedHeader(value: string, param: string): string {
  if (hasLoneSurrogate(value)) throw new FilelayerError('invalid_argument', 'An id is not well-formed text: it contains an unpaired surrogate.', { param });
  return encodeURIComponent(value);
}

/** Each path parameter checked against its pattern before it is put in a URL; "." and ".." never are (M2-2). */
function checkedParam(name: string, value: unknown): string {
  switch (name) {
    case 'fileId': return (decodeId('file', value, name), value as string);
    case 'uploadId': return (decodeId('upl', value, name), value as string);
    case 'shareId': return (decodeId('shr', value, name), value as string);
    case 'secret':
      if (typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)) return value;
      throw new FilelayerError('not_found');
    case 'name':
      if (typeof value === 'string' && value.length > 0 && value.length <= 255 && value !== '.' && value !== '..' && !/[\u0000-\u001f\u007f/\\]/.test(value)) return value;
      throw new FilelayerError('not_found');
    default:
      throw new FilelayerError('internal', `unexpected path parameter ${name}`);
  }
}

/** sha256 over the public base and the settings, keys sorted, so the same code gives the same hash. */
/**
 * The settings' identifier, with its algorithm (D097): "sha256-" and the hex SHA-256 of
 * {publicBase, settings} with sorted keys. In the registration's path and in Filelayer-Settings-Hash.
 */
export function settingsHash(publicBase: string, settings: Settings): string {
  const sorted = Object.fromEntries(Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : 1)));
  return `sha256-${createHash('sha256').update(JSON.stringify({ publicBase, settings: sorted })).digest('hex')}`;
}

/**
 * Rate limited (429): the service did not process the request, so repeating it is safe -- the
 * actor's checks and any idempotency key are the same on each send. Wait what Retry-After asks
 * (plus jitter, never less), until the attempts or the whole budget run out. Not here when the
 * mounted handler is proxying: it forwards the 429 and the browser client is the one that waits,
 * so the wait is never taken twice (N256). The operation and the settings registration both use it.
 */
async function waitOutRateLimit(response: Response, send: () => Promise<Response>, budget: RetryBudget): Promise<Response> {
  if (servingHandler.getStore()) return response;
  while (response.status === 429) {
    const wait = nextRetryWait(budget.attempt, Date.now() - budget.start, response.headers.get('retry-after'));
    if (wait === null) break;
    budget.attempt++;
    await sleep(wait);
    response = await send();
  }
  return response;
}

/** What one call has spent waiting out 429s: measured from its start, and its retries counted, across every request it sends (N250). */
interface RetryBudget {
  readonly start: number;
  attempt: number;
}

/**
 * Lets go of a delivery's body without waiting for it. Inside Next.js the fetch Next patches returns
 * responses whose body.cancel() never resolves (next dev and next start, Node 22 and 26, 29 Dec
 * 2026), so awaiting it held every link, public file and byte URL forever. The cancel is still
 * sent; only the wait is dropped. Do not put an await back here.
 */
function release(r: Response): void {
  try {
    void r.body?.cancel().catch(() => {});
  } catch { /* a body that cannot be cancelled is let go all the same */ }
}

async function peekCode(r: Response): Promise<string | undefined> {
  try {
    return ((await r.clone().json()) as { error?: { code?: string } }).error?.code;
  } catch {
    return undefined;
  }
}

/** The API's error, as the same FilelayerError self-hosted would throw. An unknown code is internal, with the answer's status (P4). */
async function apiError(r: Response): Promise<FilelayerError> {
  let e: { code?: string; message?: string; param?: string; details?: Record<string, unknown> } = {};
  try {
    e = ((await r.json()) as { error?: typeof e }).error ?? {};
  } catch { /* not JSON */ }
  // No code to read (a HEAD has no body, N338): the status, when it names one code alone (404 is not_found).
  // A code this version does not know is not guessed from its status (08, 1 Jan): it is internal, with the
  // status and the code it carried, as in the browser client, so the mounted handler passes it on as it came.
  const byStatus = typeof e.code === 'string' ? [] : (Object.keys(ERRORS) as ErrorCode[]).filter((c) => ERRORS[c].status === r.status);
  const code = typeof e.code === 'string' && Object.hasOwn(ERRORS, e.code) ? (e.code as ErrorCode) : byStatus.length === 1 ? byStatus[0]! : 'internal';
  // Keep Retry-After so the mounted handler can pass it to the client it is proxying for: that client
  // is the layer that waits out the 429, and without the header it would guess (N256).
  const retryAfter = r.headers.get('retry-after');
  const known = typeof e.code === 'string' && Object.hasOwn(ERRORS, e.code);
  return new FilelayerError(code, code === 'internal' ? undefined : e.message, {
    ...(code === 'internal' && !known ? { status: r.status, ...(typeof e.code === 'string' ? { unknownCode: e.code.slice(0, 100) } : {}) } : {}),
    ...(typeof e.param === 'string' ? { param: e.param } : {}),
    ...(e.details && typeof e.details === 'object' ? { details: e.details } : {}),
    ...(retryAfter !== null ? { retryAfter } : {}),
  });
}
