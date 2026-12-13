// Row security, the second layer for Managed (M1, with the points of 06's review of 7 December).
// One PGlite is one connection: a pool of one, reused by every request in turn.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { DiskStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { managedGrantsSql, PROJECT_TABLES, type Queryable } from '../src/schema.ts';
import { projectScoped } from '../src/project-scope.ts';

const APP = 'https://app.example';
const A = '0193a6f0-0000-7000-8000-0000000000aa';
const B = '0193a6f0-0000-7000-8000-0000000000bb';
let dir: string;
let db: PGlite;

async function as<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`SET ROLE ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec('RESET ROLE');
  }
}
const count = async (q: Queryable, table: string) => Number((await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.${table}`)).rows[0]!.n);

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fl-rls-'));
  db = new PGlite();
  await migrate(db);
  await db.exec(`CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN; CREATE ROLE filelayer_bypass NOLOGIN BYPASSRLS;`);
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
  for (const sql of managedGrantsSql('filelayer_bypass', 'filelayer_maintenance')) await db.query(sql);
  await db.query('INSERT INTO filelayer.project (id) VALUES ($1), ($2)', [A, B]);
});

after(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

function core(projectId: string) {
  const scoped = projectScoped(db, projectId, { strict: true });
  const c = new Core({ database: scoped, storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy' });
  const handle = createFetchHandler(c, () => ({ user: 'ana', workspace: 'acme', role: 'member' }));
  return { scoped, core: c, handle };
}

async function uploadThrough(h: ReturnType<typeof core>, name: string): Promise<string> {
  const create = await h.handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, size: 3, contentType: 'text/plain' }) }));
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await h.handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await h.handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(done.status, 200, await done.clone().text());
  return ((await done.json()) as { id: string }).id;
}

test('ready() as filelayer_app works; as the owner, a superuser or a BYPASSRLS role it refuses to start (06, point 4)', async () => {
  await assert.rejects(core(A).core.ready(), /owns them|bypasses row security/, 'the owner (here also superuser)');
  await as('filelayer_bypass', () => assert.rejects(core(A).core.ready(), /bypasses row security/));
  await as('filelayer_app', () => core(A).core.ready());
  assert.throws(() => new Core({ database: projectScoped(db, A), storage: new DiskStorage(dir), publicUrl: APP }), /migrations: 'deploy'/);
});

test('two projects through the handler, as filelayer_app on one reused connection', async () => {
  await as('filelayer_app', async () => {
    const a = core(A);
    const b = core(B);
    await uploadThrough(a, 'a.txt');
    await uploadThrough(b, 'b.txt');
    // The code filters by project too; these raw queries have no filter, only row security.
    for (let i = 0; i < 3; i++) {
      assert.deepEqual(await a.scoped.run(async () => (await a.scoped.query<{ name: string }>('SELECT name FROM filelayer.file')).rows.map((r) => r.name)), ['a.txt']);
      assert.deepEqual(await b.scoped.run(async () => (await b.scoped.query<{ name: string }>('SELECT name FROM filelayer.file')).rows.map((r) => r.name)), ['b.txt']);
    }
    const listed = await b.handle(new Request(`${APP}/api/filelayer/files`));
    assert.deepEqual(((await listed.json()) as { files: { name: string }[] }).files.map((f) => f.name), ['b.txt']);
    await a.core.jobs.run();
    await b.core.jobs.run();
  });
});

test('after a transaction that set the project, the same connection with none set reads zero rows, without an error (06, point 1)', async () => {
  await as('filelayer_app', async () => {
    const a = core(A);
    assert.ok((await a.scoped.run(() => count(a.scoped, 'file'))) > 0);
    for (const t of ['file', 'workspace', 'project', 'upload_session', 'audit_event']) assert.equal(await count(db, t), 0, t);
  });
  assert.ok((await count(db, 'file')) >= 2, 'the owner still sees every row');
});

