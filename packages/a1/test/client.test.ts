// The browser client against a real handler over HTTP: the handler on one port, as an app serves
// it, the storage on disk or behind a local S3 (never the live bucket), and a fixed signed-in actor
// per server, since the client sends no identity of its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, DiskStorage, S3Storage, type ActorContext, type Settings, type StorageAdapter } from '../src/index.ts';
import { createClient, FilelayerError, type Client, type FileObject } from '../src/client.ts';
import { RETRY_ATTEMPTS } from '../src/retry.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';

const S3 = ['s3', 'live'].includes(process.env['FILELAYER_A1_STORAGE'] ?? '');
let db: PGlite;
let storage: StorageAdapter;
let localS3: LocalS3 | null = null;
const servers: http.Server[] = [];

before(async () => {
  db = new PGlite();
  if (S3) {
    localS3 = createLocalS3({ accessKeyId: 'AKIDCLIENT', secretAccessKey: 'client-secret', bucket: 'client' });
    await localS3.listen();
    storage = new S3Storage({ endpoint: localS3.endpoint(), bucket: 'client', region: 'auto', accessKeyId: 'AKIDCLIENT', secretAccessKey: 'client-secret' });
  } else storage = new DiskStorage(await mkdtemp(join(tmpdir(), 'fl-client-')));
});
after(async () => {
  for (const s of servers) s.close();
  await localS3?.close?.();
  await db.close();
});

/** An app serving the handler, signed in as this actor. Returns a client pointed at it. */
async function app(actor: ActorContext, settings: Settings = {}): Promise<{ client: Client; base: string }> {
  let fl: ReturnType<typeof filelayer> | null = null;
  let base = '';
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const answer = await fl!.handlers.fetch(new Request(`${base}${req.url}`, { method: req.method ?? 'GET', headers, ...(body && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}) }));
    const out: Record<string, string> = {};
    answer.headers.forEach((v, k) => { out[k] = v; });
    res.writeHead(answer.status, out);
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fl = filelayer({ database: db, storage, publicUrl: base, signingSecret: 'client-test-signing-secret', resolveActor: () => actor, settings });
  return { client: createClient({ baseUrl: `${base}${fl.options.mount}` }), base };
}

let n = 0;
const team = () => {
  const ws = `ws-client-${++n}`;
  return { ana: { user: `ana-${n}`, workspace: ws, role: 'member' as const }, ben: { user: `ben-${n}`, workspace: ws, role: 'member' as const }, out: { user: `out-${n}`, workspace: `other-${n}`, role: 'member' as const } };
};
const blob = (size: number, seed = 3) => {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 0xff;
  return new Blob([b], { type: 'application/octet-stream' });
};
const same = async (a: Blob, bytes: ArrayBuffer) => assert.ok(Buffer.from(await a.arrayBuffer()).equals(Buffer.from(bytes)), 'the bytes read back are the bytes sent');

test('client: upload, list, get, read back, share, set access, delete and restore', async () => {
  const t = team();
  const { client } = await app(t.ana, { allowPublic: true });
  const file = new File([await blob(5000).arrayBuffer()], 'notes.txt', { type: 'text/plain' });
  const progress: number[] = [];
  const up = client.upload(file, { access: 'workspace', onProgress: (sent) => progress.push(sent) });
  assert.match(await up.uploadId, /^upl_/);
  const got: FileObject = await up;
  assert.deepEqual([got.name, got.size, got.contentType, got.access, got.state], ['notes.txt', 5000, 'text/plain', 'workspace', 'ready']);
  assert.deepEqual(progress, [5000]);
  assert.equal(client.files.upload, client.upload, 'client.files is the client');
  assert.deepEqual((await client.files.list()).files.map((f) => f.id), [got.id]);
  assert.equal((await client.get(got.id)).id, got.id);

  const content = await fetch(client.contentUrl(got.id));
  await same(file, await content.arrayBuffer());
  const signed = await client.downloadUrl(got.id);
  await same(file, await (await fetch(signed.url)).arrayBuffer());

  const link = await client.share(got.id, { expiresIn: '1h', maxDownloads: 2 });
  assert.ok(link.url);
  assert.deepEqual((await client.shares(got.id)).map((s) => s.id), [link.id]);
  await client.unshare(link.id);
  assert.equal((await client.shares(got.id))[0]!.active, false);

  const kept = await client.share(got.id, { expiresIn: '1h' });
  const keep = await client.setAccess(got.id, 'private', { revokeLinks: false });
  assert.equal(keep.access, 'private');
  assert.equal(keep.openLinks, 1, 'revokeLinks: false reaches the server');
  assert.equal((await client.setAccess(got.id, 'private')).openLinks, 1, 'private again: nothing changes, the link stays');
  assert.equal((await client.setAccess(got.id, 'private', { revokeLinks: true })).openLinks, 0, 'revokeLinks: true revokes it');
  assert.equal((await client.shares(got.id)).find((s) => s.id === kept.id)!.active, false);
  await client.delete(got.id);
  assert.deepEqual((await client.list({ state: 'trashed' })).files.map((f) => f.id), [got.id]);
  assert.equal((await client.restore(got.id)).state, 'ready');
});

