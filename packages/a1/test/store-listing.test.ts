// jobs.run against a store whose listing Filelayer does not control: a fixed XML answer, so the cases
// below do not depend on what the local S3 happens to generate.
//   - An open upload the listing names with another id than its create returned, as R2 does. It is
//     known by its key and left alone; matching by id would cancel a customer's upload.
//   - A store upload the listing gives no Initiated for. It must never count as old.
//   - An old store upload with no upload behind it and an id the XML escapes (&amp;). It is the one
//     orphan, and it is aborted under the id the store means, unescaped.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage } from '../src/index.ts';
import { ROUTES } from '../src/generated/api.ts';

const BUCKET = 'fixed';
const LIVE_ID = 'live&amp;1~"x"';
const LISTED_ID = 'listed-as-another-id';
const UNDATED_ID = 'undated-1';
const ORPHAN_ID = 'old&amp;2';

let createdKey = '';
let listed = 0;
let sent = 0;
const aborted: string[] = [];
const unexpected: string[] = [];

const server = http.createServer((req, res) => {
  sent += 1;
  const url = new URL(req.url ?? '/', 'http://store');
  const key = decodeURIComponent(url.pathname.slice(`/${BUCKET}/`.length));
  const xml = (status: number, body: string) => {
    res.writeHead(status, { 'content-type': 'application/xml' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?>${body}`);
  };
  req.resume();
  if (req.method === 'POST' && url.searchParams.has('uploads')) {
    createdKey = key;
    return xml(200, `<InitiateMultipartUploadResult><Bucket>${BUCKET}</Bucket><Key>${key}</Key><UploadId>${LIVE_ID}</UploadId></InitiateMultipartUploadResult>`);
  }
  if (req.method === 'GET' && (url.pathname === `/${BUCKET}` || url.pathname === `/${BUCKET}/`) && url.searchParams.has('uploads')) {
    listed += 1;
    return xml(200, `<ListMultipartUploadsResult><Bucket>${BUCKET}</Bucket><IsTruncated>false</IsTruncated>`
      + `<Upload><Key>${createdKey}</Key><UploadId>${LISTED_ID}</UploadId><Initiated>2020-01-01T00:00:00.000Z</Initiated></Upload>`
      + `<Upload><Key>w/stray</Key><UploadId>${UNDATED_ID}</UploadId></Upload>`
      + `<Upload><Key>w/gone</Key><UploadId>${ORPHAN_ID}</UploadId><Initiated>2020-01-01T00:00:00.000Z</Initiated></Upload>`
      + `</ListMultipartUploadsResult>`);
  }
  if (req.method === 'DELETE' && url.searchParams.has('uploadId')) {
    aborted.push(url.searchParams.get('uploadId')!);
    res.writeHead(204);
    return res.end();
  }
  unexpected.push(`${req.method} ${url.pathname}${url.search}`);
  res.writeHead(500);
  res.end();
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const { port } = server.address() as { port: number };
const db = new PGlite();
after(async () => {
  server.close();
  await db.close();
});

test('jobs.run aborts only the old store upload with nothing behind it, under its unescaped id', async () => {
  const storage = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: BUCKET, region: 'auto', accessKeyId: 'k', secretAccessKey: 's' });
  // This store answers only what jobs.run asks; the check for unsigned copy headers (N323) is tested in
  // copy-check.test.ts, and here it is answered as a store that does not copy.
  storage.copiesOnUnsignedHeader = async () => false;
  const fl = filelayer({
    database: db,
    storage,
    publicUrl: 'http://app.test',
    signingSecret: 'store-listing-signing-secret',
    resolveActor: () => ({ user: 'ana', workspace: 'org', role: 'member' }),
  });
  const res = await fl.handlers.fetch(new Request(`http://app.test${fl.options.mount}${ROUTES['uploads.create'].path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.pdf', size: 3, contentType: 'application/pdf' }),
  }));
  assert.equal(res.status, 201, await res.clone().text());

  const ran = await fl.jobs.run();
  assert.ok(listed >= 1, 'jobs.run read the store listing');
  assert.deepEqual(aborted, ['old&2'], 'only the orphan was aborted, under the id the store means');
  assert.equal(ran.orphans, 1);
  assert.deepEqual(unexpected, [], 'jobs.run asked the store only what this test answers');
  const stored = (await db.query<{ store_upload_id: string }>(`SELECT store_upload_id FROM filelayer.upload_session WHERE state = 'open'`)).rows;
  assert.deepEqual(stored.map((r) => r.store_upload_id), ['live&1~"x"'], 'the open upload holds the id the store means, unescaped');
});

test('s3() with missing settings constructs, and fails closed on first use: a 500, nothing signed or sent (N25)', async () => {
  const before = sent;
  const bare = new S3Storage({ endpoint: undefined as unknown as string, bucket: BUCKET, region: 'auto', accessKeyId: 'k', secretAccessKey: 's' });
  assert.throws(() => bare.signGet('k', 60, { contentType: 'text/plain', disposition: 'inline' }), /s3\(\): endpoint is required/);
  await assert.rejects(bare.head('k'), /s3\(\): endpoint is required/);
  const malformed = new S3Storage({ endpoint: 'not a url', bucket: BUCKET, region: 'auto', accessKeyId: 'k', secretAccessKey: 's' });
  assert.throws(() => malformed.signPut('k', 1, 'text/plain', 60), /not a URL/);
  const fl = filelayer({ database: db, storage: bare, publicUrl: 'http://app.test', signingSecret: 'n25-signing-secret', resolveActor: () => ({ user: 'ana', workspace: 'org-n25', role: 'member' }) });
  const res = await fl.handlers.fetch(new Request(`http://app.test${fl.options.mount}${ROUTES['uploads.create'].path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', size: 3 }) }));
  assert.equal(res.status, 500);
  assert.equal(sent, before, 'no request reached any store');
});