test('with A set, rows of B can be neither written nor moved to (06, point 2)', async () => {
  await as('filelayer_app', async () => {
    const a = core(A);
    await a.scoped.run(async () => {
      await assert.rejects(a.scoped.transaction!((tx) => tx.query(`INSERT INTO filelayer.workspace (id, project_id, external_id) VALUES (gen_random_uuid(), $1, 'w')`, [B])), /row-level security/);
      await assert.rejects(a.scoped.transaction!((tx) => tx.query('UPDATE filelayer.workspace SET project_id = $1', [B])), /row-level security/);
      await assert.rejects(a.scoped.transaction!((tx) => tx.query('INSERT INTO filelayer.project (id) VALUES ($1)', ['0193a6f0-0000-7000-8000-0000000000cc'])), /row-level security/);
      // B's rows are not there to change.
      const r = await a.scoped.query(`UPDATE filelayer.file SET name = 'x' WHERE project_id = $1 RETURNING id`, [B]);
      assert.equal(r.rows.length, 0);
    });
  });
});

test('every table with project_id has row security and a FOR ALL policy with a check (06, point 3)', async () => {
  const tables = (await db.query<{ t: string; rls: boolean }>(
    `SELECT c.relname AS t, c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'filelayer' AND c.relkind = 'r'
        AND (EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped) OR c.relname = 'project')
      ORDER BY 1`)).rows;
  assert.deepEqual(tables.map((r) => r.t), [...PROJECT_TABLES].sort());
  const policies = (await db.query<{ t: string; cmd: string; qual: string | null; check: string | null }>(
    `SELECT tablename AS t, cmd, qual, with_check AS check FROM pg_policies WHERE schemaname = 'filelayer' AND policyname = 'filelayer_project'`)).rows;
  for (const { t, rls } of tables) {
    assert.ok(rls, `${t}: row security is on`);
    const p = policies.find((x) => x.t === t);
    assert.ok(p, `${t}: has the policy`);
    assert.equal(p!.cmd, 'ALL', t);
    assert.match(p!.qual ?? '', /NULLIF/, `${t}: USING`);
    assert.match(p!.check ?? '', /NULLIF/, `${t}: WITH CHECK`);
  }
  const others = (await db.query<{ t: string }>(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'filelayer'`)).rows.map((r) => r.t).filter((t) => !tables.some((x) => x.t === t));
  assert.deepEqual(others, ['schema_version'], 'no other table holds customer rows');
});

test('no SECURITY DEFINER function, and no unique index across projects on a value the customer chooses (06)', async () => {
  const definers = (await db.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'filelayer' AND p.prosecdef`)).rows;
  assert.deepEqual(definers, []);
  // A unique index is scoped when it includes project_id or a column that is ours and unique per
  // project already (workspace_id, file_id), or is on a value we generate (id, secret_hash).
  const scoped = new Set(['project_id', 'workspace_id', 'file_id']);
  const ours = new Set(['id', 'secret_hash', 'version']);
  const idx = (await db.query<{ t: string; i: string; cols: string[] }>(
    `SELECT t.relname AS t, i.relname AS i, array_agg(a.attname::text ORDER BY a.attnum) AS cols
       FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(x.indkey)
      WHERE n.nspname = 'filelayer' AND x.indisunique GROUP BY 1, 2`)).rows;
  assert.ok(idx.length > 5);
  for (const { t, i, cols } of idx) {
    const ok = cols.some((c) => scoped.has(c)) || (cols.length === 1 && ours.has(cols[0]!));
    assert.ok(ok, `${t}.${i} (${cols.join(', ')}) is unique across projects`);
  }
});

test('the maintenance role can list project ids and nothing else (06)', async () => {
  await as('filelayer_maintenance', async () => {
    const ids = (await db.query<{ id: string }>('SELECT id FROM filelayer.project')).rows.map((r) => r.id);
    assert.ok(ids.includes(A) && ids.includes(B));
    await assert.rejects(db.query('SELECT * FROM filelayer.project'), /permission denied/);
    await assert.rejects(db.query('SELECT id FROM filelayer.file'), /permission denied/);
    await assert.rejects(db.query('DELETE FROM filelayer.project'), /permission denied/);
  });
});

