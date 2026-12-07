// Managed mode (M2): the same operations, answered by the Filelayer API over HTTPS with the
// project's key. The handler mounted in the app is the same one as self-hosted (origin rule,
// resolveActor, role check, body checks); only what answers each operation changes. The browser
// never calls the API: its cookies, Authorization and Filelayer-* headers never leave the app.
import type { Core, Delivery } from './core.ts';
import { FilelayerError } from './errors.ts';
import { ERRORS, ROUTES, type ActorContext, type ErrorCode, type OperationName, type Settings } from './generated/api.ts';
import { parseApiKey } from './keys.ts';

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
    // Checked here, before any network call: a key copied wrong fails at start.
    if (!parseApiKey(options.apiKey)) throw new FilelayerError('config_api_key');
    this.#key = options.apiKey;
    const api = (options.apiUrl ?? 'https://api.filelayer.dev').replace(/\/+$/, '');
    const u = URL.canParse(api) ? new URL(api) : null;
    // The key travels only over https (plain http only to this machine, for local tests).
    if (!u || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.includes(u.hostname)))) throw new FilelayerError('config_api_url');
    this.#api = api;
    this.mount = options.mount;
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
    return fn();
  }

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

  /** One operation over HTTPS. The actor goes in Filelayer-* headers; the key only in Authorization. */
  async #call(op: OperationName, params: Record<string, unknown>, options: unknown, meta: Meta = {}, deliver?: { range: string | null; method?: 'GET' | 'HEAD' }): Promise<Response> {
    const route = ROUTES[op];
    const path = route.path.replace(/\{(\w+)\}/g, (_m, k: string) => encodeURIComponent(String(params[k] ?? '')));
    const { actor, ...rest } = (options && typeof options === 'object' ? options : {}) as { actor?: ActorContext } & Record<string, unknown>;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#key}`,
      'filelayer-public-base': `${this.publicUrl}${this.mount}`,
    };
    if (Object.keys(this.settings).length) headers['filelayer-settings'] = Buffer.from(JSON.stringify(this.settings)).toString('base64url');
    if (actor) {
      if (!('role' in actor) || actor.role === undefined) throw new FilelayerError('actor_role_missing');
      headers['filelayer-user'] = String(actor.user);
      headers['filelayer-workspace'] = String(actor.workspace);
      headers['filelayer-role'] = actor.role === null ? 'none' : String(actor.role);
    }
    if (meta.idempotencyKey) headers['idempotency-key'] = meta.idempotencyKey;
    if (deliver?.range) headers['range'] = deliver.range;
    const method = deliver?.method ?? route.method;
    let url = `${this.#api}${path}`;
    let body: string | undefined;
    if (method === 'POST' || method === 'PUT') {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(rest);
    } else {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null) q.set(k, String(v));
      if ([...q].length) url += `?${q}`;
    }
    let response: Response;
    try {
      response = await this.#fetch(url, { method, headers, ...(body !== undefined ? { body } : {}), redirect: 'manual' });
    } catch {
      throw new FilelayerError('storage_unavailable', 'The Filelayer API did not answer.');
    }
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
    const headers: Record<string, string> = {};
    for (const h of PASSED_ON) {
      const v = r.headers.get(h);
      if (v !== null) headers[h] = v;
    }
    return { status: r.status as Delivery['status'], headers, body: r.body };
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
    content: (fileId: unknown, range: string | null, method: 'GET' | 'HEAD', name = '') => this.#deliver('public.content', { fileId, name }, {}, range, method),
  };

  // The service runs the jobs on its own schedule; calling them from the app does nothing.
  readonly jobs = {
    run: async () => ({ purged: 0, expired: 0, orphans: 0 }),
  };
}

/** The API's error, as the same FilelayerError self-hosted would throw. An unknown code is internal. */
async function apiError(r: Response): Promise<FilelayerError> {
  let e: { code?: string; message?: string; param?: string; details?: Record<string, unknown> } = {};
  try {
    e = ((await r.json()) as { error?: typeof e }).error ?? {};
  } catch { /* not JSON */ }
  const code = typeof e.code === 'string' && Object.hasOwn(ERRORS, e.code) ? (e.code as ErrorCode) : 'internal';
  return new FilelayerError(code, code === 'internal' ? undefined : e.message, {
    ...(typeof e.param === 'string' ? { param: e.param } : {}),
    ...(e.details && typeof e.details === 'object' ? { details: e.details } : {}),
  });
}
