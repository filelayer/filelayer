// External review, 29 Dec 2026 (B2): with a store that cannot sign (memory(), disk(), r2()), the upload
// PUT goes to the mounted handler, and receive() checked that the upload was open before writing but not
// after. A slow PUT that started while the upload was open and finished after complete overwrote the
// completed file's bytes with its own, same size, and answered 200. What must hold: once complete has
// answered, no PUT changes the bytes, and a PUT that ends after it is upload_closed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, DiskStorage, type ActorContext, type StorageAdapter } from '../src/index.ts';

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

for (const [name, make] of [
  ['memory()', () => ({ storage: new MemoryStorage(), root: null })],
  ['disk()', () => { const d = mkdtempSync(join(tmpdir(), 'fl-b2-')); dirs.push(d); return { storage: new DiskStorage(d), root: d }; }],
] as Array<[string, () => { storage: StorageAdapter; root: string | null }]>) {
  test(`${name}: a PUT that ends after complete is upload_closed and does not change the completed bytes`, async () => {
    const db = new PGlite();
    opened.push(db);
    const { storage, root } = make();
    const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'b2-signing-secret-of-32-characters!', resolveActor: () => actor });
    await fl.ready();
    const u = await fl.uploads.create({ actor, name: 'a.txt', size: GOOD.length, contentType: 'text/plain' }) as { id: string; fileId: string; put: { url: string; headers: Record<string, string> } };
    // The slow PUT starts first, while the upload is open, and is held.
    const slow = held(EVIL);
    const late = fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: slow.body, duplex: 'half' } as RequestInit));
    await new Promise((r) => setTimeout(r, 50));
    // The owner's PUT and complete.
    const ok = await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: GOOD }));
    assert.equal(ok.status, 200);
    const file = await fl.uploads.complete(u.id, { actor }) as { id: string; size: number };
    assert.equal(file.size, GOOD.length);
    // Now the slow PUT ends.
    slow.release();
    const answer = await late;
    const stream = await storage.read(await keyOf(db, u.id));
    const now = new TextDecoder().decode(new Uint8Array(await new Response(stream).arrayBuffer()));
    assert.equal(now, 'GOOD-bytes-0123456789', 'the completed bytes stay');
    assert.notEqual(answer.status, 200, 'the late PUT is refused');
    assert.equal((await answer.json() as { error: { code: string } }).error.code, 'upload_closed');
    // The late PUT leaves nothing behind: on disk(), the one object left is the one the version names.
    if (root) {
      const files = (readdirSync(root, { recursive: true, withFileTypes: true }) as Array<{ isFile(): boolean; name: string; parentPath: string }>).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(root.length + 1));
      assert.deepEqual(files, [await keyOf(db, u.id)]);
    }
  });
}

async function keyOf(db: PGlite, uploadId: string): Promise<string> {
  // One file in this database: its one version's key.
  void uploadId;
  const r = await db.query<{ storage_key: string }>(`SELECT storage_key FROM filelayer.file_version`);
  assert.equal(r.rows.length, 1);
  return r.rows[0]!.storage_key;
}

test('disk(): a PUT sent twice leaves one object, the second, and completes with it', async () => {
  const db = new PGlite();
  opened.push(db);
  const root = mkdtempSync(join(tmpdir(), 'fl-b2-')); dirs.push(root);
  const storage = new DiskStorage(root);
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'b2-signing-secret-of-32-characters!', resolveActor: () => actor });
  await fl.ready();
  const u = await fl.uploads.create({ actor, name: 'a.txt', size: GOOD.length, contentType: 'text/plain' }) as { id: string; put: { url: string; headers: Record<string, string> } };
  for (const b of [EVIL, GOOD]) assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: b }))).status, 200);
  await fl.uploads.complete(u.id, { actor });
  const files = (readdirSync(root, { recursive: true, withFileTypes: true }) as Array<{ isFile(): boolean; name: string; parentPath: string }>).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(root.length + 1));
  assert.deepEqual(files, [await keyOf(db, u.id)]);
  assert.equal(new TextDecoder().decode(new Uint8Array(await new Response(await storage.read(files[0]!)).arrayBuffer())), 'GOOD-bytes-0123456789');
});