test('client: errors carry the API code, and another workspace\'s file is not_found', async () => {
  const t = team();
  const { client } = await app(t.ana);
  const mine = await client.upload(blob(10));
  const { client: outsider } = await app(t.out);
  await assert.rejects(outsider.get(mine.id), (e: unknown) => e instanceof FilelayerError && e.code === 'not_found' && e.fix.length > 0);
  await assert.rejects(client.setAccess(mine.id, 'public'), (e: unknown) => e instanceof FilelayerError && e.code !== 'internal');
});

test('client: a file larger than the multipart threshold goes in parts, signed as it goes', async () => {
  const t = team();
  // A low threshold and part size keep the test small: 5 MiB parts (the smallest S3 takes), 12 MiB file.
  const { client } = await app(t.ana, { multipartThresholdBytes: 5 * 1024 * 1024 });
  const file = blob(12 * 1024 * 1024 + 7);
  const progress: number[] = [];
  const got = await client.upload(file, { onProgress: (sent) => progress.push(sent) });
  assert.equal(got.size, file.size);
  assert.equal(progress.at(-1), file.size);
  assert.ok(progress.length >= 3, `several parts: ${progress.join(', ')}`);
  await same(file, await (await fetch(client.contentUrl(got.id))).arrayBuffer());
});

test('client: abort stops the upload and aborts it on the server', async () => {
  const t = team();
  const { client, base } = await app(t.ana, { multipartThresholdBytes: 5 * 1024 * 1024 });
  const file = blob(11 * 1024 * 1024);
  const api = base + '/api/filelayer';

  const up = client.upload(file);
  const id = await up.uploadId;
  await up.abort();
  await assert.rejects(up, (e: unknown) => (e as Error).name === 'AbortError');
  assert.equal((await (await fetch(`${api}/uploads/${id}`)).json()).state, 'aborted');

  // Through a signal, after the first part has gone.
  const controller = new AbortController();
  const stopped = client.upload(file, { signal: controller.signal, onProgress: (sent) => { if (sent > 0) controller.abort(); } });
  const id2 = await stopped.uploadId;
  await assert.rejects(stopped, (e: unknown) => (e as Error).name === 'AbortError');
  assert.equal((await (await fetch(`${api}/uploads/${id2}`)).json()).state, 'aborted');
});

