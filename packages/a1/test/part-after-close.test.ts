// External AI review (Codex, area 3; 06 triage C3.1): with a store that cannot sign (memory(), disk(),
// r2()), a part of a multipart upload is written by the mounted handler, which checked that the upload
// was open before writing the part and not after. A part PUT in flight when complete or abort finished
// wrote its .part-N after they had deleted the parts, and nothing ever removed it. And complete deleted
// the parts before it claimed the session, so a part landing in between passed any check and stayed.
// What must hold: once complete or abort has answered, no .part-N of that upload is left in the store.
// The order is made exact with barriers, not with time: the late PUT is held inside its storage write,
// after the open check, while the other operation runs.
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

const SIZE = 5 * 1024 * 1024 + 16;
const bytes = (fill: number) => new Uint8Array(SIZE).fill(fill);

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

const STORES: Array<[string, () => { storage: StorageAdapter; keys: () => string[] | null }]> = [
  ['memory()', () => ({ storage: new MemoryStorage(), keys: () => null })],
  ['disk()', () => { const d = mkdtempSync(join(tmpdir(), 'fl-c31-')); dirs.push(d); return { storage: new DiskStorage(d), keys: () => walk(d) }; }],
  ['r2()', () => { const b = mapBucket(); return { storage: r2(b.bucket), keys: b.keys }; }],
];

/** A body that sends its bytes only when released. */
function held(b: Uint8Array) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { body: new ReadableStream<Uint8Array>({ async pull(c) { await gate; c.enqueue(b); c.close(); } }), release };
}

async function setup(make: () => { storage: StorageAdapter; keys: () => string[] | null }) {
  const db = new PGlite();
  opened.push(db);
  const { storage, keys } = make();
  // The barrier: resolves when the next part write starts, which is after receive()'s open check.
  let arm: (() => void) | null = null;
  const write = storage.write.bind(storage);
  storage.write = async (key, body, type, limit) => {
    if (arm && key.includes('.part-')) { const a = arm; arm = null; a(); }
    return write(key, body, type, limit);
  };
  const writing = () => new Promise<void>((r) => { arm = r; });
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'c31-signing-secret-of-32-characters', resolveActor: () => actor, settings: { multipartThresholdBytes: 5 * 1024 * 1024 } });
  await fl.ready();
  const u = await fl.uploads.create({ actor, name: 'big.bin', size: SIZE, contentType: 'application/octet-stream' }) as { id: string; strategy: string; parts: Array<{ partNumber: number; put: { url: string; headers: Record<string, string> } }> };
  assert.equal(u.strategy, 'multipart');
  assert.equal(u.parts.length, 1);
  const part = u.parts[0]!.put;
  const put = (body: BodyInit | ReadableStream<Uint8Array>) => fl.handlers.fetch(new Request(part.url, { method: 'PUT', headers: part.headers, body, duplex: 'half' } as RequestInit));
  const key = async () => (await db.query<{ storage_key: string }>('SELECT storage_key FROM filelayer.file_version')).rows[0]!.storage_key;
  const partLeft = async () => (await storage.head(`${await key()}.part-1`)) !== null;
  return { db, storage, fl, keys, u, put, writing, key, partLeft };
}

const code = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;

for (const [name, make] of STORES) {
  test(`${name}: a part PUT in flight when complete finishes is upload_closed and leaves no .part-N`, async () => {
    const { fl, keys, u, put, writing, key, partLeft } = await setup(make);
    assert.equal((await put(bytes(1))).status, 200);
    const slow = held(bytes(2));
    const started = writing();
    const late = put(slow.body);
    await started; // the late PUT passed the open check and is writing
    const file = await fl.uploads.complete(u.id, { actor }) as { size: number };
    assert.equal(file.size, SIZE);
    slow.release();
    const answer = await late;
    assert.equal(answer.status, 409);
    assert.equal(await code(answer), 'upload_closed');
    assert.equal(await partLeft(), false, 'no .part-1 left');
    const left = keys();
    if (left) assert.deepEqual(left, [await key()], 'only the completed file');
  });

  test(`${name}: a part PUT in flight when abort finishes is upload_closed and leaves nothing`, async () => {
    const { fl, keys, u, put, writing, partLeft } = await setup(make);
    assert.equal((await put(bytes(1))).status, 200);
    const slow = held(bytes(2));
    const started = writing();
    const late = put(slow.body);
    await started;
    await fl.uploads.abort(u.id, { actor });
    slow.release();
    const answer = await late;
    assert.equal(answer.status, 409);
    assert.equal(await code(answer), 'upload_closed');
    assert.equal(await partLeft(), false);
    const left = keys();
    if (left) assert.deepEqual(left, [], 'nothing of an aborted upload stays');
  });

  test(`${name}: a part that lands after complete assembled the file and before it claimed the upload leaves no .part-N`, async () => {
    const { storage, fl, keys, u, put, writing, key, partLeft } = await setup(make);
    assert.equal((await put(bytes(1))).status, 200);
    const slow = held(bytes(1));
    const started = writing();
    const late = put(slow.body);
    await started;
    // The late part finishes at complete's head of the assembled file, the last step before its claim:
    // the upload is still open, so it answers 200.
    const head = storage.head.bind(storage);
    let answer: Response | null = null;
    storage.head = async (k: string) => {
      if (answer === null && !k.includes('.part-')) { slow.release(); answer = await late; }
      return head(k);
    };
    try { await fl.uploads.complete(u.id, { actor }); } finally { storage.head = head; }
    assert.ok(answer, 'the late part ran inside complete');
    assert.equal((answer as Response).status, 200, 'it landed while the upload was open');
    assert.equal(await partLeft(), false, 'complete removed the parts after it claimed the upload');
    const left = keys();
    if (left) assert.deepEqual(left, [await key()]);
  });
}
