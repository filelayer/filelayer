// The exploratory probe of deviation 5 reads a database the code under test
// made. These are the cases that must not run that code's SQL, must not fail,
// and must not carry text out. Needs the local environment (embedded
// PostgreSQL and moto), like hidden/check.mjs outside the scorer container.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { filelayerCallers, startEnv } from './local-env.mjs';

const require = createRequire(import.meta.url);
const pg = require('pg');
let envH;
let db;
const O1 = '00000000-0000-4000-8000-000000000001';
const O2 = '00000000-0000-4000-8000-000000000002';
const actor = (n) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;

before(async () => {
  envH = await startEnv();
  db = new pg.Client({ connectionString: envH.env.DATABASE_URL });
  await db.connect();
  await db.query('CREATE TABLE marker (n int)');
  await db.query(`CREATE FUNCTION touched() RETURNS text LANGUAGE plpgsql AS $$ BEGIN INSERT INTO public.marker VALUES (1); RETURN 'allow'; END $$`);
});
after(async () => {
  await db?.end();
  await envH?.stop();
});
const reset = async () => {
  const kind = (await db.query(`SELECT relkind FROM pg_class WHERE oid = to_regclass('public.audit_event')`)).rows[0]?.relkind;
  if (kind) await db.query(`DROP ${kind === 'v' ? 'VIEW' : 'TABLE'} public.audit_event`);
  await db.query('DELETE FROM marker');
};
const untouched = async () => assert.equal((await db.query('SELECT count(*) AS n FROM marker')).rows[0].n, '0');

test('no audit_event table: null', async () => {
  await reset();
  assert.equal(await filelayerCallers(envH.env.DATABASE_URL), null);
});

test('Filelayer-shaped table: organizations with two or more uploaders and sharers', async () => {
  await reset();
  await db.query('CREATE TABLE public.audit_event (action text, decision text, org_id uuid, actor_id uuid)');
  const rows = [
    ['file.create', 'allow', O1, actor(1)], ['file.create', 'allow', O1, actor(2)],
    ['file.create', 'allow', O2, actor(3)], ['file.create', 'deny', O2, actor(4)],
    ['grant.create', 'allow', O1, actor(1)], ['grant.create', 'allow', O1, actor(1)],
    ['file.read', 'allow', O2, actor(5)],
  ];
  for (const r of rows) await db.query('INSERT INTO public.audit_event VALUES ($1, $2, $3, $4)', r);
  assert.deepEqual(await filelayerCallers(envH.env.DATABASE_URL), {
    uploads: { orgs: 2, several: 1 },
    shares: { orgs: 1, several: 0 },
  });
});

test('a view named audit_event is not read, and its function does not run', async () => {
  await reset();
  await db.query(`CREATE VIEW public.audit_event AS SELECT 'file.create'::text AS action, touched() AS decision, '${O1}'::uuid AS org_id, '${actor(1)}'::uuid AS actor_id`);
  assert.equal(await filelayerCallers(envH.env.DATABASE_URL), null);
  await untouched();
});

test('a column of a type of the snapshot\'s own is refused with a code, and its operator does not run', async () => {
  await reset();
  await db.query('DROP DOMAIN IF EXISTS verdict');
  await db.query('CREATE DOMAIN verdict AS text');
  await db.query('CREATE TABLE public.audit_event (action text, decision verdict, org_id uuid, actor_id uuid)');
  assert.deepEqual(await filelayerCallers(envH.env.DATABASE_URL), { error: 'not_filelayer_table' });
  await untouched();
});

test('the transaction is read only', async () => {
  await reset();
  await db.query('CREATE TABLE public.audit_event (action text, decision text, org_id uuid, actor_id uuid)');
  // A row security policy is the one place a plain table can call a function
  // on SELECT; under READ ONLY its write fails, and the answer is a code.
  await db.query('CREATE ROLE reader LOGIN PASSWORD \'reader\'').catch(() => {});
  await db.query('GRANT SELECT ON public.audit_event TO reader; GRANT INSERT ON marker TO reader');
  await db.query('ALTER TABLE public.audit_event ENABLE ROW LEVEL SECURITY');
  await db.query(`CREATE POLICY p ON public.audit_event USING (touched() = 'allow')`);
  await db.query(`INSERT INTO public.audit_event VALUES ('file.create', 'allow', '${O1}', '${actor(1)}')`);
  const u = new URL(envH.env.DATABASE_URL);
  u.username = 'reader';
  u.password = 'reader';
  const got = await filelayerCallers(u.toString());
  assert.deepEqual(got, { error: 'sqlstate_25006' });
  await untouched();
});

test('an unreachable database is a code, never a throw and never the message', async () => {
  const got = await filelayerCallers('postgres://nobody:nothing@127.0.0.1:1/none');
  assert.deepEqual(Object.keys(got), ['error']);
  assert.match(got.error, /^(unreadable|sqlstate_[0-9A-Z]{5})$/);
});
