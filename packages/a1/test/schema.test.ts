// Schema 4: room for an agent actor and named constraints, so later migrations (a delegated
// permission for an agent, a label as a grant target) need no rework. A1 uses neither yet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/core.ts';
import { SCHEMA_VERSION } from '../src/schema.ts';

const P = '00000000-0000-7000-8000-000000000001';

async function constraints(db: PGlite, table: string): Promise<string[]> {
  return (await db.query<{ n: string }>(`SELECT conname AS n FROM pg_constraint WHERE conrelid = $1::regclass AND contype IN ('c', 'u') ORDER BY 1`, [table])).rows.map((r) => r.n);
}

test('actors: an agent may carry the same external id as a user, and an unknown kind is refused', async () => {
  const db = new PGlite();
  await migrate(db);
  const add = (kind: string) => db.query('INSERT INTO filelayer.actor (id, project_id, kind, external_id) VALUES (gen_random_uuid(), $1, $2, $3)', [P, kind, 'ana']);
  await add('user');
  await add('agent');
  await assert.rejects(add('user'), /actor_identity/);
  await assert.rejects(add('robot'), /actor_kind/);
  await db.close();
});

test('the constraints have fixed names, on a new database and after upgrading one from schema 3', async () => {
  const expectActor = ['actor_external_id_check', 'actor_identity', 'actor_kind'];
  const db = new PGlite();
  await migrate(db);
  assert.deepEqual(await constraints(db, 'filelayer.actor'), expectActor);
  const grant = (await constraints(db, 'filelayer."grant"')).filter((n) => n.startsWith('grant_'));
  for (const n of ['grant_target', 'grant_downloads', 'grant_link_secret']) assert.ok(grant.includes(n), n);
  assert.deepEqual(grant.filter((n) => /^grant_check\d*$/.test(n)), []);

  // A schema 3 database: the same rules under the names Postgres generated.
  await db.exec(`
    ALTER TABLE filelayer.actor DROP CONSTRAINT actor_kind, DROP CONSTRAINT actor_identity;
    ALTER TABLE filelayer.actor ADD CHECK (kind IN ('user', 'system')), ADD UNIQUE (project_id, external_id);
    ALTER TABLE filelayer."grant" DROP CONSTRAINT grant_target, DROP CONSTRAINT grant_downloads, DROP CONSTRAINT grant_link_secret;
    ALTER TABLE filelayer."grant" ADD CHECK ((file_id IS NULL) <> (collection_id IS NULL)), ADD CHECK (max_downloads IS NULL OR download_count <= max_downloads), ADD CHECK ((subject_type = 'link') = (secret_hash IS NOT NULL));
    DELETE FROM filelayer.schema_version; INSERT INTO filelayer.schema_version (version) VALUES (3);`);
  assert.ok((await constraints(db, 'filelayer."grant"')).includes('grant_check'), 'the old names are there to upgrade');
  await migrate(db);
  assert.deepEqual(await constraints(db, 'filelayer.actor'), expectActor);
  const after = await constraints(db, 'filelayer."grant"');
  for (const n of ['grant_target', 'grant_downloads', 'grant_link_secret']) assert.ok(after.includes(n), n);
  assert.deepEqual(after.filter((n) => /^grant_check\d*$/.test(n)), []);
  assert.equal((await db.query<{ v: number }>('SELECT max(version) AS v FROM filelayer.schema_version')).rows[0]!.v, SCHEMA_VERSION);
  await db.close();
});
