// External review, 29 Dec 2026 (B2): with a store that cannot sign (memory(), disk(), r2()), the upload
// PUT goes to the mounted handler, and receive() checked that the upload was open before writing but not
// after. A slow PUT that started while the upload was open and finished after complete overwrote the
// completed file's bytes with its own, same size, and answered 200. What must hold: once complete has
// answered, no PUT changes the bytes, and a PUT that ends after it is upload_closed.
// The fix gives each PUT an object of its own; 06's review of it (H1) found that an abort crossed by a PUT
// then deleted the key it had read and left the PUT's object for good. Each case runs on memory(), disk()
// and r2() over a bucket kept in a Map, which is what the adapter calls.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, DiskStorage, r2, type ActorContext, type StorageAdapter, type R2BucketLike } from '../src/index.ts';

const APP = 'http://app.test';
const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const opened: PGlite[] = [];
const dirs: string[] = [];
after(async () => { for (const o of opened) await o.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const GOOD = new TextEncoder().encode('GOOD-bytes-0123456789');
const EVIL = new TextEncoder().encode('EVIL-bytes-0123456789');

/** A body that sends its bytes only when released: a slow PUT, started and held open. */
function held(bytes: Uint8Array) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const body = new ReadableStream<Uint8Array>({
    async pull(c) { await gate; c.enqueue(bytes); c.close(); },
  });
  return { body, release };
}

/** The part of an R2 bucket the adapter calls, kept in a Map: the objects can be listed. */
function mapBucket() {
  const m = new Map<string, { bytes: Uint8Array; type: string }>();
  const bucket: R2BucketLike = {
    async put(key, value, options) { m.set(key, { bytes: new Uint8Array(await new Response(value as BodyInit).arrayBuffer()), type: options?.httpMetadata?.contentType ?? 'application/octet-stream' }); return {}; },
    async head(key) { const o = m.get(key); return o ? { size: o.bytes.length, httpMetadata: { contentType: o.type } } : null; },
    async get(key) { const o = m.get(key); return o ? { body: new Response(o.bytes as Uint8Array<ArrayBuffer>).body! } : null; },
    async delete(key) { m.delete(key); },
  };
  return { bucket, keys: () => [...m.keys()] };
}
const walk = (root: string) => (readdirSync(root, { recursive: true, withFileTypes: true }) as Array<{ isFile(): boolean; name: string; parentPath: string }>).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(root.length + 1));

/** keys: the objects in the store, or null where it cannot be listed (memory()). */
const STORES: Array<[string, () => { storage: StorageAdapter; keys: () => string[] | null }]> = [
  ['memory()', () => ({ storage: new MemoryStorage(), keys: () => null })],
  ['disk()', () => { const d = mkdtempSync(join(tmpdir(), 'fl-b2-')); dirs.push(d); return { storage: new DiskStorage(d), keys: () => walk(d) }; }],
  ['r2()', () => { const b = mapBucket(); return { storage: r2(b.bucket), keys: b.keys }; }],
];

async function setup(make: () => { storage: StorageAdapter; keys: () => string[] | null }) {
  const db = new PGlite();
  opened.push(db);
  const { storage, keys } = make();
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'b2-signing-secret-of-32-characters!', resolveActor: () => actor });
  await fl.ready();
  const u = await fl.uploads.create({ actor, name: 'a.txt', size: GOOD.length, contentType: 'text/plain' }) as { id: string; put: { url: string; headers: Record<string, string> } };
  const put = (body: BodyInit | ReadableStream<Uint8Array>) => fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body, duplex: 'half' } as RequestInit));
  const text = async (key: string) => new TextDecoder().decode(new Uint8Array(await new Response(await storage.read(key)).arrayBuffer()));
  return { db, fl, storage, keys, u, put, text };
}

