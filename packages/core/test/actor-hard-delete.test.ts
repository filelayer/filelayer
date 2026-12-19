/**
 * DELETING AN ACTOR'S ROW MUST NOT BRING BACK WHAT THEY ISSUED.
 *
 * `file_grant.created_by` was `ON DELETE SET NULL`. A grant with no issuer is
 * a control-plane grant, and liveness does not look for an issuer it does not
 * have, so `DELETE FROM actor` turned every grant that person had issued into
 * a live server grant -- including the ones `softDeleteActor()` had already
 * cut. Migration 017 made the key `ON DELETE CASCADE`.
 *
 * Every subject type is covered, with every capability that changes what the
 * holder can do (read, share onward, delete), plus a delegated grant below
 * one of them: cut, DELETE the row, still cut. And the same on a database
 * that held the old key and was migrated, not created whole.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Queryable } from '../src/db.ts';
import { newWorld, bytes, rejects } from './helpers.ts';

const MIGRATION_017 = readFileSync(
  fileURLToPath(new URL('../migrations/017-grant-issuer-cascade.sql', import.meta.url)),
  'utf8',
);

/** Put the key back the way every version up to 0.37.3 had it, and the version back to 16. */
async function toSchema16(db: Queryable): Promise<void> {
  const { rows } = await db.query<{ conname: string }>(
    `SELECT conname FROM pg_constraint
      WHERE conrelid = 'file_grant'::regclass AND contype = 'f' AND confrelid = 'actor'::regclass
        AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (created_by, project_id)%'`,
  );
  assert.equal(rows.length, 1, 'exactly one issuer key');
  const fk = rows[0]!.conname;
  await db.query(`ALTER TABLE file_grant DROP CONSTRAINT "${fk}"`);
  await db.query(
    `ALTER TABLE file_grant ADD CONSTRAINT "${fk}" FOREIGN KEY (created_by, project_id)
       REFERENCES actor (id, project_id) ON DELETE SET NULL (created_by)`,
  );
  await db.query(`DROP INDEX IF EXISTS grant_created_by_idx`);
  await db.query(`DELETE FROM filelayer_schema_version WHERE version = 17`);
  await db.query(
    `INSERT INTO filelayer_schema_version (version, introduced_in, note)
     VALUES (16, '0.36.0', 'test: a database at schema version 16') ON CONFLICT (version) DO NOTHING`,
  );
}

async function issuerOnDelete(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'file_grant'::regclass AND contype = 'f'
        AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (created_by, project_id)%'`,
  );
  return rows[0]!.def;
}

async function isLive(db: Queryable, grantId: string): Promise<boolean> {
  const { rows } = await db.query<{ live: boolean }>(`SELECT grant_is_live($1) AS live`, [grantId]);
  return Boolean(rows[0]!.live);
}

/**
 * Erika is a member of acme and owns a file there. She issues one grant of
 * every subject type; Bob delegates a link below the grant she gave him.
 */
async function world(opts: { schema16?: boolean } = {}) {
  const w = await newWorld();
  if (opts.schema16) await toSchema16(w.db);
  const alice = (await w.fl.createActor('alice')).id;
  const erika = (await w.fl.createActor('erika')).id;
  const bob = (await w.fl.createActor('bob')).id;
  const carl = (await w.fl.createActor('carl')).id;
  const acme = (await w.fl.createOrg('acme', 'Acme', { ownerActorId: alice })).id;
  const beta = (await w.fl.createOrg('beta', 'Beta', { ownerActorId: carl })).id;
  await w.fl.addMember({ actorId: alice }, acme, erika, 'member');

  const file = await w.fl.upload({ actorId: erika }, acme, {
    name: 'erika.txt',
    contentType: 'text/plain',
    body: bytes('hers'),
  });
  const as = { actorId: erika };
  const toBob = await w.fl.share(as, file.id, {
    subject: { type: 'actor', actorId: bob },
    capabilities: ['read', 'share', 'delete'],
  });
  const toOrg = await w.fl.share(as, file.id, { subject: { type: 'org', orgId: beta } });
  const toRole = await w.fl.share(as, file.id, { subject: { type: 'role', orgId: beta, minRole: 'owner' } });
  const link = await w.fl.share(as, file.id, { subject: { type: 'link' } });
  const locked = await w.fl.share(as, file.id, { subject: { type: 'link' }, password: 'pw-erika' });
  const pub = await w.fl.share(as, file.id, { subject: { type: 'anonymous' } });
  const delegated = await w.fl.share({ actorId: bob }, file.id, { subject: { type: 'link' } });

  const grants = { toBob, toOrg, toRole, link, locked, pub, delegated };
  return { ...w, alice, erika, bob, carl, acme, beta, file, grants };
}

