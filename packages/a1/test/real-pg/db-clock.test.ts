// Expiries on the database's clock (b2, alpha.7), on a real PostgreSQL: its clock is its own, so this
// process's clock can be moved by days without moving it. (PGlite cannot test this: it runs in this
// process and its now() follows Date.now.) A trashed file's purgeAfter, a link's expiry and an upload's
// expiry were set from this server's clock and, for links listed and uploads, compared with it, while
// the purge job, the trash listing, files.restore and links.resolve compare them with the database's
// now(). A server two days behind the database made links that were already expired. They are now
// now() + a length passed as a parameter, and compared in SQL. Each test runs whole on the moved clock,
// as a server whose clock is off would: signed URLs and content tokens stay on the process clock on
// purpose, since the server that signs one is the server that checks it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filelayer, MemoryStorage, type ActorContext } from '../../src/index.ts';
import { freshDatabase, pool, urlFor, asDatabase } from './support.ts';

const DAY = 86_400_000;
const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };

/** Runs fn with this process's clock moved by ms; the database's clock does not move. */
async function withClock<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => real() + ms;
  try { return await fn(); } finally { Date.now = real; }
}

async function withInstance(label: string, fn: (fl: ReturnType<typeof filelayer>, admin: import('pg').Pool) => Promise<void>, extra: Record<string, unknown> = {}) {
  await freshDatabase(label, async ({ name, admin }) => {
    const db = pool(urlFor(name), 4);
    try {
      const fl = filelayer({ database: asDatabase(db), storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'db-clock-signing-secret-32-chars!', settings: { trashRetention: '1d', ...extra }, resolveActor: () => ana });
      await fl.ready();
      await fn(fl, admin);
    } finally { await db.end(); }
  });
}

async function stored(fl: ReturnType<typeof filelayer>) {
  const body = new TextEncoder().encode('hello');
  const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' }) as any;
  assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
  return await fl.uploads.complete(u.id, { actor: ana }) as any;
}

