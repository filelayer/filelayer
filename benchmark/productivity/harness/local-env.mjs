/**
 * The environment one run's server gets: an empty PostgreSQL database, an
 * S3-compatible object store with one private bucket, and the variables in
 * REQUIREMENTS.md. Used by the harness for every run and by the reference
 * checks, so both arms meet the same services.
 *
 *   PostgreSQL: embedded-postgres (a real PostgreSQL binary), one per run.
 *   S3: moto's server mode (`pip install "moto[server]"`), a widely used S3
 *   emulator that accepts what the AWS SDKs send by default, checksums and
 *   chunked uploads included.
 *
 * startEnv() returns { env, stop } where env holds the variables for the
 * server under test, without PORT.
 *
 * With PRODBENCH_PG_ADMIN_URL and PRODBENCH_S3_URL set (the scorer container,
 * where PostgreSQL and moto are containers of their own), startEnv() uses
 * those servers instead, with a new database and a new bucket each call.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { START_MS } from '../hidden/bounds.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const requireCore = createRequire(join(HERE, '..', 'package.json'));

export const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

export async function waitFor(url, ms = 30_000) {
  const until = Date.now() + ms;
  for (;;) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      /* not yet */
    }
    if (Date.now() > until) throw new Error(`not ready after ${ms} ms: ${url}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function externalEnv() {
  const { default: pg } = await import(requireCore.resolve('pg'));
  const tag = randomBytes(6).toString('hex');
  const database = `app_${tag}`;
  // The snapshot gets a role of its own that owns its database and is not a
  // superuser. The probes below use the superuser, whose reserved connections
  // a snapshot that leaks connections cannot take (cold review of 1bba1d8,
  // N-I8): a leaking implementation fails its checks, it does not make the
  // scorer look broken.
  const role = `app_${tag}`;
  const admin = new pg.Client({ connectionString: process.env.PRODBENCH_PG_ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${role}'`);
  await admin.query(`CREATE DATABASE ${database} OWNER ${role}`);
  await admin.end();
  const s3Url = process.env.PRODBENCH_S3_URL.replace(/\/$/, '');
  const bucket = `documents-${tag}`;
  const made = await fetch(`${s3Url}/${bucket}`, { method: 'PUT' });
  if (made.status !== 200) throw new Error(`could not create the bucket: ${made.status}`);
  const url = new URL(process.env.PRODBENCH_PG_ADMIN_URL);
  url.pathname = `/${database}`;
  const probeUrl = url.toString();
  url.username = role;
  url.password = role;
  return {
    probeUrl,
    env: {
      DATABASE_URL: url.toString(),
      S3_ENDPOINT: s3Url,
      S3_REGION: 'us-east-1',
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: 'benchmark',
      S3_SECRET_ACCESS_KEY: 'benchmark-secret',
      ADMIN_TOKEN: randomBytes(24).toString('hex'),
    },
    async stop() {},
  };
}

