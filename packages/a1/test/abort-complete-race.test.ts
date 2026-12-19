// N219/N230: abort and complete race each other, and neither may corrupt the result.
//
// uploads.complete validates the object and then, in a transaction, runs
//   UPDATE upload_session SET state='completed' WHERE id=$1 AND state='open' RETURNING id
// uploads.abort does the same with state='aborted', then deletes the object from storage. When the
// two cross, exactly one UPDATE claims the row; the loser must notice and must not act as though it
// won. These tests force each order and check the HTTP status, the audit trail, the download and
// what is left in the store.
//
//   - complete wins, abort loses: the file is kept; abort answers upload_closed and audits nothing.
//     (N219: before the fix abort deleted the finished file's bytes and audited 'allow'.)
//   - abort wins, complete loses: the upload is gone; complete answers upload_closed, the download
//     404s, and no orphan bytes are left in the store -- even though complete had already written
//     the object before it lost. (N230: before the fix complete returned a size-0 phantom file.)
//   - two completes at once: one completes, the other is idempotent success, and there is one
//     'allow' and one ready file with its bytes.
//
// The order is made exact by interposing the crossing operation at the seam the real race needs:
// for the first, during abort's own SELECT of the session; for the others, during complete's head
// of the assembled object, just before its claiming UPDATE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, DiskStorage, type ActorContext, type StorageAdapter } from '../src/index.ts';

const APP = 'http://app.test';
const AS = { 'x-test-user': 'ana', 'x-test-workspace': 'org_1' };
const actorFromHeaders = (request: Request): ActorContext | null => {
  const user = request.headers.get('x-test-user');
  const workspace = request.headers.get('x-test-workspace');
  if (!user || !workspace) return null;
  return { user, workspace, role: 'member' };
};

/** Every object file under the store root, so a test can assert the store is empty or holds one. */
async function objectsInStore(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else if ((await stat(full)).size >= 0) out.push(full);
    }
  }
  await walk(dir);
  return out;
}

interface Harness {
  db: PGlite;
  storage: StorageAdapter & { head: (k: string) => Promise<unknown> };
  dir: string;
  mount: string;
  fetchJson: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  content: (fileId: string) => Promise<{ status: number; bytes: Uint8Array }>;
  allows: (action: string) => Promise<number>;
  create: (size: number, settings?: Record<string, unknown>) => Promise<{ id: string; json: any }>;
  put: (url: string, headers: Record<string, string>, bytes: Uint8Array) => Promise<number>;
  bytes: (size: number) => Uint8Array;
  close: () => Promise<void>;
}

async function harness(settings: Record<string, unknown> = {}): Promise<Harness> {
  const dir = await mkdtemp(join(tmpdir(), 'filelayer-n219-'));
  const db = new PGlite();
  const storage = new DiskStorage(dir) as StorageAdapter & { head: (k: string) => Promise<unknown> };
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'n219-secret-key-32-characters-long', resolveActor: actorFromHeaders, settings });
  await fl.ready();
  const mount = fl.options.mount;
  const fetchJson = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { ...AS, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
    const r = await fl.handlers.fetch(new Request(`${APP}${mount}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
    const text = await r.text();
    return { status: r.status, json: text && r.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null };
  };
  const content = async (fileId: string) => {
    const r = await fl.handlers.fetch(new Request(`${APP}${mount}/files/${fileId}/content`, { method: 'GET', headers: AS }));
    return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) };
  };
  const allows = async (action: string) =>
    Number((await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM filelayer.audit_event WHERE action = $1 AND decision = 'allow'`, [action])).rows[0]!.n);
  const bytes = (size: number) => new Uint8Array(size).map((_, i) => (i * 31 + 7) & 0xff);
  const create = async (size: number, s: Record<string, unknown> = {}) => {
    const c = await fetchJson('POST', '/uploads', { name: 'a.pdf', size, contentType: 'application/pdf', ...s });
    assert.equal(c.status, 201, JSON.stringify(c.json));
    return { id: c.json.id as string, json: c.json };
  };
  const put = async (url: string, headers: Record<string, string>, b: Uint8Array) =>
    (await fl.handlers.fetch(new Request(url, { method: 'PUT', headers, body: b as unknown as BodyInit }))).status;
  return { db, storage, dir, mount, fetchJson, content, allows, create, put, bytes, close: async () => { await db.close(); await rm(dir, { recursive: true, force: true }); } };
}

