// The browser client. It talks to the handler mounted on the app's own origin, with the browser's
// own session (cookies go with every request), and holds no key. Bytes go straight to the signed
// URLs the handler gives; the app's server never carries them.
import { FilelayerError } from './errors.ts';
import { nextRetryWait, sleep } from './retry.ts';
import { ERRORS, type Access, type AuditEvent, type AuditListOptions, type ErrorCode, type FileObject, type Metadata, type Share, type SignedPart, type SignedRequest, type Upload } from './generated/api.ts';

export type { Access, AuditEvent, FileObject, Metadata, Share, Upload };
export { FilelayerError };

export interface ClientOptions {
  /** Where the handler is mounted. Default /api/filelayer, on the page's own origin. */
  baseUrl?: string;
}

export interface UploadOptions {
  /** Default: the file's own name. */
  name?: string;
  /** Default: the file's own type, else application/octet-stream. */
  contentType?: string;
  /** Default: the project's defaultAccess setting. public needs allowPublic. */
  access?: Access;
  metadata?: Metadata;
  /** Called after each request that sent bytes: bytes the storage holds so far, and the total. */
  onProgress?: (sent: number, total: number) => void;
  /** Aborting it aborts the upload, as abort() does. */
  signal?: AbortSignal;
}

/** The upload in flight: a promise of the file, and abort(), which also aborts it on the server. */
export interface UploadTask extends Promise<FileObject> {
  /** Stop sending and abort the upload. The promise rejects with an AbortError. */
  abort(): Promise<void>;
  /** The upload's id once it is created: what files.resume takes after a page reload. */
  readonly uploadId: Promise<string>;
}

export interface FilesClient {
  /** Create, send and complete in one call. Large files go in parts, several at a time. */
  upload(file: Blob, options?: UploadOptions): UploadTask;
  /** Send what the storage does not hold yet of an open upload, and complete it. */
  resume(uploadId: string, file: Blob, options?: Pick<UploadOptions, 'onProgress' | 'signal'>): UploadTask;
  list(query?: { limit?: number; cursor?: string; uploadedBy?: string; state?: 'ready' | 'trashed' }): Promise<{ files: FileObject[]; nextCursor: string | null }>;
  get(fileId: string): Promise<FileObject>;
  /** A URL of the file's bytes on the app's origin, for a link, an img or a fetch. No request is made. */
  contentUrl(fileId: string, options?: { disposition?: 'attachment' | 'inline' }): string;
  /** A short-lived signed URL of the file's bytes. */
  downloadUrl(fileId: string, options?: { disposition?: 'attachment' | 'inline' }): Promise<{ url: string; expiresAt: string }>;
  delete(fileId: string): Promise<void>;
  restore(fileId: string): Promise<FileObject>;
  /** Changing a file to private revokes its links unless revokeLinks is false; openLinks in the answer counts those still open. */
  setAccess(fileId: string, access: Access, options?: { revokeLinks?: boolean }): Promise<FileObject>;
  /** A link that downloads the file without signing in. Its url is in this answer only. */
  share(fileId: string, options?: { expiresIn?: number | string; maxDownloads?: number | null }): Promise<Share>;
  shares(fileId: string): Promise<Share[]>;
  unshare(shareId: string): Promise<void>;
}

/** The workspace's audit trail, for admins and owners. */
export interface AuditClient {
  /** Newest first. Ids are opaque; nextCursor goes back with the same filters. */
  list(query?: Omit<AuditListOptions, 'actor'>): Promise<{ events: AuditEvent[]; nextCursor: string | null }>;
}

/** The client. Its methods are the files.* of the API; client.files is the same object, client.audit the audit trail. */
export type Client = FilesClient & { readonly files: FilesClient; readonly audit: AuditClient };

/** Parts in flight at once, and parts signed per request to the handler. */
const PARALLEL = 4;
const SIGN_BATCH = 16;

