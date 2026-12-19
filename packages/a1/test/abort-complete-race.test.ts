// N219: an abort that crosses a completed upload must not delete the finished file's bytes.
//
// uploads.abort reads the session (sees 'open'), then in a transaction runs
//   UPDATE upload_session SET state='aborted' WHERE id=$1 AND state='open'
// and then deletes the object from storage. If a uploads.complete commits between the read and the
// UPDATE, the UPDATE changes no row -- the session is already 'completed' -- but the delete used to
// run anyway and erased a ready file's bytes. The fix deletes only when the UPDATE claimed the row.
//
// The race is made exact here: db.query is wrapped so that the first time abort's own SELECT of the
// session returns, a real complete() is run to commit 'completed' before abort continues. With the
// bug the downloaded bytes are gone; with the fix they are intact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, DiskStorage, type ActorContext } from '../src/index.ts';

const APP = 'http://app.test';
const actorFromHeaders = (request: Request): ActorContext | null => {
  const user = request.headers.get('x-test-user');
  const workspace = request.headers.get('x-test-workspace');
  if (!user || !workspace) return null;
  return { user, workspace, role: 'member' };
};
const AS = { 'x-test-user': 'ana', 'x-test-workspace': 'org_1' };

test('abort that crosses a completed upload keeps the finished file (N219)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'filelayer-n219-'));
  const db = new PGlite();
  const fl = filelayer({ database: db, storage: new DiskStorage(dir), publicUrl: APP, signingSecret: 'n219-secret-key-32-characters-long', resolveActor: actorFromHeaders });
  await fl.ready();
  const mount = fl.options.mount;
  const fetchJson = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { ...AS, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
    const r = await fl.handlers.fetch(new Request(`${APP}${mount}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
    const text = await r.text();
    return { status: r.status, json: text && r.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null };
  };

  try {
    const bytes = new Uint8Array(64).map((_, i) => (i * 31 + 7) & 0xff);
    const created = await fetchJson('POST', '/uploads', { name: 'a.pdf', size: bytes.length, contentType: 'application/pdf' });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.strategy, 'single');
    const uploadId: string = created.json.id;

    // The bytes reach storage; the session stays open (no complete yet).
    const put = created.json.put as { url: string; headers: Record<string, string> };
    const putRes = await fl.handlers.fetch(new Request(put.url, { method: 'PUT', headers: put.headers, body: bytes }));
    assert.equal(putRes.status, 200);

    // Arm the race: the first time abort's SELECT of this upload returns, complete() commits first.
    const realQuery = db.query.bind(db);
    let completed = false;
    (db as unknown as { query: unknown }).query = async (text: string, params?: unknown[]) => {
      const res = await realQuery(text, params as never);
      if (!completed && typeof text === 'string' && /FROM filelayer\.upload_session u\s+JOIN filelayer\.file_version/.test(text)) {
        completed = true;
        (db as unknown as { query: unknown }).query = realQuery; // disarm before the reentrant complete
        const done = await fetchJson('POST', `/uploads/${uploadId}/complete`);
        assert.equal(done.status, 200, `complete in the race: ${JSON.stringify(done.json)}`);
      }
      return res;
    };

    const aborted = await fetchJson('DELETE', `/uploads/${uploadId}`);
    assert.ok(completed, 'the race did not fire; the abort SELECT was not seen');
    assert.equal(aborted.status, 204, `abort: ${JSON.stringify(aborted.json)}`);

    // The file completed, so its bytes must still be there. The bug deleted them.
    const fileId: string = (await fetchJson('GET', `/uploads/${uploadId}`)).json.fileId;
    const got = await fl.handlers.fetch(new Request(`${APP}${mount}/files/${fileId}/content`, { method: 'GET', headers: AS }));
    assert.equal(got.status, 200, 'the completed file is gone: abort deleted a finished file (N219)');
    assert.deepEqual(new Uint8Array(await got.arrayBuffer()), bytes);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
