// N275. When a file is purged, its name and the people who touched it go: the name becomes PURGED_NAME,
// the metadata is emptied, and the owner, who trashed it, who made each version, who made or holds each
// grant and the upload sessions are dropped. What is left is ids: the audit trail and the file's row,
// which the purge keeps so a link to it answers as gone. The actor row, the person's identity, stays
// while other files or memberships use it: account deletion is a separate procedure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate, PURGED_NAME } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });
let db0: PGlite | undefined;
const one = async <T>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]!;

async function selfHosted() {
  const db = new PGlite();
  await migrate(db);
  const core = new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'purge-forgets-signing-secret' });
  db0 = db;
  return { db, core, handle: createFetchHandler(core, resolve) };
}

async function upload(handle: (r: Request) => Promise<Response>, name: string, complete = true): Promise<string> {
  const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, size: 3, contentType: 'text/plain' }) }));
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  // As if the caller had sent an Idempotency-Key: the key and the request's hash are the caller's.
  await db0!.query(`UPDATE filelayer.upload_session SET idempotency_key = $1, request_hash = 'h' WHERE id = (SELECT id FROM filelayer.upload_session ORDER BY created_at DESC, id DESC LIMIT 1)`, [`idem-${name}`]);
  if (!complete) return u.id;
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(done.status, 200, await done.clone().text());
  return u.id;
}

type Left = { name: string; metadata: unknown; owner_id: string | null; trashed_by: string | null; versions_by: number; sessions: number; grants_naming: number };
const left = (db: PGlite, fileId: string) => one<Left>(db,
  `SELECT f.name, f.metadata, f.owner_id, f.trashed_by,
          (SELECT count(*)::int FROM filelayer.file_version v WHERE v.file_id = f.id AND v.created_by IS NOT NULL) AS versions_by,
          (SELECT count(*)::int FROM filelayer.upload_session u WHERE u.file_id = f.id AND (u.idempotency_key IS NOT NULL OR u.request_hash IS NOT NULL)) AS sessions,
          (SELECT count(*)::int FROM filelayer."grant" g WHERE g.file_id = f.id
              AND (g.subject_actor_id IS NOT NULL OR g.created_by IS NOT NULL OR g.idempotency_key IS NOT NULL OR g.request_hash IS NOT NULL)) AS grants_naming
     FROM filelayer.file f WHERE f.id = $1`, [fileId]);

