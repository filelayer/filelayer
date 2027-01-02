// Expiries on the database's clock (b2, alpha.7): the parts that need no second clock. The tests that
// move this process's clock and check that no expiry moves with it are in test/real-pg/db-clock.test.ts:
// PGlite runs in this process and its now() follows Date.now, so it cannot hold the two clocks apart.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, type ActorContext, type Settings } from '../src/index.ts';

const APP = 'http://app.test';
const opened: PGlite[] = [];
after(async () => { for (const o of opened) await o.close(); });

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };

function make(db: PGlite, settings: Settings = {}) {
  return filelayer({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'db-clock-signing-secret-32-chars!', settings, resolveActor: () => ana });
}

async function setup(settings: Settings = {}) {
  const db = new PGlite();
  opened.push(db);
  const fl = make(db, settings);
  await fl.ready();
  return { db, fl };
}

async function stored(fl: ReturnType<typeof make>, name = 'a.txt') {
  const body = new TextEncoder().encode('hello');
  const u = await fl.uploads.create({ actor: ana, name, size: body.length, contentType: 'text/plain', access: 'workspace' }) as any;
  assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
  return await fl.uploads.complete(u.id, { actor: ana }) as any;
}

test('two settings in one project give two retention periods', async () => {
  const db = new PGlite();
  opened.push(db);
  const short = make(db, { trashRetention: '1d' });
  const long = make(db, { trashRetention: '3d' });
  await short.ready();
  const a = await stored(short, 'short.txt');
  const b = await stored(long, 'long.txt');
  await short.files.delete(a.id, { actor: ana });
  await long.files.delete(b.id, { actor: ana });
  const rows = (await db.query<{ name: string; secs: number }>(
    `SELECT name, extract(epoch FROM purge_after - trashed_at)::float8 AS secs FROM filelayer.file WHERE state = 'trashed' ORDER BY name`, [])).rows;
  assert.deepEqual(rows, [{ name: 'long.txt', secs: 3 * 86_400 }, { name: 'short.txt', secs: 86_400 }]);
});

test('an expired link answers the same 404, byte for byte, as a revoked one and an unknown one', async () => {
  const { db, fl } = await setup();
  const f = await stored(fl);
  const expired = await fl.shares.link(f.id, { actor: ana }) as any;
  const revoked = await fl.shares.link(f.id, { actor: ana }) as any;
  await fl.shares.revoke(revoked.id, { actor: ana });
  await db.query(`UPDATE filelayer."grant" SET expires_at = now() - interval '1 second' WHERE id <> (SELECT id FROM filelayer."grant" WHERE revoked_at IS NOT NULL)`, []);
  const unknown = expired.url.replace(/\/l\/.*/, '/l/' + 'A'.repeat(43));
  const answers = [];
  for (const url of [expired.url, revoked.url, unknown]) {
    const r = await fl.handlers.fetch(new Request(url));
    // Byte for byte but the requestId, which every answer carries and no two share.
    const text = new TextDecoder().decode(await r.arrayBuffer()).replace(/"requestId":"req_[A-Za-z0-9_-]+"/, '"requestId":"req_"');
    answers.push({ status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), body: text });
  }
  assert.equal(answers[0]!.status, 404);
  assert.deepEqual(answers[0], answers[1], 'expired = revoked');
  assert.deepEqual(answers[0], answers[2], 'expired = unknown');
});
