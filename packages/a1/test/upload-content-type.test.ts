// The stored type of an upload is the declared one, whatever content-type the browser sends with its
// PUT. With a store that signs (S3, R2), every upload is a multipart upload of the store's, created by
// the server with the declared type (CreateMultipartUpload), and the browser's PUT is an UploadPart:
// a part has no type of its own, so the store accepts the part whatever its content-type header says
// and keeps the type the server gave. On 28 Dec 2026 staging's R2 answered 200 to the upload PUT sent
// with text/html for a text/plain upload, and that was read as R2 not checking a signed type; the URL
// signs content-length and host only, and the 200 is this. What must hold is what this file proves:
// the object completes with the declared type. If uploads ever become a plain PutObject, the type
// would be the browser's, and this test fails.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage, type ActorContext } from '../src/index.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';

const opened: Array<LocalS3 | PGlite> = [];
after(async () => { for (const o of opened) await o.close(); });

const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const body = new TextEncoder().encode('<script>1</script>');

test('an upload PUT sent with another content-type: the part is taken, and the object completes with the declared type', async () => {
  const s3 = createLocalS3({ accessKeyId: 'AKTYPE', secretAccessKey: 'type-secret', bucket: 'files' });
  await s3.listen(0);
  const db = new PGlite();
  opened.push(s3, db);
  const storage = new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKTYPE', secretAccessKey: 'type-secret' });
  const fl = filelayer({ database: db, storage, publicUrl: 'http://app.test', signingSecret: 'type-signing-secret-32-characters!', resolveActor: () => actor });
  await fl.ready();
  const u = await fl.uploads.create({ actor, name: 'note.txt', size: body.length, contentType: 'text/plain', access: 'workspace' }) as any;
  const url = new URL(u.put.url);
  assert.ok(url.searchParams.has('partNumber') && url.searchParams.has('uploadId'), 'the upload PUT is a part of a multipart upload the server created');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;host');
  const sent = await fetch(u.put.url, { method: 'PUT', headers: { ...u.put.headers, 'content-type': 'text/html' }, body });
  assert.equal(sent.status, 200);
  const file = await fl.uploads.complete(u.id, { actor }) as any;
  assert.equal(file.contentType, 'text/plain');
  const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'));
  assert.deepEqual(await storage.head(key), { size: body.length, contentType: 'text/plain' }, 'the store keeps the type the server declared, not the one the PUT carried');
});
