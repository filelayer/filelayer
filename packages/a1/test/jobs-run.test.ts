// jobs.run in short transactions (N252): what Managed needs to call it once per project on a schedule.
// - the store is never called while a transaction is open (09, point 6);
// - a purge's state change and its file.purge event commit together, with one time (point 7);
// - a cap on rows (limit) and on time (maxMs), with more saying whether to call again (2, 3);
// - storeFailures and oldestPendingAt, counts only (3); a dry run that writes nothing (4).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage, FilelayerError, type StorageAdapter } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { managedGrantsSql } from '../src/schema.ts';
import { projectScoped, type ProjectScopedDatabase } from '../src/project-scope.ts';
import { encodeId } from '../src/ids.ts';

const APP = 'https://app.example';
const P = '0193a6f0-0000-7000-8000-0000000000cc';
const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });

/** A store that records each call and can be told to fail or to stall its deletes. */
function watchedStore(onDelete: (key: string) => Promise<void> = async () => {}) {
  const inner = new MemoryStorage();
  const calls: string[] = [];
  const storage = new Proxy(inner, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== 'function') return v;
      if (prop === 'delete') {
        return async (key: string) => { calls.push(`delete ${key}`); await onDelete(key); return target.delete(key); };
      }
      return (...args: unknown[]) => { if (prop !== 'write' && prop !== 'head' && prop !== 'read') calls.push(String(prop)); return (v as (...a: unknown[]) => unknown).apply(target, args); };
    },
  }) as StorageAdapter;
  return { storage, calls };
}

/** A purge replaces the file's name (N275), so these tests, which tell files apart by name, keep
 *  each file's first name in a table of the test database. */
async function keepNames(db: PGlite) {
  await db.exec(`CREATE TABLE public.test_name (file_id uuid PRIMARY KEY, name text NOT NULL);
    CREATE FUNCTION public.test_keep_name() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.test_name VALUES (NEW.id, NEW.name); RETURN NEW; END $$;
    CREATE TRIGGER test_keep_name AFTER INSERT ON filelayer.file FOR EACH ROW EXECUTE FUNCTION public.test_keep_name();`);
}

async function selfHosted(storage: StorageAdapter) {
  const db = new PGlite();
  await migrate(db);
  await keepNames(db);
  const core = new Core({ database: db, storage, publicUrl: APP, signingSecret: 'jobs-signing-secret' });
  return { db, core, handle: createFetchHandler(core, resolve) };
}

async function upload(handle: (r: Request) => Promise<Response>, name: string, complete = true): Promise<string> {
  const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, size: 3, contentType: 'text/plain' }) }));
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  if (!complete) return u.id;
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(done.status, 200, await done.clone().text());
  return u.id;
}

