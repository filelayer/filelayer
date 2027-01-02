// auditRetention (W51 B, review AU-1 of 06): at least 30 days; a shorter value applies only once no
// longer one was seen for 7 days; every change is an event; the cut is by the database's clock; one
// project's jobs never remove another's events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory } from '../src/index.ts';
import { Core } from '../src/core.ts';

const resolveActor = () => ({ user: 'ana', workspace: 'acme', role: 'owner' as const });
const core = (db: PGlite, auditRetention: string | null, projectId?: string, auditRetentionCapDays?: number) =>
  new Core({ database: db, storage: memory(), publicUrl: 'http://app.test', settings: { auditRetention }, ...(projectId ? { projectId } : {}), ...(auditRetentionCapDays !== undefined ? { auditRetentionCapDays } : {}) });

async function oldEvent(c: Core, days: number, by: 'recorded' | 'occurred' = 'recorded'): Promise<string> {
  await c.ready();
  await c.audit(null, 'file.get', 'allow', { workspaceId: null });
  const id = (await c.db.query<{ id: string }>('SELECT max(id)::text AS id FROM filelayer.audit_event WHERE project_id = $1', [c.projectId])).rows[0]!.id;
  await c.db.query(`UPDATE filelayer.audit_event SET ${by}_at = now() - make_interval(days => $2) WHERE id = $1`, [id, days]);
  return id;
}
/** Moves seen retention values back in time, as the owner with the forward-only trigger off (tests only). */
async function age(db: PGlite, sql: string, params: unknown[] = []): Promise<void> {
  await db.query('ALTER TABLE filelayer.audit_retention_seen DISABLE TRIGGER audit_retention_seen_forward');
  try { await db.query(sql, params); } finally { await db.query('ALTER TABLE filelayer.audit_retention_seen ENABLE TRIGGER audit_retention_seen_forward'); }
}
const exists = async (c: Core, id: string) => (await c.db.query('SELECT 1 FROM filelayer.audit_event WHERE id = $1', [id])).rows.length === 1;

test('auditRetention below 30 days, or not in days, is refused when the instance is made', () => {
  for (const bad of ['1s', '29d', '720h', '30', '0d', 30]) {
    assert.throws(() => filelayer({ database: new PGlite(), storage: memory(), publicUrl: 'http://app.test', resolveActor, settings: { auditRetention: bad as never } }),
      (e: { code?: string; message?: string }) => e.code === 'invalid_argument' && /auditRetention/.test(e.message ?? ''), String(bad));
  }
  for (const good of ['30d', '365d', null]) filelayer({ database: new PGlite(), storage: memory(), publicUrl: 'http://app.test', resolveActor, settings: { auditRetention: good } });
});

test('null keeps every event; a window removes only what the database recorded before it', async () => {
  const db = new PGlite();
  const keep = core(db, null);
  const ancient = await oldEvent(keep, 4000);
  assert.equal((await keep.jobs.run()).audit, 0);
  assert.ok(await exists(keep, ancient));
  // A process clock far behind does not make a fresh row old: the cut is recorded_at.
  const thirty = core(db, '30d');
  await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '8 days'`);
  const backdated = await oldEvent(thirty, 400, 'occurred');
  const fresh = await oldEvent(thirty, 29);
  const old = await oldEvent(thirty, 31);
  await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '8 days' WHERE value <> '30d'`);
  const r = await thirty.jobs.run();
  assert.ok(r.audit >= 2, JSON.stringify(r));
  assert.ok(await exists(thirty, backdated), 'occurred_at long ago, recorded now: kept');
  assert.ok(await exists(thirty, fresh));
  assert.ok(!(await exists(thirty, old)));
  assert.ok(!(await exists(thirty, ancient)));
});

test('a shorter window waits 7 days, and switching back and forth does not bring it closer', async () => {
  const db = new PGlite();
  const long = core(db, '365d');
  const e = await oldEvent(long, 60);
  await long.jobs.run();
  const short = core(db, '30d');
  assert.equal((await short.jobs.run()).audit, 0, 'the day it changes, 365d still holds');
  assert.ok(await exists(short, e));
  // Six days later, back to 365d and again to 30d: 365d was seen within the week, nothing goes.
  await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = last_seen - interval '6 days'`);
  await core(db, '365d').jobs.run();
  await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = last_seen - interval '6 days'`);
  assert.equal((await core(db, '30d').jobs.run()).audit, 0, '365d was seen 6 days ago');
  assert.ok(await exists(short, e));
  // A week with nothing longer: now it applies.
  await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '8 days' WHERE value = '365d'`);
  assert.ok((await core(db, '30d').jobs.run()).audit >= 1);
  assert.ok(!(await exists(short, e)));
});

test('every change of auditRetention is an event with the old and new values, of no workspace', async () => {
  const db = new PGlite();
  await core(db, null).ready();
  await core(db, '90d').ready();
  await core(db, '90d').ready();
  await core(db, '30d').ready();
  await core(db, null).ready();
  const r = (await db.query<{ reason: string; workspace_id: string | null }>(`SELECT reason, workspace_id FROM filelayer.audit_event WHERE action = 'audit.retention' ORDER BY id`)).rows;
  // 90d new, 30d new; back to null moves no window (none was seen this week): no event (N46).
  assert.deepEqual(r.map((x) => x.reason), ['from:null to:90d', 'from:90d to:30d']);
  assert.ok(r.every((x) => x.workspace_id === null));
});

test('one project\'s jobs never remove another project\'s events', async () => {
  const db = new PGlite();
  const a = core(db, '30d', '00000000-0000-7000-8000-00000000000a');
  const b = core(db, null, '00000000-0000-7000-8000-00000000000b');
  const theirs = await oldEvent(b, 400);
  const ours = await oldEvent(a, 400);
  await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '8 days' WHERE value <> '30d'`);
  await a.jobs.run();
  assert.ok(!(await exists(a, ours)));
  assert.ok(await exists(b, theirs), 'project B keeps its events');
});

test('processes that alternate two values already seen write no event each time they start (N46)', async () => {
  const db = new PGlite();
  for (const v of ['365d', '30d', '365d', '30d', '365d', '30d']) await core(db, v).ready();
  const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'audit.retention'`)).rows[0]!.n;
  assert.equal(n, 2, 'one per new value; the window in force (365d) never moved');
});

test('the plan\'s window (auditRetentionCapDays) caps the setting, never under 30 days (AB-1)', async () => {
  for (const [setting, cap, expected] of [[null, 30, 30], ['365d', 30, 30], ['30d', 90, 30], ['365d', 90, 90]] as const) {
    const db = new PGlite();
    const c = core(db, setting, undefined, cap);
    const inside = await oldEvent(c, expected - 1);
    const outside = await oldEvent(c, expected + 1);
    await age(db, `UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '8 days' WHERE value <> $1`, [setting ?? 'none']);
    await c.jobs.run();
    assert.ok(await exists(c, inside), `${setting} capped at ${cap}: an event ${expected - 1} days old stays`);
    assert.ok(!(await exists(c, outside)), `${setting} capped at ${cap}: an event ${expected + 1} days old goes`);
  }
  assert.throws(() => core(new PGlite(), null, undefined, 29), /at least 30/);
});
