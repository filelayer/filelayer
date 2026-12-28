// delivery: "proxy" with a store that signs. The setting was in the spec, the reference and
// LIMITATIONS, and nothing read it: with S3 or R2 every download redirected to a signed URL whatever
// the app declared, so the advice in LIMITATIONS ("use delivery: proxy" for nosniff) did nothing,
// and a revoked link's last signed URL kept working for downloadUrlLifetime. With proxy the handler
// streams the bytes itself, so every request is checked: a revoked link, a trashed file and a file
// made private stop on the very next request, a Range included.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage, type ActorContext, type Settings } from '../src/index.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';

const APP = 'http://app.test';
const opened: Array<LocalS3 | PGlite> = [];
after(async () => { for (const o of opened) await o.close(); });

const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };

async function setup(settings: Settings) {
  const s3 = createLocalS3({ accessKeyId: 'AKPROXY', secretAccessKey: 'proxy-secret', bucket: 'files' });
  await s3.listen(0);
  const db = new PGlite();
  opened.push(s3, db);
  const storage = new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKPROXY', secretAccessKey: 'proxy-secret' });
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'proxy-signing-secret-32-characters', resolveActor: () => actor, settings });
  await fl.ready();
  const body = new TextEncoder().encode('hello, proxy');
  const u = await fl.uploads.create({ actor, name: 'a.txt', size: body.length, contentType: 'text/plain' }) as any;
  const sent = await fetch(u.put.url, { method: 'PUT', headers: u.put.headers, body });
  assert.equal(sent.status, 200, await sent.text());
  const file = await fl.uploads.complete(u.id, { actor }) as any;
  const get = (url: string, headers: Record<string, string> = {}) => fl.handlers.fetch(new Request(url, { headers }));
  return { s3, fl, file, get };
}

test('redirect, the default with a store that signs: a link answers 302 to a signed URL', async () => {
  const { fl, file, get } = await setup({});
  const link = await fl.shares.link(file.id, { actor }) as any;
  const r = await get(link.url);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location')!, /X-Amz-Signature=/);
});

test('proxy: a link streams the bytes, with nosniff and Range, and a revoke stops the very next request', async () => {
  const { s3, fl, file, get } = await setup({ delivery: 'proxy' });
  const link = await fl.shares.link(file.id, { actor }) as any;
  const r = await get(link.url);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('location'), null);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await r.text(), 'hello, proxy');
  const part = await get(link.url, { range: 'bytes=0-4' });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), 'hello');
  await fl.shares.revoke(link.id, { actor });
  const before = s3.requestLog.length;
  const after = await get(link.url, { range: 'bytes=7-11' });
  assert.equal(after.status, 404);
  assert.equal(s3.requestLog.length, before, 'a revoked link never reaches the store');
});

test('proxy: files.content streams, and files.downloadUrl is a handler URL, not the store\'s', async () => {
  const { s3, fl, file, get } = await setup({ delivery: 'proxy' });
  const c = await get(`${APP}${fl.options.mount}/files/${file.id}/content`);
  assert.equal(c.status, 200);
  assert.equal(await c.text(), 'hello, proxy');
  const d = await fl.files.downloadUrl(file.id, { actor });
  assert.ok(d.url.startsWith(`${APP}${fl.options.mount}/`), d.url);
  assert.ok(!d.url.startsWith(s3.endpoint()), d.url);
  const got = await get(d.url);
  assert.equal(got.status, 200);
  assert.equal(await got.text(), 'hello, proxy');
});