test('client: resume sends only what the storage lacks, and checks the file is the same size', async () => {
  const t = team();
  const { client, base } = await app(t.ana, { multipartThresholdBytes: 5 * 1024 * 1024 });
  const api = base + '/api/filelayer';
  const file = blob(11 * 1024 * 1024, 9);
  // As a page that was reloaded: an open upload with its first part sent.
  const u = await (await fetch(`${api}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'big.bin', size: file.size }) })).json();
  const p1 = u.parts[0];
  const headers = { ...p1.put.headers };
  delete headers['content-length'];
  assert.equal((await fetch(p1.put.url, { method: 'PUT', headers, body: file.slice(0, p1.size) })).status, 200);

  await assert.rejects(client.resume(u.id, blob(10)), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument');
  const progress: number[] = [];
  const done = await client.resume(u.id, file, { onProgress: (sent) => progress.push(sent) });
  assert.equal(progress[0], p1.size, 'the first part is counted as held, not sent again');
  assert.equal(progress.at(-1), file.size);
  await same(file, await (await fetch(client.contentUrl(done.id))).arrayBuffer());
  assert.equal((await client.resume(u.id, file)).id, done.id, 'resuming a completed upload answers its file');
});

test('client: an error code the API does not have, even one Object.prototype carries, is internal (N22)', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: req.url?.includes('proto') ? 'constructor' : 'no_such_code', message: 'odd' } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  const client = createClient({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
  for (const id of ['proto', 'other']) await assert.rejects(client.get(id), (e: unknown) => e instanceof FilelayerError && e.code === 'internal');
});

test('client: a create whose answer is lost is sent again with the same key, and makes one upload (N23)', async () => {
  const t = team();
  const { client } = await app(t.ana);
  const real = globalThis.fetch;
  let lost = 0;
  const keys: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const isCreate = init?.method === 'POST' && /\/uploads$/.test(url);
    if (isCreate) keys.push(new Headers(init?.headers).get('idempotency-key') ?? '');
    const answer = await real(input, init);
    if (isCreate && lost++ === 0) throw new TypeError('fetch failed: the answer was lost, for the test');
    return answer;
  }) as typeof fetch;
  try {
    const got = await client.upload(blob(20), { name: 'once.bin' });
    assert.equal(got.size, 20);
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(keys.length, 2, 'sent twice');
  assert.equal(keys[0], keys[1], 'with the same Idempotency-Key');
  const ws = (await db.query<{ id: string }>('SELECT id FROM filelayer.workspace WHERE external_id = $1', [t.ana.workspace])).rows[0]!.id;
  const sessions = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM filelayer.upload_session u JOIN filelayer.file f ON f.id = u.file_id WHERE f.workspace_id = $1', [ws])).rows[0]!.n;
  assert.equal(sessions, 1, 'one upload, not two');
});

test('client: resume goes on only with the same file; another of the same size starts its own upload (N24)', async () => {
  const t = team();
  const { client } = await app(t.ana, { multipartThresholdBytes: 5 * 1024 * 1024 });
  const size = 11 * 1024 * 1024;
  const original = new File([await blob(size, 1).arrayBuffer()], 'report.pdf', { type: 'application/pdf', lastModified: 1_700_000_000_000 });
  // The page goes away after the first part: the upload stays open, and this browser keeps its file's marks.
  const stopped = client.upload(original, { onProgress: (sent) => { if (sent > 0) throw new Error('the page went away'); } });
  const id = await stopped.uploadId;
  await assert.rejects(stopped, /page went away/);

  const other = new File([await blob(size, 2).arrayBuffer()], 'other.pdf', { type: 'application/pdf', lastModified: 1_700_000_500_000 });
  const instead = client.resume(id, other);
  assert.notEqual(await instead.uploadId, id, 'another file: an upload of its own');
  const otherFile = await instead;
  await same(other, await (await fetch(client.contentUrl(otherFile.id))).arrayBuffer());

  const resumed = client.resume(id, original);
  assert.equal(await resumed.uploadId, id, 'the same file goes on with its upload');
  const done = await resumed;
  await same(original, await (await fetch(client.contentUrl(done.id))).arrayBuffer());
  assert.notEqual(done.id, otherFile.id);
});

test('client: the resume mark is a digest, gone on completion or abort, and after a day (N29)', async () => {
  // A localStorage like a browser's, for this test.
  const data = new Map<string, string>();
  const ls = { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, String(v)), removeItem: (k: string) => void data.delete(k), clear: () => data.clear() };
  (globalThis as { localStorage?: unknown }).localStorage = ls;
  try {
    const t = team();
    const { client } = await app(t.ana, { multipartThresholdBytes: 5 * 1024 * 1024 });
    const size = 11 * 1024 * 1024;
    const secretName = 'salaries-2027-confidential.xlsx';
    const file = new File([await blob(size, 4).arrayBuffer()], secretName, { type: 'application/vnd.ms-excel', lastModified: 1_700_000_000_000 });

    // A stale mark from two days ago, and an unreadable one: both go at the next upload.
    data.set('filelayer.upload.upl_old', JSON.stringify({ digest: 'ab', at: Date.now() - 48 * 3600 * 1000 }));
    data.set('filelayer.upload.upl_junk', 'not json');
    data.set('unrelated', 'kept');

    const stopped = client.upload(file, { onProgress: (sent) => { if (sent > 0) throw new Error('the page went away'); } });
    const id = await stopped.uploadId;
    await assert.rejects(stopped, /page went away/);
    assert.deepEqual([...data.keys()].sort(), [`filelayer.upload.${id}`, 'unrelated']);
    const kept = data.get(`filelayer.upload.${id}`)!;
    assert.doesNotMatch(kept, /salaries|xlsx|excel/i, 'no file name or type in clear');
    assert.match((JSON.parse(kept) as { digest: string }).digest, /^[0-9a-f]{64}$/);

    // Resumed with the same file and completed: the mark goes.
    await client.resume(id, file);
    assert.equal(data.has(`filelayer.upload.${id}`), false);

    // Aborted: the mark goes too.
    const again = client.upload(file);
    const id2 = await again.uploadId;
    assert.equal(data.has(`filelayer.upload.${id2}`), true);
    await again.abort();
    await assert.rejects(again);
    assert.equal(data.has(`filelayer.upload.${id2}`), false);
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test('client: audit.list reads the workspace\'s trail for an admin, with its filters and cursor; a member is refused', async () => {
  const t = team();
  const admin = { ...t.ana, user: `${t.ana.user}-admin`, role: 'admin' as const };
  const { client: member } = await app(t.ana);
  await member.upload(new File([await blob(10).arrayBuffer()], 'a.txt'), { access: 'workspace' });
  await member.upload(new File([await blob(10).arrayBuffer()], 'b.txt'), { access: 'workspace' });
  await assert.rejects(member.audit.list(), (e: { code?: string }) => e.code === 'forbidden');
  const { client } = await app(admin);
  const page = await client.audit.list({ action: 'upload.complete', limit: 1 });
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0]!.actor, t.ana.user);
  const next = await client.audit.list({ action: 'upload.complete', limit: 1, cursor: page.nextCursor! });
  assert.equal(next.events.length, 1);
  assert.notEqual(next.events[0]!.id, page.events[0]!.id);
});

test('the browser client waits out a 429 and still completes the upload', async () => {
  const t = team();
  const { client } = await app(t.ana);
  let injected = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    // Rate-limit the create exactly once: the client must wait Retry-After and send it again.
    if (injected === 0 && url.endsWith('/uploads') && method === 'POST') {
      injected++;
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
    }
    return real(input, init);
  }) as typeof fetch;
  try {
    const got = await client.upload(blob(10));
    assert.match(got.id, /^file_/);
    assert.equal(injected, 1, 'the 429 was injected once and the create was retried');
  } finally {
    globalThis.fetch = real;
  }
});

test('client: a 429 that never clears is retried a bounded number of times, each after its Retry-After, then thrown as rate_limited (N250)', async () => {
  // Managed answers rate_limited with Retry-After when a region cannot start a transaction in time
  // (N250 b1). The app must see what the error table promises: the waits taken, a limit on tries,
  // and at the end the code rate_limited -- not a 5xx and not a generic error.
  const sends: number[] = [];
  const server = http.createServer((_req, res) => {
    sends.push(Date.now());
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0.2' });
    res.end(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  const client = createClient({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
  await assert.rejects(client.list(), (e: unknown) => e instanceof FilelayerError && e.code === 'rate_limited' && e.status === 429 && e.retry === true);
  assert.equal(sends.length, RETRY_ATTEMPTS + 1, 'sent once and retried RETRY_ATTEMPTS times, no more');
  for (let i = 1; i < sends.length; i++) assert.ok(sends[i]! - sends[i - 1]! >= 190, `retry ${i} waited Retry-After (${sends[i]! - sends[i - 1]!} ms)`);

  // A Retry-After past the whole budget is not waited: the rate_limited comes back after one send.
  sends.length = 0;
  const far = http.createServer((_req, res) => {
    sends.push(Date.now());
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' });
    res.end(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }));
  });
  await new Promise<void>((r) => far.listen(0, '127.0.0.1', () => r()));
  servers.push(far);
  const started = Date.now();
  await assert.rejects(createClient({ baseUrl: `http://127.0.0.1:${(far.address() as { port: number }).port}` }).list(), (e: unknown) => e instanceof FilelayerError && e.code === 'rate_limited');
  assert.equal(sends.length, 1);
  assert.ok(Date.now() - started < 2000, 'not held for a wait past the budget');
});

test('fl.handlers.fetch: a body a middleware read first is said to the app with the fix, never answered as internal', async () => {
  const fl = filelayer({ database: db, storage, publicUrl: 'http://app.test', signingSecret: 'client-test-signing-secret', resolveActor: () => ({ user: 'u', workspace: `read-first-${n++}`, role: 'owner' }) });
  const at = `http://app.test${fl.options.mount}`;
  // A Hono or Next middleware that read the JSON of the upload's create before the handler.
  const create = new Request(`${at}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', size: 1, contentType: 'text/plain' }) });
  await create.json();
  await assert.rejects(fl.handlers.fetch(create), /fl\.handlers\.fetch: something read this request's body before the handler\. Mount the Filelayer route before any middleware that reads the body/);
  // A body locked by a reader that has not finished: the same.
  const locked = new Request(`${at}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  locked.body!.getReader();
  await assert.rejects(fl.handlers.fetch(locked), /read this request's body before the handler/);
  // Untouched, the same request is answered as usual, and a GET has no body to check.
  const fresh = await fl.handlers.fetch(new Request(`${at}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', size: 1, contentType: 'text/plain' }) }));
  assert.equal(fresh.status, 201, await fresh.clone().text());
  assert.equal((await fl.handlers.fetch(new Request(`${at}/files`))).status, 200);
});