test('a purged file keeps neither its name nor anyone who touched it; a file not purged keeps everything (N275)', async () => {
  const { db, core, handle } = await selfHosted();
  await upload(handle, 'contrato-ana-garcia.pdf');
  await upload(handle, 'kept.txt');
  const f = await one<{ id: string; workspace_id: string; project_id: string; owner_id: string }>(db, `SELECT id, workspace_id, project_id, owner_id FROM filelayer.file WHERE name = 'contrato-ana-garcia.pdf'`);
  const kept = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'kept.txt'`);
  // A grant to a person and one already revoked, both made by the owner with an idempotency key, and metadata.
  for (const revoked of [false, true]) {
    await db.query(
      `INSERT INTO filelayer."grant" (id, project_id, workspace_id, file_id, subject_type, subject_actor_id, capabilities, created_by, idempotency_key, request_hash, revoked_at, revoke_reason)
       VALUES (gen_random_uuid(), $1, $2, $3, 'actor', $4, ARRAY['read'], $4, $5, 'hash', $6, $7)`,
      [f.project_id, f.workspace_id, f.id, f.owner_id, `key-${revoked}`, revoked ? new Date() : null, revoked ? 'by_owner' : null]);
  }
  await db.query(`UPDATE filelayer.file SET metadata = '{"client":"Ana Garcia"}', state = 'trashed', trashed_at = now(), trashed_by = owner_id, purge_after = now() - interval '1 hour' WHERE id = $1`, [f.id]);
  const before = await left(db, f.id);
  assert.ok(before.owner_id && before.trashed_by && before.versions_by === 1 && before.sessions === 1 && before.grants_naming === 2, JSON.stringify(before));

  assert.equal((await core.jobs.run()).purged, 1);

  assert.deepEqual(await left(db, f.id), { name: PURGED_NAME, metadata: {}, owner_id: null, trashed_by: null, versions_by: 0, sessions: 0, grants_naming: 0 });
  const reasons = (await db.query<{ revoke_reason: string }>(`SELECT revoke_reason FROM filelayer."grant" WHERE file_id = $1 ORDER BY revoke_reason`, [f.id])).rows.map((r) => r.revoke_reason);
  assert.deepEqual(reasons, ['by_owner', 'file_purged'], 'a grant revoked before keeps its reason; the open one is revoked by the purge');
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.audit_event WHERE file_id = $1 AND action = 'file.purge'`, [f.id])).n, 1, 'the purge is still recorded, by id');
  const k = await left(db, kept.id);
  assert.equal(k.name, 'kept.txt');
  assert.equal(k.owner_id, f.owner_id);
  assert.equal(k.versions_by, 1);
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.actor WHERE id = $1`, [f.owner_id])).n, 1, 'the actor row stays: another file is theirs');
});

test('an upload that expired unfinished is purged the same way: no name, no owner, no session (N275)', async () => {
  const { db, core, handle } = await selfHosted();
  await upload(handle, 'nomina-diciembre.pdf', false);
  const f = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'nomina-diciembre.pdf'`);
  await db.query(`UPDATE filelayer.file SET metadata = '{"employee":"Luis"}' WHERE id = $1`, [f.id]);
  await db.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 minute'`);
  assert.equal((await core.jobs.run()).expired, 1);
  assert.deepEqual(await left(db, f.id), { name: PURGED_NAME, metadata: {}, owner_id: null, trashed_by: null, versions_by: 0, sessions: 0, grants_naming: 0 });
  assert.equal((await one<{ state: string }>(db, `SELECT state FROM filelayer.file WHERE id = $1`, [f.id])).state, 'purged');
  assert.equal((await one<{ state: string }>(db, `SELECT state FROM filelayer.upload_session WHERE file_id = $1`, [f.id])).state, 'expired', 'the session stays, so uploads.get still answers expired');
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.audit_event WHERE file_id = $1 AND action = 'upload.expire'`, [f.id])).n, 1, 'the expiry is still recorded, by id');
});

/** A file purged the way 1.0.0-alpha.3 purged it: state 'purged', name, metadata, owner and the rest left in place. */
async function purgedTheOldWay(db: PGlite, handle: (r: Request) => Promise<Response>, name: string): Promise<string> {
  await upload(handle, name);
  const f = await one<{ id: string; project_id: string; workspace_id: string; owner_id: string }>(db, `SELECT id, project_id, workspace_id, owner_id FROM filelayer.file WHERE name = $1`, [name]);
  await db.query(
    `INSERT INTO filelayer."grant" (id, project_id, workspace_id, file_id, subject_type, subject_actor_id, capabilities, created_by, idempotency_key, request_hash, revoked_at, revoke_reason)
     VALUES (gen_random_uuid(), $1, $2, $3, 'actor', $4, ARRAY['read'], $4, $5, 'hash', now(), 'file_purged')`, [f.project_id, f.workspace_id, f.id, f.owner_id, `k-${name}`]);
  await db.query(`UPDATE filelayer.file SET state = 'purged', current_version_id = NULL, metadata = '{"who":"Ana"}', trashed_by = owner_id, trashed_at = now(), purge_after = now() - interval '2 days' WHERE id = $1`, [f.id]);
  await db.query(`UPDATE filelayer.file_version SET state = 'purged' WHERE file_id = $1`, [f.id]);
  return f.id;
}
const auditCount = async (db: PGlite) => (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.audit_event`)).n;

test('files purged before this version are cleaned by jobs.run, only those: a live file and a trashed one are untouched (N275, 06 condition 3)', async () => {
  const { db, core, handle } = await selfHosted();
  await upload(handle, 'live.txt');
  await upload(handle, 'in-trash.txt');
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), trashed_by = owner_id, purge_after = now() + interval '30 days', metadata = '{"k":1}' WHERE name = 'in-trash.txt'`);
  const old = await purgedTheOldWay(db, handle, 'old-contract.pdf');
  const live = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'live.txt'`);
  const trash = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'in-trash.txt'`);
  const liveBefore = await left(db, live.id);
  const trashBefore = await left(db, trash.id);
  const audit = await auditCount(db);

  const r = await core.jobs.run();
  assert.equal(r.purged, 0, 'nothing new was due');
  assert.deepEqual(await left(db, old), { name: PURGED_NAME, metadata: {}, owner_id: null, trashed_by: null, versions_by: 0, sessions: 0, grants_naming: 0 });
  assert.deepEqual(await left(db, live.id), liveBefore, 'a live file keeps everything');
  assert.deepEqual(await left(db, trash.id), trashBefore, 'a trashed file not yet due keeps everything, restore can still give it back');
  assert.equal(await auditCount(db), audit, 'the cleaning records nothing in the audit trail');
});

test('the cleaning goes by batches up to limit and ends: a cleaned file is not picked again, a store that always refuses does not hold it up (N275, 06 condition 2)', async () => {
  const { db, core, handle } = await selfHosted();
  const ids = [];
  for (const n of ['a.pdf', 'b.pdf', 'c.pdf']) ids.push(await purgedTheOldWay(db, handle, n));
  // One of them still has bytes the store refuses to delete, for ever.
  await db.query(`UPDATE filelayer.file_version SET state = 'ready' WHERE file_id = $1`, [ids[0]]);
  const storage = (core as unknown as { storage: { delete: (k: string) => Promise<void> } }).storage;
  storage.delete = async () => { throw new Error('the store refuses'); };
  const still = async () => (await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file WHERE state = 'purged' AND name <> $1`, [PURGED_NAME])).n;

  const first = await core.jobs.run({ limit: 2 });
  assert.equal(await still(), 1, 'two cleaned in the first call');
  assert.equal(first.more, true, 'more says there is cleaning left');
  const second = await core.jobs.run({ limit: 2 });
  assert.equal(await still(), 0);
  assert.equal(second.more, false, 'the last batch was not full: done, even with the refused delete');
  const updated = (await db.query<{ updated_at: Date }>(`SELECT updated_at FROM filelayer.file WHERE id = ANY($1::uuid[]) ORDER BY id`, [ids])).rows.map((x) => x.updated_at.getTime());
  const third = await core.jobs.run({ limit: 2 });
  assert.equal(third.more, false);
  assert.deepEqual((await db.query<{ updated_at: Date }>(`SELECT updated_at FROM filelayer.file WHERE id = ANY($1::uuid[]) ORDER BY id`, [ids])).rows.map((x) => x.updated_at.getTime()), updated, 'nothing is written again');
});

