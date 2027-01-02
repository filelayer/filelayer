// The trash shows only what restore accepts (N320): a file past its purgeAfter is not listed and
// cannot be restored, by the database's clock in both; one with no purgeAfter is listed and restored;
// the filter is in the query, so pages stay full and the cursor has no gaps.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const json = { 'content-type': 'application/json' };

async function setUp() {
  const db = new PGlite();
  await migrate(db);
  const core = new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'trash-list-signing-secret' });
  const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'acme', role: 'member' }));
  return { db, handle };
}
async function uploadAndTrash(handle: (r: Request) => Promise<Response>, name: string): Promise<string> {
  const c = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name, size: 3, contentType: 'text/plain' }) }));
  assert.equal(c.status, 201, await c.clone().text());
  const u = (await c.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const h = { ...u.put.headers }; delete h['content-length'];
  await handle(new Request(u.put.url, { method: 'PUT', headers: h, body: new Uint8Array([1, 2, 3]) }));
  const done = (await (await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: json, body: '{}' }))).json()) as { id?: string; file?: { id: string } };
  const id = done.file?.id ?? done.id!;
  assert.equal((await handle(new Request(`${APP}/api/filelayer/files/${id}`, { method: 'DELETE' }))).status, 204);
  return id;
}
const trash = async (handle: (r: Request) => Promise<Response>, cursor?: string, limit?: number) => {
  const qs = new URLSearchParams({ state: 'trashed', ...(limit ? { limit: String(limit) } : {}), ...(cursor ? { cursor } : {}) });
  return (await (await handle(new Request(`${APP}/api/filelayer/files?${qs}`))).json()) as { files: Array<{ name: string }>; nextCursor: string | null };
};
const restore = async (handle: (r: Request) => Promise<Response>, id: string) =>
  (await handle(new Request(`${APP}/api/filelayer/files/${id}/restore`, { method: 'POST', headers: json, body: '{}' }))).status;

test('past purgeAfter: not in the trash, and restore answers not_found', async () => {
  const { db, handle } = await setUp();
  const id = await uploadAndTrash(handle, 'gone.txt');
  await db.query(`UPDATE filelayer.file SET purge_after = now() - interval '1 second'`);
  assert.deepEqual((await trash(handle)).files.map((f) => f.name), []);
  assert.equal(await restore(handle, id), 404);
});

test('no purgeAfter: listed, and restored', async () => {
  const { db, handle } = await setUp();
  const id = await uploadAndTrash(handle, 'kept.txt');
  await db.query(`UPDATE filelayer.file SET purge_after = NULL`);
  assert.deepEqual((await trash(handle)).files.map((f) => f.name), ['kept.txt']);
  assert.equal(await restore(handle, id), 200);
});

test('about to fall due: still listed', async () => {
  const { db, handle } = await setUp();
  await uploadAndTrash(handle, 'soon.txt');
  await db.query(`UPDATE filelayer.file SET purge_after = now() + interval '1 minute'`);
  assert.deepEqual((await trash(handle)).files.map((f) => f.name), ['soon.txt']);
});

test('overdue files in the middle of the trash leave no short pages and no gaps', async () => {
  const { db, handle } = await setUp();
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((n) => `${n}.txt`);
  for (const n of names) await uploadAndTrash(handle, n);
  await db.query(`UPDATE filelayer.file SET purge_after = now() - interval '1 second' WHERE name IN ('d.txt', 'e.txt')`);
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = await trash(handle, cursor, 2);
    pages.push(page.files.map((f) => f.name));
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 10);
  assert.deepEqual(pages.map((p) => p.length), [2, 2, 2], `pages: ${JSON.stringify(pages)}`);
  assert.deepEqual(pages.flat().sort(), names.filter((n) => n !== 'd.txt' && n !== 'e.txt'));
});
