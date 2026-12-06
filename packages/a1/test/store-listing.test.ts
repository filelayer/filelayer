// jobs.run against a store whose listing Filelayer does not control: a fixed XML answer, so the two
// cases below do not depend on what the local S3 happens to generate. Both are uploads jobs.run must
// leave alone, and both would otherwise end with a customer's upload cancelled:
//   - an upload id with characters the XML escapes (&amp;), which an open upload holds;
//   - a store upload the listing gives no Initiated for, which must never count as old.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage } from '../src/index.ts';
import { ROUTES } from '../src/generated/api.ts';

const BUCKET = 'fixed';
const LIVE_ID = 'live&amp;1~"x"';
const UNDATED_ID = 'undated-1';

let createdKey = '';
let listed = 0;
const aborted: string[] = [];
const unexpected: string[] = [];

const server = http.createServer((req, res) => {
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
      + `<Upload><Key>${createdKey}</Key><UploadId>${LIVE_ID}</UploadId><Initiated>2020-01-01T00:00:00.000Z</Initiated></Upload>`
      + `<Upload><Key>w/stray</Key><UploadId>${UNDATED_ID}</UploadId></Upload>`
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

test('jobs.run leaves alone an open upload whose id the store escapes, and a store upload with no start time', async () => {
  const storage = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: BUCKET, region: 'auto', accessKeyId: 'k', secretAccessKey: 's' });
  const fl = filelayer({
    database: db,
    storage,
    publicUrl: 'http://app.test',
    signingSecret: 'store-listing',
    resolveActor: () => ({ user: 'ana', workspace: 'org', role: 'member' }),
  });
  const res = await fl.handlers.fetch(new Request(`http://app.test${fl.options.mount}${ROUTES['uploads.create'].path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.pdf', size: 3, contentType: 'application/pdf' }),
  }));
  assert.equal(res.status, 201, await res.clone().text());

  const ran = await fl.jobs.run();
  assert.ok(listed >= 1, 'jobs.run read the store listing');
  assert.deepEqual(aborted, [], 'no store upload was aborted');
  assert.equal(ran.orphans, 0);
  assert.deepEqual(unexpected, [], 'jobs.run asked the store only what this test answers');
  const stored = (await db.query<{ store_upload_id: string }>(`SELECT store_upload_id FROM filelayer.upload_session WHERE state = 'open'`)).rows;
  assert.deepEqual(stored.map((r) => r.store_upload_id), ['live&1~"x"'], 'the open upload holds the id the store means, unescaped');
});