/** Trashed, and past purgeAfter by the given hours (as the table owner). */
async function overdue(db: PGlite, name: string, hoursAgo: number) {
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), purge_after = now() - make_interval(hours => $2) WHERE name = $1`, [name, hoursAgo]);
}
const one = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]!;

test('Managed: jobs.run never calls the store while a transaction is open', async () => {
  const db = new PGlite();
  await migrate(db);
  await db.exec(`CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;`);
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
  await db.query('INSERT INTO filelayer.project (id) VALUES ($1)', [P]);
  // strict: a query outside the core's transaction is refused. So inside a store call, a query that
  // SUCCEEDS means a transaction is open around it -- the thing this test exists to rule out.
  let scoped!: ProjectScopedDatabase;
  const insideTx: boolean[] = [];
  const { storage } = watchedStore(async () => {
    insideTx.push(await scoped.query('SELECT 1').then(() => true, () => false));
  });
  scoped = projectScoped(db, P, { strict: true });
  const core = new Core({ database: scoped, storage, publicUrl: APP, signingSecret: 'jobs-signing-secret', migrations: 'deploy' });
  const handle = createFetchHandler(core, resolve);
  await db.exec('SET ROLE filelayer_app');
  try {
    await upload(handle, 'a.txt');
    await upload(handle, 'b.txt');
    await upload(handle, 'open.bin', false);
  } finally { await db.exec('RESET ROLE'); }
  await overdue(db, 'a.txt', 2);
  await overdue(db, 'b.txt', 1);
  await db.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 hour' WHERE state = 'open'`);
  await db.exec('SET ROLE filelayer_app');
  try {
    const r = await core.jobs.run();
    assert.equal(r.purged, 2);
    assert.equal(r.expired, 1);
    assert.equal(r.storeFailures, 0);
  } finally { await db.exec('RESET ROLE'); }
  assert.ok(insideTx.length >= 3, `the store deleted the purged and expired bytes (${insideTx.length} deletes)`);
  assert.deepEqual(insideTx.filter(Boolean), [], 'no store delete ran inside a transaction');
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id WHERE f.state = 'purged' AND v.state <> 'purged'`)).n, 0, 'every purged file\'s bytes are marked removed');
});

// Unlike jobs.run, a request to the handler is one transaction with a project-scoped database
// (project-scope.ts), so with a store that does not sign the store calls of an upload's PUT run inside it,
// as they did before the PUT got a key of its own: the write, and the delete of the object an earlier PUT
// of the same upload placed. Managed uses s3(), which signs, so there its PUTs never reach the handler.
test('project-scoped database, store that does not sign: an upload PUT calls the store inside the request\'s transaction', async () => {
  const db = new PGlite();
  await migrate(db);
  await db.exec(`CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;`);
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
  await db.query('INSERT INTO filelayer.project (id) VALUES ($1)', [P]);
  let scoped!: ProjectScopedDatabase;
  const calls: string[] = [];
  const inner = new MemoryStorage();
  const storage = new Proxy(inner, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== 'function' || (prop !== 'write' && prop !== 'delete')) return typeof v === 'function' ? v.bind(target) : v;
      return async (...args: unknown[]) => {
        const inside = await scoped.query('SELECT 1').then(() => true, () => false);
        calls.push(`${String(prop)} ${String(args[0]).includes('.recv-') ? 'own' : 'other'} ${inside ? 'inside' : 'outside'}`);
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as StorageAdapter;
  scoped = projectScoped(db, P, { strict: true });
  const core = new Core({ database: scoped, storage, publicUrl: APP, signingSecret: 'jobs-signing-secret', migrations: 'deploy' });
  const handle = createFetchHandler(core, resolve);
  await db.exec('SET ROLE filelayer_app');
  try {
    const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'twice.txt', size: 3, contentType: 'text/plain' }) }));
    assert.equal(create.status, 201, await create.clone().text());
    const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
    const headers = { ...u.put.headers };
    delete headers['content-length'];
    for (let i = 0; i < 2; i++) assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  } finally { await db.exec('RESET ROLE'); }
  assert.deepEqual(calls, ['write own inside', 'write own inside', 'delete own inside'],
    'both writes, and the delete of the object the first PUT placed, ran inside the request transaction');
});

test('a purge and its file.purge event commit together, with one time', async () => {
  const { storage } = watchedStore();
  const { db, core, handle } = await selfHosted(storage);
  await upload(handle, 'a.txt');
  await overdue(db, 'a.txt', 1);
  // An event that cannot be written: the purge must not happen without it.
  await db.exec(`CREATE FUNCTION pg_temp.no_purge_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no file.purge event, for the test'; END $$;
                 CREATE TRIGGER no_purge_event BEFORE INSERT ON filelayer.audit_event FOR EACH ROW WHEN (NEW.action = 'file.purge') EXECUTE FUNCTION pg_temp.no_purge_event();`);
  await assert.rejects(core.jobs.run(), /no file.purge event/);
  assert.equal((await one<{ state: string }>(db, `SELECT state FROM filelayer.file WHERE name = 'a.txt'`)).state, 'trashed', 'no event, no purge');
  await db.exec('DROP TRIGGER no_purge_event ON filelayer.audit_event');
  assert.equal((await core.jobs.run()).purged, 1);
  // recorded_at defaults to now(), the transaction's start: equal to the file's updated_at only
  // when the change and the event were written in the same transaction.
  const t = await one<{ changed: Date; recorded: Date }>(db,
    `SELECT f.updated_at AS changed, e.recorded_at AS recorded FROM filelayer.file f JOIN filelayer.audit_event e ON e.file_id = f.id AND e.action = 'file.purge' JOIN public.test_name t ON t.file_id = f.id WHERE t.name = 'a.txt'`);
  assert.equal(t.recorded.toISOString(), t.changed.toISOString(), 'the event carries the time of the change');
});

test('limit caps a call, more says to call again, oldestPendingAt names what is left', async () => {
  const { storage } = watchedStore();
  const { db, core, handle } = await selfHosted(storage);
  for (const n of ['a', 'b', 'c']) await upload(handle, `${n}.txt`);
  await overdue(db, 'a.txt', 3);
  await overdue(db, 'b.txt', 2);
  await overdue(db, 'c.txt', 1);
  const left = (await one<{ at: Date }>(db, `SELECT purge_after AS at FROM filelayer.file WHERE name = 'c.txt'`)).at;
  const first = await core.jobs.run({ limit: 2 });
  assert.equal(first.purged, 2);
  assert.equal(first.more, true, 'a file is still overdue');
  assert.equal(first.oldestPendingAt, left.toISOString(), 'the oldest still there: the newest of the three');
  const second = await core.jobs.run({ limit: 2 });
  assert.equal(second.purged, 1);
  assert.equal(second.more, false);
  assert.equal(second.oldestPendingAt, null);
});

test('maxMs stops a call cleanly between steps, and the next call finishes the work', async () => {
  const { storage } = watchedStore(() => new Promise((r) => setTimeout(r, 40)));
  const { db, core, handle } = await selfHosted(storage);
  for (const n of ['a', 'b', 'c', 'd', 'e']) await upload(handle, `${n}.txt`);
  for (const n of ['a', 'b', 'c', 'd', 'e']) await overdue(db, `${n}.txt`, 1);
  const cut = await core.jobs.run({ maxMs: 60 });
  assert.equal(cut.more, true, 'stopped with work left');
  assert.notEqual(cut.oldestPendingAt, null);
  const pending = (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id WHERE f.state IN ('trashed', 'purged') AND v.state <> 'purged'`)).n;
  assert.ok(pending > 0, `bytes left for the next call (${pending})`);
  const rest = await core.jobs.run();
  assert.equal(rest.more, false);
  assert.equal(rest.oldestPendingAt, null);
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file WHERE state <> 'purged'`)).n, 0);
});

test('a delete the store refuses is counted, kept for the next run, and does not make more spin', async () => {
  let refuse = true;
  const { storage } = watchedStore(async () => { if (refuse) throw new Error('store refused, for the test'); });
  const { db, core, handle } = await selfHosted(storage);
  await upload(handle, 'a.txt');
  await overdue(db, 'a.txt', 1);
  const r = await core.jobs.run();
  assert.equal(r.purged, 1, 'the file is purged: no route serves it');
  assert.equal(r.storeFailures, 1);
  assert.equal(r.more, false, 'a refusal is not more work to do now');
  assert.notEqual(r.oldestPendingAt, null, 'but it is overdue, for the alert');
  refuse = false;
  const again = await core.jobs.run();
  assert.equal(again.storeFailures, 0);
  assert.equal(again.oldestPendingAt, null, 'the next run removed the bytes');
});

test('dryRun counts what steps 1 and 2 would do and writes nothing', async () => {
  const { storage, calls } = watchedStore();
  const { db, core, handle } = await selfHosted(storage);
  await upload(handle, 'a.txt');
  await upload(handle, 'b.txt');
  await upload(handle, 'open.bin', false);
  await overdue(db, 'a.txt', 2);
  await overdue(db, 'b.txt', 1);
  await db.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 hour' WHERE state = 'open'`);
  await core.ready();
  const snapshot = async () => (await db.query(`SELECT
      (SELECT json_agg(json_build_object('n', name, 's', state, 'u', updated_at) ORDER BY name) FROM filelayer.file) AS files,
      (SELECT json_agg(json_build_object('s', state, 'c', closed_at) ORDER BY id) FROM filelayer.upload_session) AS uploads,
      (SELECT count(*) FROM filelayer.audit_event) AS events,
      (SELECT json_agg(state ORDER BY id) FROM filelayer.file_version) AS versions`)).rows[0];
  const before = await snapshot();
  calls.length = 0;
  const r = await core.jobs.run({ dryRun: true, limit: 1 });
  assert.deepEqual({ purged: r.purged, expired: r.expired, more: r.more }, { purged: 1, expired: 1, more: true }, 'counted up to limit, and more past it');
  assert.notEqual(r.oldestPendingAt, null);
  assert.deepEqual(await snapshot(), before, 'the database is as it was');
  assert.deepEqual(calls, [], 'the store was not called');
});

