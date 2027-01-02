// An S3 endpoint with a path: a store served under one, as Supabase Storage is under /storage/v1/s3
// (tried against `supabase start` on 24 December 2026, the conformance battery 67/67). The path goes in
// front of every object's path and is signed with it; the copy check names /bucket/key, never the base,
// so a store that copies on an unsigned header is still caught behind one. Virtual-hosted with a path
// is refused, as no store serves it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { S3Storage } from '../src/index.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';

const BASE = '/storage/v1/s3';
const opened: LocalS3[] = [];
after(async () => { for (const s of opened) await s.close(); });

async function store(basePath = BASE) {
  const s3 = createLocalS3({ accessKeyId: 'AKBASE', secretAccessKey: 'base-path-secret', bucket: 'files', basePath });
  await s3.listen(0);
  opened.push(s3);
  return { s3, storage: new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKBASE', secretAccessKey: 'base-path-secret' }) };
}

test('an endpoint with a path: signed URLs and every control call carry it, and the signatures hold', async () => {
  const { s3, storage } = await store();
  const put = storage.signPut('a/b c.txt', 5, 'text/plain', 60);
  assert.ok(new URL(put.url).pathname.startsWith(`${BASE}/files/a/b%20c.txt`), put.url);
  const sent = await fetch(put.url, { method: 'PUT', headers: put.headers as Record<string, string>, body: 'hello' });
  assert.equal(sent.status, 200, await sent.text());
  const got = await fetch(storage.signGet('a/b c.txt', 60, { contentType: 'text/plain', disposition: 'attachment' }));
  assert.equal(await got.text(), 'hello');
  assert.equal((await storage.head('a/b c.txt'))?.size, 5);
  const id = await storage.createMultipart('m/one', 'text/plain');
  const part = storage.signPart('m/one', id, 1, 3, 60);
  assert.equal((await fetch(part.url, { method: 'PUT', body: 'abc' })).status, 200);
  const parts = await storage.listParts('m/one', id);
  await storage.completeMultipart('m/one', id, parts);
  assert.deepEqual((await storage.listKeys('')).sort(), ['a/b c.txt', 'm/one']);
  assert.ok(s3.requestLog.length > 0 && s3.requestLog.every((r) => r.key !== undefined));
});

test('the copy check names /bucket/key behind a base path, so a store that copies is still caught', async () => {
  const { s3, storage } = await store();
  assert.equal(await storage.probeCopyHeader(), false, 'a store that keeps the body sent does not copy');
  s3.setCopySource('copy');
  assert.equal(await storage.probeCopyHeader(), true, 'a store that acts on the header copies, behind a base path too');
  s3.setCopySource('refuse');
  assert.equal(await storage.probeCopyHeader(), false);
});

test("N365: the bucket's own URL as the endpoint is refused, saying where the bucket goes", () => {
  const at = (endpoint: string, bucket = 'files') => new S3Storage({ endpoint, bucket, region: 'auto', accessKeyId: 'a', secretAccessKey: 's' });
  for (const endpoint of ['https://acct.r2.cloudflarestorage.com/files', 'https://acct.r2.cloudflarestorage.com/files/', 'https://minio.example/files']) {
    assert.throws(() => at(endpoint).signPut('k', 1, 'text/plain', 60), /looks like the bucket\. Put the bucket name in bucket/, endpoint);
  }
  // R2 and AWS serve no base path, whatever its last segment.
  assert.throws(() => at('https://acct.r2.cloudflarestorage.com/other').signPut('k', 1, 'text/plain', 60), /looks like the bucket/);
  assert.throws(() => at('https://s3.eu-central-1.amazonaws.com/other').signPut('k', 1, 'text/plain', 60), /looks like the bucket/);
  assert.doesNotThrow(() => at('https://acct.r2.cloudflarestorage.com').signPut('k', 1, 'text/plain', 60));
  assert.doesNotThrow(() => at('https://project.supabase.co/storage/v1/s3').signPut('k', 1, 'text/plain', 60));
});

test('a path with virtual-hosted style is refused, and so are a query or a fragment', () => {
  const at = (endpoint: string, pathStyle = true) => new S3Storage({ endpoint, bucket: 'b', region: 'r', accessKeyId: 'a', secretAccessKey: 's', pathStyle });
  assert.throws(() => at('https://x.example/storage/v1/s3', false).signPut('k', 1, 'text/plain', 60), /needs pathStyle: true/);
  assert.throws(() => at('https://x.example/?a=1').signPut('k', 1, 'text/plain', 60), /query or a fragment/);
  assert.doesNotThrow(() => at('https://x.example/storage/v1/s3/').signPut('k', 1, 'text/plain', 60), 'a trailing slash is the same path');
  assert.ok(at('https://x.example/storage/v1/s3/').signPut('k', 1, 'text/plain', 60).url.includes('/storage/v1/s3/b/k?'));
});