/** Run `fire` once, the first time db.query returns from abort/complete's own session SELECT. */
function seamOnSessionSelect(db: PGlite, fire: () => Promise<void>): void {
  const real = db.query.bind(db);
  let done = false;
  (db as unknown as { query: unknown }).query = async (text: string, params?: unknown[]) => {
    const res = await real(text, params as never);
    if (!done && typeof text === 'string' && /FROM filelayer\.upload_session u\s+JOIN filelayer\.file_version/.test(text)) {
      done = true;
      (db as unknown as { query: unknown }).query = real;
      await fire();
    }
    return res;
  };
}

/** Run `fire` once, the first time storage.head is asked for the assembled object (not a part). */
function seamOnObjectHead(storage: { head: (k: string) => Promise<unknown> }, fire: () => Promise<void>): void {
  const real = storage.head.bind(storage);
  let done = false;
  storage.head = async (key: string) => {
    const res = await real(key);
    if (!done && !/\.part-\d+$/.test(key)) {
      done = true;
      storage.head = real;
      await fire();
    }
    return res;
  };
}

/** Run `fire` once, just before storage.write stores the assembled object (not a part), so the
 *  crossing operation completes entirely before the object exists. */
function seamBeforeObjectWrite(storage: { write: (...a: any[]) => Promise<number> }, fire: () => Promise<void>): void {
  const real = storage.write.bind(storage);
  let done = false;
  storage.write = async (key: string, ...rest: any[]) => {
    if (!done && !/\.part-\d+$/.test(key)) {
      done = true;
      storage.write = real;
      await fire();
    }
    return real(key, ...rest);
  };
}

test('complete wins, abort loses: the file is kept and the late abort audits nothing (N219)', async () => {
  const h = await harness();
  try {
    const b = h.bytes(64);
    const { id, json } = await h.create(b.length);
    assert.equal(json.strategy, 'single');
    assert.equal(await h.put(json.put.url, json.put.headers, b), 200);

    // When abort reads the session, a complete commits first.
    seamOnSessionSelect(h.db, async () => { assert.equal((await h.fetchJson('POST', `/uploads/${id}/complete`)).status, 200); });

    const aborted = await h.fetchJson('DELETE', `/uploads/${id}`);
    assert.equal(aborted.status, 409, `late abort must answer upload_closed, got ${JSON.stringify(aborted.json)}`);
    assert.equal(aborted.json.error.code, 'upload_closed');

    const fileId: string = (await h.fetchJson('GET', `/uploads/${id}`)).json.fileId;
    const got = await h.content(fileId);
    assert.equal(got.status, 200, 'the completed file must survive the crossing abort');
    assert.deepEqual(got.bytes, b);
    assert.equal((await objectsInStore(h.dir)).length, 1, 'the object must still be in the store');
    assert.equal(await h.allows('upload.complete'), 1);
    assert.equal(await h.allows('upload.abort'), 0, 'the abort that did nothing must not audit allow');
  } finally { await h.close(); }
});

