// A database newer than the code (N318): accepted only if it says it accepts that code, never
// touched by the older code, and an older database still refused with migrations 'deploy'.
// "Code at 6" is this code told it is at 6 (codeVersion): the published code before 7 does not
// know the rule, so it cannot be the one tested here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { ensureSchema, schemaVerdict, SCHEMA_HISTORY, SCHEMA_VERSION, MIN_READER } from '../src/schema.ts';

const APP = 'https://app.example';
const core = (db: PGlite) => new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'compat-signing-secret', migrations: 'deploy' });
const atSeven = async () => { const db = new PGlite(); await migrate(db); return db; };
/** Makes the database look migrated by a later version. */
const later = (db: PGlite, version: number, minReader: number | null) =>
  db.query('INSERT INTO filelayer.schema_version (version, min_reader) VALUES ($1, $2)', [version, minReader]);
const indexes = async (db: PGlite) => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname = 'filelayer'`)).rows[0]!.n;

test('SCHEMA_HISTORY lists every version once, ends at this one, and minReader never goes down nor past its version', () => {
  assert.deepEqual(SCHEMA_HISTORY.map((h) => h.version), Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
  let prev = 0;
  for (const h of SCHEMA_HISTORY) {
    assert.ok(h.minReader <= h.version, `version ${h.version}: minReader ${h.minReader}`);
    assert.ok(h.minReader >= prev, `version ${h.version}: minReader ${h.minReader} is below ${prev}`);
    prev = h.minReader;
  }
  assert.equal(MIN_READER, 6, 'schema 7 only adds: code at 6 can work with it');
});

test('code at 6 on a database at 7, which accepts it: works, and migrate changes nothing', async () => {
  const db = await atSeven();
  assert.deepEqual(await schemaVerdict(db, 6), { kind: 'newer', version: 7, minReader: 6, compatible: true });
  // Going back: the older code's migrate must not run its DDL on the newer database.
  await db.query('DROP INDEX filelayer.file_list'); // one the schema creates, and would create again
  const before = await indexes(db);
  await ensureSchema(db, 6);
  assert.equal(await indexes(db), before, 'no statement of the older schema ran: file_list is still gone');
  assert.deepEqual((await db.query<{ v: number }>('SELECT version AS v FROM filelayer.schema_version ORDER BY version')).rows.map((r) => r.v), [7]);
});

test('code at 6 on a database whose newest version needs 7: refused, and nothing changed', async () => {
  const db = await atSeven();
  await later(db, 8, 7);
  assert.equal((await schemaVerdict(db, 6) as { compatible: boolean }).compatible, false);
  await assert.rejects(ensureSchema(db, 6), /schema is at 8, which needs code for schema 7 or later/);
});

test('code at 7 (this one, migrations deploy) on a newer database: works if it accepts 7, refused if not', async () => {
  const ok = await atSeven();
  await later(ok, 8, 7);
  await core(ok).files.list({ actor: { user: 'ana', workspace: 'acme', role: 'member' } });
  const no = await atSeven();
  await later(no, 8, 8);
  await assert.rejects(core(no).files.list({ actor: { user: 'ana', workspace: 'acme', role: 'member' } }), /schema is at 8, which needs code for schema 8 or later, and this version is for 7/);
});

test('a database that skipped a version is judged by its newest row: the skipped one cannot hide a raise', async () => {
  const db = await atSeven();
  await later(db, 9, 8); // migrated from 7 straight to 9; 8 raised minReader to 8, and 9 carries it
  assert.equal((await schemaVerdict(db, 7) as { compatible: boolean }).compatible, false);
});

test('a newer row without min_reader, as code before 7 writes it, means that version only', async () => {
  const db = await atSeven();
  await later(db, 8, null);
  assert.deepEqual(await schemaVerdict(db, 7), { kind: 'newer', version: 8, minReader: 8, compatible: false });
});

test('code at 7 on a database at 6: refused with migrations deploy, migrated with auto', async () => {
  const db = new PGlite();
  const sql = readFileSync(new URL('./fixtures/schema-v6.sql', import.meta.url), 'utf8');
  for (const s of sql.replace(/^--.*\n/gm, '').split(/;\s*\n/).map((x) => x.trim()).filter(Boolean)) await db.query(s);
  await assert.rejects(core(db).files.list({ actor: { user: 'ana', workspace: 'acme', role: 'member' } }), /schema is at 6 and this version needs 7/);
  await migrate(db);
  assert.deepEqual((await db.query<{ version: number; min_reader: number | null }>('SELECT version, min_reader FROM filelayer.schema_version ORDER BY version')).rows, [{ version: 6, min_reader: null }, { version: 7, min_reader: 6 }]);
});
