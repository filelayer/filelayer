// N313. A shared link that exists and is refused leaves a link.download deny in its file's workspace,
// with why, so "who tried after I revoked it?" has an answer. The visitor's answer does not change
// (the same 404), nothing of the visitor's is kept, anyone can send a dead link again and again so
// it is recorded about once per link and reason an hour (06's conditions), and a HEAD or an unknown
// secret writes nothing. Self-hosted writes it in the request; Managed (a project-scoped database, one transaction
// per request that the 404 rolls back) writes it after the transaction, with the other refusals.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { DiskStorage, MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { managedGrantsSql } from '../src/schema.ts';
import { projectScoped } from '../src/project-scope.ts';

const APP = 'https://app.example';
const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });
type Handle = (r: Request) => Promise<Response>;
type Row = { action: string; decision: string; reason: string | null; actor_id: string | null; request_id: string | null; file_id: string | null; grant_id: string | null; workspace_id: string | null };

async function upload(handle: Handle): Promise<string> {
  const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', size: 3, contentType: 'text/plain' }) }));
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(done.status, 200, await done.clone().text());
  return ((await done.json()) as { id: string }).id;
}

async function share(handle: Handle, fileId: string, body: Record<string, unknown> = {}): Promise<{ id: string; url: string }> {
  const r = await handle(new Request(`${APP}/api/filelayer/files/${fileId}/shares`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expiresIn: '7d', ...body }) }));
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()) as { id: string; url: string };
}

const withoutId = (body: string) => body.replace(/"requestId":"req_[^"]+"/, '"requestId":"-"');
const headersOf = (r: Response) => { const h: [string, string][] = []; r.headers.forEach((v, k) => h.push([k, v])); return h; };
/** What a visitor can compare between two answers: status, body, and every header but the request's own id and date. */
const seen = async (r: Response) => ({ status: r.status, body: withoutId(await r.text()), headers: headersOf(r).filter(([k]) => k !== 'x-request-id' && k !== 'date').sort() });
const hourAgo = (db: { query: PGlite['query'] }) => db.query(`UPDATE filelayer.audit_event SET recorded_at = now() - interval '61 minutes'`);
const open = (handle: Handle, url: string, method: 'GET' | 'HEAD' = 'GET') => handle(new Request(url, { method, redirect: 'manual', headers: { 'user-agent': 'Visitor/1.0', 'x-forwarded-for': '203.0.113.7' } }));
const linkRows = async (q: { query: PGlite['query'] }) =>
  (await q.query<Row>(`SELECT action, decision, reason, actor_id, request_id, file_id::text, grant_id::text, workspace_id::text FROM filelayer.audit_event WHERE action = 'link.download' ORDER BY id`)).rows;

async function selfHosted() {
  const db = new PGlite();
  await migrate(db);
  const core = new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'link-denials-signing-secret' });
  return { db, handle: createFetchHandler(core, resolve) as Handle };
}

test('each refused link writes one deny with its reason in the file\'s workspace; the visitor gets exactly what a secret with no link gets (N313)', async () => {
  const { db, handle } = await selfHosted();
  const fileId = await upload(handle);
  const file = (await db.query<{ id: string; workspace_id: string }>(`SELECT id::text, workspace_id::text FROM filelayer.file`)).rows[0]!;
  const unknown = await seen(await open(handle, `${APP}/api/filelayer/l/${'A'.repeat(43)}`));
  assert.equal(unknown.status, 404);

  const revoked = await share(handle, fileId);
  assert.equal((await handle(new Request(`${APP}/api/filelayer/shares/${revoked.id}`, { method: 'DELETE' }))).status, 204);
  const expired = await share(handle, fileId);
  await db.query(`UPDATE filelayer."grant" SET expires_at = now() - interval '1 second' WHERE id = (SELECT id FROM filelayer."grant" ORDER BY created_at DESC, id DESC LIMIT 1)`);
  const usedUp = await share(handle, fileId, { maxDownloads: 1 });
  assert.equal((await open(handle, usedUp.url)).status < 400, true, 'the one download is allowed');

  for (const link of [revoked, expired, usedUp]) assert.deepEqual(await seen(await open(handle, link.url)), unknown, 'status, body and headers of a secret that matches no link');
  const rows = await linkRows(db);
  assert.deepEqual(rows.map((r) => [r.decision, r.reason]), [['allow', null], ['deny', 'link_revoked'], ['deny', 'link_expired'], ['deny', 'link_used_up']]);
  for (const r of rows.slice(1)) {
    assert.equal(r.workspace_id, file.workspace_id);
    assert.equal(r.file_id, file.id);
    assert.ok(r.grant_id);
    assert.equal(r.actor_id, null);
    assert.equal(r.request_id, null, 'no request id: it leads to the app\'s logs, which have the address');
  }
  const all = JSON.stringify((await db.query(`SELECT * FROM filelayer.audit_event WHERE decision = 'deny'`)).rows);
  assert.doesNotMatch(all, /203\.0\.113\.7|Visitor\/1\.0/, 'nothing of the visitor\'s');
});

