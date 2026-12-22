// trash.empty: empty a project's trash for good, from the app's server.
// - the scope is never implied: { scope: "project" } or invalid_argument;
// - the first call fixes the cutoff and the next ones repeat it, so a file trashed meanwhile stays;
// - purge_after only moves earlier: a file already due is not counted, a ready file is not touched;
// - a file under retention is counted in held and heldBytes and left alone;
// - marked files are purged by jobs.run, and restore refuses them;
// - another project's trash is not touched; a second call marks nothing;
// - the mounted handler does not serve it, and Managed refuses it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage, FilelayerError } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const OTHER = '0193a6f0-0000-7000-8000-0000000000dd';
const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });
const json = { 'content-type': 'application/json' };

async function upload(handle: (r: Request) => Promise<Response>, name: string): Promise<string> {
  const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name, size: 3, contentType: 'text/plain' }) }));
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: json, body: '{}' }));
  assert.equal(done.status, 200, await done.clone().text());
  const f = (await done.json()) as { id?: string; file?: { id: string } };
  return f.file?.id ?? f.id!;
}
const trash = async (handle: (r: Request) => Promise<Response>, id: string) =>
  assert.equal((await handle(new Request(`${APP}/api/filelayer/files/${id}`, { method: 'DELETE' }))).status, 204);
const one = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]!;
// A purge replaces the file's name (N275): the test keeps each file's first name in a table of its own.
const stateOf = async (db: PGlite, name: string) => (await one<{ state: string; due: boolean }>(db,
  `SELECT f.state, f.purge_after <= now() AS due FROM filelayer.file f JOIN public.test_name t ON t.file_id = f.id WHERE t.name = $1`, [name]));

async function setUp() {
  const db = new PGlite();
  await migrate(db);
  await db.exec(`CREATE TABLE public.test_name (file_id uuid PRIMARY KEY, name text NOT NULL);
    CREATE FUNCTION public.test_keep_name() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.test_name VALUES (NEW.id, NEW.name); RETURN NEW; END $$;
    CREATE TRIGGER test_keep_name AFTER INSERT ON filelayer.file FOR EACH ROW EXECUTE FUNCTION public.test_keep_name();`);
  const storage = new MemoryStorage();
  const core = new Core({ database: db, storage, publicUrl: APP, signingSecret: 'trash-signing-secret' });
  const handle = createFetchHandler(core, resolve);
  await db.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [OTHER]);
  const other = new Core({ database: db, storage, publicUrl: APP, signingSecret: 'trash-signing-secret', projectId: OTHER } as never);
  return { db, core, handle, otherHandle: createFetchHandler(other, resolve) };
}

test('trash.empty marks what was in the trash when it started, and only that', async () => {
  const { db, core, handle, otherHandle } = await setUp();
  const ids: Record<string, string> = {};
  for (const n of ['a', 'b', 'c', 'held', 'due', 'kept']) ids[n] = await upload(handle, `${n}.txt`);
  const otherId = await upload(otherHandle, 'other.txt');
  for (const n of ['a', 'b', 'c', 'held', 'due']) await trash(handle, ids[n]!);
  await trash(otherHandle, otherId);
  await db.query(`UPDATE filelayer.file SET retain_until = now() + interval '1 day' WHERE name = 'held.txt'`);
  await db.query(`UPDATE filelayer.file SET purge_after = now() - interval '1 hour' WHERE name = 'due.txt'`);

  // The scope is asked for by name.
  for (const bad of [undefined, {}, { scope: 'workspace' }, { scope: 'project', limit: 0 }, { scope: 'project', before: 'yesterday' }, { scope: 'project', extra: 1 }]) {
    await assert.rejects(core.trash.empty(bad), (e) => e instanceof FilelayerError && e.code === 'invalid_argument', JSON.stringify(bad));
  }
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file WHERE state = 'trashed' AND purge_after <= now()`)).n, 1, 'a refused call marks nothing');

  // A batch of two: more says to go on, with the same cutoff.
  const first = await core.trash.empty({ scope: 'project', limit: 2 });
  assert.equal(first.marked, 2);
  assert.equal(first.bytes, 6);
  assert.equal(first.more, true);
  assert.equal(first.held, 1, 'the file under retention is counted');
  assert.equal(first.heldBytes, 3);

  // Trashed after the cutoff: the next call, with the same before, leaves it.
  await trash(handle, ids['kept']!);
  const second = await core.trash.empty({ scope: 'project', before: first.before });
  assert.equal(second.before, first.before);
  assert.equal(second.marked, 1);
  assert.equal(second.more, false);
  assert.equal((await stateOf(db, 'kept.txt')).due, false, 'trashed after the cutoff: not marked');
  assert.equal((await stateOf(db, 'held.txt')).due, false, 'under retention: not marked');
  assert.equal((await stateOf(db, 'other.txt')).due, false, 'another project: not marked');

  const jobs = await one<{ due: number; later: number }>(db,
    `SELECT count(*) FILTER (WHERE j.run_after <= now())::int AS due, count(*) FILTER (WHERE j.run_after > now())::int AS later
       FROM filelayer.job j JOIN filelayer.file f ON f.id = j.file_id WHERE j.kind = 'purge_file' AND j.state = 'queued' AND f.name IN ('a.txt', 'b.txt', 'c.txt')`);
  assert.deepEqual(jobs, { due: 3, later: 0 }, 'their purge jobs moved with them');

  // Again: nothing left under this cutoff. The file already due was never counted.
  const third = await core.trash.empty({ scope: 'project', before: first.before });
  assert.equal(third.marked, 0);
  assert.equal(third.more, false);

  // Restore is refused once marked, and allowed for the file trashed after the cutoff.
  assert.equal((await handle(new Request(`${APP}/api/filelayer/files/${ids['a']}/restore`, { method: 'POST', headers: json, body: '{}' }))).status, 404);
  assert.equal((await handle(new Request(`${APP}/api/filelayer/files/${ids['kept']}/restore`, { method: 'POST', headers: json, body: '{}' }))).status, 200);

  // jobs.run purges what was marked, and the one already due.
  const run = await core.jobs.run();
  assert.equal(run.purged, 4, 'a, b, c and due');
  for (const n of ['a', 'b', 'c', 'due']) assert.equal((await stateOf(db, `${n}.txt`)).state, 'purged', n);
  for (const n of ['held', 'other']) assert.equal((await stateOf(db, `${n}.txt`)).state, 'trashed', n);
  assert.equal((await stateOf(db, 'kept.txt')).state, 'ready');

  const events = await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'trash.empty' AND decision = 'allow'`);
  assert.equal(events.n, 3, 'one trash.empty event per marked file');
});