export function createClient(options: ClientOptions = {}): Client {
  const base = (options.baseUrl ?? '/api/filelayer').replace(/\/+$/, '');
  const at = (path: string) => `${base}${path}`;
  const enc = encodeURIComponent;

  async function api<T>(method: string, path: string, body?: unknown, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<T> {
    let waited = 0;
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(at(path), {
        method,
        credentials: 'same-origin',
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(init.signal ? { signal: init.signal } : {}),
      });
      // Rate limited (429): the request was not processed, so repeating it is safe; the body is
      // identical on each try, including an idempotency key, so create and complete stay idempotent.
      // This client is the one layer that waits (the mounted handler forwards the 429): wait what
      // Retry-After asks plus jitter, until the attempts or the whole budget run out, honouring an
      // abort; past the budget, let the 429 through at once rather than hold the caller (N256).
      if (res.status === 429) {
        const wait = nextRetryWait(attempt, waited, res.headers.get('retry-after'));
        if (wait !== null) {
          waited += wait;
          // Not awaited: inside Next.js (a server component given an absolute baseUrl) the patched
          // fetch returns bodies whose cancel() never resolves, and the wait would never end.
          try { void res.body?.cancel().catch(() => {}); } catch { /* let go all the same */ }
          await sleep(wait, init.signal);
          continue;
        }
      }
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      const data = text ? JSON.parse(text) : undefined;
      if (!res.ok) throw toError(res.status, data);
      return data as T;
    }
  }

  /** One signed PUT, with exactly the headers it was signed with (less the ones a browser sets). */
  async function put(req: SignedRequest, bytes: Blob, signal: AbortSignal): Promise<void> {
    const headers = { ...req.headers };
    delete headers['content-length'];
    delete headers['host'];
    const res = await fetch(req.url, { method: req.method, headers, body: bytes, signal, credentials: req.url.startsWith(base) || isSameOrigin(req.url) ? 'same-origin' : 'omit' });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let data: unknown;
      try { data = JSON.parse(text); } catch { data = undefined; }
      throw data && typeof data === 'object' && 'error' in data ? toError(res.status, data) : new FilelayerError('internal', `The storage refused a part: ${res.status} ${text.slice(0, 200)}`);
    }
  }

  /** Send every part the storage does not hold and complete. Shared by upload and resume. */
  async function finish(u: Upload, file: Blob, signal: AbortSignal, onProgress?: (sent: number, total: number) => void): Promise<FileObject> {
    if (file.size !== u.size) throw new FilelayerError('invalid_argument', `The file has ${file.size} bytes; the upload was created for ${u.size}.`, { param: 'file' });
    if (u.state === 'completed') return api<FileObject>('GET', `/files/${enc(u.fileId)}`, undefined, { signal });
    if (u.state !== 'open') throw new FilelayerError(u.state === 'expired' ? 'upload_expired' : 'upload_closed');
    if (u.strategy === 'single') {
      if (u.put) {
        await put(u.put, file, signal);
        onProgress?.(u.size, u.size);
      }
    } else {
      const partSize = u.partSize!;
      const count = u.partCount!;
      const have = new Set(u.received ?? []);
      let sent = [...have].reduce((n, p) => n + sizeOf(p, partSize, u.size), 0);
      onProgress?.(sent, u.size);
      const signed = new Map<number, SignedPart>((u.parts ?? []).map((p) => [p.partNumber, p]));
      const queue: number[] = [];
      for (let n = 1; n <= count; n++) if (!have.has(n)) queue.push(n);
      const signedFor = async (n: number): Promise<SignedPart> => {
        const ready = signed.get(n);
        if (ready && Date.parse(ready.put.expiresAt) - Date.now() > 60_000) return ready;
        const batch = [n, ...queue.filter((m) => m !== n && !signed.has(m)).slice(0, SIGN_BATCH - 1)];
        const answer = await api<{ parts: SignedPart[] }>('POST', `/uploads/${enc(u.id)}/parts`, { partNumbers: batch }, { signal });
        for (const p of answer.parts) signed.set(p.partNumber, p);
        return signed.get(n)!;
      };
      const worker = async () => {
        for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
          const part = await signedFor(n);
          const from = (n - 1) * partSize;
          await put(part.put, file.slice(from, from + part.size), signal);
          signed.delete(n);
          sent += part.size;
          onProgress?.(sent, u.size);
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
    }
    return api<FileObject>('POST', `/uploads/${enc(u.id)}/complete`, undefined, { signal });
  }

  /** The promise, abort() and uploadId around one run. */
  function task(run: (signal: AbortSignal, created: (id: string) => void) => Promise<FileObject>, outer?: AbortSignal): UploadTask {
    const controller = new AbortController();
    let id: string | null = null;
    let setId!: (id: string) => void;
    let failId!: (e: unknown) => void;
    const uploadId = new Promise<string>((resolve, reject) => { setId = resolve; failId = reject; });
    uploadId.catch(() => {});
    let aborting: Promise<void> | null = null;
    const abort = (): Promise<void> => {
      if (aborting) return aborting;
      controller.abort(new DOMException('The upload was aborted.', 'AbortError'));
      if (id) forget(id);
      aborting = id ? api<void>('DELETE', `/uploads/${enc(id)}`).catch(() => {}) : Promise.resolve();
      return aborting;
    };
    if (outer) {
      if (outer.aborted) void abort();
      else outer.addEventListener('abort', () => void abort(), { once: true });
    }
    const promise = run(controller.signal, (created) => { id = created; setId(created); }).catch(async (e) => {
      failId(e);
      if (controller.signal.aborted) {
        await aborting;
        throw controller.signal.reason;
      }
      throw e;
    });
    return Object.assign(promise, { abort, uploadId }) as UploadTask;
  }

  const files: FilesClient = {
    upload(file, opts = {}) {
      return task(async (signal, created) => {
        const name = opts.name ?? ((file as File).name || 'file');
        const body = {
          name,
          size: file.size,
          contentType: opts.contentType ?? (file.type || 'application/octet-stream'),
          ...(opts.access ? { access: opts.access } : {}),
          ...(opts.metadata ? { metadata: opts.metadata } : {}),
        };
        // A create whose answer is lost (a network error) is sent once more with the same
        // Idempotency-Key, and the handler answers the upload it already made, not a second one.
        const headers = { 'idempotency-key': randomKey() };
        const create = () => api<Upload>('POST', '/uploads', body, { signal, headers });
        let u: Upload;
        try {
          u = await create();
        } catch (e) {
          if (signal.aborted || e instanceof FilelayerError) throw e;
          u = await create();
        }
        await remember(u.id, file);
        created(u.id);
        const done = await finish(u, file, signal, opts.onProgress);
        forget(u.id);
        return done;
      }, opts.signal);
    },
    resume(uploadId, file, opts = {}) {
      // Only the same file resumes: its name, size, type and last change as they were when the
      // upload began, kept in this browser. Any other file starts an upload of its own, and the one
      // that was open is left to expire. With nothing kept (another browser), the size must match.
      const kept = recall(uploadId);
      if (kept) {
        // Decided before anything is sent. Another file is uploaded anew under this task's signal,
        // so abort() stops that upload too.
        return task(async (signal, created) => {
          if ((await fingerprint(file)) !== kept) {
            const fresh = files.upload(file, { ...opts, signal });
            created(await fresh.uploadId);
            return fresh;
          }
          created(uploadId);
          const done = await finish(await api<Upload>('GET', `/uploads/${enc(uploadId)}`, undefined, { signal }), file, signal, opts.onProgress);
          forget(uploadId);
          return done;
        }, opts.signal);
      }
      return task(async (signal, created) => {
        created(uploadId);
        const u = await api<Upload>('GET', `/uploads/${enc(uploadId)}`, undefined, { signal });
        const done = await finish(u, file, signal, opts.onProgress);
        forget(uploadId);
        return done;
      }, opts.signal);
    },
    list(query = {}) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
      const qs = params.toString();
      return api('GET', `/files${qs ? `?${qs}` : ''}`);
    },
    get: (fileId) => api('GET', `/files/${enc(fileId)}`),
    contentUrl: (fileId, o = {}) => at(`/files/${enc(fileId)}/content${o.disposition ? `?disposition=${o.disposition}` : ''}`),
    downloadUrl: (fileId, o = {}) => api('POST', `/files/${enc(fileId)}/download-url`, o.disposition ? { disposition: o.disposition } : {}),
    delete: (fileId) => api('DELETE', `/files/${enc(fileId)}`),
    restore: (fileId) => api('POST', `/files/${enc(fileId)}/restore`),
    setAccess: (fileId, access, options) => api('PUT', `/files/${enc(fileId)}/access`, options?.revokeLinks === undefined ? { access } : { access, revokeLinks: options.revokeLinks }),
    share: (fileId, o = {}) => api('POST', `/files/${enc(fileId)}/shares`, o),
    shares: async (fileId) => (await api<{ shares: Share[] }>('GET', `/files/${enc(fileId)}/shares`)).shares,
    unshare: (shareId) => api('DELETE', `/shares/${enc(shareId)}`),
  };
  const audit: AuditClient = {
    list(query = {}) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) if (v !== undefined) params.set(k, String(v));
      const qs = params.toString();
      return api('GET', `/audit${qs ? `?${qs}` : ''}`);
    },
  };
  return Object.assign(Object.create(null) as object, files, { files, audit }) as Client;
}