type World = Awaited<ReturnType<typeof world>>;

/** Everything Erika issued, and everything below it, works. */
async function assertOpen(s: World): Promise<void> {
  for (const [name, g] of Object.entries(s.grants)) {
    assert.equal(await isLive(s.db, g.grantId), true, `${name} is live before anything is cut`);
  }
  assert.ok((await s.fl.read({ actorId: s.bob }, s.file.id)).body.byteLength > 0);
  assert.ok((await s.fl.read({ actorId: s.carl }, s.file.id)).body.byteLength > 0);
  assert.ok((await s.fl.read({ actorId: null }, s.file.id)).body.byteLength > 0);
  assert.ok((await s.fl.redeem(s.grants.link.secret!)).body.byteLength > 0);
  assert.ok((await s.fl.redeem(s.grants.locked.secret!, { password: 'pw-erika' })).body.byteLength > 0);
  assert.ok((await s.fl.redeem(s.grants.delegated.secret!)).body.byteLength > 0);
}

/** Nothing Erika issued works: not read, not share onward, not delete. */
async function assertCut(s: World, when: string): Promise<void> {
  for (const [name, g] of Object.entries(s.grants)) {
    assert.equal(await isLive(s.db, g.grantId), false, `${name} is not live ${when}`);
  }
  await rejects(() => s.fl.read({ actorId: s.bob }, s.file.id), 404);
  await rejects(() => s.fl.read({ actorId: s.carl }, s.file.id), 404);
  await rejects(() => s.fl.read({ actorId: null }, s.file.id), 404);
  await rejects(() => s.fl.redeem(s.grants.link.secret!), 404);
  await rejects(() => s.fl.redeem(s.grants.locked.secret!, { password: 'pw-erika' }), 404);
  await rejects(() => s.fl.redeem(s.grants.delegated.secret!), 404);
  await rejects(() => s.fl.share({ actorId: s.bob }, s.file.id, { subject: { type: 'link' } }), 404);
  await rejects(() => s.fl.delete({ actorId: s.bob }, s.file.id), 404);
  const { rows } = await s.db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM file WHERE id = $1 AND deleted_at IS NULL`,
    [s.file.id],
  );
  assert.equal(Number(rows[0]!.n), 1, `the file was not deleted through a grant ${when}`);
}

async function hardDelete(s: World): Promise<void> {
  await s.db.query(`DELETE FROM actor WHERE id = $1`, [s.erika]);
}

describe('deleting an actor row: what they issued stays cut', () => {
  it('the issuer key cascades, and an index serves it', async () => {
    const s = await newWorld();
    assert.match(await issuerOnDelete(s.db), /ON DELETE CASCADE$/);
    const { rows } = await s.db.query<{ def: string }>(
      `SELECT indexdef AS def FROM pg_indexes WHERE tablename = 'file_grant' AND indexname = 'grant_created_by_idx'`);
    assert.match(rows[0]?.def ?? '', /\(created_by, project_id\)/);
  });

  it('soft delete, then DELETE the row: every grant type stays cut, and the rows are gone', async () => {
    const s = await world();
    await assertOpen(s);
    await s.fl.softDeleteActor(s.erika);
    await assertCut(s, 'after softDeleteActor');
    await hardDelete(s);
    await assertCut(s, 'after DELETE FROM actor');
    const { rows } = await s.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM file_grant WHERE id = ANY($1::uuid[])`,
      [Object.values(s.grants).map((g) => g.grantId)],
    );
    assert.equal(Number(rows[0]!.n), 0, 'the grants she issued, and the one delegated below, are deleted');
  });

  it('DELETE the row with no soft delete first: everything she issued is cut', async () => {
    const s = await world();
    await assertOpen(s);
    await hardDelete(s);
    await assertCut(s, 'after DELETE FROM actor');
  });

  it("grants someone else issued are untouched when an actor's row is deleted", async () => {
    const s = await world();
    const fromAlice = await s.fl.share({ actorId: s.alice }, s.file.id, {
      subject: { type: 'actor', actorId: s.bob },
    });
    await hardDelete(s);
    assert.equal(await isLive(s.db, fromAlice.grantId), true);
    assert.ok((await s.fl.read({ actorId: s.bob }, s.file.id)).body.byteLength > 0);
  });
});