test('a query outside a request is logged, and still runs with its project set (06, point 5)', async () => {
  const logged: string[] = [];
  await as('filelayer_app', async () => {
    const scoped = projectScoped(db, A, { log: (m) => logged.push(m) });
    assert.ok((await count(scoped, 'file')) > 0);
    await scoped.run(() => count(scoped, 'file'));
    // strict, as the service and the rest of this battery run it: refused, not run.
    const strict = projectScoped(db, A, { strict: true, log: (m) => logged.push(m) });
    await assert.rejects(count(strict, 'file'), /outside a request's transaction \(strict\)/);
    await assert.rejects(strict.transaction!((tx) => tx.query('SELECT 1')), /strict/);
    assert.ok((await strict.run(() => count(strict, 'file'))) > 0);
  });
  assert.equal(logged.length, 1);
  assert.match(logged[0]!, /outside a request's transaction/);
});

test('a role that can become the owner, a superuser or a BYPASSRLS role is refused too (R1)', async () => {
  // An owner that is not a superuser, so only the ownership check can catch it.
  const owner = (await db.query<{ o: string }>("SELECT tableowner AS o FROM pg_tables WHERE schemaname = 'filelayer' AND tablename = 'job'")).rows[0]!.o;
  await db.exec('CREATE ROLE filelayer_jobs_owner NOLOGIN; ALTER TABLE filelayer.job OWNER TO filelayer_jobs_owner; CREATE ROLE filelayer_owners NOLOGIN; GRANT filelayer_jobs_owner TO filelayer_owners; GRANT filelayer_owners TO filelayer_app');
  try {
    await as('filelayer_app', () => assert.rejects(core(A).core.ready(), /owns them/));
  } finally {
    await db.exec(`REVOKE filelayer_owners FROM filelayer_app; DROP ROLE filelayer_owners; ALTER TABLE filelayer.job OWNER TO ${owner}; DROP ROLE filelayer_jobs_owner`);
  }
  await db.exec('CREATE ROLE filelayer_skips NOLOGIN BYPASSRLS; GRANT filelayer_skips TO filelayer_app');
  try {
    await as('filelayer_app', () => assert.rejects(core(A).core.ready(), /bypasses row security/));
  } finally {
    await db.exec('REVOKE filelayer_skips FROM filelayer_app; DROP ROLE filelayer_skips');
  }
  await as('filelayer_app', () => core(A).core.ready());
});

test('two transactions started at once in one request run one after the other (N42)', async () => {
  await as('filelayer_app', async () => {
    const a = core(A);
    const names = await a.scoped.run(async () => {
      const results = await Promise.allSettled([
        a.scoped.transaction!(async (tx) => {
          await tx.query(`INSERT INTO filelayer.workspace (id, project_id, external_id) VALUES (gen_random_uuid(), $1, 'n42-fails')`, [A]);
          await new Promise((r) => setTimeout(r, 20));
          throw new Error('first fails');
        }),
        a.scoped.transaction!((tx) => tx.query(`INSERT INTO filelayer.workspace (id, project_id, external_id) VALUES (gen_random_uuid(), $1, 'n42-kept')`, [A])),
      ]);
      assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled']);
      return (await a.scoped.query<{ e: string }>("SELECT external_id AS e FROM filelayer.workspace WHERE external_id LIKE 'n42-%'")).rows.map((r) => r.e);
    });
    assert.deepEqual(names, ['n42-kept'], 'the second one is kept; only the first is undone');
  });
});

test('the app role cannot write schema_version, and can touch no table without a policy (N43)', async () => {
  await as('filelayer_app', async () => {
    await assert.rejects(db.query('INSERT INTO filelayer.schema_version (version) VALUES (99)'), /permission denied/);
    await assert.rejects(db.query('DELETE FROM filelayer.schema_version'), /permission denied/);
    assert.ok((await db.query('SELECT version FROM filelayer.schema_version')).rows.length > 0, 'it may read it');
  });
  const open = (await db.query<{ t: string; rls: boolean; policy: boolean; writes: boolean }>(
    `SELECT c.relname AS t, c.relrowsecurity AS rls,
            EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'filelayer' AND p.tablename = c.relname AND p.policyname = 'filelayer_project') AS policy,
            (has_table_privilege('filelayer_app', c.oid, 'INSERT') OR has_table_privilege('filelayer_app', c.oid, 'UPDATE') OR has_table_privilege('filelayer_app', c.oid, 'DELETE')) AS writes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'filelayer' AND c.relkind = 'r' AND has_table_privilege('filelayer_app', c.oid, 'SELECT')`)).rows;
  for (const r of open) {
    if (r.t === 'schema_version') assert.equal(r.writes, false, 'schema_version: read only');
    else assert.ok(r.rls && r.policy, `${r.t}: the app can use it, so it needs row security and the policy`);
  }
});

test("ready() commits on its own: a first request that fails does not undo it", async () => {
  await as('filelayer_app', async () => {
    const pid = '0193a6f0-0000-7000-8000-0000000000dd';
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO filelayer.project (id) VALUES ($1)', [pid]);
    await db.exec('SET ROLE filelayer_app');
    const fresh = core(pid);
    // A first request that gets past ready() and then fails: an id of another project's file.
    const other = await uploadThrough(core(A), 'elsewhere.txt');
    const bad = await fresh.handle(new Request(`${APP}/api/filelayer/files/${other}`));
    assert.equal(bad.status, 404);
    await uploadThrough(fresh, 'after-a-failed-first.txt');
  });
});

// Audit in Managed (B, 10 Dec): a refusal ends the request with an error and its transaction rolls
// back; the refusal's row must still be there, once, with the request's id.
const deny = async (q: Queryable, projectId: string) => (await q.query<{ action: string; reason: string; request_id: string | null; actor_id: string | null }>(
  `SELECT action, reason, request_id, actor_id FROM filelayer.audit_event WHERE project_id = $1 AND decision = 'deny' ORDER BY id`, [projectId])).rows;

test('Managed keeps every refusal in the audit, once, with its request id, even from an actor its own request created', async () => {
  await as('filelayer_app', async () => {
    const c = new Core({ database: projectScoped(db, B, { strict: true }), storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy' });
    // A viewer never seen before: their workspace and actor are created in the request that is refused.
    const handle = createFetchHandler(c, () => ({ user: 'vic-new', workspace: 'never-seen', role: 'viewer' }));
    const answer = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x.txt', size: 3, contentType: 'text/plain' }) }));
    assert.equal(answer.status, 403);
    const id = answer.headers.get('x-request-id');
    assert.ok(id);
    const scoped = projectScoped(db, B);
    const rows = await scoped.run(() => deny(scoped, B));
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.deepEqual({ action: rows[0]!.action, reason: rows[0]!.reason, request_id: rows[0]!.request_id }, { action: 'upload.create', reason: 'role_too_low', request_id: id });
    assert.ok(rows[0]!.actor_id, 'the actor, created again after the rollback');
    // A second refusal, and an allowed call in between: still one row per refusal.
    const member = createFetchHandler(c, () => ({ user: 'vic-new', workspace: 'never-seen', role: 'member' }));
    assert.equal((await member(new Request(`${APP}/api/filelayer/files`))).status, 200);
    assert.equal((await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'y.txt', size: 3, contentType: 'text/plain' }) }))).status, 403);
    assert.equal((await scoped.run(() => deny(scoped, B))).length, 2);
  });
});

