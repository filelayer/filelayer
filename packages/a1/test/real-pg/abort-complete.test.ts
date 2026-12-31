// uploads.abort and uploads.complete at once on the same upload, self-hosted, on a real PostgreSQL with
// a pool of several connections, a disk store under a temporary folder. test/abort-complete-race.test.ts
// forces each order on PGlite by running one call inside the other, one transaction at a time; here
// the two are on their own connections and only the session's row lock orders them.
//
// A gate holds each call's claiming UPDATE (state = 'completed' or 'aborted' ... WHERE state = 'open')
// until both have reached it: both have read the session as open. Then it lets one claim (complete in
// odd rounds, abort in even ones) and holds that call's COMMIT; lets the other send its claim; and
// releases the COMMIT only once pg_stat_activity shows the other waiting on a lock. So the second claim
// is made while the first holds the row, and only its WHERE state = 'open', read again after the
// first commits, can refuse it. A round where the calls do not cross like this fails with "race not
// reached".
//
// The outcome is one of two, whole (N219, N230):
//   complete won: the file is ready with its bytes in the store, abort answers upload_closed, one
//                 upload.complete allow and no upload.abort allow;
//   abort won:    the file is purged, nothing is left in the store, complete answers upload_closed,
//                 one upload.abort allow and no upload.complete allow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { filelayer, DiskStorage, type ActorContext } from '../../src/index.ts';
import { ROUNDS, freshDatabase, lockWaiters, pool, urlFor } from './support.ts';

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
type Kind = 'complete' | 'abort';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((r) => (resolve = r)); return { promise, resolve }; };

/** Crosses the two claims on p as described above; admin reads pg_stat_activity. */
function crossClaims(p: pg.Pool, admin: pg.Pool, first: Kind) {
  const g = { armed: false, arrived: 0, waiterSeen: false, firstClaimed: false };
  const both = deferred();
  const secondGo = deferred();
  const kindOf = (sql: string): Kind | null =>
    sql.includes(`UPDATE filelayer.upload_session SET state = 'completed'`) ? 'complete' : sql.includes(`UPDATE filelayer.upload_session SET state = 'aborted'`) ? 'abort' : null;
  const connect = p.connect.bind(p) as (...a: unknown[]) => Promise<pg.PoolClient>;
  (p as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...a: unknown[]) => {
    if (a.length) return connect(...a);
    return connect().then((client) => {
      const c = client as pg.PoolClient & { __gated?: boolean; __first?: boolean };
      if (c.__gated) return c;
      c.__gated = true;
      const cq = c.query.bind(c) as (...qa: unknown[]) => Promise<unknown>;
      (c as unknown as { query: (...qa: unknown[]) => unknown }).query = async (...qa: unknown[]) => {
        // pool.query runs on these clients too, with a callback: never held.
        if (typeof qa[qa.length - 1] === 'function') return cq(...qa);
        const sql = typeof qa[0] === 'string' ? qa[0] : '';
        const kind = g.armed ? kindOf(sql) : null;
        if (kind) {
          if (++g.arrived >= 2) both.resolve();
          await Promise.race([both.promise, sleep(3000)]);
          if (kind === first) {
            c.__first = true;
            const out = await cq(...qa);
            g.firstClaimed = true;
            secondGo.resolve();
            return out;
          }
          await Promise.race([secondGo.promise, sleep(3000)]);
          return cq(...qa);
        }
        if (c.__first && sql === 'COMMIT') {
          c.__first = false;
          for (let i = 0; i < 300 && !g.waiterSeen; i++) { if ((await lockWaiters(admin)) > 0) g.waiterSeen = true; else await sleep(10); }
        }
        return cq(...qa);
      };
      return c;
    });
  };
  return g;
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) out.push(join(e.parentPath, e.name));
  return out;
}

for (let round = 1; round <= ROUNDS; round++) {
  test(`abort and complete at once, round ${round} (${round % 2 ? 'complete' : 'abort'} claims first): it wins, whole, and the other is upload_closed`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fl-abort-complete-'));
    try {
      const first: Kind = round % 2 ? 'complete' : 'abort';
      await freshDatabase('abortcmp', async ({ name, admin }) => {
        const db = pool(urlFor(name), 8);
        try {
          const gate = crossClaims(db, admin, first);
          const fl = filelayer({ database: db, storage: new DiskStorage(dir), publicUrl: 'http://app.test', signingSecret: 'abort-complete-signing-secret-32ch', resolveActor: () => ana });
          await fl.ready();
          const body = new TextEncoder().encode('hello');
          const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain' }) as { id: string; fileId: string; put: { url: string; headers: Record<string, string> } };
          assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
          assert.equal((await filesUnder(dir)).length, 1, 'the PUT left one object');

          gate.armed = true;
          const [c, a] = await Promise.allSettled([fl.uploads.complete(u.id, { actor: ana }), fl.uploads.abort(u.id, { actor: ana })]);
          gate.armed = false;
          assert.equal(gate.arrived, 2, `race not reached: ${gate.arrived} claiming UPDATEs arrived, not 2`);
          assert.ok(gate.firstClaimed && gate.waiterSeen, `race not reached: the ${first === 'complete' ? 'abort' : 'complete'} was not seen waiting on the ${first}'s row lock`);

          const code = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'ok' : String((r.reason as { code?: string })?.code ?? r.reason));
          const n = async (sql: string) => ((await db.query(sql)).rows[0] as { n: number }).n;
          const allows = async (action: string) => n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = '${action}' AND decision = 'allow'`);
          const state = (await db.query<{ state: string }>(`SELECT state FROM filelayer.file`)).rows.map((r) => r.state);
          const left = await filesUnder(dir);
          const said = `complete ${code(c)}, abort ${code(a)}, file ${state.join(',')}, ${left.length} object(s) left`;

          // The one that claimed first wins: the other read the session as open, and its claim waited.
          if (first === 'complete') {
            assert.equal(code(a), 'upload_closed', said);
            assert.deepEqual(state, ['ready'], said);
            assert.equal(left.length, 1, said);
            assert.equal(await allows('upload.complete'), 1, 'one upload.complete allow');
            assert.equal(await allows('upload.abort'), 0, 'no upload.abort allow');
          } else {
            assert.equal(code(a), 'ok', said);
            assert.equal(code(c), 'upload_closed', said);
            assert.deepEqual(state, ['purged'], said);
            assert.equal(left.length, 0, said);
            assert.equal(await allows('upload.abort'), 1, 'one upload.abort allow');
            assert.equal(await allows('upload.complete'), 0, 'no upload.complete allow');
          }
        } finally { await db.end(); }
      });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
}