test('a trashed file\'s link reads as file_trashed, also after a restore, then file_purged; a HEAD and an unknown secret write nothing (N313)', async () => {
  const { db, handle } = await selfHosted();
  const fileId = await upload(handle);
  const link = await share(handle, fileId);
  assert.equal((await handle(new Request(`${APP}/api/filelayer/files/${fileId}`, { method: 'DELETE' }))).status, 204);
  assert.equal((await open(handle, link.url, 'HEAD')).status, 404);
  assert.equal((await open(handle, `${APP}/api/filelayer/l/${'B'.repeat(43)}`)).status, 404);
  assert.deepEqual(await linkRows(db), [], 'HEAD and an unknown secret leave nothing');
  assert.equal((await open(handle, link.url)).status, 404);
  assert.equal((await handle(new Request(`${APP}/api/filelayer/files/${fileId}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).status, 200);
  await hourAgo(db);
  assert.equal((await open(handle, link.url)).status, 404, 'restored, the link stays revoked by the trash');
  await hourAgo(db);
  // Purged, as jobs.run leaves it: the file's row stays, with no version.
  await db.query(`UPDATE filelayer.file SET state = 'purged', current_version_id = NULL`);
  assert.equal((await open(handle, link.url)).status, 404);
  assert.deepEqual((await linkRows(db)).map((r) => r.reason), ['file_trashed', 'file_trashed', 'file_purged']);
});

test('200 attempts in a row and 20 at once leave one row per link and reason; an hour later, another (N313)', async () => {
  const { db, handle } = await selfHosted();
  const fileId = await upload(handle);
  const a = await share(handle, fileId);
  const b = await share(handle, fileId);
  for (const s of [a, b]) assert.equal((await handle(new Request(`${APP}/api/filelayer/shares/${s.id}`, { method: 'DELETE' }))).status, 204);
  for (let i = 0; i < 200; i++) assert.equal((await open(handle, a.url)).status, 404);
  const together = await Promise.all(Array.from({ length: 20 }, () => open(handle, b.url)));
  assert.ok(together.every((r) => r.status === 404));
  assert.deepEqual((await linkRows(db)).map((r) => r.reason), ['link_revoked', 'link_revoked'], 'one for a, one for b');
  // Two minutes later: still within the hour.
  await db.query(`UPDATE filelayer.audit_event SET recorded_at = now() - interval '2 minutes'`);
  assert.equal((await open(handle, a.url)).status, 404);
  assert.equal((await linkRows(db)).length, 2);
  await hourAgo(db);
  assert.equal((await open(handle, a.url)).status, 404);
  assert.equal((await linkRows(db)).length, 3);
});

test('600 events in between, within the hour: the next attempt writes one more row, not 600 (N313, 06)', async () => {
  const { db, handle } = await selfHosted();
  const fileId = await upload(handle);
  const link = await share(handle, fileId);
  assert.equal((await handle(new Request(`${APP}/api/filelayer/shares/${link.id}`, { method: 'DELETE' }))).status, 204);
  assert.equal((await open(handle, link.url)).status, 404);
  await db.query(`INSERT INTO filelayer.audit_event (project_id, workspace_id, action, decision, file_id)
                  SELECT project_id, workspace_id, 'file.get', 'allow', id FROM filelayer.file, generate_series(1, 600)`);
  for (let i = 0; i < 50; i++) assert.equal((await open(handle, link.url)).status, 404);
  assert.deepEqual((await linkRows(db)).map((r) => r.reason), ['link_revoked', 'link_revoked'], 'past the 500 latest rows, one more, then the limit holds again');
});

test('a link held by another attempt writes nothing; a row that cannot be written is a 500 self-hosted, as any refusal (N313)', async () => {
  const { db, handle } = await selfHosted();
  const fileId = await upload(handle);
  const link = await share(handle, fileId);
  assert.equal((await handle(new Request(`${APP}/api/filelayer/shares/${link.id}`, { method: 'DELETE' }))).status, 204);
  const unknown = await seen(await open(handle, `${APP}/api/filelayer/l/${'C'.repeat(43)}`));
  // The link's lock held by another attempt: this one does not write. (PGlite is one session, where
  // an advisory lock is re-entrant, so the other attempt is a database whose try answers false.)
  const busy = { query: (sql: string, params?: unknown[]) => db.query(sql.replace('pg_try_advisory_xact_lock(', 'false AND pg_try_advisory_xact_lock('), params) };
  const held = new Core({ database: busy as never, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'link-denials-signing-secret' });
  assert.deepEqual(await seen(await open(createFetchHandler(held, resolve) as Handle, link.url)), unknown);
  assert.deepEqual(await linkRows(db), []);
  // A trail that refuses the row: self-hosted, a 500, as for any refusal it cannot record (06 accepts it).
  await db.exec(`CREATE FUNCTION public.no_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit is down'; END $$;
                 CREATE TRIGGER no_audit BEFORE INSERT ON filelayer.audit_event FOR EACH ROW EXECUTE FUNCTION public.no_audit();`);
  assert.equal((await open(handle, link.url)).status, 500);
});

test('Managed: under the app\'s restricted role and row security, the deny survives the request\'s rollback, once, and only its project sees it (N313)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fl-n313-'));
  const db = new PGlite();
  try {
    await migrate(db);
    await db.exec(`CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;`);
    for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
    const P = '0193a6f0-0000-7000-8000-0000000000aa';
    const Q = '0193a6f0-0000-7000-8000-0000000000bb';
    await db.query('INSERT INTO filelayer.project (id) VALUES ($1), ($2)', [P, Q]);
    const make = (id: string) => {
      const scoped = projectScoped(db, id, { strict: true });
      const core = new Core({ database: scoped, storage: new DiskStorage(join(dir, 'store')), publicUrl: APP, signingSecret: 's-signing-secret', migrations: 'deploy' });
      return { scoped, handle: createFetchHandler(core, resolve) as Handle };
    };
    const p = make(P);
    const q = make(Q);
    await db.exec('SET ROLE filelayer_app');
    const fileId = await upload(p.handle);
    await upload(q.handle);
    const link = await share(p.handle, fileId);
    assert.equal((await p.handle(new Request(`${APP}/api/filelayer/shares/${link.id}`, { method: 'DELETE' }))).status, 204);
    for (let i = 0; i < 5; i++) assert.equal((await open(p.handle, link.url)).status, 404);
    assert.equal((await open(q.handle, link.url)).status, 404, 'another project\'s link is no link here');
    const visible = async (h: { scoped: ReturnType<typeof projectScoped> }) => h.scoped.run(async () => (await h.scoped.query<{ reason: string | null; decision: string }>(`SELECT decision, reason FROM filelayer.audit_event WHERE action = 'link.download'`)).rows);
    assert.deepEqual(await visible(p), [{ decision: 'deny', reason: 'link_revoked' }], 'once, despite five attempts');
    assert.deepEqual(await visible(q), [], 'the other project sees none of it, and wrote none');
    await db.exec('RESET ROLE');
    assert.equal((await linkRows(db)).length, 1);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
