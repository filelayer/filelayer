// N323 (reserved). On a store that acts on an UNSIGNED x-amz-copy-source sent with a signed part PUT
// (PickBucket), an upload URL could copy another file into the upload: a part signed for one size, sent
// with the header and a range, holds a slice of any object the signing key can read. filelayer asks the
// store once per process, before the first signed upload, and refuses every upload on a store that copies.
// A check that gets no answer refuses that upload and is asked again; it never counts as a pass.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage } from '../src/index.ts';
import { COPY_CHECK_LIMIT_MS } from '../src/storage-s3.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';

const APP = 'https://app.example';
const json = { 'content-type': 'application/json' };
const opened: LocalS3[] = [];
after(async () => { for (const s of opened) await s.close(); });

async function store(): Promise<{ s3: LocalS3; storage: S3Storage }> {
  const s3 = createLocalS3({ accessKeyId: 'AKCOPY', secretAccessKey: 'copy-check-secret', bucket: 'files' });
  await s3.listen(0);
  opened.push(s3);
  return { s3, storage: new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKCOPY', secretAccessKey: 'copy-check-secret' }) };
}
// 06: a store that hangs must not hold every later upload of the process on one pending answer.
async function hangingStore(): Promise<{ endpoint: string; requests: () => number; recover: () => void; close: () => Promise<void> }> {
  let n = 0, hung = true;
  const held: import('node:http').ServerResponse[] = [];
  const srv = http.createServer((q, r) => {
    n++; q.resume();
    if (hung) { held.push(r); return; }
    r.writeHead(503, { 'content-type': 'application/xml' }); r.end('<Error><Code>SlowDown</Code></Error>');
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const { port } = srv.address() as import('node:net').AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`, requests: () => n, recover: () => { hung = false; },
    close: () => { for (const r of held) r.destroy(); srv.closeAllConnections(); return new Promise<void>((ok) => srv.close(() => ok())); },
  };
}
const probeRequests = (s3: LocalS3) => s3.requestLog.filter((r) => r.key.startsWith('filelayer-probe/')).length;
const leftovers = (s3: LocalS3) => [...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')).length
  + [...s3.uploads.values()].filter((u) => (u as { key: string }).key.startsWith('filelayer-probe/')).length;

async function app(storage: S3Storage, shared?: PGlite) {
  const db = shared ?? new PGlite();
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'copy-check-signing-secret-000000', resolveActor: () => ({ user: 'alice', workspace: 'acme', role: 'member' }) });
  const create = async () => {
    const r = await fl.handlers.fetch(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'a.txt', size: 3, contentType: 'text/plain' }) }));
    return { status: r.status, body: (await r.json()) as { error?: { code: string; message: string } } };
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fl.handlers.fetch(new Request(`${APP}/api/filelayer${path}`, { method, headers: json, body: body === undefined ? null : JSON.stringify(body) }));
    return { status: r.status, body: (await r.json()) as { id?: string; error?: { code: string; message: string } } };
  };
  return { db, create, call };
}

test('the store is asked as uploads meet it, and nothing it writes is left', async () => {
  const { s3, storage } = await store();
  assert.equal(await storage.probeCopyHeader(), false, 'a store that keeps the body sent does not copy');
  s3.setCopySource('copy');
  assert.equal(await storage.probeCopyHeader(), true, 'a store that acts on the header copies');
  s3.setCopySource('refuse');
  assert.equal(await storage.probeCopyHeader(), false, 'a store that refuses the header does not copy');
  assert.equal(leftovers(s3), 0);
  assert.ok(s3.requestLog.some((r) => r.presigned && r.method === 'PUT' && 'uploadId' in r.query), 'the check sends a signed part PUT, as an upload does');
});

test('a store that copies: every upload is refused with storage_unsafe, and no URL is handed out', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('copy');
  const { db, create } = await app(storage);
  for (let i = 0; i < 2; i++) {
    const r = await create();
    assert.equal(r.status, 500, JSON.stringify(r.body));
    assert.equal(r.body.error?.code, 'storage_unsafe');
    assert.doesNotMatch(r.body.error!.message, /retry|again/i, 'it does not tell the caller to retry');
  }
  assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM filelayer.upload_session')).rows[0]!.n, 0, 'no upload was opened');
  assert.equal(leftovers(s3), 0);
  await db.close();
});

test('a store that does not copy: uploads go on, and it is asked once per process', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('refuse');
  const { db, create } = await app(storage);
  assert.equal((await create()).status, 201);
  const asked = probeRequests(s3);
  assert.ok(asked > 0);
  assert.equal((await create()).status, 201);
  assert.equal(probeRequests(s3), asked, 'the second upload does not ask again');
  await db.close();
});

test('a check that gets no answer refuses that upload, and the next upload asks again', async () => {
  const { s3, storage } = await store();
  const { db, create } = await app(storage);
  s3.injectFault({ method: 'PUT', status: 500, code: 'InternalError' });
  const first = await create();
  assert.equal(first.status, 503, JSON.stringify(first.body));
  assert.equal(first.body.error?.code, 'storage_unavailable');
  s3.clearFaults();
  assert.equal((await create()).status, 201, 'asked again, and the store does not copy');
  s3.setCopySource('copy');
  assert.equal((await create()).status, 201, 'the answer is kept for the process once there is one');
  await db.close();
});

// N325. A passing error on the probe PUT itself (the one carrying the header) says nothing about the header.
// It used to count as "does not copy", kept for the process, so a store that copies was trusted.
for (const fault of [{ status: 503, code: 'SlowDown' }, { status: 429, code: 'TooManyRequests' }, { status: 403, code: 'AccessDenied' }, { status: 403, code: 'Forbidden' }]) {
  test(`a store that copies, with one ${fault.status} ${fault.code} on the probe PUT, is never trusted (N325)`, async () => {
    const { s3, storage } = await store();
    s3.setCopySource('copy');
    s3.injectFault({ method: 'PUT', header: 'x-amz-copy-source', times: 1, ...fault });
    const { db, create } = await app(storage);
    const answers = [await create(), await create(), await create()];
    assert.ok(answers.every((r) => r.status !== 201), JSON.stringify(answers.map((r) => [r.status, r.body.error?.code])));
    assert.equal(answers[2]!.body.error?.code, 'storage_unsafe', 'once the fault has passed, the store is found to copy');
    assert.equal(leftovers(s3), 0);
    await db.close();
  });
}

test('a store that refuses the header the way R2 (403) and silo 2026-09-16 (400 AccessDenied) do is trusted (N325)', async () => {
  for (const refusal of [{ status: 400, code: 'AccessDenied' }, { status: 403, code: 'SignatureDoesNotMatch' }, { status: 403, code: 'AccessDenied' }]) {
    const { s3, storage } = await store();
    s3.setCopySource('refuse', refusal);
    const { db, create } = await app(storage);
    assert.equal((await create()).status, 201, JSON.stringify(refusal));
    assert.equal(leftovers(s3), 0);
    await db.close();
  }
});

test('a refusal with no code that means one, or bytes that are neither, is no answer: refused, and asked again (N325)', async () => {
  for (const mode of [{ copy: 'refuse' as const, refusal: { status: 403, code: 'InternalError' } }, { copy: 'refuse' as const, refusal: { status: 400, code: 'InvalidRequest' } },
    { copy: 'refuse' as const, refusal: { status: 400, code: 'InvalidArgument' } }, { copy: 'refuse' as const, refusal: { status: 501, code: 'NotImplemented' } }, { copy: 'mangle' as const }]) {
    const { s3, storage } = await store();
    s3.setCopySource(mode.copy, 'refusal' in mode ? mode.refusal : undefined);
    const { db, create } = await app(storage);
    for (let i = 0; i < 2; i++) {
      const r = await create();
      assert.equal(r.status, 503, JSON.stringify([mode, r.body]));
      assert.equal(r.body.error?.code, 'storage_unavailable');
    }
    assert.equal(leftovers(s3), 0);
    await db.close();
  }
});

test('a refusal counts only if the same part without the header is then stored (N325)', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('refuse', { status: 403, code: 'AccessDenied' });
  s3.injectFault({ method: 'PUT', presigned: true, header: '!x-amz-copy-source', times: 1, status: 500, code: 'InternalError' });
  const { db, create } = await app(storage);
  const first = await create();
  assert.equal(first.status, 503, JSON.stringify(first.body));
  assert.equal((await create()).status, 201, 'asked again, and the refusal now holds');
  assert.equal(leftovers(s3), 0);
  await db.close();
});

test('the store\'s answer is in the message when it is no answer, so a user can tell us (06)', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('refuse', { status: 400, code: 'InvalidRequest' });
  const { db, create } = await app(storage);
  const r = await create();
  assert.equal(r.status, 503);
  assert.match(r.body.error!.message, /400 InvalidRequest/);
  await db.close();
});

test('the answer is kept per store, not per instance: three instances on one store ask it once (06, case C)', async () => {
  const { s3 } = await store();
  s3.setCopySource('refuse');
  const fresh = () => new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKCOPY', secretAccessKey: 'copy-check-secret' });
  const one = await app(fresh());
  assert.equal((await one.create()).status, 201);
  const asked = probeRequests(s3);
  for (let i = 0; i < 2; i++) { const other = await app(fresh()); assert.equal((await other.create()).status, 201); await other.db.close(); }
  assert.equal(probeRequests(s3), asked, 'the other instances did not ask again');
  await one.db.close();
});

test('an upload opened before the check is refused when its parts are signed or it is completed (06, case B)', async () => {
  const { s3 } = await store();
  const fresh = () => new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKCOPY', secretAccessKey: 'copy-check-secret' });
  // The version before the fix: no check at all.
  const before = fresh();
  (before as unknown as { copiesOnUnsignedHeader?: unknown }).copiesOnUnsignedHeader = undefined;
  const old = await app(before);
  const opened = await old.create();
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const id = (opened.body as { id: string }).id;
  // After updating, on a store that copies.
  s3.setCopySource('copy');
  const now = await app(fresh(), old.db);
  const parts = await now.call('POST', `/uploads/${id}/parts`, { partNumbers: [1] });
  assert.equal(parts.status, 500, JSON.stringify(parts.body));
  assert.equal(parts.body.error?.code, 'storage_unsafe');
  const done = await now.call('POST', `/uploads/${id}/complete`, {});
  assert.equal(done.status, 500, JSON.stringify(done.body));
  assert.equal(done.body.error?.code, 'storage_unsafe');
  await old.db.close();
});

test('what a probe cut short left is swept by the next one; a run in progress elsewhere is left alone (09)', async () => {
  const { s3, storage } = await store();
  const { COPY_PROBE_PREFIX } = await import('../src/index.ts');
  const stale = `${COPY_PROBE_PREFIX}${Date.now() - 3_600_000}-stale`, live = `${COPY_PROBE_PREFIX}${Date.now()}-live`;
  for (const k of [`${stale}/canary`, `${live}/canary`]) await storage.write(k, new Blob([new Uint8Array(4)]).stream(), 'application/octet-stream', 4);
  await storage.createMultipart(`${stale}/upload`, 'application/octet-stream');
  await storage.probeCopyHeader();
  const keys = [...s3.objects.keys()].filter((k) => k.startsWith(COPY_PROBE_PREFIX));
  assert.deepEqual(keys, [`${live}/canary`], 'the stale run is gone, the live one stays');
  assert.equal([...s3.uploads.values()].filter((u) => (u as { key: string }).key.startsWith(COPY_PROBE_PREFIX)).length, 0, 'the stale upload was aborted');
});

test('a 403 with no S3 error body, as a proxy answers, is no answer, and the message says it may be a proxy (06)', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('refuse', { status: 403, code: null });
  const { db, create } = await app(storage);
  const r = await create();
  assert.equal(r.status, 503, JSON.stringify(r.body));
  assert.match(r.body.error!.message, /403 with no S3 error code[\s\S]*proxy/);
  await db.close();
});

test('a key that may not list the bucket still uploads: the sweep failing does not count (08)', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('refuse');
  s3.injectFault({ method: 'GET', key: '', status: 403, code: 'AccessDenied' });
  const { db, create } = await app(storage);
  assert.equal((await create()).status, 201);
  await db.close();
});

test('a store that hangs is refused once the check passes its time limit, and the next upload asks again (06)', { timeout: COPY_CHECK_LIMIT_MS + 10_000 }, async () => {
  const store = await hangingStore();
  try {
    const mk = () => new S3Storage({ endpoint: store.endpoint, bucket: 'hang', region: 'auto', accessKeyId: 'AKHANG', secretAccessKey: 'hang-secret' });
    const started = Date.now();
    const { db, create } = await app(mk());
    const first = create();
    const later = (await app(mk())).create();
    for (const r of [await first, await later]) {
      assert.equal(r.status, 503, JSON.stringify(r.body));
      assert.match(r.body.error!.message, /did not finish the check within 15 seconds/);
    }
    assert.ok(Date.now() - started < COPY_CHECK_LIMIT_MS + 3_000, 'refused at the limit');
    store.recover();
    const before = store.requests();
    assert.equal((await create()).status, 503);
    assert.ok(store.requests() > before, 'the next upload asked the store again');
    await db.close();
  } finally {
    await store.close();
  }
});

test('two buckets on the same server do not share an answer (06)', async () => {
  const { s3, storage } = await store();
  s3.setCopySource('refuse');
  assert.equal(await storage.copiesOnUnsignedHeader(), false);
  const other = new S3Storage({ endpoint: s3.endpoint(), bucket: 'another-bucket', region: 'auto', accessKeyId: 'AKCOPY', secretAccessKey: 'copy-check-secret' });
  await assert.rejects(other.copiesOnUnsignedHeader(), /NoSuchBucket/);
});