for (const [name, make] of STORES) {
  test(`${name}: a PUT that ends after complete is upload_closed and does not change the completed bytes`, async () => {
    const { db, fl, keys, u, put, text } = await setup(make);
    // The slow PUT starts first, while the upload is open, and is held.
    const slow = held(EVIL);
    const late = put(slow.body);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await put(GOOD)).status, 200);
    const file = await fl.uploads.complete(u.id, { actor }) as { size: number };
    assert.equal(file.size, GOOD.length);
    // Now the slow PUT ends.
    slow.release();
    const answer = await late;
    const key = await keyOf(db);
    assert.equal(await text(key), 'GOOD-bytes-0123456789', 'the completed bytes stay');
    assert.equal(answer.status, 409);
    assert.equal((await answer.json() as { error: { code: string } }).error.code, 'upload_closed');
    const left = keys();
    if (left) assert.deepEqual(left, [key], 'the late PUT leaves nothing behind');
  });

  test(`${name}: five PUTs at once leave one object, the one the version names, and complete with it`, async () => {
    const { db, fl, keys, put, u, text } = await setup(make);
    const bodies = [0, 1, 2, 3, 4].map((n) => new TextEncoder().encode(`PUT-${n}-bytes-0123456789`.slice(0, GOOD.length)));
    const answers = await Promise.all(bodies.map((b) => put(b)));
    assert.deepEqual(answers.map((a) => a.status), [200, 200, 200, 200, 200]);
    await fl.uploads.complete(u.id, { actor });
    const key = await keyOf(db);
    assert.ok(bodies.map((b) => new TextDecoder().decode(b)).includes(await text(key)), "the bytes are one PUT's, whole");
    const left = keys();
    if (left) assert.deepEqual(left, [key]);
  });

  test(`${name}: an abort crossed by a PUT leaves no bytes (06, H1)`, async () => {
    // The PUT lands after abort has read the version's key and before it claims the session. The read is
    // matched on its start and its table, not on its column list, which grows (b2 added two columns).
    const { db, fl, keys, u, put } = await setup(make);
    assert.equal((await put(GOOD)).status, 200);
    const real = db.query.bind(db);
    let armed = true;
    (db as unknown as { query: unknown }).query = async (sql: string, params?: unknown[]) => {
      const r = await real(sql, params as never);
      if (armed && /SELECT u\.\*, v\.storage_key\b[^;]*? FROM filelayer\.upload_session u /.test(sql)) {
        armed = false;
        assert.equal((await put(EVIL)).status, 200);
      }
      return r;
    };
    await fl.uploads.abort(u.id, { actor });
    (db as unknown as { query: unknown }).query = real;
    assert.equal(armed, false, 'the PUT ran inside the abort');
    const left = keys();
    if (left) assert.deepEqual(left, [], 'nothing of an aborted upload stays');
  });

  test(`${name}: a PUT that lands after complete read the upload completes with that PUT's bytes (06)`, async () => {
    // complete reads the upload, then checks the object the version names. A PUT that places its own
    // object in between deletes the one complete read: complete must check the version's key as it is
    // when it checks, or it answers upload_incomplete for bytes that are there.
    const { db, fl, keys, u, put, text } = await setup(make);
    assert.equal((await put(GOOD)).status, 200);
    const real = db.query.bind(db);
    let armed = true;
    (db as unknown as { query: unknown }).query = async (sql: string, params?: unknown[]) => {
      const r = await real(sql, params as never);
      if (armed && /SELECT u\.\*, v\.storage_key\b[^;]*? FROM filelayer\.upload_session u /.test(sql)) {
        armed = false;
        assert.equal((await put(EVIL)).status, 200);
      }
      return r;
    };
    let file: { size: number };
    try { file = await fl.uploads.complete(u.id, { actor }) as { size: number }; } finally { (db as unknown as { query: unknown }).query = real; }
    assert.equal(armed, false, 'the PUT ran inside complete');
    assert.equal(file.size, EVIL.length);
    const key = await keyOf(db);
    assert.equal(await text(key), 'EVIL-bytes-0123456789', 'the bytes of the PUT that landed last');
    const left = keys();
    if (left) assert.deepEqual(left, [key]);
  });

  test(`${name}: a PUT sent twice leaves one object, the second, and completes with it`, async () => {
    const { db, fl, keys, u, put, text } = await setup(make);
    for (const b of [EVIL, GOOD]) assert.equal((await put(b)).status, 200);
    await fl.uploads.complete(u.id, { actor });
    const key = await keyOf(db);
    assert.equal(await text(key), 'GOOD-bytes-0123456789');
    const left = keys();
    if (left) assert.deepEqual(left, [key]);
  });
}

async function keyOf(db: PGlite): Promise<string> {
  // One file in this database: its one version's key.
  const r = await db.query<{ storage_key: string }>(`SELECT storage_key FROM filelayer.file_version`);
  assert.equal(r.rows.length, 1);
  return r.rows[0]!.storage_key;
}
