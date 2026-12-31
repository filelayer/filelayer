// A retention hold set while files.delete is on its way, self-hosted, on a real PostgreSQL with a pool.
// The app sets filelayer.file.retain_until itself (no operation does), so a hold can land between the
// delete's read of the file, which found none, and its trash UPDATE. A gate holds that UPDATE; while it
// is held, a hold of one day is written from another connection and committed; then the UPDATE goes.
// The contract: the delete answers retention_hold (409) with the hold's time, the file stays ready,
// no purge job is written, and the trail has the deny. The hold is compared with the database's clock,
// in the UPDATE, so neither the read nor this server's clock decides.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { filelayer, FilelayerError, MemoryStorage, type ActorContext } from '../../src/index.ts';
import { ROUNDS, freshDatabase, pool, urlFor } from './support.ts';

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };

/** Holds the trash UPDATE, sent on a pooled client inside its transaction, until released or 5 s pass. */
function gateTrash(p: pg.Pool) {
  const g = { armed: false, reached: false, hold: null as Promise<void> | null };
  let reached!: () => void;
  const atGate = new Promise<void>((r) => (reached = r));
  const connect = p.connect.bind(p) as (...a: unknown[]) => Promise<pg.PoolClient>;
  (p as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...a: unknown[]) => {
    if (a.length) return connect(...a);
    return connect().then((client) => {
      const c = client as pg.PoolClient & { __gated?: boolean };
      if (c.__gated) return c;
      c.__gated = true;
      const cq = c.query.bind(c) as (...qa: unknown[]) => unknown;
      (c as unknown as { query: (...qa: unknown[]) => unknown }).query = async (...qa: unknown[]) => {
        if (typeof qa[qa.length - 1] === 'function') return cq(...qa);
        if (g.armed && typeof qa[0] === 'string' && qa[0].trimStart().startsWith(`UPDATE filelayer.file SET state = 'trashed'`)) {
          g.reached = true;
          reached();
          await Promise.race([g.hold, new Promise((r) => setTimeout(r, 5000))]);
        }
        return cq(...qa);
      };
      return c;
    });
  };
  return { g, atGate };
}

for (let round = 1; round <= ROUNDS; round++) {
  test(`retention vs delete, round ${round}: a hold committed while the delete is on its way stops it`, async () => {
    await freshDatabase('retdel', async ({ name, admin }) => {
      const db = pool(urlFor(name), 6);
      try {
        const { g, atGate } = gateTrash(db);
        const fl = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'retention-delete-signing-secret-32c', resolveActor: () => ana });
        await fl.ready();
        const body = new TextEncoder().encode('hello');
        const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain' }) as { id: string; put: { url: string; headers: Record<string, string> } };
        assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
        await fl.uploads.complete(u.id, { actor: ana });
        const file = (await admin.query<{ id: string }>(`SELECT id FROM filelayer.file`)).rows[0]!;
        const { id } = (await fl.files.list({ actor: ana }) as unknown as { files: { id: string }[] }).files[0]!;

        let release!: () => void;
        g.hold = new Promise<void>((r) => (release = r));
        g.armed = true;
        const deleting = fl.files.delete(id, { actor: ana }).then(() => 'deleted', (e) => e);
        await Promise.race([atGate, new Promise((r) => setTimeout(r, 5000))]);
        assert.ok(g.reached, 'race not reached: the delete did not get to its trash UPDATE');
        await admin.query(`UPDATE filelayer.file SET retain_until = now() + interval '1 day' WHERE id = $1`, [file.id]);
        release();
        const out = await deleting;
        g.armed = false;

        assert.ok(out instanceof FilelayerError && out.code === 'retention_hold', `the delete answered ${out instanceof Error ? (out as FilelayerError).code ?? out.message : out}`);
        assert.ok((out as FilelayerError & { details?: { retainUntil?: string } }).details?.retainUntil, 'retention_hold carries details.retainUntil');
        const n = async (sql: string) => ((await admin.query(sql)).rows[0] as { n: number }).n;
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.file WHERE state = 'ready'`), 1, 'the file is still ready');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.job WHERE kind = 'purge_file'`), 0, 'no purge job');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'file.trash' AND decision = 'allow'`), 0, 'no file.trash allow');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'file.trash' AND decision = 'deny' AND reason = 'retention_hold'`), 1, 'one file.trash deny, retention_hold');
      } finally { await db.end(); }
    });
  });
}