describe('deleting an org row still works with the issuer key cascading', () => {
  it('DELETE FROM org succeeds, takes its files and grants, and keeps its audit events', async () => {
    const s = await world();
    const { rows: before } = await s.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_event WHERE org_id = $1`, [s.acme]);
    assert.ok(Number(before[0]!.n) > 0);
    await s.db.query(`DELETE FROM org WHERE id = $1`, [s.acme]);
    const n = async (sql: string, p: unknown[]) =>
      Number((await s.db.query<{ n: number }>(sql, p)).rows[0]!.n);
    assert.equal(await n(`SELECT count(*)::int AS n FROM org WHERE id = $1`, [s.acme]), 0);
    assert.equal(await n(`SELECT count(*)::int AS n FROM file WHERE id = $1`, [s.file.id]), 0);
    assert.equal(await n(`SELECT count(*)::int AS n FROM file_grant WHERE file_id = $1`, [s.file.id]), 0);
    assert.equal(await n(`SELECT count(*)::int AS n FROM audit_event WHERE org_id = $1`, [s.acme]), Number(before[0]!.n));
    // The people are still there, and deleting one of them afterwards still works.
    await hardDelete(s);
    assert.equal(await n(`SELECT count(*)::int AS n FROM actor WHERE id = $1`, [s.erika]), 0);
  });
});

describe('migration 017 on a database that held the old key', () => {
  it('applies to version 16, sets CASCADE, records version 17, and refuses a second run', async () => {
    const s = await world({ schema16: true });
    assert.match(await issuerOnDelete(s.db), /ON DELETE SET NULL \(created_by\)$/);
    await s.db.exec!(MIGRATION_017);
    assert.match(await issuerOnDelete(s.db), /ON DELETE CASCADE$/);
    const idx = await s.db.query(`SELECT 1 FROM pg_indexes WHERE indexname = 'grant_created_by_idx'`);
    assert.equal(idx.rows.length, 1, 'the migration adds the index');
    const { rows } = await s.db.query<{ v: number }>(`SELECT max(version)::int AS v FROM filelayer_schema_version`);
    assert.equal(Number(rows[0]!.v), 17);
    await assert.rejects(() => s.db.exec!(MIGRATION_017), /already applied/);
  });

  it('grants issued before the migration: cut, DELETE the row, still cut', async () => {
    const s = await world({ schema16: true });
    await s.db.exec!(MIGRATION_017);
    await assertOpen(s);
    await s.fl.softDeleteActor(s.erika);
    await hardDelete(s);
    await assertCut(s, 'after the migration, softDeleteActor and DELETE');
  });

  /**
   * What the migration does NOT do, pinned so the documentation that says so
   * stays true: on the old key, a DELETE made the grants live again, and the
   * migration cannot tell those grants from your server's own. A revived link
   * still asks for its password; one that had expired, or had used its
   * downloads, stays dead.
   */
  it('on the old key a DELETE revived the grants, and the migration does not undo that', async () => {
    const s = await world({ schema16: true });
    const expired = await s.fl.share({ actorId: s.erika }, s.file.id, { subject: { type: 'link' }, expiresIn: 3600 });
    await s.db.query(`UPDATE file_grant SET expires_at = now() - interval '1 minute' WHERE id = $1`, [expired.grantId]);
    const spent = await s.fl.share({ actorId: s.erika }, s.file.id, { subject: { type: 'link' }, maxDownloads: 1 });
    await s.fl.redeem(spent.secret!);

    await s.fl.softDeleteActor(s.erika);
    await assertCut(s, 'after softDeleteActor');
    await hardDelete(s);

    assert.ok((await s.fl.redeem(s.grants.link.secret!)).body.byteLength > 0, 'revived on the old key');
    await s.db.exec!(MIGRATION_017);
    assert.ok((await s.fl.redeem(s.grants.link.secret!)).body.byteLength > 0, 'and still live after migrating');

    await assert.rejects(() => s.fl.redeem(s.grants.locked.secret!));
    assert.ok((await s.fl.redeem(s.grants.locked.secret!, { password: 'pw-erika' })).body.byteLength > 0);
    await assert.rejects(() => s.fl.redeem(expired.secret!));
    await assert.rejects(() => s.fl.redeem(spent.secret!));

    const { rows } = await s.db.query<{ id: string }>(
      `SELECT id FROM file_grant WHERE created_by IS NULL AND revoked_at IS NULL`,
    );
    const found = new Set(rows.map((r) => r.id));
    assert.ok(found.has(s.grants.link.grantId), 'the repair query in MIGRATIONS.md finds it');
  });
});