test('two jobs.run at once clean each old file once, with no error and nothing in the audit trail (N275, 06 condition 4; PGlite interleaves statements, it does not hold row locks in parallel)', async () => {
  const { db, core, handle } = await selfHosted();
  for (const n of ['p.pdf', 'q.pdf', 'r.pdf', 's.pdf']) await purgedTheOldWay(db, handle, n);
  const audit = await auditCount(db);
  const [x, y] = await Promise.all([core.jobs.run({ limit: 3 }), core.jobs.run({ limit: 3 })]);
  assert.ok(x && y);
  assert.equal((await one<{ n: number }>(db, `SELECT count(*)::int AS n FROM filelayer.file WHERE state = 'purged' AND name <> $1`, [PURGED_NAME])).n, 0);
  assert.equal(await auditCount(db), audit);
});

test('the purge itself forgets, not the cleaning after it: with limit 1 the cleaning goes to an older file, and the new one is clean anyway (N275, 06 condition 1)', async () => {
  const { db, core, handle } = await selfHosted();
  const old = await purgedTheOldWay(db, handle, 'older.pdf');
  await upload(handle, 'due-now.pdf');
  const due = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'due-now.pdf'`);
  await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), trashed_by = owner_id, purge_after = now() - interval '1 hour' WHERE id = $1`, [due.id]);
  assert.ok(old < due.id, 'ids are in creation order, so the cleaning picks the older file first');
  assert.equal((await core.jobs.run({ limit: 1 })).purged, 1);
  assert.equal((await left(db, old)).name, PURGED_NAME, 'the cleaning took the older file');
  assert.deepEqual(await left(db, due.id), { name: PURGED_NAME, metadata: {}, owner_id: null, trashed_by: null, versions_by: 0, sessions: 0, grants_naming: 0 });
});

// N329 (06): an upload that ends unfinished, by an abort or by a complete that finds it expired, left
// a file 'uploading' with its name and owner for ever: jobs.run closed only open sessions and the
// cleaning above took only purged files.

const vstate = async (db: PGlite, fileId: string) => (await one<{ state: string }>(db, `SELECT state FROM filelayer.file_version WHERE file_id = $1`, [fileId])).state;
const fileState = async (db: PGlite, fileId: string) => (await one<{ state: string }>(db, `SELECT state FROM filelayer.file WHERE id = $1`, [fileId])).state;
const abort = (handle: (r: Request) => Promise<Response>, uploadId: string) => handle(new Request(`${APP}/api/filelayer/uploads/${uploadId}`, { method: 'DELETE' }));
const clean = { name: PURGED_NAME, metadata: {}, owner_id: null, trashed_by: null, versions_by: 0, sessions: 0, grants_naming: 0 };

