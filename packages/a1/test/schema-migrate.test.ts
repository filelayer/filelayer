// Migrating to schema 7 from the versions that exist outside this repository: 4 (Managed
// production, migrated 13 December 2026) and 6 (Managed staging, and a1-core). Each fixture is
// the exact SCHEMA_SQL of the commit named in its first line. After migrate, the database is at 7,
// delete_tried_at exists, and a purge that the store refuses records its attempt (N315).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage, type StorageAdapter } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { SCHEMA_VERSION, schemaVersion } from '../src/schema.ts';

const APP = 'https://app.example';

async function at(version: number): Promise<PGlite> {
  const db = new PGlite();
  const sql = readFileSync(new URL(`./fixtures/schema-v${version}.sql`, import.meta.url), 'utf8');
  for (const statement of sql.replace(/^--.*\n/gm, '').split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) await db.query(statement);
  assert.equal(await schemaVersion(db), version, `the fixture builds a database at ${version}`);
  return db;
}

for (const from of [4, 6]) {
  test(`migrate takes a database from schema ${from} to ${SCHEMA_VERSION}, and the purge works on it`, async () => {
    assert.equal(SCHEMA_VERSION, 7);
    const db = await at(from);
    await migrate(db);
    assert.equal(await schemaVersion(db), 7);
    const col = await db.query<{ type: string }>(`SELECT data_type AS type FROM information_schema.columns WHERE table_schema = 'filelayer' AND table_name = 'file_version' AND column_name = 'delete_tried_at'`);
    assert.equal(col.rows[0]?.type, 'timestamp with time zone');
    let refuse = true;
    const inner = new MemoryStorage();
    const storage = new Proxy(inner, { get(t, p) { const v = Reflect.get(t, p, t); if (p === 'delete') return async (k: string) => { if (refuse) throw new Error('refused, for the test'); return t.delete(k); }; return typeof v === 'function' ? v.bind(t) : v; } }) as StorageAdapter;
    const core = new Core({ database: db, storage, publicUrl: APP, signingSecret: 'migrate-signing-secret', migrations: 'deploy' });
    const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'acme', role: 'member' }));
    const c = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.txt', size: 3, contentType: 'text/plain' }) }));
    assert.equal(c.status, 201, await c.clone().text());
    const u = (await c.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
    const h = { ...u.put.headers }; delete h['content-length'];
    await handle(new Request(u.put.url, { method: 'PUT', headers: h, body: new Uint8Array([1, 2, 3]) }));
    assert.equal((await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).status, 200);
    await db.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), purge_after = now() - interval '1 hour'`);
    const r = await core.jobs.run();
    assert.deepEqual([r.purged, r.storeFailures, r.bytesRemoved], [1, 1, 0]);
    assert.notEqual((await db.query<{ t: Date | null }>(`SELECT delete_tried_at AS t FROM filelayer.file_version`)).rows[0]!.t, null, 'the refused attempt is recorded');
    refuse = false;
    assert.equal((await core.jobs.run()).bytesRemoved, 1);
  });
}