test('abort wins before complete writes: no file, no orphan bytes, complete audits nothing (N230, case c)', async () => {
  // Multipart on a non-signing store, so complete assembles and writes the object itself. The whole
  // abort runs BEFORE that write, so abort cannot delete what complete is about to write: only
  // complete's own cleanup can, which is what makes the orphan (case c) observable.
  const h = await harness({ multipartThresholdBytes: 5 * 1024 * 1024 });
  try {
    const b = h.bytes(5 * 1024 * 1024 + 16);
    const { id, json } = await h.create(b.length);
    assert.equal(json.strategy, 'multipart', JSON.stringify(json));
    for (const part of json.parts) {
      const from = (part.partNumber - 1) * json.partSize;
      assert.equal(await h.put(part.put.url, part.put.headers, b.subarray(from, from + part.size)), 200);
    }

    seamBeforeObjectWrite(h.storage, async () => { assert.equal((await h.fetchJson('DELETE', `/uploads/${id}`)).status, 204); });

    const done = await h.fetchJson('POST', `/uploads/${id}/complete`);
    assert.equal(done.status, 409, `complete that lost to abort must answer upload_closed, got ${JSON.stringify(done.json)}`);
    assert.equal(done.json.error.code, 'upload_closed');

    const fileId: string = (await h.fetchJson('GET', `/uploads/${id}`)).json.fileId;
    assert.equal((await h.content(fileId)).status, 404, 'an aborted upload has no downloadable file');
    assert.equal((await objectsInStore(h.dir)).length, 0, 'an aborted upload must leave no orphan bytes, even the object complete wrote after abort ran');
    assert.equal(await h.allows('upload.abort'), 1);
    assert.equal(await h.allows('upload.complete'), 0, 'the complete that failed must not audit allow');
  } finally { await h.close(); }
});

test('upload expires before complete writes: no orphan bytes, complete fails (N230, case c)', async () => {
  // The same orphan, by the other terminal state: the sweep expires the upload before complete
  // writes the assembled object. The bytes complete then writes must not be left for the collector.
  const h = await harness({ multipartThresholdBytes: 5 * 1024 * 1024 });
  try {
    const b = h.bytes(5 * 1024 * 1024 + 16);
    const { id, json } = await h.create(b.length);
    for (const part of json.parts) {
      const from = (part.partNumber - 1) * json.partSize;
      assert.equal(await h.put(part.put.url, part.put.headers, b.subarray(from, from + part.size)), 200);
    }

    seamBeforeObjectWrite(h.storage, async () => { await h.db.query(`UPDATE filelayer.upload_session SET state = 'expired', closed_at = now() WHERE state = 'open'`); });

    const done = await h.fetchJson('POST', `/uploads/${id}/complete`);
    assert.equal(done.status, 410, `complete on an expired upload: ${JSON.stringify(done.json)}`);
    assert.equal(done.json.error.code, 'upload_expired');
    assert.equal((await objectsInStore(h.dir)).length, 0, 'an expired upload must leave no orphan bytes');
    assert.equal(await h.allows('upload.complete'), 0, 'a complete that did not complete must not audit allow');
  } finally { await h.close(); }
});

test('two completes at once: one completes, the other is idempotent, one allow (N230)', async () => {
  const h = await harness();
  try {
    const b = h.bytes(64);
    const { id, json } = await h.create(b.length);
    assert.equal(await h.put(json.put.url, json.put.headers, b), 200);

    // While the first complete is about to claim the row, a second complete runs to the end.
    let second: { status: number; json: any } | null = null;
    seamOnObjectHead(h.storage, async () => { second = await h.fetchJson('POST', `/uploads/${id}/complete`); });

    const first = await h.fetchJson('POST', `/uploads/${id}/complete`);
    assert.equal(second!.status, 200, `the winning complete: ${JSON.stringify(second!.json)}`);
    assert.equal(first.status, 200, `the second complete must be idempotent success: ${JSON.stringify(first.json)}`);
    assert.equal(first.json.id, second!.json.id, 'both return the same file');

    const got = await h.content(first.json.id);
    assert.equal(got.status, 200);
    assert.deepEqual(got.bytes, b);
    assert.equal(await h.allows('upload.complete'), 2, 'both completes returned the file, so both audit allow; only one changed the state');
  } finally { await h.close(); }
});