test('a cancelled upload purges its file at once and forgets its name and person; the bytes go with it (N329)', async () => {
  const { db, core, handle } = await selfHosted();
  const uploadId = await upload(handle, 'cancelled-ana-garcia.pdf', false);
  const f = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'cancelled-ana-garcia.pdf'`);
  assert.equal((await abort(handle, uploadId)).status, 204);
  assert.equal(await fileState(db, f.id), 'purged');
  assert.deepEqual(await left(db, f.id), clean);
  assert.equal((await one<{ state: string }>(db, `SELECT state FROM filelayer.upload_session WHERE file_id = $1`, [f.id])).state, 'aborted', 'the session stays, closed');
  assert.equal(await vstate(db, f.id), 'purged', 'the store deleted the bytes, so nothing is left for jobs.run');
  const r = await core.jobs.run();
  assert.equal(r.bytesRemoved + r.storeFailures, 0, 'jobs.run has nothing to remove');
  assert.equal((await abort(handle, uploadId)).status, 409, 'a second abort is late, as before');
});

test('a cancelled upload whose bytes the store refuses: the file is still forgotten, and jobs.run removes the bytes later (N329, 3)', async () => {
  const { db, core, handle } = await selfHosted();
  const uploadId = await upload(handle, 'refused.pdf', false);
  const f = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'refused.pdf'`);
  const storage = (core as unknown as { storage: { delete: (k: string) => Promise<void> } }).storage;
  const real = storage.delete.bind(storage);
  storage.delete = async () => { throw new Error('the store refuses'); };
  assert.ok((await abort(handle, uploadId)).status >= 500, 'the store failure is the answer');
  assert.deepEqual(await left(db, f.id), clean, 'forgotten in the same statement that closed the upload');
  assert.equal(await vstate(db, f.id), 'pending', 'the bytes are not known to be gone');
  storage.delete = real;
  assert.equal((await core.jobs.run()).bytesRemoved, 1);
  assert.equal(await vstate(db, f.id), 'purged');
});

test('files left uploading by an upload closed before this version are purged and forgotten by jobs.run; an open upload is not touched (N329, 2 and 4)', async () => {
  const { db, core, handle } = await selfHosted();
  // Closed the way alpha.3 closed them: the session 'aborted' (an abort) or 'expired' (a complete
  // that found it late), the file left 'uploading' with everything in it.
  await upload(handle, 'old-cancelled.pdf', false);
  await upload(handle, 'old-late.pdf', false);
  await upload(handle, 'still-open.pdf', false);
  const id = async (n: string) => (await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = $1`, [n])).id;
  const [cancelled, late, open] = [await id('old-cancelled.pdf'), await id('old-late.pdf'), await id('still-open.pdf')];
  await db.query(`UPDATE filelayer.upload_session SET state = 'aborted', closed_at = now() WHERE file_id = $1`, [cancelled]);
  await db.query(`UPDATE filelayer.upload_session SET state = 'expired', closed_at = now() WHERE file_id = $1`, [late]);
  const openBefore = await left(db, open);
  const audit = await auditCount(db);
  await core.jobs.run();
  for (const f of [cancelled, late]) {
    assert.equal(await fileState(db, f), 'purged');
    assert.deepEqual(await left(db, f), clean);
  }
  assert.equal(await fileState(db, open), 'uploading');
  assert.deepEqual(await left(db, open), openBefore, 'an upload that can still complete keeps everything');
  assert.equal(await auditCount(db), audit, 'no audit event for the cleaning');
  assert.equal((await core.jobs.run()).bytesRemoved, 2, 'the next run removes what their versions held');
  for (const f of [cancelled, late]) assert.equal(await vstate(db, f), 'purged');
  assert.equal(await vstate(db, open), 'pending');
});

test('a complete that finds the upload expired: jobs.run purges and forgets the file it left (N329, 06\'s path)', async () => {
  const { db, core, handle } = await selfHosted();
  const uploadId = await upload(handle, 'late-ana-garcia.pdf', false);
  const f = await one<{ id: string }>(db, `SELECT id FROM filelayer.file WHERE name = 'late-ana-garcia.pdf'`);
  await db.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 minute'`);
  const late = await handle(new Request(`${APP}/api/filelayer/uploads/${uploadId}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  assert.equal(late.status, 410);
  await core.jobs.run();
  assert.equal(await fileState(db, f.id), 'purged');
  assert.deepEqual(await left(db, f.id), clean);
});

test('an old purged file with nothing left but its metadata is cleaned too (06: the metadata condition had no test)', async () => {
  const { db, core, handle } = await selfHosted();
  const fid = await purgedTheOldWay(db, handle, 'meta-only.pdf');
  await db.query(`UPDATE filelayer.file SET name = $2, owner_id = NULL, trashed_by = NULL, metadata = '{"client":"Ana"}' WHERE id = $1`, [fid, PURGED_NAME]);
  await db.query(`UPDATE filelayer.file_version SET created_by = NULL WHERE file_id = $1`, [fid]);
  await db.query(`UPDATE filelayer."grant" SET subject_actor_id = NULL, created_by = NULL, idempotency_key = NULL, request_hash = NULL WHERE file_id = $1`, [fid]);
  await db.query(`UPDATE filelayer.upload_session SET idempotency_key = NULL, request_hash = NULL WHERE file_id = $1`, [fid]);
  await core.jobs.run();
  assert.deepEqual(await left(db, fid), clean);
});