test('Managed: jobs.run as the app role leaves the audit trail to the service, whatever auditRetention says', async () => {
  await as('filelayer_app', async () => {
    const c = new Core({ database: projectScoped(db, A, { strict: true }), storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy', settings: { auditRetention: '30d' } });
    await c.ready();
    const scoped = projectScoped(db, A);
    await scoped.run(() => scoped.query(`INSERT INTO filelayer.audit_event (project_id, action, decision, recorded_at) VALUES ($1, 'probe-old', 'allow', now() - interval '400 days')`, [A]));
    // As the owner (the trigger stops the app role): the longer values seen are a week old.
    await db.exec('RESET ROLE');
    await db.query(`ALTER TABLE filelayer.audit_retention_seen DISABLE TRIGGER audit_retention_seen_forward`);
    await db.query(`UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '8 days' WHERE value <> '30d'`);
    await db.query(`ALTER TABLE filelayer.audit_retention_seen ENABLE TRIGGER audit_retention_seen_forward`);
    await db.exec('SET ROLE filelayer_app');
    const r = await c.jobs.run();
    assert.equal(r.audit, 0);
    assert.equal((await scoped.run(() => scoped.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'probe-old'`))).rows[0]!.n, 1);
  });
});

test('AU-3 in Managed: an attempt from another workspace is written to the file\'s workspace after the request, as external', async () => {
  await as('filelayer_app', async () => {
    const owner = projectScoped(db, A, { strict: true });
    const c = new Core({ database: owner, storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy' });
    const mine = createFetchHandler(c, () => ({ user: 'au3-ana', workspace: 'au3-b', role: 'member' }));
    const fileId = await uploadThrough({ scoped: owner, core: c, handle: mine }, 'b.txt');
    const outside = createFetchHandler(c, () => ({ user: 'au3-out', workspace: 'au3-a', role: 'member' }));
    assert.equal((await outside(new Request(`${APP}/api/filelayer/files/${fileId}`))).status, 404);
    const rows = (await owner.run(() => owner.query<{ ws: string; actor_id: string | null; external: boolean; file_id: string | null }>(
      `SELECT w.external_id AS ws, e.actor_id, e.external, e.file_id FROM filelayer.audit_event e JOIN filelayer.workspace w ON w.id = e.workspace_id WHERE e.action = 'file.get' AND e.decision = 'deny' AND w.external_id IN ('au3-a', 'au3-b') ORDER BY w.external_id`))).rows;
    assert.deepEqual(rows.map((r) => [r.ws, r.actor_id === null, r.external, r.file_id !== null]), [['au3-a', false, false, false], ['au3-b', true, true, true]]);
  });
});

test('AB-2: the app role cannot remove or rewrite the audit key or the retention values seen; last_seen only moves forward', async () => {
  await as('filelayer_app', async () => {
    const c = new Core({ database: projectScoped(db, B, { strict: true }), storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy', settings: { auditRetention: '365d' } });
    await c.ready();
    const scoped = projectScoped(db, B);
    const run = (sql: string) => scoped.run(() => scoped.query(sql));
    for (const sql of ['DELETE FROM filelayer.audit_retention_seen', 'DELETE FROM filelayer.project_secret', "UPDATE filelayer.project_secret SET audit_key = 'x'",
      "UPDATE filelayer.audit_retention_seen SET value = '30d'", 'TRUNCATE filelayer.audit_retention_seen', 'TRUNCATE filelayer.project_secret']) {
      await assert.rejects(run(sql), /permission denied/, sql);
    }
    await assert.rejects(run(`UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '30 days'`), /only moves last_seen forward/);
    await run('UPDATE filelayer.audit_retention_seen SET last_seen = now()');
    // The core itself keeps working: a second start renews last_seen.
    await new Core({ database: projectScoped(db, B, { strict: true }), storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy', settings: { auditRetention: '365d' } }).ready();
  });
});

test('the audit trail is append-only for the app role: no UPDATE, DELETE or TRUNCATE', async () => {
  await as('filelayer_app', async () => {
    const scoped = projectScoped(db, B);
    await scoped.run(async () => {
      await scoped.query(`INSERT INTO filelayer.audit_event (project_id, action, decision) VALUES ($1, 'probe', 'allow')`, [B]);
    });
    for (const sql of ['UPDATE filelayer.audit_event SET reason = $2 WHERE project_id = $1', 'DELETE FROM filelayer.audit_event WHERE project_id = $1']) {
      await assert.rejects(scoped.run(() => scoped.query(sql, sql.startsWith('UPDATE') ? [B, 'rewritten'] : [B])), /permission denied/, sql.split(' ')[0]);
    }
    await assert.rejects(scoped.run(() => scoped.query('TRUNCATE filelayer.audit_event')), /permission denied/);
  });
});