function sizeOf(part: number, partSize: number, total: number): number {
  return Math.min(partSize, total - (part - 1) * partSize);
}

/** The API's error body as a FilelayerError; the code is the one to branch on. */
function toError(status: number, data: unknown): FilelayerError {
  const e = (data as { error?: { code?: string; message?: string; param?: string; details?: Record<string, unknown> } } | undefined)?.error;
  const known = !!e?.code && Object.hasOwn(ERRORS, e.code);
  const code = known ? (e!.code as ErrorCode) : 'internal';
  // A code this version does not know is its status (P4): internal by code, with the answer's status kept.
  const unknown = known ? {} : { status, ...(typeof e?.code === 'string' ? { unknownCode: e.code.slice(0, 100) } : {}) };
  return new FilelayerError(code, e?.message ?? `The handler answered ${status}.`, { ...(e?.param ? { param: e.param } : {}), ...(e?.details ? { details: e.details } : {}), ...unknown });
}

function isSameOrigin(url: string): boolean {
  const here = (globalThis as { location?: { origin?: string } }).location?.origin;
  return Boolean(here) && url.startsWith(`${here}/`);
}

/**
 * What tells one file from another of the same size: a SHA-256 of its name, size, type and last
 * change. Only the digest is kept, so a shared browser shows no file names.
 */
