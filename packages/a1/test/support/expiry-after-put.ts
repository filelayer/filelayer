// PR 102, H1 in the expiry step (06, 29 Dec 2026; built by 09). jobs.run closes expired upload sessions in one
// statement whose JOIN to file_version reads the snapshot that statement began with. A PUT (receive(), the path of the
// stores that do not sign: memory, disk, r2) that places its own key and commits after that snapshot, but before the
// step locks the session, is not seen by the JOIN: the step deletes the earlier key, which the PUT already deleted, and
// the PUT's object is left in the store for ever, under a version marked purged.
//
// On Postgres that window cannot be held open from outside: the step locks sessions with FOR UPDATE SKIP LOCKED, so
// a PUT that still holds the session's lock is skipped (the step does not wait for it), and once the step holds the
// lock a PUT waits and then finds the session closed (upload_closed). The window is only between the statement's
// snapshot and its lock. So, as idempotency-in-tx.ts does for B3, it is made here, not waited for: the second PUT
// commits first, and the closing statement's answer is given the key the first PUT placed, which is what a snapshot
// taken before the second PUT's commit reads. The fix (4543dae) reads the keys again in a statement after the claim;
// with it nothing is left. Without it (2f76db1), the second PUT's object is.
//
// Each request runs in one transaction (projectScoped), as in Managed. Shared by the suite (PGlite) and by a run
// against a real Postgres with several connections.
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/index.ts';
import { Core, migrate } from '../../src/core.ts';
import { createFetchHandler } from '../../src/handler.ts';
import { projectScoped } from '../../src/project-scope.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import type { Database } from '../../src/db.ts';

const APP = 'http://app.test';
const P = '0193a6f0-0000-7000-8000-0000000000e1';
const CLOSING = /^\s*WITH closed AS \(\s*UPDATE filelayer\.upload_session SET state = 'expired'/;

type Rows = { rows: Array<Record<string, unknown>> };
type Q = { query: (sql: string, params?: unknown[]) => Promise<Rows> };

/** The database with one switch: while stale is set, the closing statement's rows carry that key, as an older snapshot reads it. */
function staling(database: Database) {
  const state = { stale: null as string | null, staled: 0 };
  const wrapQ = <T extends object>(q: T): T => new Proxy(q, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (prop === 'query') {
        return async (sql: string, params?: unknown[]) => {
          const r = (await (v as Q['query']).call(target, sql, params)) as Rows;
          if (state.stale !== null && typeof sql === 'string' && CLOSING.test(sql) && r.rows.length) {
            for (const row of r.rows) row['storage_key'] = state.stale;
            state.stale = null;
            state.staled += 1;
          }
          return r;
        };
      }
      if (typeof v !== 'function') return v;
      if (prop === 'transaction') return (fn: (tx: object) => Promise<unknown>) => (v as (f: (tx: object) => Promise<unknown>) => Promise<unknown>).call(target, (tx) => fn(wrapQ(tx)));
      if (prop === 'connect') return async () => wrapQ(await (v as () => Promise<object>).call(target));
      return (v as (...a: unknown[]) => unknown).bind(target);
    },
  });
  return { db: wrapQ(database as object) as Database, state };
}

/** The store, with the keys that hold bytes now. */
class Watched extends MemoryStorage {
  readonly live = new Set<string>();
  readonly written: string[] = [];
  override async write(key: string, body: ReadableStream<Uint8Array>, contentType: string, limit: number): Promise<number> {
    const n = await super.write(key, body, contentType, limit);
    this.live.add(key);
    this.written.push(key);
    return n;
  }
  override async delete(key: string): Promise<void> {
    await super.delete(key);
    this.live.delete(key);
  }
}

/**
 * admin: an empty database as its owner (migrated and granted here). app(): the same database as filelayer_app,
 * PGlite after SET ROLE, or a pg Pool that logs in as that role.
 */
