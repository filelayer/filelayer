// What the real-Postgres races share. They run only where FILELAYER_TEST_DATABASE_URL names a
// PostgreSQL server the run may create databases on (CI's a1 job, postgres:17); the suite's glob
// (test/*.test.ts) does not reach this folder, so nothing here is skipped elsewhere. Where the
// variable is missing these files fail rather than skip: a race that did not run is not a race
// that passed, and the job also refuses a run that counted a skip or no tests.
//
// Each round gets a database of its own, made here and dropped after, so no round sees another's
// rows or locks. Every connection has lock_timeout and statement_timeout, so a deadlock or a
// hang fails the round in seconds instead of running to the job's limit. No round is retried.
import pg from 'pg';
import type { Database } from '../../src/db.ts';

const url = process.env.FILELAYER_TEST_DATABASE_URL;
if (!url) throw new Error('FILELAYER_TEST_DATABASE_URL is not set: the real-Postgres races need a server to run on.');

/** How many fresh-database rounds each race runs; at least 5. */
export const ROUNDS = Math.max(5, Number(process.env.FILELAYER_REAL_PG_ROUNDS ?? 5));

const TIMEOUTS = '-c lock_timeout=10000 -c statement_timeout=30000';

/** The server's URL with another database, user or password. */
export function urlFor(database: string, user?: { name: string; password: string }): string {
  const u = new URL(url!);
  u.pathname = `/${database}`;
  if (user) { u.username = user.name; u.password = user.password; }
  return u.toString();
}

/** A pool on one database, its statements limited as above. max: at least the calls at once + 1. */
export function pool(connectionString: string, max: number): pg.Pool {
  const p = new pg.Pool({ connectionString, max, options: TIMEOUTS });
  // The round's DROP DATABASE ... WITH (FORCE) ends a client the pool is still closing (57P01); a
  // pool with no listener would throw that into whichever test runs next. Query errors still reject.
  p.on('error', () => {});
  return p;
}

/** The role a project-scoped database connects as: it owns nothing and does not bypass row security. */
export const APP_ROLE = { name: 'filelayer_app', password: 'filelayer-app-test' };

/** Runs fn on a database made for this round, then drops it, whatever fn did. */
export async function freshDatabase<T>(label: string, fn: (db: { name: string; admin: pg.Pool }) => Promise<T>, max = 8): Promise<T> {
  const root = pool(urlFor('postgres'), 1);
  const name = `${label}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await root.query(`CREATE DATABASE ${name}`);
    // The roles are the server's, not the database's: made once, kept, password set every time.
    // One transaction holding an advisory lock, so files run at once do not alter the same role
    // together (Postgres answers that with XX000 "tuple concurrently updated").
    await root.query(`BEGIN; SELECT pg_advisory_xact_lock(hashtext('filelayer-real-pg-roles'));
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE.name}') THEN CREATE ROLE ${APP_ROLE.name} LOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'filelayer_maintenance') THEN CREATE ROLE filelayer_maintenance NOLOGIN; END IF;
      END $$;
      ALTER ROLE ${APP_ROLE.name} LOGIN PASSWORD '${APP_ROLE.password}'; COMMIT;`).catch(async (e) => { await root.query('ROLLBACK').catch(() => {}); throw e; });
    // The role signs in here, before the race, so a server that refuses it (28P01, a password
    // something else set on a shared server) fails the round with that cause, not as a race whose
    // request answered internal.
    const probe = new pg.Client({ connectionString: urlFor(name, APP_ROLE) });
    try { await probe.connect(); await probe.query('SELECT 1'); }
    catch (e) { throw new Error(`${APP_ROLE.name} could not sign in to ${name} (${(e as { code?: string }).code ?? 'no code'}): ${(e as Error).message}. The races did not run.`); }
    finally { await probe.end().catch(() => {}); }
  } catch (e) {
    await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await root.end(); throw e;
  }
  const admin = pool(urlFor(name), max);
  try {
    return await fn({ name, admin });
  } finally {
    await admin.end();
    await root.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await root.end();
  }
}

/** How many backends of this database are waiting on a lock now. */
export async function lockWaiters(admin: pg.Pool): Promise<number> {
  return (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0]!.n;
}

export const asDatabase = (p: pg.Pool): Database => p as unknown as Database;