test('jobs.run refuses options it does not know or cannot use', async () => {
  const { core } = await selfHosted(new MemoryStorage());
  for (const [bad, param] of [[{ foo: 1 }, 'options.foo'], [{ limit: 0 }, 'options.limit'], [{ maxMs: 1.5 }, 'options.maxMs'], [{ dryRun: 'yes' }, 'options.dryRun'], [null, 'options']] as const) {
    await assert.rejects(core.jobs.run(bad), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument' && e.param === param, JSON.stringify(bad));
  }
});

/** A signing store with a fixed listing of open store uploads, recording what it was asked. */
function listingStore(listing: Array<{ key: string; uploadId: string; initiated: Date }>) {
  const asked = { listed: [] as string[], aborted: [] as string[] };
  const storage = new Proxy(new MemoryStorage(), {
    get(target, prop) {
      if (prop === 'signs') return true;
      if (prop === 'listOpenUploads') return async (prefix = '') => { asked.listed.push(prefix); return listing; };
      if (prop === 'abortMultipart') return async (_key: string, uploadId: string) => { asked.aborted.push(uploadId); };
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as StorageAdapter;
  return { storage, asked };
}

test('the orphan step aborts only under the deployment\'s own prefix, whatever the store lists', async () => {
  const old = new Date(Date.now() - 72 * 3600 * 1000);
  // A store that ignored the prefix: in Managed's shared bucket, the second is another project's.
  const { storage, asked } = listingStore([
    { key: 'w/ws1/f/a/v/1', uploadId: 'mine', initiated: old },
    { key: 'p/0193a6f0-0000-7000-8000-0000000000dd/w/ws/f/b/v/1', uploadId: 'theirs', initiated: old },
  ]);
  const { core } = await selfHosted(storage);
  const r = await core.jobs.run();
  assert.deepEqual(asked.listed, ['w/'], 'it asked only for its own prefix');
  assert.deepEqual(asked.aborted, ['mine'], 'a key outside the prefix is never aborted');
  assert.equal(r.orphans, 1);
});

test('sweepOrphans false leaves the orphan step out: the store is not even listed', async () => {
  const { storage, asked } = listingStore([{ key: 'w/ws1/f/a/v/1', uploadId: 'mine', initiated: new Date(0) }]);
  const { core } = await selfHosted(storage);
  const r = await core.jobs.run({ sweepOrphans: false });
  assert.deepEqual(asked, { listed: [], aborted: [] });
  assert.equal(r.orphans, 0);
  await assert.rejects(core.jobs.run({ sweepOrphans: 'no' }), (e: unknown) => e instanceof FilelayerError && e.param === 'options.sweepOrphans');
});

test('a service core with noteRetention false records nothing about retention, and still trims by what the app recorded', async () => {
  const storage = new MemoryStorage();
  const { db } = await selfHosted(storage);
  const base = { database: db, storage, publicUrl: APP, signingSecret: 'jobs-signing-secret' };
  // The app's core runs with 90d: that is what the project has seen.
  await new Core({ ...base, settings: { auditRetention: '90d' } }).ready();
  await db.query(`INSERT INTO filelayer.audit_event (project_id, action, decision, recorded_at) SELECT id, 'probe-old', 'allow', now() - interval '400 days' FROM filelayer.project`);
  const seen = async () => (await db.query(`SELECT value, last_seen FROM filelayer.audit_retention_seen ORDER BY value`)).rows;
  const retentionEvents = async () => (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'audit.retention'`)).n;
  const everything = async () => (await db.query(`SELECT
      (SELECT json_agg(json_build_object('v', value, 't', last_seen) ORDER BY value) FROM filelayer.audit_retention_seen) AS seen,
      (SELECT json_agg(json_build_object('a', action, 'r', recorded_at) ORDER BY id) FROM filelayer.audit_event) AS events,
      (SELECT count(*) FROM filelayer.project_secret) AS secrets,
      (SELECT count(*) FROM filelayer.storage_location) AS locations`)).rows[0];

  // dryRun from a fresh service core: nothing at all, its first use included.
  const before = await everything();
  const dry = await new Core({ ...base, noteRetention: false }).jobs.run({ dryRun: true });
  assert.equal(dry.purged, 0);
  assert.deepEqual(await everything(), before, 'a dry run of a service core wrote nothing, its setup included');

  // A real run from another fresh service core, built without settings like the cron's.
  const seenBefore = await seen();
  const eventsBefore = await retentionEvents();
  const r = await new Core({ ...base, noteRetention: false }).jobs.run();
  assert.deepEqual(await seen(), seenBefore, 'audit_retention_seen is as the app left it');
  assert.equal(await retentionEvents(), eventsBefore, 'no audit.retention event the customer would see');
  assert.equal(r.audit, 1, 'the 400-day-old event is trimmed by the 90 days the app recorded');

  // Without the option, the same core records 'none' -- the defect the option exists for.
  await new Core({ ...base }).jobs.run();
  assert.ok((await seen()).some((row) => (row as { value: string }).value === 'none'), 'a core without settings that notes records none');
});

/** The bytes of the named files still in the store (their version not yet purged). */
const bytesLeft = async (db: PGlite, like: string) =>
  (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file_version v JOIN public.test_name t ON t.file_id = v.file_id WHERE t.name LIKE $1 AND v.state <> 'purged'`, [like])).n;

test('refused deletes that fill the limit do not keep more true: a caller looping on more stops', async () => {
  const refused = new Set<string>();
  const { storage } = watchedStore(async (key) => { if (refused.has(key)) throw new Error('store refused, for the test'); });
  const { db, core, handle } = await selfHosted(storage);
  for (const n of ['bad1.txt', 'bad2.txt', 'bad3.txt']) await upload(handle, n);
  for (const r of (await db.query<{ k: string }>(`SELECT v.storage_key AS k FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id WHERE f.name LIKE 'bad%'`)).rows) refused.add(r.k);
  for (const n of ['bad1.txt', 'bad2.txt', 'bad3.txt']) await overdue(db, n, 1);
  let calls = 0;
  let r;
  do { r = await core.jobs.run({ limit: 2 }); calls += 1; } while (r.more && calls < 10);
  assert.ok(calls <= 3, `more stopped being true after ${calls} calls`);
  assert.equal(r.more, false);
  const again = await core.jobs.run({ limit: 2 });
  assert.equal(again.more, false, 'nothing removed, so no call to repeat');
  assert.equal(again.storeFailures, 2, 'the refusals are counted');
  assert.equal(again.bytesRemoved, 0, 'and nothing was removed: the call made no progress');
  assert.notEqual(again.oldestPendingAt, null, 'and still overdue, for the alert');
  assert.equal(await bytesLeft(db, 'bad%'), 3);
});

test('a purge revokes the file\'s grants: its share link stops being one', async () => {
  const { storage } = watchedStore();
  const { db, core, handle } = await selfHosted(storage);
  const uploadId = await upload(handle, 'shared.txt');
  const { id } = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'shared.txt'`);
  const got = await handle(new Request(`${APP}/api/filelayer/uploads/${uploadId}`));
  const fileId = ((await got.json()) as { fileId?: string; file?: { id: string } });
  const publicId = fileId.file?.id ?? fileId.fileId!;
  const share = await handle(new Request(`${APP}/api/filelayer/files/${publicId}/shares`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.ok(share.ok, await share.clone().text());
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer."grant" WHERE file_id = $1 AND revoked_at IS NULL`, [id])).n, 1);
  await overdue(db, 'shared.txt', 1);
  assert.equal((await core.jobs.run()).purged, 1);
  const g = await one<{ open: number; purged: number }>(db,
    `SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS open, count(*) FILTER (WHERE revoke_reason = 'file_purged')::int AS purged FROM filelayer."grant" WHERE file_id = $1`, [id]);
  assert.deepEqual(g, { open: 0, purged: 1 });
});

test('an upload that can still complete is never treated as old: not closed, not aborted', async () => {
  const old = new Date(Date.now() - 72 * 3600 * 1000);
  const recent = new Date(Date.now() - 60 * 1000);
  const { storage, asked } = listingStore([
    { key: 'w/ws1/f/a/v/1', uploadId: 'recent', initiated: recent },
    { key: 'w/ws1/f/b/v/1', uploadId: 'old', initiated: old },
  ]);
  // The open upload is made through a core on a plain store (the listing store cannot create one);
  // the jobs run on the same database through the one that lists.
  const { db, handle } = await selfHosted(new MemoryStorage());
  const core = new Core({ database: db, storage, publicUrl: APP, signingSecret: 'jobs-signing-secret' });
  await upload(handle, 'open.txt', false);
  const r = await core.jobs.run();
  assert.deepEqual(asked.aborted, ['old'], 'the store upload begun a minute ago is left');
  assert.equal(r.orphans, 1);
  assert.equal(r.expired, 0, 'an upload session that has not expired is not closed');
  assert.equal((await one<{ state: string }>(db, `SELECT state FROM filelayer.upload_session`)).state, 'open');
});

test('a trashed file under retention is left alone, even once its purgeAfter has passed', async () => {
  const { storage, calls } = watchedStore();
  const { db, core, handle } = await selfHosted(storage);
  await upload(handle, 'held.txt');
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now() - interval '1 day', purge_after = now() - interval '1 hour', retain_until = now() + interval '1 year' WHERE name = 'held.txt'`);
  const dry = await core.jobs.run({ dryRun: true });
  assert.equal(dry.purged, 0);
  const r = await core.jobs.run();
  assert.equal(r.purged, 0);
  assert.equal(r.oldestPendingAt, null, 'not overdue: it is held');
  assert.equal((await one<{ state: string }>(db, `SELECT state FROM filelayer.file WHERE name = 'held.txt'`)).state, 'trashed');
  assert.deepEqual(calls.filter((c) => c.startsWith('delete')), []);
});

/** A store that refuses the deletes of the keys in refused, and counts each delete asked for. */
function refusingStore() {
  const refused = new Set<string>();
  const tries = new Map<string, number>();
  const { storage } = watchedStore(async (key) => { tries.set(key, (tries.get(key) ?? 0) + 1); if (refused.has(key)) throw new Error('store refused, for the test'); });
  return { storage, refused, tries };
}
const keysOf = async (db: PGlite, like: string) =>
  (await db.query<{ k: string }>(`SELECT v.storage_key AS k FROM filelayer.file_version v JOIN public.test_name t ON t.file_id = v.file_id WHERE t.name LIKE $1`, [like])).rows.map((r) => r.k);

test('N315 (1): 5 refused and 10 good, limit 5: runs on a schedule remove all 10', async () => {
  const { storage, refused } = refusingStore();
  const { db, core, handle } = await selfHosted(storage);
  for (let i = 1; i <= 5; i++) await upload(handle, `bad${i}.txt`);
  for (let i = 1; i <= 10; i++) await upload(handle, `good${i}.txt`);
  for (const k of await keysOf(db, 'bad%')) refused.add(k);
  // The refused ones fall due first, so they are purged first and meet the store first.
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), purge_after = now() - CASE WHEN name LIKE 'bad%' THEN interval '2 hours' ELSE interval '1 hour' END`);
  const left: number[] = [];
  for (let run = 0; run < 6; run++) { await core.jobs.run({ limit: 5 }); left.push(await bytesLeft(db, 'good%')); }
  assert.equal(left.at(-1), 0, `good files whose bytes remain after each run: ${left.join(' ')}`);
  assert.equal(await bytesLeft(db, 'bad%'), 5);
});

test('N315 (2): limit 2, two refused and two new each run: the refused are tried again, not passed over for good', async () => {
  const { storage, refused, tries } = refusingStore();
  const { db, core, handle } = await selfHosted(storage);
  for (const n of ['bad1.txt', 'bad2.txt']) await upload(handle, n);
  for (const k of await keysOf(db, 'bad%')) refused.add(k);
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), purge_after = now() - interval '1 hour'`);
  for (let run = 1; run <= 6; run++) {
    for (const n of [`new${run}a.txt`, `new${run}b.txt`]) { await upload(handle, n); await overdue(db, n, 1); }
    await core.jobs.run({ limit: 2 });
  }
  for (const k of refused) assert.ok((tries.get(k) ?? 0) >= 2, `a refused delete was asked again (${tries.get(k) ?? 0} times)`);
});

test('N315 (3) and (4): the overdue time does not move with the attempts, and once the store answers the bytes go', async () => {
  const { storage, refused } = refusingStore();
  const { db, core, handle } = await selfHosted(storage);
  for (const n of ['bad1.txt', 'bad2.txt']) await upload(handle, n);
  for (const k of await keysOf(db, 'bad%')) refused.add(k);
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), purge_after = now() - interval '3 hours'`);
  const first = await core.jobs.run();
  assert.equal(first.storeFailures, 2);
  for (let i = 0; i < 3; i++) {
    const again = await core.jobs.run();
    assert.equal(again.oldestPendingAt, first.oldestPendingAt, 'the attempt is not when it fell due: the alert keeps its age');
    assert.equal(again.more, false, 'nothing moved, so no call to repeat');
  }
  refused.clear();
  const back = await core.jobs.run();
  assert.equal(back.bytesRemoved, 2);
  assert.equal(back.oldestPendingAt, null);
  assert.equal(await bytesLeft(db, 'bad%'), 0);
});

