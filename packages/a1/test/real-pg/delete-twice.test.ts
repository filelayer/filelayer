// Two files.delete calls on the same file at once, self-hosted, on a real PostgreSQL with a pool of
// several connections: each delete's trash transaction gets its own client. A barrier on that
// transaction's BEGIN holds each until both deletes have read the file as ready, so both reach the
// trash UPDATE together; if they do not within 3 s, the round fails with "race not reached" rather
// than passing on calls that ran one after the other. Reads go through pool.query and are not held.
// The contract (PR 114): one answers, the other is not_found; one purge job, one file.trash allow and
// one deny with reason not_found, counted after both calls returned. Rounds alternate the second
// caller between the same member and a workspace admin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { filelayer, FilelayerError, MemoryStorage, type ActorContext } from '../../src/index.ts';
import { ROUNDS, freshDatabase, pool, urlFor } from './support.ts';

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const eva: ActorContext = { user: 'eva', workspace: 'org_1', role: 'admin' };

/** Holds every BEGIN sent on a client of p while armed, until two have arrived or 3 s pass. */
function gateBegins(p: pg.Pool) {
  const gate = { armed: false, arrived: 0 };
  let release!: () => void;
  const opened = new Promise<void>((r) => (release = r));
  const connect = p.connect.bind(p) as (...a: unknown[]) => Promise<pg.PoolClient>;
  (p as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...a: unknown[]) => {
    if (a.length) return connect(...a); // pool.query's own callback form: untouched
    return connect().then((client) => {
      const c = client as pg.PoolClient & { __gated?: boolean };
      if (c.__gated) return c; // a pooled client comes back: wrapped once
      c.__gated = true;
      const q = c.query.bind(c) as (...qa: unknown[]) => unknown;
      (c as unknown as { query: (...qa: unknown[]) => unknown }).query = async (...qa: unknown[]) => {
        if (gate.armed && qa[0] === 'BEGIN') {
          if (++gate.arrived >= 2) release();
          await Promise.race([opened, new Promise((r) => setTimeout(r, 3000))]);
        }
        return q(...qa);
      };
      return c;
    });
  };
  return gate;
}

for (let round = 1; round <= ROUNDS; round++) {
  const second = round % 2 ? ana : eva;
  test(`two deletes at once, round ${round} (second by ${second === ana ? 'the same member' : 'an admin'}): one succeeds, one is not_found, one purge job, one allow and one deny`, async () => {
    await freshDatabase('deltwice', async ({ name }) => {
      const app = pool(urlFor(name), 8);
      try {
        const gate = gateBegins(app);
        const fl = filelayer({ database: app, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'delete-twice-signing-secret-32-chars', resolveActor: () => ana });
        await fl.ready();
        const body = new TextEncoder().encode('hello');
        const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' });
        assert.ok(u.put, "a single-PUT upload");
        assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: "PUT", headers: u.put.headers, body }))).status, 200);
        const file = await fl.uploads.complete(u.id, { actor: ana });
        gate.armed = true;
        const results = await Promise.allSettled([fl.files.delete(file.id, { actor: ana }), fl.files.delete(file.id, { actor: second })]);
        gate.armed = false;
        assert.equal(gate.arrived, 2, `race not reached: ${gate.arrived} trash transactions arrived, not 2`);
        const said = results.map((r) => (r.status === 'fulfilled' ? '204' : String((r.reason as { code?: string })?.code ?? r.reason)));
        assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected'], `two deletes at once answered ${said.join(' and ')}`);
        const lost = (results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason;
        assert.ok(lost instanceof FilelayerError && lost.code === 'not_found', `the losing delete got ${String(lost)}`);
        const n = async (sql: string) => ((await app.query(sql)).rows[0] as { n: number }).n;
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.job WHERE kind = 'purge_file'`), 1, 'one purge job');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'file.trash' AND decision = 'allow'`), 1, 'one file.trash allow');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'file.trash' AND decision = 'deny'`), 1, 'one file.trash deny');
      } finally {
        await app.end();
      }
    });
  });
}
