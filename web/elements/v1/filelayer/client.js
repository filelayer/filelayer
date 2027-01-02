// The browser client. It talks to the handler mounted on the app's own origin, with the browser's
// own session (cookies go with every request), and holds no key. Bytes go straight to the signed
// URLs the handler gives; the app's server never carries them.
import { FilelayerError } from "./errors.js";
import { nextRetryWait, sleep } from "./retry.js";
import { ERRORS } from "./generated/api.js";
export { FilelayerError };
/** Parts in flight at once, and parts signed per request to the handler. */
const PARALLEL = 4;
const SIGN_BATCH = 16;
export function createClient(options = {}) {
    const base = (options.baseUrl ?? '/api/filelayer').replace(/\/+$/, '');
    const at = (path) => `${base}${path}`;
    const enc = encodeURIComponent;
    async function api(method, path, body, init = {}) {
        let waited = 0;
        for (let attempt = 0;; attempt++) {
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
                    try {
                        void res.body?.cancel().catch(() => { });
                    }
                    catch { /* let go all the same */ }
                    await sleep(wait, init.signal);
                    continue;
                }
            }
            if (res.status === 204)
                return undefined;
            const text = await res.text();
            const data = text ? JSON.parse(text) : undefined;
            if (!res.ok)
                throw toError(res.status, data);
            return data;
        }
    }
    /** One signed PUT, with exactly the headers it was signed with (less the ones a browser sets). */
    async function put(req, bytes, signal) {
        const headers = { ...req.headers };
        delete headers['content-length'];
        delete headers['host'];
        const res = await fetch(req.url, { method: req.method, headers, body: bytes, signal, credentials: req.url.startsWith(base) || isSameOrigin(req.url) ? 'same-origin' : 'omit' });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            let data;
            try {
                data = JSON.parse(text);
            }
            catch {
                data = undefined;
            }
            throw data && typeof data === 'object' && 'error' in data ? toError(res.status, data) : new FilelayerError('internal', `The storage refused a part: ${res.status} ${text.slice(0, 200)}`);
        }
    }
    /** Send every part the storage does not hold and complete. Shared by upload and resume. */
    async function finish(u, file, signal, onProgress) {
        if (file.size !== u.size)
            throw new FilelayerError('invalid_argument', `The file has ${file.size} bytes; the upload was created for ${u.size}.`, { param: 'file' });
        if (u.state === 'completed')
            return api('GET', `/files/${enc(u.fileId)}`, undefined, { signal });
        if (u.state !== 'open')
            throw new FilelayerError(u.state === 'expired' ? 'upload_expired' : 'upload_closed');
        if (u.strategy === 'single') {
            if (u.put) {
                await put(u.put, file, signal);
                onProgress?.(u.size, u.size);
            }
        }
        else {
            const partSize = u.partSize;
            const count = u.partCount;
            const have = new Set(u.received ?? []);
            let sent = [...have].reduce((n, p) => n + sizeOf(p, partSize, u.size), 0);
            onProgress?.(sent, u.size);
            const signed = new Map((u.parts ?? []).map((p) => [p.partNumber, p]));
            const queue = [];
            for (let n = 1; n <= count; n++)
                if (!have.has(n))
                    queue.push(n);
            const signedFor = async (n) => {
                const ready = signed.get(n);
                if (ready && Date.parse(ready.put.expiresAt) - Date.now() > 60_000)
                    return ready;
                const batch = [n, ...queue.filter((m) => m !== n && !signed.has(m)).slice(0, SIGN_BATCH - 1)];
                const answer = await api('POST', `/uploads/${enc(u.id)}/parts`, { partNumbers: batch }, { signal });
                for (const p of answer.parts)
                    signed.set(p.partNumber, p);
                return signed.get(n);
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
        return api('POST', `/uploads/${enc(u.id)}/complete`, undefined, { signal });
    }
    /** The promise, abort() and uploadId around one run. */
    function task(run, outer) {
        const controller = new AbortController();
        let id = null;
        let setId;
        let failId;
        const uploadId = new Promise((resolve, reject) => { setId = resolve; failId = reject; });
        uploadId.catch(() => { });
        let aborting = null;
        const abort = () => {
            if (aborting)
                return aborting;
            controller.abort(new DOMException('The upload was aborted.', 'AbortError'));
            if (id)
                forget(id);
            aborting = id ? api('DELETE', `/uploads/${enc(id)}`).catch(() => { }) : Promise.resolve();
            return aborting;
        };
        if (outer) {
            if (outer.aborted)
                void abort();
            else
                outer.addEventListener('abort', () => void abort(), { once: true });
        }
        const promise = run(controller.signal, (created) => { id = created; setId(created); }).catch(async (e) => {
            failId(e);
            if (controller.signal.aborted) {
                await aborting;
                throw controller.signal.reason;
            }
            throw e;
        });
        return Object.assign(promise, { abort, uploadId });
    }
    const files = {
        upload(file, opts = {}) {
            return task(async (signal, created) => {
                const name = opts.name ?? (file.name || 'file');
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
                const create = () => api('POST', '/uploads', body, { signal, headers });
                let u;
                try {
                    u = await create();
                }
                catch (e) {
                    if (signal.aborted || e instanceof FilelayerError)
                        throw e;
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
                    const done = await finish(await api('GET', `/uploads/${enc(uploadId)}`, undefined, { signal }), file, signal, opts.onProgress);
                    forget(uploadId);
                    return done;
                }, opts.signal);
            }
            return task(async (signal, created) => {
                created(uploadId);
                const u = await api('GET', `/uploads/${enc(uploadId)}`, undefined, { signal });
                const done = await finish(u, file, signal, opts.onProgress);
                forget(uploadId);
                return done;
            }, opts.signal);
        },
        list(query = {}) {
            const params = new URLSearchParams();
            for (const [k, v] of Object.entries(query))
                if (v !== undefined)
                    params.set(k, String(v));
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
        shares: async (fileId) => (await api('GET', `/files/${enc(fileId)}/shares`)).shares,
        unshare: (shareId) => api('DELETE', `/shares/${enc(shareId)}`),
    };
    const audit = {
        list(query = {}) {
            const params = new URLSearchParams();
            for (const [k, v] of Object.entries(query))
                if (v !== undefined)
                    params.set(k, String(v));
            const qs = params.toString();
            return api('GET', `/audit${qs ? `?${qs}` : ''}`);
        },
    };
    return Object.assign(Object.create(null), files, { files, audit });
}
function sizeOf(part, partSize, total) {
    return Math.min(partSize, total - (part - 1) * partSize);
}
/** The API's error body as a FilelayerError; the code is the one to branch on. */
function toError(status, data) {
    const e = data?.error;
    const code = e?.code && Object.hasOwn(ERRORS, e.code) ? e.code : 'internal';
    return new FilelayerError(code, e?.message ?? `The handler answered ${status}.`, { ...(e?.param ? { param: e.param } : {}), ...(e?.details ? { details: e.details } : {}) });
}
function isSameOrigin(url) {
    const here = globalThis.location?.origin;
    return Boolean(here) && url.startsWith(`${here}/`);
}
/**
 * What tells one file from another of the same size: a SHA-256 of its name, size, type and last
 * change. Only the digest is kept, so a shared browser shows no file names.
 */
async function fingerprint(file) {
    const f = file;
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
const memory = new Map();
function store() {
    try {
        const ls = globalThis.localStorage;
        if (ls)
            return { getItem: (k) => ls.getItem(k), setItem: (k, v) => ls.setItem(k, v), removeItem: (k) => ls.removeItem(k), keys: () => Array.from({ length: ls.length }, (_, i) => ls.key(i) ?? '') };
    }
    catch { /* storage refused: keep it in memory */ }
    return { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k), keys: () => [...memory.keys()] };
}
function sweep(kept, now = Date.now()) {
    for (const k of kept.keys()) {
        if (!k.startsWith(PREFIX))
            continue;
        let at = Number.NaN;
        try {
            at = JSON.parse(kept.getItem(k) ?? '').at ?? Number.NaN;
        }
        catch { /* unreadable: goes */ }
        if (!(now - at < MAX_AGE_MS))
            kept.removeItem(k);
    }
}
async function remember(id, file) {
    const value = JSON.stringify({ digest: await fingerprint(file), at: Date.now() });
    try {
        const kept = store();
        sweep(kept);
        kept.setItem(PREFIX + id, value);
    }
    catch {
        memory.set(PREFIX + id, value);
    }
}
function recall(id) {
    try {
        const kept = store();
        sweep(kept);
        const raw = kept.getItem(PREFIX + id) ?? memory.get(PREFIX + id) ?? null;
        return raw ? JSON.parse(raw).digest : null;
    }
    catch {
        return null;
    }
}
function forget(id) {
    try {
        store().removeItem(PREFIX + id);
    }
    catch { /* nothing kept */ }
    memory.delete(PREFIX + id);
}
function randomKey() {
    return globalThis.crypto.randomUUID();
}
