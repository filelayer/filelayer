// uploads.complete with a store that signs (S3, R2), when the store answers the complete itself
// with 404: it holds no upload under that id. R2 answers so to a complete for an upload it has
// already completed (measured 29 Dec 2026). That answer can mean the upload is finished, so core
// checks the session and the object, as it does when the listing finds no upload, before it
// answers upload_lost, which tells the app to upload the file again.
//
//   - two completes at once: both list the parts before either completes (each listing waits for
//     the other); the store completes it once and answers the other 404. Both must answer 200 with
//     the same file. Before the fix the second got 500 internal.
//   - the same, and the object is not seen the first time it is looked for after that 404: the
//     call looks once more after a short wait, and both still answer 200.
//   - the store loses the upload between the listing and the complete (aborted outside
//     Filelayer), and there is no object: upload_lost, 410. Without the check it would be
//     upload_incomplete.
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
const body = new Uint8Array(4096).map((_, i) => (i * 31 + 7) & 0xff);

interface Seams {
  /** How many listings wait until that many have listed; 0, none wait. */
  listTogether?: number;
  /** Runs before the store is asked to complete. */
  beforeComplete?: (s: S3Storage, key: string, uploadId: string) => Promise<void>;
  /** How many heads, after the first complete that answered UploadGone, answer null. */
  headsMissedAfterGone?: number;
}

async function harness(seams: Seams) {
  const s3 = createLocalS3({ accessKeyId: 'AKTWICE', secretAccessKey: 'twice-secret', bucket: 'files' });
  await s3.listen(0);
  const db = new PGlite();
  opened.push(s3, db);
  const log: string[] = [];
  let armed = false;
  let listed = 0;
  let release!: () => void;
  const together = new Promise<void>((r) => (release = r));
  let missed = 0;
  let goneSeen = false;
  class Seamed extends S3Storage {
    override async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
      const parts = await super.listParts(key, uploadId);
      if (!armed || !seams.listTogether) return parts;
      if (++listed === seams.listTogether) release();
      await together;
      return parts;
    }
    override async completeMultipart(key: string, uploadId: string, parts: UploadedPart[]): Promise<void> {
      if (armed) await seams.beforeComplete?.(this, key, uploadId);
      try {
        await super.completeMultipart(key, uploadId, parts);
        if (armed) log.push('complete ok');
      } catch (e) {
        if (armed) { log.push(`complete ${(e as Error).constructor.name}`); goneSeen = true; }
        throw e;
      }
    }
    override async head(key: string) {
      if (armed && goneSeen && missed < (seams.headsMissedAfterGone ?? 0)) { missed++; log.push('head null'); return null; }
      return super.head(key);
    }
  }
  const storage = new Seamed({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKTWICE', secretAccessKey: 'twice-secret' });
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'twice-signing-secret-32-characters', resolveActor: () => actor });
  await fl.ready();
  const mount = fl.options.mount;
  const u = await fl.uploads.create({ actor, name: 'a.bin', size: body.length, contentType: 'application/octet-stream', access: 'workspace' }) as any;
  assert.equal((await fetch(u.put.url, { method: 'PUT', headers: u.put.headers, body })).status, 200);
  armed = true;
  const complete = async () => {
    const r = await fl.handlers.fetch(new Request(`${APP}${mount}/uploads/${u.id}/complete`, { method: 'POST' }));
    return { status: r.status, json: await r.json() as any };
  };
  const download = async (fileId: string) => {
    const got = await fl.handlers.fetch(new Request(`${APP}${mount}/files/${fileId}/content`));
    assert.equal(got.status, 302, 'a store that signs serves the download from a signed URL');
    const bytes = await fetch(got.headers.get('location')!);
    assert.equal(bytes.status, 200);
    return new Uint8Array(await bytes.arrayBuffer());
  };
  const ready = async () => (await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM filelayer.file WHERE state = 'ready'`)).rows[0]!.n;
  return { complete, download, ready, log, listed: () => listed, missed: () => missed };
}

test('two completes at once on a store that signs: both answer 200 with the same file, and its bytes are whole', async () => {
  const h = await harness({ listTogether: 2 });
  const [a, b] = await Promise.all([h.complete(), h.complete()]);
  assert.equal(h.listed(), 2, 'both completes listed the parts before either completed');
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(b.status, 200, JSON.stringify(b.json));
  assert.equal(a.json.id, b.json.id, 'both return the same file');
  assert.deepEqual(h.log, ['complete ok', 'complete UploadGone'], 'the store completed it once and answered the other with no upload');
  assert.deepEqual(await h.download(a.json.id), body);
  assert.equal(await h.ready(), '1');
});

test('two completes at once, and the object is not seen once after the 404: the call looks again after a wait, and both answer 200', async () => {
  const h = await harness({ listTogether: 2, headsMissedAfterGone: 1 });
  const [a, b] = await Promise.all([h.complete(), h.complete()]);
  assert.equal(h.missed(), 1, 'one head after the 404 answered null');
  assert.equal(a.status, 200, JSON.stringify(a.json));
  assert.equal(b.status, 200, JSON.stringify(b.json));
  assert.equal(a.json.id, b.json.id, 'both return the same file');
  assert.deepEqual(await h.download(a.json.id), body);
  assert.equal(await h.ready(), '1');
});

test('the store loses the upload between the listing and the complete, and there is no object: upload_lost (410)', async () => {
  const h = await harness({ beforeComplete: (s, key, uploadId) => s.abortMultipart(key, uploadId) });
  const r = await h.complete();
  assert.deepEqual(h.log, ['complete UploadGone'], 'the store answered the complete with no upload');
  assert.equal(r.status, 410, JSON.stringify(r.json));
  assert.equal(r.json.error.code, 'upload_lost');
  assert.equal(await h.ready(), '0');
});
