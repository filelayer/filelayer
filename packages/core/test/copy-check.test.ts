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