test('N315 (5): 06\'s case, limit 2, two refused and one good: no spin, no stall', async () => {
  const { storage, refused } = refusingStore();
  const { db, core, handle } = await selfHosted(storage);
  for (const n of ['bad1.txt', 'bad2.txt', 'good.txt']) await upload(handle, n);
  for (const k of await keysOf(db, 'bad%')) refused.add(k);
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), purge_after = now() - CASE WHEN name LIKE 'bad%' THEN interval '2 hours' ELSE interval '1 hour' END`);
  const more: boolean[] = [];
  for (let i = 0; i < 8; i++) more.push((await core.jobs.run({ limit: 2 })).more);
  assert.deepEqual(more.slice(-4), [false, false, false, false], `more on each call: ${more.join(' ')}`);
  assert.equal(await bytesLeft(db, 'good%'), 0, 'the good file\'s bytes went');
});

test('restoring does not touch delete_tried_at: a purged file stays purged and keeps its place', async () => {
  const { storage, refused } = refusingStore();
  const { db, core, handle } = await selfHosted(storage);
  await upload(handle, 'bad.txt');
  for (const k of await keysOf(db, 'bad%')) refused.add(k);
  await overdue(db, 'bad.txt', 1);
  await core.jobs.run();
  const before = await one<{ t: Date | null; state: string }>(db, `SELECT v.delete_tried_at AS t, f.state FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id`);
  assert.notEqual(before.t, null);
  const { id } = await one<{ id: string }>(db, `SELECT id FROM filelayer.file`);
  const restore = await handle(new Request(`${APP}/api/filelayer/files/${encodeId('file', id)}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(restore.status, 404, 'a purged file cannot be restored');
  const after = await one<{ t: Date | null; state: string }>(db, `SELECT v.delete_tried_at AS t, f.state FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id`);
  assert.deepEqual(after, before);
});
