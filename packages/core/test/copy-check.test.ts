// N323 (reserved). On a store that acts on an UNSIGNED x-amz-copy-source sent with a presigned PUT
// (PickBucket), a direct upload URL from createUpload() could copy another file into the upload.
// createUpload() asks the store once per instance and refuses on one that copies. A check that gets no
// answer refuses that call and is asked again; it never counts as a pass.

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { createLocalS3 } from './local-s3.mjs';
import { createTestDb } from '../src/db.ts';
import { Filelayer, DIRECT_UPLOAD_ACKNOWLEDGEMENT } from '../src/filelayer.ts';
import { S3Storage } from '../src/storage.ts';
import { rejects } from './helpers.ts';

const AK = 'AKIAFILELAYERCOPY000', SK = 'copy-check-secret-key';

describe('the check for unsigned copy headers (N323)', () => {
  let s3: ReturnType<typeof createLocalS3>;
  before(async () => { s3 = createLocalS3({ accessKeyId: AK, secretAccessKey: SK, bucket: 'fl-copy' }); await s3.listen(); });
  after(async () => { await s3.close(); });
  const storage = () => new S3Storage({ endpoint: s3.endpoint(), bucket: 'fl-copy', region: 'auto', accessKeyId: AK, secretAccessKey: SK });
  const probeRequests = () => s3.requestLog.filter((r) => r.key.startsWith('filelayer-probe/')).length;
  const leftovers = () => [...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')).length;

  async function world() {
    const { db } = await createTestDb();
    const fl = new Filelayer(db, storage(), { baseUrl: 'http://localhost', directUpload: { acknowledgeBytesBypassApplication: DIRECT_UPLOAD_ACKNOWLEDGEMENT, maxUploadBytes: 1024 } });
    const alice = (await fl.createActor('alice')).id;
    const org = (await fl.createOrg('acme', 'Acme', { ownerActorId: alice })).id;
    const create = () => fl.createUpload({ actorId: alice }, org, { name: 'a.txt', contentType: 'text/plain', size: 5 });
    const pending = async () => Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM file WHERE state = 'pending'`)).rows[0]!.n);
    return { db, create, pending };
  }

  it('asks the store as an upload meets it, and leaves nothing', async () => {
    const s = storage();
    s3.setCopySource('ignore');
    assert.equal(await s.copiesOnUnsignedHeader(), false, 'a store that keeps the body sent does not copy');
    s3.setCopySource('copy');
    assert.equal(await s.copiesOnUnsignedHeader(), true, 'a store that acts on the header copies');
    s3.setCopySource('refuse');
    assert.equal(await s.copiesOnUnsignedHeader(), false, 'a store that refuses the header does not copy');
    s3.setCopySource('ignore');
    assert.equal(leftovers(), 0);
    assert.ok(s3.requestLog.some((r) => r.presigned && r.method === 'PUT' && r.key.startsWith('filelayer-probe/')), 'the check sends a presigned PUT, as an upload does');
  });

  it('a store that copies: createUpload refuses with storage_unsafe and reserves nothing', async () => {
    s3.setCopySource('copy');
    try {
      const w = await world();
      for (let i = 0; i < 2; i++) await rejects(w.create, 500, 'storage_unsafe');
      assert.equal(await w.pending(), 0, 'no reservation was made');
      assert.equal(leftovers(), 0);
    } finally { s3.setCopySource('ignore'); }
  });

  it('a store that does not copy: uploads go on, asked once per instance', async () => {
    s3.setCopySource('refuse');
    try {
      const w = await world();
      const before = probeRequests();
      await w.create();
      const asked = probeRequests() - before;
      assert.ok(asked > 0);
      await w.create();
      assert.equal(probeRequests() - before, asked, 'the second call does not ask again');
    } finally { s3.setCopySource('ignore'); }
  });

  it('a check that gets no answer refuses that call, and the next call asks again', async () => {
    const w = await world();
    s3.injectFault({ method: 'PUT', status: 500, code: 'InternalError' });
    await assert.rejects(w.create());
    assert.equal(await w.pending(), 0);
    s3.clearFaults();
    await w.create();
    assert.equal(await w.pending(), 1, 'asked again, and the store does not copy');
  });
});

describe('the check for unsigned copy headers: answers that say nothing (N325)', () => {
  let s3: ReturnType<typeof createLocalS3>;
  before(async () => { s3 = createLocalS3({ accessKeyId: AK, secretAccessKey: SK, bucket: 'fl-copy' }); await s3.listen(); });
  after(async () => { await s3.close(); });
  const storage = () => new S3Storage({ endpoint: s3.endpoint(), bucket: 'fl-copy', region: 'auto', accessKeyId: AK, secretAccessKey: SK });
  const leftovers = () => [...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')).length;
  async function world() {
    const { db } = await createTestDb();
    const fl = new Filelayer(db, storage(), { baseUrl: 'http://localhost', directUpload: { acknowledgeBytesBypassApplication: DIRECT_UPLOAD_ACKNOWLEDGEMENT, maxUploadBytes: 1024 } });
    const alice = (await fl.createActor('alice')).id;
    const org = (await fl.createOrg('acme', 'Acme', { ownerActorId: alice })).id;
    const create = async () => { try { await fl.createUpload({ actorId: alice }, org, { name: 'a.txt', contentType: 'text/plain', size: 5 }); return 'created'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
    return { create };
  }

  for (const fault of [{ status: 503, code: 'SlowDown' }, { status: 429, code: 'TooManyRequests' }, { status: 403, code: 'AccessDenied' }, { status: 403, code: 'Forbidden' }]) {
    it(`a store that copies, with one ${fault.status} ${fault.code} on the probe PUT, is never trusted`, async () => {
      s3.setCopySource('copy');
      s3.injectFault({ method: 'PUT', header: 'x-amz-copy-source', times: 1, ...fault });
      try {
        const w = await world();
        const answers = [await w.create(), await w.create(), await w.create()];
        assert.ok(!answers.includes('created'), JSON.stringify(answers));
        assert.equal(answers[2], 'storage_unsafe', 'once the fault has passed, the store is found to copy');
        assert.equal(leftovers(), 0);
      } finally { s3.clearFaults(); s3.setCopySource('ignore'); }
    });
  }

  it('a store that refuses the header the way R2 (403) and silo 2026-09-16 (400 AccessDenied) do is trusted', async () => {
    try {
      for (const refusal of [{ status: 400, code: 'AccessDenied' }, { status: 403, code: 'SignatureDoesNotMatch' }, { status: 403, code: 'AccessDenied' }, { status: 501, code: 'NotImplemented' }]) {
        s3.setCopySource('refuse', refusal);
        assert.equal(await (await world()).create(), 'created', JSON.stringify(refusal));
      }
      assert.equal(leftovers(), 0);
    } finally { s3.setCopySource('ignore'); }
  });

  it('a refusal with no code that means one, or bytes that are neither, is no answer: refused, and asked again', async () => {
    try {
      for (const mode of [{ copy: 'refuse' as const, refusal: { status: 403, code: 'InternalError' } }, { copy: 'mangle' as const }]) {
        s3.setCopySource(mode.copy, 'refusal' in mode ? mode.refusal : undefined);
        const w = await world();
        for (let i = 0; i < 2; i++) assert.notEqual(await w.create(), 'created', JSON.stringify(mode));
        assert.equal(await storage().copiesOnUnsignedHeader().then(() => 'answered', () => 'threw'), 'threw', JSON.stringify(mode));
      }
      assert.equal(leftovers(), 0);
    } finally { s3.setCopySource('ignore'); }
  });
});

describe('the check for unsigned copy headers: the control PUT (N325)', () => {
  let s3: ReturnType<typeof createLocalS3>;
  before(async () => { s3 = createLocalS3({ accessKeyId: AK, secretAccessKey: SK, bucket: 'fl-copy' }); await s3.listen(); });
  after(async () => { await s3.close(); });
  it('a refusal counts only if the same PUT without the header is then stored', async () => {
    const s = new S3Storage({ endpoint: s3.endpoint(), bucket: 'fl-copy', region: 'auto', accessKeyId: AK, secretAccessKey: SK });
    s3.setCopySource('refuse', { status: 403, code: 'AccessDenied' });
    s3.injectFault({ method: 'PUT', presigned: true, header: '!x-amz-copy-source', times: 1, status: 500, code: 'InternalError' });
    await assert.rejects(s.copiesOnUnsignedHeader(), /without the header/);
    assert.equal(await s.copiesOnUnsignedHeader(), false, 'asked again, and the refusal now holds');
    assert.deepEqual([...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')), []);
  });
});
