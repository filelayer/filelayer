// N323 (reserved). On a store that acts on an UNSIGNED x-amz-copy-source sent with a signed part PUT
// (PickBucket), an upload URL could copy another file into the upload: a part signed for one size, sent
// with the header and a range, holds a slice of any object the signing key can read. filelayer asks the
// store once per process, before the first signed upload, and refuses every upload on a store that copies.
// A check that gets no answer refuses that upload and is asked again; it never counts as a pass.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage } from '../src/index.ts';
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
const probeRequests = (s3: LocalS3) => s3.requestLog.filter((r) => r.key.startsWith('filelayer-probe/')).length;
const leftovers = (s3: LocalS3) => [...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')).length
  + [...s3.uploads.values()].filter((u) => (u as { key: string }).key.startsWith('filelayer-probe/')).length;

async function app(storage: S3Storage) {
  const db = new PGlite();
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'copy-check-signing-secret-000000', resolveActor: () => ({ user: 'alice', workspace: 'acme', role: 'member' }) });
  const create = async () => {
    const r = await fl.handlers.fetch(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'a.txt', size: 3, contentType: 'text/plain' }) }));
    return { status: r.status, body: (await r.json()) as { error?: { code: string; message: string } } };
  };
  return { db, create };
}

test('the store is asked as uploads meet it, and nothing it writes is left', async () => {
  const { s3, storage } = await store();
  assert.equal(await storage.copiesOnUnsignedHeader(), false, 'a store that keeps the body sent does not copy');
  s3.setCopySource('copy');
  assert.equal(await storage.copiesOnUnsignedHeader(), true, 'a store that acts on the header copies');
  s3.setCopySource('refuse');
  assert.equal(await storage.copiesOnUnsignedHeader(), false, 'a store that refuses the header does not copy');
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
  for (const refusal of [{ status: 400, code: 'AccessDenied' }, { status: 403, code: 'SignatureDoesNotMatch' }, { status: 403, code: 'AccessDenied' }, { status: 501, code: 'NotImplemented' }]) {
    const { s3, storage } = await store();
    s3.setCopySource('refuse', refusal);
    const { db, create } = await app(storage);
    assert.equal((await create()).status, 201, JSON.stringify(refusal));
    assert.equal(leftovers(s3), 0);
    await db.close();
  }
});

test('a refusal with no code that means one, or bytes that are neither, is no answer: refused, and asked again (N325)', async () => {
  for (const mode of [{ copy: 'refuse' as const, refusal: { status: 403, code: 'InternalError' } }, { copy: 'mangle' as const }]) {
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
