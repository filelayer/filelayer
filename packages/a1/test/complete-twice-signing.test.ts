// Two completes of one upload at once, on a store that signs (S3, R2). Both can list the parts
// before either completes; the store then completes the upload for the first, and answers the
// second's CompleteMultipartUpload with 404 NoSuchUpload, as R2 did on 29 Dec 2026 for a second
// complete. That answer means the upload may already be finished, so core must check the session
// and the object, as it does when the listing finds no upload, and answer with the file. Before
// the fix the 404 was a plain error: the second caller got 500 internal instead of the idempotent
// 200 that abort-complete-race.test.ts promises with the store that does not sign.
//
// The order is made exact: each listing waits until both have listed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, S3Storage, type ActorContext } from '../src/index.ts';
import type { UploadedPart } from '../src/storage.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';

const opened: Array<LocalS3 | PGlite> = [];
after(async () => { for (const o of opened) await o.close(); });

const APP = 'http://app.test';
const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };

test('two completes at once on a store that signs: both answer 200 with the same file, and its bytes are whole', async () => {
  const s3 = createLocalS3({ accessKeyId: 'AKTWICE', secretAccessKey: 'twice-secret', bucket: 'files' });
  await s3.listen(0);
  const db = new PGlite();
  opened.push(s3, db);

  let armed = false;
  let listed = 0;
  let release!: () => void;
  const bothListed = new Promise<void>((r) => (release = r));
  const completes: string[] = [];
  class BothListFirst extends S3Storage {
    override async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
      const parts = await super.listParts(key, uploadId);
      if (!armed) return parts;
      if (++listed === 2) release();
      await bothListed;
      return parts;
    }
    override async completeMultipart(key: string, uploadId: string, parts: UploadedPart[]): Promise<void> {
      try { await super.completeMultipart(key, uploadId, parts); if (armed) completes.push('ok'); } catch (e) { if (armed) completes.push((e as Error).constructor.name); throw e; }
    }
  }
  const storage = new BothListFirst({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKTWICE', secretAccessKey: 'twice-secret' });
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'twice-signing-secret-32-characters', resolveActor: () => actor });
  await fl.ready();
  const mount = fl.options.mount;
  const body = new Uint8Array(4096).map((_, i) => (i * 31 + 7) & 0xff);

  const u = await fl.uploads.create({ actor, name: 'a.bin', size: body.length, contentType: 'application/octet-stream', access: 'workspace' }) as any;
  assert.equal((await fetch(u.put.url, { method: 'PUT', headers: u.put.headers, body })).status, 200);

  armed = true;
  const complete = async () => {
    const r = await fl.handlers.fetch(new Request(`${APP}${mount}/uploads/${u.id}/complete`, { method: 'POST' }));
    return { status: r.status, json: await r.json() as any };
  };
  const [a, b] = await Promise.all([complete(), complete()]);
  assert.equal(listed, 2, 'both completes listed the parts before either completed');
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(b.status, 200, JSON.stringify(b.json));
  assert.equal(a.json.id, b.json.id, 'both return the same file');
  assert.deepEqual(completes, ['ok', 'UploadGone'], 'the store completed it once and answered the other with no upload');

  const got = await fl.handlers.fetch(new Request(`${APP}${mount}/files/${a.json.id}/content`));
  assert.equal(got.status, 302, 'a store that signs serves the download from a signed URL');
  const bytes = await fetch(got.headers.get('location')!);
  assert.equal(bytes.status, 200);
  assert.deepEqual(new Uint8Array(await bytes.arrayBuffer()), body);
  const ready = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM filelayer.file WHERE state = 'ready'`);
  assert.equal(ready.rows[0]!.n, '1');
});