test('restore that loses the race to trash.empty changes nothing and answers not_found', async () => {
  const { db, handle } = await setUp();
  const id = await upload(handle, 'r.txt');
  await trash(handle, id);
  // A database that lets the marking land between restore's read and its update: just before the
  // update, the file is made due, as trash.empty would have done in the meantime.
  let raced = 0;
  const racing = new Proxy(db, {
    get(target, prop) {
      if (prop !== 'transaction') { const v = Reflect.get(target, prop, target); return typeof v === 'function' ? v.bind(target) : v; }
      return (fn: (tx: PGlite) => Promise<unknown>) => target.transaction((tx) => fn(new Proxy(tx, {
        get(t, q) {
          if (q !== 'query') { const v = Reflect.get(t, q, t); return typeof v === 'function' ? v.bind(t) : v; }
          return async (sql: string, params?: unknown[]) => {
            if (/^UPDATE filelayer\.file SET state = 'ready'/.test(sql)) {
              raced += 1;
              await t.query(`UPDATE filelayer.file SET purge_after = now() WHERE id = $1`, [params![0]]);
            }
            return t.query(sql, params);
          };
        },
      }) as never));
    },
  });
  const core = new Core({ database: racing as never, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'trash-signing-secret' });
  const r = await createFetchHandler(core, resolve)(new Request(`${APP}/api/filelayer/files/${id}/restore`, { method: 'POST', headers: json, body: '{}' }));
  assert.equal(raced, 1, 'the restore reached its update');
  assert.equal(r.status, 404, await r.clone().text());
  const after = await stateOf(db, 'r.txt');
  assert.equal(after.state, 'trashed', 'nothing restored');
  assert.equal(after.due, true);
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.job WHERE kind = 'purge_file' AND state = 'queued'`)).n, 1, 'its purge job is still there');
});

test('the mounted handler does not serve trash.empty', async () => {
  const { handle } = await setUp();
  for (const path of ['/trash/empty', '/trash', '/jobs/run']) {
    const r = await handle(new Request(`${APP}/api/filelayer${path}`, { method: 'POST', headers: json, body: '{"scope":"project"}' }));
    assert.equal(r.status, 404, path);
  }
});

test('Managed refuses trash.empty without asking the service', async () => {
  const { ManagedCore } = await import('../src/managed.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  let asked = 0;
  const fl = new ManagedCore({ apiKey: generateApiKey('test'), apiUrl: 'https://api.invalid', publicUrl: APP, mount: '/api/filelayer', fetch: (async () => { asked += 1; return new Response('{}'); }) as typeof fetch } as never);
  await assert.rejects(fl.trash.empty({ scope: 'project' }), (e) => e instanceof FilelayerError && e.code === 'forbidden');
  assert.equal(asked, 0);
});

test('a cutoff in the future is refused: it would sweep up files trashed after the call', async () => {
  const { db, core, handle } = await setUp();
  const id = await upload(handle, 'later.txt');
  await trash(handle, id);
  for (const before of ['2099-01-01T00:00:00Z', new Date(Date.now() + 60_000).toISOString()]) {
    await assert.rejects(core.trash.empty({ scope: 'project', before }), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument' && e.param === 'before');
  }
  assert.equal((await stateOf(db, 'later.txt')).due, false, 'nothing was marked');
  const past = await core.trash.empty({ scope: 'project', before: new Date(Date.now() - 3_600_000).toISOString() });
  assert.equal(past.marked, 0, 'a cutoff in the past is accepted, and marks only what was trashed by then');
});