export async function expiryAfterPut(admin: Database, app: () => Promise<Database>): Promise<void> {
  await migrate(admin);
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await admin.query(sql);
  await admin.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [P]);
  const { db, state } = staling(await app());
  const storage = new Watched();
  const scoped = projectScoped(db, P, { strict: true });
  const core = new Core({ database: scoped, storage, publicUrl: APP, signingSecret: 'expiry-race-secret-of-32-characters', migrations: 'deploy' });
  const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'org_e1', role: 'member' as const }));

  const created = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', size: 4, contentType: 'text/plain' }) }));
  assert.equal(created.status, 201, await created.clone().text());
  const u = (await created.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const put = (bytes: string) => handle(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: new TextEncoder().encode(bytes) }));
  assert.equal((await put('AAAA')).status, 200);
  assert.equal((await put('BBBB')).status, 200);
  const [first, second] = storage.written.filter((k) => k.includes('.recv-'));
  assert.ok(first && second && first !== second, `two PUTs, two keys: ${storage.written.join(', ')}`);
  assert.deepEqual([...storage.live], [second], 'the second PUT removed the first one\'s object');

  // The session is past its term now: the step takes it.
  // As the app, in the project's scope (the owner's connection is the app's too on PGlite, after SET ROLE).
  const aged = await scoped.run(() => scoped.query("UPDATE filelayer.upload_session SET expires_at = now() - interval '1 minute' WHERE project_id = $1 RETURNING id", [P]));
  assert.equal(aged.rows.length, 1, 'the session is past its term');
  state.stale = first;
  const r = await scoped.run(() => core.jobs.run({ limit: 10, sweepOrphans: false }));
  assert.equal(state.staled, 1, 'the closing statement ran and was answered with the older key');
  assert.equal(r.expired, 1);
  assert.deepEqual([...storage.live], [], `bytes left after the expiry step: ${[...storage.live].join(', ')}`);
}

/**
 * The case as first described (06): a PUT holding the session's lock while the step runs. Only on a real Postgres,
 * where hold is another connection. The step does not wait for that lock (FOR UPDATE SKIP LOCKED): it leaves the
 * session for its next run, and the PUT then places its key and the session is closed later with that key. So this
 * case alone cannot tell 2f76db1 from 4543dae; it is here so that what the step does with a held session is asserted,
 * not assumed.
 */
export async function heldSessionIsSkipped(admin: Database, app: () => Promise<Database>, hold: { query: Q['query']; release?: () => void }): Promise<void> {
  const storage = new Watched();
  const scoped = projectScoped(await app(), P, { strict: true });
  const core = new Core({ database: scoped, storage, publicUrl: APP, signingSecret: 'expiry-race-secret-of-32-characters', migrations: 'deploy' });
  const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'org_e2', role: 'member' as const }));
  const created = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'b.txt', size: 4, contentType: 'text/plain' }) }));
  assert.equal(created.status, 201, await created.clone().text());
  const u = (await created.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: new TextEncoder().encode('CCCC') }))).status, 200);
  await scoped.run(() => scoped.query("UPDATE filelayer.upload_session SET expires_at = now() - interval '1 minute' WHERE project_id = $1 AND state = 'open'", [P]));
  await hold.query('BEGIN');
  await hold.query("SELECT id FROM filelayer.upload_session WHERE project_id = $1 AND state = 'open' FOR UPDATE", [P]);
  try {
    const r = await scoped.run(() => core.jobs.run({ limit: 10, sweepOrphans: false }));
    assert.equal(r.expired, 0, 'a session another transaction holds is skipped, not waited for');
  } finally { await hold.query('ROLLBACK'); hold.release?.(); }
  const r2 = await scoped.run(() => core.jobs.run({ limit: 10, sweepOrphans: false }));
  assert.equal(r2.expired, 1, 'and taken by the next run');
  assert.deepEqual([...storage.live], [], `bytes left: ${[...storage.live].join(', ')}`);
}