for (const shift of [2 * DAY, -2 * DAY]) {
  const label = `this server ${shift > 0 ? 'two days ahead of' : 'two days behind'} the database`;

  test(`db clock, ${label}: purgeAfter and the purge job are the retention after the delete`, async () => {
    await withClock(shift, () => withInstance('clockdel', async (fl, admin) => {
      const f = await stored(fl);
      await fl.files.delete(f.id, { actor: ana });
      const row = (await admin.query<{ secs: number; job_secs: number; skew: boolean }>(
        `SELECT extract(epoch FROM purge_after - trashed_at)::float8 AS secs,
                extract(epoch FROM (SELECT run_after FROM filelayer.job WHERE kind = 'purge_file') - trashed_at)::float8 AS job_secs,
                abs(extract(epoch FROM trashed_at - now())) < 60 AS skew
           FROM filelayer.file`)).rows[0]!;
      assert.equal(row.skew, true, 'trashed_at is the database clock (sanity)');
      assert.equal(row.secs, 86_400, 'purge_after - trashed_at');
      assert.equal(row.job_secs, 86_400, 'the purge job runs at purgeAfter');
    }));
  });

  test(`db clock, ${label}: a link lives its lifetime, opens, and lists as active`, async () => {
    await withClock(shift, () => withInstance('clocklink', async (fl, admin) => {
      const f = await stored(fl);
      const link = await fl.shares.link(f.id, { actor: ana, expiresIn: '1d' }) as any;
      const secs = (await admin.query<{ secs: number }>(`SELECT extract(epoch FROM expires_at - created_at)::float8 AS secs FROM filelayer."grant" WHERE subject_type = 'link'`)).rows[0]!.secs;
      assert.equal(secs, 86_400, 'expires_at - created_at');
      const opened = await fl.handlers.fetch(new Request(link.url));
      assert.ok(opened.status === 200 || opened.status === 302, `the link opens (${opened.status})`);
      await opened.body?.cancel();
      const listed = await fl.shares.list(f.id, { actor: ana }) as any;
      assert.equal(listed.shares[0].active, true, 'active by the database clock');
    }));
  });

  test(`db clock, ${label}: an upload lives its hour from creation, is open, and completes`, async () => {
    await withClock(shift, () => withInstance('clockup', async (fl, admin) => {
      const body = new TextEncoder().encode('hello');
      const u = await fl.uploads.create({ actor: ana, name: 'up.txt', size: body.length, contentType: 'text/plain' }) as any;
      const secs = (await admin.query<{ secs: number }>(`SELECT extract(epoch FROM expires_at - created_at)::float8 AS secs FROM filelayer.upload_session`)).rows[0]!.secs;
      assert.equal(secs, 3_600, 'a single upload lives an hour, by the database clock');
      assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
      const seen = await fl.uploads.get(u.id, { actor: ana }) as any;
      assert.equal(seen.state, 'open', 'still open');
      const done = await fl.uploads.complete(u.id, { actor: ana }) as any;
      assert.equal(done.state, 'ready');
    }));
  });

  test(`db clock, ${label}: a retention hold that has ended by the database clock lets the delete through`, async () => {
    await withClock(shift, () => withInstance('clockheldend', async (fl, admin) => {
      const f = await stored(fl);
      await admin.query(`UPDATE filelayer.file SET retain_until = now() - interval '1 second'`);
      await fl.files.delete(f.id, { actor: ana });
      assert.equal((await admin.query<{ state: string }>(`SELECT state FROM filelayer.file`)).rows[0]!.state, 'trashed');
    }));
  });

  test(`db clock, ${label}: a retention hold still on by the database clock refuses the delete`, async () => {
    await withClock(shift, () => withInstance('clockheld', async (fl, admin) => {
      const f = await stored(fl);
      await admin.query(`UPDATE filelayer.file SET retain_until = now() + interval '1 hour'`);
      await assert.rejects(fl.files.delete(f.id, { actor: ana }), (e: any) => e?.code === 'retention_hold');
      assert.equal((await admin.query<{ state: string }>(`SELECT state FROM filelayer.file`)).rows[0]!.state, 'ready');
    }));
  });

  test(`db clock, ${label}: a multipart upload's part URLs work and it completes`, async () => {
    await withClock(shift, () => withInstance('clockparts', async (fl, admin) => {
      const size = 5 * 1024 * 1024 + 1;
      const bytes = new Uint8Array(size).fill(7);
      const u = await fl.uploads.create({ actor: ana, name: 'big.bin', size, contentType: 'application/octet-stream' }) as any;
      assert.equal(u.strategy, 'multipart');
      const secs = (await admin.query<{ secs: number }>(`SELECT extract(epoch FROM expires_at - created_at)::float8 AS secs FROM filelayer.upload_session`)).rows[0]!.secs;
      assert.equal(secs, 24 * 3_600, 'a multipart upload lives 24 hours, by the database clock');
      for (const part of u.parts) {
        const from = (part.partNumber - 1) * u.partSize;
        const r = await fl.handlers.fetch(new Request(part.put.url, { method: 'PUT', headers: part.put.headers, body: bytes.subarray(from, from + part.size) }));
        assert.equal(r.status, 200, `part ${part.partNumber}`);
      }
      const done = await fl.uploads.complete(u.id, { actor: ana }) as any;
      assert.equal(done.size, size);
    }, { multipartThresholdBytes: 5 * 1024 * 1024 }));
  });

  test(`db clock, ${label}: an upload past its expiry by the database clock is expired`, async () => {
    await withClock(shift, () => withInstance('clocklate', async (fl, admin) => {
      const u = await fl.uploads.create({ actor: ana, name: 'late.txt', size: 5, contentType: 'text/plain' }) as any;
      await admin.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 second'`);
      const seen = await fl.uploads.get(u.id, { actor: ana }) as any;
      assert.equal(seen.state, 'expired');
      await assert.rejects(fl.uploads.complete(u.id, { actor: ana }), (e: any) => e?.code === 'upload_expired');
    }));
  });
}
