// N323. On a store that acts on an UNSIGNED x-amz-copy-source sent with a presigned PUT
// (PickBucket), a direct upload URL from createUpload() could copy another object into the upload.
// createUpload() and completeUpload() ask the store, once per store and process, and refuse on one that
// copies. A check that gets an answer it cannot read refuses that call and is asked again; it never counts
// as a pass. Each test has a store of its own and a bucket of its own. The answer is kept per process
// by endpoint, bucket and key, and the endpoint is 127.0.0.1 on a port the system chooses, which
// can come back in a later test of this file: with one bucket for all of them, a test then got the
// answer an earlier one had left (main, 24 December 2026: case B saw 409 where it expects 500). The
// bucket is what keeps one test's answer from another's.

import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { createLocalS3 } from './local-s3.mjs';
import { createTestDb } from '../src/db.ts';
import { Filelayer, DIRECT_UPLOAD_ACKNOWLEDGEMENT } from '../src/filelayer.ts';
import { S3Storage, COPY_PROBE_PREFIX, COPY_CHECK_LIMIT_MS } from '../src/storage.ts';
import { rejects } from './helpers.ts';

const AK = 'AKIAFILELAYERCOPY000', SK = 'copy-check-secret-key';
let stores = 0;

async function withStore(fn: (s3: ReturnType<typeof createLocalS3>, storage: () => S3Storage) => Promise<void>): Promise<void> {
  const bucket = `fl-copy-${++stores}`;
  const s3 = createLocalS3({ accessKeyId: AK, secretAccessKey: SK, bucket });
  await s3.listen();
  try {
    await fn(s3, () => new S3Storage({ endpoint: s3.endpoint(), bucket, region: 'auto', accessKeyId: AK, secretAccessKey: SK }));
  } finally {
    await s3.close();
  }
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
const probeRequests = (s3: ReturnType<typeof createLocalS3>) => s3.requestLog.filter((r) => r.key.startsWith(COPY_PROBE_PREFIX)).length;
const leftovers = (s3: ReturnType<typeof createLocalS3>) => [...s3.objects.keys()].filter((k) => k.startsWith(COPY_PROBE_PREFIX));

async function world(storage: S3Storage, shared?: { db: Awaited<ReturnType<typeof createTestDb>>['db']; alice: string; org: string }) {
  const db = shared?.db ?? (await createTestDb()).db;
  const fl = new Filelayer(db, storage, { baseUrl: 'http://localhost', directUpload: { acknowledgeBytesBypassApplication: DIRECT_UPLOAD_ACKNOWLEDGEMENT, maxUploadBytes: 1024 } });
  const alice = shared?.alice ?? (await fl.createActor('alice')).id;
  const org = shared?.org ?? (await fl.createOrg('acme', 'Acme', { ownerActorId: alice })).id;
  const create = () => fl.createUpload({ actorId: alice }, org, { name: 'a.txt', contentType: 'text/plain', size: 5 });
  const attempt = async () => { try { await create(); return 'created'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const reason = async () => { try { await create(); return 'created'; } catch (e) { return String((e as { reason?: unknown }).reason ?? ''); } };
  const pending = async () => Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM file WHERE state = 'pending'`)).rows[0]!.n);
  return { db, fl, alice, org, create, attempt, reason, pending };
}

describe('the check for unsigned copy headers (N323)', () => {
  it('asks the store as an upload meets it, and leaves nothing', () => withStore(async (s3, storage) => {
    const s = storage();
    assert.equal(await s.probeCopyHeader(), false, 'a store that keeps the body sent does not copy');
    s3.setCopySource('copy');
    assert.equal(await s.probeCopyHeader(), true, 'a store that acts on the header copies');
    s3.setCopySource('refuse');
    assert.equal(await s.probeCopyHeader(), false, 'a store that refuses the header does not copy');
    assert.deepEqual(leftovers(s3), []);
    assert.ok(s3.requestLog.some((r) => r.presigned && r.method === 'PUT' && r.key.startsWith(COPY_PROBE_PREFIX)), 'the check sends a presigned PUT, as an upload does');
  }));

  it('a store that copies: createUpload refuses with storage_unsafe and reserves nothing', () => withStore(async (s3, storage) => {
    s3.setCopySource('copy');
    const w = await world(storage());
    for (let i = 0; i < 2; i++) await rejects(w.create, 500, 'storage_unsafe');
    assert.equal(await w.pending(), 0, 'no reservation was made');
    assert.deepEqual(leftovers(s3), []);
  }));

  it('a store that does not copy: uploads go on, and the store is asked once, whatever the number of instances (06, case C)', () => withStore(async (s3, storage) => {
    s3.setCopySource('refuse');
    const one = await world(storage());
    await one.create();
    const asked = probeRequests(s3);
    assert.ok(asked > 0);
    await one.create();
    for (let i = 0; i < 2; i++) await (await world(storage())).create();
    assert.equal(probeRequests(s3), asked, 'neither a second call nor other instances on the same store ask again');
  }));

  it('a check that gets no answer refuses that call, and the next call asks again', () => withStore(async (s3, storage) => {
    const w = await world(storage());
    s3.injectFault({ method: 'PUT', status: 500, code: 'InternalError' });
    await rejects(w.create, 503, 'storage_unavailable');
    assert.equal(await w.pending(), 0);
    s3.clearFaults();
    await w.create();
    assert.equal(await w.pending(), 1, 'asked again, and the store does not copy');
  }));

  it('an upload opened before the check is refused at completeUpload on a store that copies (06, case B)', () => withStore(async (s3, storage) => {
    // The version before the fix: an adapter with no check.
    const before = storage();
    (before as unknown as { copiesOnUnsignedHeader?: unknown }).copiesOnUnsignedHeader = undefined;
    const old = await world(before);
    const opened = await old.create();
    s3.setCopySource('copy');
    const now = await world(storage(), old);
    await rejects(() => now.fl.completeUpload({ actorId: old.alice }, opened.file.id), 500, 'storage_unsafe');
  }));

  it('what a probe cut short left is swept by the next one; a run in progress elsewhere is left alone (09)', () => withStore(async (s3, storage) => {
    const s = storage();
    const stale = `${COPY_PROBE_PREFIX}${Date.now() - 3_600_000}-stale/canary`, live = `${COPY_PROBE_PREFIX}${Date.now()}-live/canary`;
    for (const k of [stale, live]) await s.put(k, new Uint8Array(4), 'application/octet-stream');
    await s.probeCopyHeader();
    assert.deepEqual(leftovers(s3), [live]);
  }));

  it('a key that may not list the bucket still uploads: the sweep failing does not count (08)', () => withStore(async (s3, storage) => {
    s3.setCopySource('refuse');
    s3.injectFault({ method: 'GET', key: '', status: 403, code: 'AccessDenied' });
    const w = await world(storage());
    assert.equal(await w.attempt(), 'created');
  }));
});

describe('the check for unsigned copy headers: answers that say nothing (N325)', () => {
  for (const fault of [{ status: 503, code: 'SlowDown' }, { status: 429, code: 'TooManyRequests' }, { status: 403, code: 'AccessDenied' }, { status: 403, code: 'Forbidden' }]) {
    it(`a store that copies, with one ${fault.status} ${fault.code} on the probe PUT, is never trusted`, () => withStore(async (s3, storage) => {
      s3.setCopySource('copy');
      s3.injectFault({ method: 'PUT', header: 'x-amz-copy-source', times: 1, ...fault });
      const w = await world(storage());
      const answers = [await w.attempt(), await w.attempt(), await w.attempt()];
      assert.ok(!answers.includes('created'), JSON.stringify(answers));
      assert.equal(answers[2], 'storage_unsafe', 'once the fault has passed, the store is found to copy');
      assert.deepEqual(leftovers(s3), []);
    }));
  }

  for (const refusal of [{ status: 400, code: 'AccessDenied' }, { status: 403, code: 'SignatureDoesNotMatch' }, { status: 403, code: 'AccessDenied' }]) {
    it(`a store that refuses the header with ${refusal.status} ${refusal.code}, as silo 2026-09-16, R2 and AWS do, is trusted`, () => withStore(async (s3, storage) => {
      s3.setCopySource('refuse', refusal);
      assert.equal(await (await world(storage())).attempt(), 'created');
      assert.deepEqual(leftovers(s3), []);
    }));
  }

  for (const refusal of [{ status: 403, code: 'InternalError' }, { status: 400, code: 'InvalidRequest' }, { status: 400, code: 'InvalidArgument' }, { status: 501, code: 'NotImplemented' }]) {
    it(`${refusal.status} ${refusal.code} is no refusal it can read: refused, asked again, and the answer is in the reason (06)`, () => withStore(async (s3, storage) => {
      s3.setCopySource('refuse', refusal);
      const w = await world(storage());
      for (let i = 0; i < 2; i++) assert.equal(await w.attempt(), 'storage_unavailable');
      assert.match(await w.reason(), new RegExp(`${refusal.status} ${refusal.code}`));
      await assert.rejects(storage().probeCopyHeader());
    }));
  }

  it('a 403 with no S3 error body, as a proxy answers, is no answer, and the reason says it may be a proxy (06)', () => withStore(async (s3, storage) => {
    s3.setCopySource('refuse', { status: 403, code: null });
    const w = await world(storage());
    assert.equal(await w.attempt(), 'storage_unavailable');
    assert.match(await w.reason(), /403 with no S3 error code[\s\S]*proxy/);
  }));

  it('bytes that are neither the canary nor the ones sent are no answer', () => withStore(async (s3, storage) => {
    s3.setCopySource('mangle');
    assert.equal(await (await world(storage())).attempt(), 'storage_unavailable');
  }));

  it('a refusal counts only if the same PUT without the header is then stored', () => withStore(async (s3, storage) => {
    const s = storage();
    s3.setCopySource('refuse', { status: 403, code: 'AccessDenied' });
    s3.injectFault({ method: 'PUT', presigned: true, header: '!x-amz-copy-source', times: 1, status: 500, code: 'InternalError' });
    await assert.rejects(s.probeCopyHeader(), /without it answered 500 InternalError/);
    assert.equal(await s.probeCopyHeader(), false, 'asked again, and the refusal now holds');
    assert.deepEqual(leftovers(s3), []);
  }));
  it('a store that hangs is refused once the check passes its time limit, and the next upload asks again (06)', { timeout: COPY_CHECK_LIMIT_MS + 10_000 }, async () => {
    const store = await hangingStore();
    try {
      const mk = () => new S3Storage({ endpoint: store.endpoint, bucket: 'hang', region: 'auto', accessKeyId: 'AKHANG', secretAccessKey: 'hang-secret' });
      const started = Date.now();
      const first = mk().copiesOnUnsignedHeader();
      const later = mk().copiesOnUnsignedHeader();
      await assert.rejects(first, /did not finish the check within 15 seconds/);
      await assert.rejects(later, /did not finish the check within 15 seconds/);
      assert.ok(Date.now() - started < COPY_CHECK_LIMIT_MS + 3_000, 'refused at the limit');
      store.recover();
      const before = store.requests();
      await assert.rejects(mk().copiesOnUnsignedHeader(), /503 SlowDown/);
      assert.ok(store.requests() > before, 'the next upload asked the store again');
    } finally {
      await store.close();
    }
  });

  it('two buckets on the same server do not share an answer (06)', async () => {
    await withStore(async (s3, storage) => {
      s3.setCopySource('refuse');
      assert.equal(await storage().copiesOnUnsignedHeader(), false);
      const other = new S3Storage({ endpoint: s3.endpoint(), bucket: 'another-bucket', region: 'auto', accessKeyId: AK, secretAccessKey: SK });
      await assert.rejects(other.copiesOnUnsignedHeader(), /NoSuchBucket/);
    });
  });
});
