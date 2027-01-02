// Deleting an actor's row with SQL (09's question after @filelayer/core 0.38.0, N299).
// In @filelayer/core, file_grant.created_by was ON DELETE SET NULL, and a grant with no issuer
// read as the server's own: deleting a person left their links working. Here "grant".created_by
// references the actor with no ON DELETE, so the database refuses to delete an actor who issued
// a grant, and nothing becomes ownerless. This test holds that: if the key ever gains SET NULL,
// the delete succeeds and the first assertion fails.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const json = { 'content-type': 'application/json' };
const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });

test('an actor who issued a grant cannot be deleted with SQL, and their link keeps its issuer', async () => {
  const db = new PGlite();
  await migrate(db);
  const core = new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'actor-delete-secret' });
  const handle = createFetchHandler(core, resolve);

  const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'a.txt', size: 3, contentType: 'text/plain' }) }));
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: json, body: '{}' }));
  assert.equal(done.status, 200, await done.clone().text());
  const file = ((await done.json()) as { file?: { id: string }; id?: string });
  const fileId = file.file?.id ?? file.id!;
  const share = await handle(new Request(`${APP}/api/filelayer/files/${fileId}/shares`, { method: 'POST', headers: json, body: '{}' }));
  assert.equal(share.status, 201, await share.clone().text());
  const link = ((await share.json()) as { url: string }).url;

  const ana = (await db.query<{ id: string }>(`SELECT id FROM filelayer.actor WHERE external_id = 'ana'`)).rows[0]!.id;
  assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE created_by = $1`, [ana])).rows[0]!.n, 1);

  // Refused. ana's row is named by several tables (membership, the file she owns, her audit
  // events, the grant), and none of their keys lets the delete through.
  await assert.rejects(db.query('DELETE FROM filelayer.actor WHERE id = $1', [ana]), /violates foreign key constraint/);

  assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE created_by IS NULL`)).rows[0]!.n, 0);
  assert.equal((await handle(new Request(link))).status, 200);
  await db.close();
});

// Which key refuses first depends on the order Postgres checks them, so the behaviour above cannot
// say that the GRANT's key refuses. The catalog can: every key that points at actor is NO ACTION
// or RESTRICT. SET NULL there is the @filelayer/core defect; CASCADE would delete a person's
// audit events and memberships with their row. Either one needs a decision, and this test makes
// it a visible one.
test('every foreign key to actor refuses the delete: none is SET NULL, SET DEFAULT or CASCADE', async () => {
  const db = new PGlite();
  await migrate(db);
  const keys = (await db.query<{ t: string; conname: string; del: string }>(
    `SELECT conrelid::regclass::text AS t, conname, confdeltype AS del FROM pg_constraint
      WHERE contype = 'f' AND confrelid = 'filelayer.actor'::regclass ORDER BY 1, 2`)).rows;
  assert.ok(keys.some((k) => k.conname === 'grant_created_by_fkey'), 'the grant issuer key exists under its name');
  assert.deepEqual(keys.filter((k) => !['a', 'r'].includes(k.del)).map((k) => `${k.t}.${k.conname}: ${k.del}`), []);
  await db.close();
});