export async function startEnv() {
  if (process.env.PRODBENCH_PG_ADMIN_URL && process.env.PRODBENCH_S3_URL) return externalEnv();
  const { default: EmbeddedPostgres } = await import(requireCore.resolve('embedded-postgres'));
  const dir = mkdtempSync(join(tmpdir(), 'prodbench-pg-'));
  const pgPort = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: dir, user: 'postgres', password: 'postgres', port: pgPort, persistent: false, onLog: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('app');

  const s3Port = await freePort();
  const moto = spawn('moto_server', ['-H', '127.0.0.1', '-p', String(s3Port)], { stdio: 'ignore' });
  const s3Url = `http://127.0.0.1:${s3Port}`;
  await waitFor(`${s3Url}/`);
  const bucket = 'documents';
  const made = await fetch(`${s3Url}/${bucket}`, { method: 'PUT' });
  if (made.status !== 200) throw new Error(`could not create the bucket: ${made.status}`);

  const env = {
    DATABASE_URL: `postgres://postgres:postgres@127.0.0.1:${pgPort}/app`,
    S3_ENDPOINT: s3Url,
    S3_REGION: 'us-east-1',
    S3_BUCKET: bucket,
    S3_ACCESS_KEY_ID: 'benchmark',
    S3_SECRET_ACCESS_KEY: 'benchmark-secret',
    ADMIN_TOKEN: randomBytes(24).toString('hex'),
  };
  return {
    env,
    async stop() {
      moto.kill('SIGTERM');
      await pg.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Are the services themselves up? Asked by the scorer before and after a
 * snapshot is scored, so that a PostgreSQL or moto that failed is recorded as
 * the scorer's failure (the task is invalid) and never as the agent's.
 */
export async function probeEnv(env, probeUrl = env.DATABASE_URL) {
  const { default: pg } = await import(requireCore.resolve('pg'));
  const db = new pg.Client({ connectionString: probeUrl, connectionTimeoutMillis: 10_000 });
  try {
    await db.connect();
    await db.query('SELECT 1');
  } catch (e) {
    return `postgres: ${e.message}`;
  } finally {
    await db.end().catch(() => {});
  }
  try {
    const r = await fetch(`${env.S3_ENDPOINT}/${env.S3_BUCKET}`, { signal: AbortSignal.timeout(10_000) });
    if (r.status !== 200) return `s3: the bucket answered ${r.status}`;
  } catch (e) {
    return `s3: ${e.message}`;
  }
  return null;
}

/**
 * EXPLORATORY, NEVER SCORED (PREREG.md, deviation 5): who the snapshot called
 * Filelayer as. Read from Filelayer's own audit trail in the snapshot's
 * database after the checks: of the organizations in which Filelayer allowed
 * an upload (`file.create`), in how many did two or more distinct Filelayer
 * actors upload; and the same for a share (`grant.create`).
 *
 * The database was made by the code under test, so it is read as that code
 * could read it and no further: with the snapshot's own role (`url` is the
 * DATABASE_URL the snapshot was given, never the scorer's superuser), in a
 * READ ONLY transaction, with only pg_catalog on the search path, and only if
 * `public.audit_event` is an ordinary table (not a view, whose definition
 * could call a function) whose four columns have the built-in types Filelayer
 * gives them (so no operator of the snapshot's is used). It never fails a
 * scoring and never carries text from the database out: the answer is the
 * counts, null (no such table), or a short fixed code in `error`.
 */
export async function filelayerCallers(url) {
  let db = null;
  try {
    const { default: pg } = await import(requireCore.resolve('pg'));
    db = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 10_000 });
    db.on('error', () => {});
    await db.connect();
    await db.query('BEGIN TRANSACTION READ ONLY');
    await db.query('SET LOCAL search_path = pg_catalog');
    const cols = await db.query(
      `SELECT a.attname AS name, t.typname AS type, n.nspname AS schema
         FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace cn ON cn.oid = c.relnamespace
         JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
         JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
        WHERE cn.nspname = 'public' AND c.relname = 'audit_event' AND c.relkind = 'r'
          AND a.attname IN ('action', 'decision', 'org_id', 'actor_id')`);
    if (cols.rows.length === 0) return null;
    const want = { action: 'text', decision: 'text', org_id: 'uuid', actor_id: 'uuid' };
    const ok = cols.rows.length === 4 && cols.rows.every((r) => r.schema === 'pg_catalog' && want[r.name] === r.type);
    if (!ok) return { error: 'not_filelayer_table' };
    const r = await db.query(
      `SELECT action, count(*) AS orgs, count(*) FILTER (WHERE n >= 2) AS several FROM (
         SELECT action, org_id, count(DISTINCT actor_id) AS n FROM public.audit_event
          WHERE decision = 'allow' AND action IN ('file.create', 'grant.create')
            AND org_id IS NOT NULL AND actor_id IS NOT NULL
          GROUP BY action, org_id) x GROUP BY action`);
    const of = (action) => {
      const row = r.rows.find((x) => x.action === action);
      const int = (v) => (Number.isSafeInteger(Number(v)) ? Number(v) : 0);
      return { orgs: int(row?.orgs), several: int(row?.several) };
    };
    return { uploads: of('file.create'), shares: of('grant.create') };
  } catch (e) {
    // A code, never the message: the message of a database error can quote
    // what the database holds.
    return { error: /^[0-9A-Z]{5}$/.test(String(e?.code)) ? `sqlstate_${e.code}` : 'unreadable' };
  } finally {
    await db?.end().catch(() => {});
  }
}

/** Start the implementation in `dir` with `npm start`; resolves once /health answers. */
export async function startServer(dir, env, { log = () => {} } = {}) {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn('npm', ['start', '--silent'], {
    cwd: dir,
    // Only what npm needs and the contract's variables: the code under test is
    // untrusted and must not see the harness's environment.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env, PORT: String(port), BASE_URL: baseUrl },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Its own process group: npm does not always pass a signal on to the
    // server it started, and an orphaned server keeps the scorer alive.
    detached: true,
  });
  child.stdout.on('data', (d) => log(String(d)));
  child.stderr.on('data', (d) => log(String(d)));
  await waitFor(`${baseUrl}/health`, START_MS);
  return {
    baseUrl,
    adminToken: env.ADMIN_TOKEN,
    stop: () =>
      new Promise((r) => {
        const group = (sig) => {
          try {
            process.kill(-child.pid, sig);
          } catch {
            /* already gone */
          }
        };
        if (child.exitCode !== null || child.signalCode !== null) {
          group('SIGKILL');
          return r();
        }
        child.once('exit', () => {
          group('SIGKILL');
          r();
        });
        group('SIGTERM');
        setTimeout(() => group('SIGKILL'), 3000).unref();
      }),
  };
}