async function fingerprint(file: Blob): Promise<string> {
  const f = file as Partial<File>;
  const text = JSON.stringify([f.name ?? '', file.size, file.type, f.lastModified ?? 0]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Kept in localStorage where there is one, so a reloaded page can resume; in memory otherwise.
 * An entry goes when its upload completes or is aborted, and after a day (the longest an upload
 * stays open) whatever happened to it.
 */
const MAX_AGE_MS = 24 * 3600 * 1000;
const PREFIX = 'filelayer.upload.';
const memory = new Map<string, string>();
type Kept = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; keys(): string[] };
/**
 * Node 26 has a globalThis.localStorage, and reading it without --localstorage-file prints
 * "ExperimentalWarning: localStorage is not available". The browser client is also run from Node
 * (scripts, tests, the StackBlitz example), so that one warning is dropped during this one read;
 * every other warning still goes out, and a browser, with no process, reads it as before.
 */
function readLocalStorage(): Storage | undefined {
  const p = (globalThis as { process?: { emitWarning?: (...a: unknown[]) => void } }).process;
  const emit = p?.emitWarning;
  if (!p || typeof emit !== 'function') return (globalThis as { localStorage?: Storage }).localStorage;
  p.emitWarning = function (warning: unknown, ...rest: unknown[]) {
    const message = typeof warning === 'string' ? warning : (warning as { message?: unknown } | null)?.message;
    if (typeof message === 'string' && message.includes('localStorage')) return;
    return emit.call(p, warning, ...rest);
  };
  try { return (globalThis as { localStorage?: Storage }).localStorage; } finally { p.emitWarning = emit; }
}

function store(): Kept {
  try {
    const ls = readLocalStorage();
    if (ls) return { getItem: (k) => ls.getItem(k), setItem: (k, v) => ls.setItem(k, v), removeItem: (k) => ls.removeItem(k), keys: () => Array.from({ length: ls.length }, (_, i) => ls.key(i) ?? '') };
  } catch { /* storage refused: keep it in memory */ }
  return { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k), keys: () => [...memory.keys()] };
}
function sweep(kept: Kept, now = Date.now()): void {
  for (const k of kept.keys()) {
    if (!k.startsWith(PREFIX)) continue;
    let at = Number.NaN;
    try { at = (JSON.parse(kept.getItem(k) ?? '') as { at?: number }).at ?? Number.NaN; } catch { /* unreadable: goes */ }
    if (!(now - at < MAX_AGE_MS)) kept.removeItem(k);
  }
}
async function remember(id: string, file: Blob): Promise<void> {
  const value = JSON.stringify({ digest: await fingerprint(file), at: Date.now() });
  try { const kept = store(); sweep(kept); kept.setItem(PREFIX + id, value); } catch { memory.set(PREFIX + id, value); }
}
function recall(id: string): string | null {
  try {
    const kept = store();
    sweep(kept);
    const raw = kept.getItem(PREFIX + id) ?? memory.get(PREFIX + id) ?? null;
    return raw ? (JSON.parse(raw) as { digest: string }).digest : null;
  } catch {
    return null;
  }
}
function forget(id: string): void {
  try { store().removeItem(PREFIX + id); } catch { /* nothing kept */ }
  memory.delete(PREFIX + id);
}

function randomKey(): string {
  return globalThis.crypto.randomUUID();
}
