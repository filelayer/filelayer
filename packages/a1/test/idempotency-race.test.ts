// External review, 29 Dec 2026 (B3): three calls at once with the same Idempotency-Key got one success
// and two raw Postgres unique violations (23505). Each call looked for a prior row, found none, and
// inserted; the unique index let one through. What must hold: every call with the same key and the same
// request gets the same upload or link, and one with the same key and another request is
// idempotency_key_reused, however the calls interleave.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, type ActorContext } from '../src/index.ts';
import { FilelayerError } from '../src/errors.ts';

const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const opened: PGlite[] = [];
after(async () => { for (const o of opened) await o.close(); });

async function app() {
  const db = new PGlite();
  opened.push(db);
  const fl = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'b3-signing-secret-of-32-characters!', resolveActor: () => actor });
  await fl.ready();
  return { fl, db };
}

test('uploads.create: three at once with the same key and request are one upload, none fails', async () => {
  const { fl, db } = await app();
  const create = () => fl.uploads.create({ actor, name: 'a.txt', size: 3, contentType: 'text/plain' }, { idempotencyKey: 'same-key' } as never) as Promise<{ id: string }>;
  const got = await Promise.allSettled([create(), create(), create()]);
  const failed = got.filter((g) => g.status === 'rejected').map((g) => String((g as PromiseRejectedResult).reason?.code ?? (g as PromiseRejectedResult).reason));
  assert.deepEqual(failed, [], 'no call fails');
  const ids = new Set(got.map((g) => (g as PromiseFulfilledResult<{ id: string }>).value.id));
  assert.equal(ids.size, 1, 'one upload');
  assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.upload_session`)).rows[0]!.n, 1);
});

test('uploads.create: at once with the same key and another request, the loser is idempotency_key_reused', async () => {
  const { fl } = await app();
  const create = (name: string) => fl.uploads.create({ actor, name, size: 3, contentType: 'text/plain' }, { idempotencyKey: 'k2' } as never);
  const got = await Promise.allSettled([create('a.txt'), create('b.txt')]);
  assert.equal(got.filter((g) => g.status === 'fulfilled').length, 1);
  const lost = got.find((g) => g.status === 'rejected') as PromiseRejectedResult;
  assert.ok(lost.reason instanceof FilelayerError && lost.reason.code === 'idempotency_key_reused', String(lost.reason?.code ?? lost.reason));
});

test('shares.link: three at once with the same key and request are one link, none fails', async () => {
  const { fl, db } = await app();
  const u = await fl.uploads.create({ actor, name: 'a.txt', size: 3, contentType: 'text/plain' }) as { id: string; fileId: string; put: { url: string; headers: Record<string, string> } };
  assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: new TextEncoder().encode('abc') }))).status, 200);
  const file = await fl.uploads.complete(u.id, { actor }) as { id: string };
  const link = () => fl.shares.link(file.id, { actor, expiresIn: 3600 }, { idempotencyKey: 'link-key' } as never) as Promise<{ id: string }>;
  const got = await Promise.allSettled([link(), link(), link()]);
  const failed = got.filter((g) => g.status === 'rejected').map((g) => String((g as PromiseRejectedResult).reason?.code ?? (g as PromiseRejectedResult).reason));
  assert.deepEqual(failed, [], 'no call fails');
  assert.equal(new Set(got.map((g) => (g as PromiseFulfilledResult<{ id: string }>).value.id)).size, 1, 'one link');
  assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE subject_type = 'link'`)).rows[0]!.n, 1);
});

test('uploads.create on S3: the calls that lose the race abort the store uploads they made, so one stays open', async () => {
  const { createLocalS3 } = await import('./support/local-s3.mjs');
  const { S3Storage } = await import('../src/index.ts');
  const s3 = createLocalS3({ accessKeyId: 'AKB3', secretAccessKey: 'b3-secret', bucket: 'files' });
  await s3.listen(0);
  const db = new PGlite();
  opened.push(db);
  try {
    const storage = new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKB3', secretAccessKey: 'b3-secret' });
    const fl = filelayer({ database: db, storage, publicUrl: 'http://app.test', signingSecret: 'b3-signing-secret-of-32-characters!', resolveActor: () => actor });
    await fl.ready();
    const create = () => fl.uploads.create({ actor, name: 'a.txt', size: 3, contentType: 'text/plain' }, { idempotencyKey: 's3-key' } as never) as Promise<{ id: string }>;
    const got = await Promise.allSettled([create(), create(), create()]);
    assert.ok(got.every((g) => g.status === 'fulfilled'));
    const open = await storage.listOpenUploads('');
    assert.equal((Array.isArray(open) ? open : (open as { uploads: unknown[] }).uploads).length, 1, 'one store upload, the one the session names');
  } finally { await s3.close(); }
});

test('inside a request transaction: the call that meets the winner at the index answers as a retry, not 25P02', async () => {
  // PGlite runs one transaction at a time, so the window is made, not raced for: see the support file,
  // which a run against a real Postgres with several connections uses too.
  const { idempotencyInRequestTransaction } = await import('./support/idempotency-in-tx.ts');
  const db = new PGlite();
  opened.push(db);
  await db.exec('CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;');
  try {
    await idempotencyInRequestTransaction(db, async () => { await db.exec('SET ROLE filelayer_app'); return db; });
  } finally { await db.exec('RESET ROLE'); }
});
