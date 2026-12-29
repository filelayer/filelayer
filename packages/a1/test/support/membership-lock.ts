// The membership row a request records (06, 29 Dec 2026). Every call records the role the app asserts
// for its actor. It was one INSERT ... ON CONFLICT DO UPDATE ... WHERE, and Postgres locks the row such
// an action meets even when its WHERE is false and nothing is updated. In a request that is one
// transaction (projectScoped, as in Managed) the lock lasted to the COMMIT, so the same user's calls at
// once ran one after another, each behind the other's storage calls.
//
// membershipRecorded runs anywhere (the suite runs it on PGlite): what is recorded for an unchanged, a
// changed and a withdrawn role. membershipUnlocked needs a Postgres with several connections: request
// A of an actor stops with its transaction open after recording, and request B of the same actor must
// finish without waiting for it; and two first assertions in a workspace with different roles, one
// waiting on the other's insert, must leave the role of the one that ended last.
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/index.ts';
import { Core, migrate } from '../../src/core.ts';
import { projectScoped } from '../../src/project-scope.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import type { Database } from '../../src/db.ts';

const P = '0193a6f0-0000-7000-8000-00000000a0c1';
type Role = 'viewer' | 'member' | 'admin' | 'owner';
type Q = { query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> };

async function setUp(admin: Database, app: () => Promise<Database>) {
  await migrate(admin);
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await admin.query(sql);
  await admin.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [P]);
  const scoped = projectScoped(await app(), P, { strict: true });
  const core = new Core({ database: scoped, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'membership-lock-secret-32-chars!!', migrations: 'deploy' });
  const assert_ = (user: string, workspace: string, role: Role | null, during?: () => Promise<void>) =>
    core.inRequest(async () => { await core.principal({ user, workspace, role }); if (during) await during(); });
  // Read with the project set, as the app's role: on PGlite admin and app are one connection under SET ROLE.
  const membership = async (user: string, workspace: string) => (await scoped.run(() => (scoped as unknown as Q).query<{ role: string; source: string; asserted_at: string }>(
    `SELECT m.role, m.source, m.asserted_at::text FROM filelayer.membership m JOIN filelayer.actor a ON a.id = m.actor_id JOIN filelayer.workspace w ON w.id = m.workspace_id
     WHERE a.external_id = $1 AND w.external_id = $2`, [user, workspace]))).rows[0];
  return { assert_, membership, scoped };
}

/** What is recorded: an unchanged role writes nothing, a changed one is written, a null one removes it. */
export async function membershipRecorded(admin: Database, app: () => Promise<Database>): Promise<void> {
  const { assert_, membership, scoped } = await setUp(admin, app);
  await assert_('rec', 'org_rec', 'member');
  const first = await membership('rec', 'org_rec');
  assert.deepEqual([first?.role, first?.source], ['member', 'asserted']);
  await new Promise((r) => setTimeout(r, 5));
  await assert_('rec', 'org_rec', 'member');
  assert.equal((await membership('rec', 'org_rec'))?.asserted_at, first!.asserted_at, 'the same role again writes nothing');
  await assert_('rec', 'org_rec', 'admin');
  const changed = await membership('rec', 'org_rec');
  assert.equal(changed?.role, 'admin');
  assert.notEqual(changed?.asserted_at, first!.asserted_at);
  await scoped.run(() => (scoped as unknown as Q).query(`UPDATE filelayer.membership SET source = 'legacy'`));
  await assert_('rec', 'org_rec', 'admin');
  assert.equal((await membership('rec', 'org_rec'))?.source, 'asserted', 'a legacy row asserted again becomes asserted');
  await assert_('rec', 'org_rec', null);
  assert.equal(await membership('rec', 'org_rec'), undefined, 'a null role removes the membership');
}

const within = <T>(p: Promise<T>, ms: number) => Promise.race([p.then(() => 'done' as const), new Promise<'waited'>((r) => setTimeout(() => r('waited'), ms))]);

/**
 * Real Postgres only (PGlite runs one transaction at a time). app() must give a pool of at least 3
 * connections. Returns what each case saw, for the run's log.
 */
export async function membershipUnlocked(admin: Database, app: () => Promise<Database>, label = 'r'): Promise<string[]> {
  const { assert_, membership } = await setUp(admin, app);
  const seen: string[] = [];
  const ws = `org_${label}`;

  // 1. Unchanged membership: B of the same actor does not wait for A's open transaction.
  await assert_('ana', ws, 'member');
  let recorded!: () => void; const aRecorded = new Promise<void>((r) => { recorded = r; });
  let release!: () => void; const held = new Promise<void>((r) => { release = r; });
  const a = assert_('ana', ws, 'member', async () => { recorded(); await held; });
  await aRecorded;
  const b = assert_('ana', ws, 'member');
  const outcome = await within(b, 2000);
  release(); await a; await b;
  assert.equal(outcome, 'done', 'request B of the same actor waited on request A, whose membership did not change');
  seen.push('unchanged:no-wait');

  // 2. First assertion of an existing actor in an existing workspace, twice at once with different
  // roles: B's insert waits on A's, A commits, and B's role is the one recorded.
  await assert_('bea', `${ws}_other`, 'member');
  await assert_('cid', `${ws}_new`, 'member');
  let recorded2!: () => void; const aRecorded2 = new Promise<void>((r) => { recorded2 = r; });
  let release2!: () => void; const held2 = new Promise<void>((r) => { release2 = r; });
  const a2 = assert_('bea', `${ws}_new`, 'member', async () => { recorded2(); await held2; });
  await aRecorded2;
  const b2 = assert_('bea', `${ws}_new`, 'admin');
  const early = await within(b2, 300);
  assert.equal(early, 'waited', 'B gives way at the membership index until A ends');
  release2(); await a2; await b2;
  const m = await membership('bea', `${ws}_new`);
  assert.deepEqual([m?.role, m?.source], ['admin', 'asserted'], 'the role of the request that ended last is recorded');
  seen.push('first-twice:last-role');
  return seen;
}
