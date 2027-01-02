// A link with maxDownloads 1 and N GETs of it at once, self-hosted, on a real PostgreSQL with a
// pool of several connections. The spec says the limit "is taken atomically": here every request
// has to have looked the link up and found it unused before any of them may take the download. A
// gate on the pool holds each request's taking UPDATE until all N have reached it, or 3 s pass; if
// they do not all arrive, the round fails with "race not reached" rather than passing on requests
// that ran one after the other. Released together, the N UPDATEs meet on the grant's row lock, and
// only the statement's own condition (download_count < max_downloads) can refuse the others.
//
// The contract: exactly one 200 with the bytes, N - 1 not_found (404), download_count 1, one
// links.content allow in the trail. The losers are refused links, and a refused link records one
// deny per link and reason an hour: here they also send their deny INSERTs together, gated the
// same way, so the count of 1 is a real-Postgres check of that rule under concurrency as well. With 12
// at once it found that rule broken (2 of 30 rounds wrote two denies): see #writeLinkDenial.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { filelayer, MemoryStorage, type ActorContext } from '../../src/index.ts';
import { ROUNDS, freshDatabase, pool, urlFor } from './support.ts';

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const N = Number(process.env.LASTDL_N ?? 6);

type Gate = { armed: boolean; arrived: number; wanted: number; open: Promise<void>; release: () => void };
const gate = (wanted: number): Gate => {
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  return { armed: false, arrived: 0, wanted, open, release };
};

/** Holds every query whose SQL matches, on the pool or on a client it hands out, each until its gate is full or 3 s pass. */
function gateQueries(p: pg.Pool, gates: [match: (sql: string) => boolean, g: Gate][]) {
  const hold = async (q: unknown) => {
    const sql = typeof q === 'string' ? q.trimStart() : '';
    for (const [match, g] of gates) {
      if (g.armed && match(sql)) {
        if (++g.arrived >= g.wanted) g.release();
        await Promise.race([g.open, new Promise((r) => setTimeout(r, 3000))]);
      }
    }
  };
  const pq = p.query.bind(p) as (...a: unknown[]) => unknown;
  (p as unknown as { query: (...a: unknown[]) => unknown }).query = async (...a: unknown[]) => { await hold(a[0]); return pq(...a); };
  const connect = p.connect.bind(p) as (...a: unknown[]) => Promise<pg.PoolClient>;
  (p as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...a: unknown[]) => {
    if (a.length) return connect(...a); // pool.query's own callback form: untouched
    return connect().then((client) => {
      const c = client as pg.PoolClient & { __gated?: boolean };
      if (c.__gated) return c;
      c.__gated = true;
      const cq = c.query.bind(c) as (...qa: unknown[]) => unknown;
      // pool.query runs on these clients too, with a callback: that call was held already, above.
      (c as unknown as { query: (...qa: unknown[]) => unknown }).query = (...qa: unknown[]) => (typeof qa[qa.length - 1] === 'function' ? cq(...qa) : hold(qa[0]).then(() => cq(...qa)));
      return c;
    });
  };
}

for (let round = 1; round <= ROUNDS; round++) {
  test(`the last download, round ${round}: ${N} GETs of a maxDownloads 1 link at once, one 200, ${N - 1} not_found, one allow and one deny`, async () => {
    await freshDatabase('lastdl', async ({ name }) => {
      const app = pool(urlFor(name), N + 2);
      try {
        const take = gate(N);
        const deny = gate(N - 1);
        // The taking UPDATE, and the statement where a refused link's deny takes its try-lock (the
        // per-link-and-reason lock that lets one of them write); the winner's allow is not held.
        gateQueries(app, [
          [(sql) => sql.startsWith('UPDATE filelayer."grant" SET download_count'), take],
          [(sql) => sql.includes('pg_try_advisory_xact_lock(hashtextextended('), deny],
        ]);
        const fl = filelayer({ database: app, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'last-download-signing-secret-32-chars', resolveActor: () => ana });
        await fl.ready();
        const body = new TextEncoder().encode('hello');
        const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' });
        assert.ok(u.put, 'a single-PUT upload');
        assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
        const file = await fl.uploads.complete(u.id, { actor: ana });
        const link = (await fl.shares.link(file.id, { actor: ana, maxDownloads: 1 })) as unknown as { url: string };

        take.armed = true;
        deny.armed = true;
        const answers = await Promise.all(Array.from({ length: N }, () => fl.handlers.fetch(new Request(link.url))));
        take.armed = false;
        deny.armed = false;
        assert.equal(take.arrived, N, `race not reached: ${take.arrived} requests reached the taking UPDATE, not ${N}`);
        const statuses = answers.map((r) => r.status).sort();
        assert.deepEqual(statuses, [200, ...Array(N - 1).fill(404)], `${N} GETs at once answered ${statuses.join(', ')}`);
        assert.equal(deny.arrived, N - 1, `the losers' denials did not arrive together: ${deny.arrived}, not ${N - 1}`);
        const won = answers.find((r) => r.status === 200)!;
        assert.equal(await won.text(), 'hello');
        await Promise.all(answers.filter((r) => r !== won).map((r) => r.body?.cancel()));

        const n = async (sql: string, params: unknown[] = []) => ((await app.query(sql, params)).rows[0] as { n: number }).n;
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE subject_type = 'link'`), 1, 'one link in this round');
        assert.equal(await n(`SELECT download_count AS n FROM filelayer."grant" WHERE subject_type = 'link'`), 1, 'download_count');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'link.download' AND decision = 'allow'`), 1, 'one link.download allow');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'link.download' AND decision = 'deny'`), 1, 'one link.download deny for the link and reason this hour');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'link.download' AND decision = 'deny' AND reason = 'link_used_up'`), 1, 'the deny says link_used_up');
      } finally {
        await app.end();
      }
    });
  });
}
