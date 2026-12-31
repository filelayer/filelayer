// The same Idempotency-Key at once, self-hosted, on a real PostgreSQL with a pool of several
// connections (spec: a retry with the same key and request gets the same answer, another request
// with it is idempotency_key_reused, "however the calls interleave"). PGlite runs one transaction at
// a time, so test/idempotency-race.test.ts cannot make the calls cross; here they do. A gate holds
// each call's INSERT until all N have reached it, or 3 s pass: every call has looked for a prior row
// and found none, and only the insert's ON CONFLICT on the key's index can decide. If they do not all
// arrive, the round fails with "race not reached". uploads.create inserts through pool.query;
// shares.link inserts inside a transaction under the file's FOR SHARE lock, on a pooled client, so
// the gate wraps both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { filelayer, FilelayerError, MemoryStorage, type ActorContext } from '../../src/index.ts';
import { ROUNDS, freshDatabase, pool, urlFor } from './support.ts';

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const N = 6;

/** Holds every query whose SQL matches, on the pool or on a client it hands out, until N have arrived or 3 s pass. */
function gateInserts(p: pg.Pool, match: (sql: string) => boolean) {
  const g = { armed: false, arrived: 0 };
  let release!: () => void;
  const open = new Promise<void>((r) => (release = r));
  const hold = async (sql: unknown) => {
    if (g.armed && typeof sql === 'string' && match(sql.trimStart())) {
      if (++g.arrived >= N) release();
      await Promise.race([open, new Promise((r) => setTimeout(r, 3000))]);
    }
  };
  const pq = p.query.bind(p) as (...a: unknown[]) => unknown;
  (p as unknown as { query: (...a: unknown[]) => unknown }).query = async (...a: unknown[]) => { await hold(a[0]); return pq(...a); };
  const connect = p.connect.bind(p) as (...a: unknown[]) => Promise<pg.PoolClient>;
  (p as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...a: unknown[]) => {
    if (a.length) return connect(...a);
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
  return g;
}

const INSERT_SESSION = (sql: string) => sql.startsWith('WITH s AS (INSERT INTO filelayer.upload_session');
const INSERT_LINK = (sql: string) => sql.startsWith('INSERT INTO filelayer."grant"') && sql.includes('idempotency_key');

async function app(name: string, match: (sql: string) => boolean) {
  const db = pool(urlFor(name), N + 2);
  const gate = gateInserts(db, match);
  const fl = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'idem-at-once-signing-secret-32chars', resolveActor: () => ana });
  await fl.ready();
  const n = async (sql: string) => ((await db.query(sql)).rows[0] as { n: number }).n;
  return { db, gate, fl, n };
}

const codes = (got: PromiseSettledResult<unknown>[]) => got.map((g) => (g.status === 'fulfilled' ? 'ok' : String((g.reason as { code?: string })?.code ?? g.reason)));

for (let round = 1; round <= ROUNDS; round++) {
  test(`same Idempotency-Key, round ${round}: ${N} uploads.create at once with the same request are one upload, none fails`, async () => {
    await freshDatabase('idem_up', async ({ name }) => {
      const { db, gate, fl, n } = await app(name, INSERT_SESSION);
      try {
        const create = () => fl.uploads.create({ actor: ana, name: 'a.txt', size: 3, contentType: 'text/plain' }, { idempotencyKey: 'same-key' } as never) as Promise<{ id: string }>;
        gate.armed = true;
        const got = await Promise.allSettled(Array.from({ length: N }, create));
        gate.armed = false;
        assert.equal(gate.arrived, N, `race not reached: ${gate.arrived} calls reached the insert, not ${N}`);
        assert.deepEqual(codes(got), Array(N).fill('ok'), 'no call fails');
        assert.equal(new Set(got.map((g) => (g as PromiseFulfilledResult<{ id: string }>).value.id)).size, 1, 'one upload id');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.upload_session`), 1, 'one session row');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.file`), 1, 'one file row');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.file_version`), 1, 'one version row');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'upload.create' AND decision = 'allow'`), 1, 'one upload.create allow');
      } finally { await db.end(); }
    });
  });

  test(`same Idempotency-Key, round ${round}: ${N} uploads.create at once with different requests, one wins, the others are idempotency_key_reused`, async () => {
    await freshDatabase('idem_re', async ({ name }) => {
      const { db, gate, fl, n } = await app(name, INSERT_SESSION);
      try {
        const create = (i: number) => fl.uploads.create({ actor: ana, name: `f${i}.txt`, size: 3, contentType: 'text/plain' }, { idempotencyKey: 'k2' } as never);
        gate.armed = true;
        const got = await Promise.allSettled(Array.from({ length: N }, (_, i) => create(i)));
        gate.armed = false;
        assert.equal(gate.arrived, N, `race not reached: ${gate.arrived} calls reached the insert, not ${N}`);
        assert.deepEqual(codes(got).sort(), ['ok', ...Array(N - 1).fill('idempotency_key_reused')].sort());
        for (const g of got) if (g.status === 'rejected') assert.ok(g.reason instanceof FilelayerError, String(g.reason));
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.upload_session`), 1, 'one session row');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.file`), 1, 'one file row');
      } finally { await db.end(); }
    });
  });

  test(`same Idempotency-Key, round ${round}: ${N} shares.link at once with the same request are one link, none fails`, async () => {
    await freshDatabase('idem_ln', async ({ name }) => {
      const { db, gate, fl, n } = await app(name, INSERT_LINK);
      try {
        const body = new TextEncoder().encode('abc');
        const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain' }) as { id: string; put: { url: string; headers: Record<string, string> } };
        assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
        const file = await fl.uploads.complete(u.id, { actor: ana }) as { id: string };
        const link = () => fl.shares.link(file.id, { actor: ana, expiresIn: 3600 }, { idempotencyKey: 'link-key' } as never) as Promise<{ id: string }>;
        gate.armed = true;
        const got = await Promise.allSettled(Array.from({ length: N }, link));
        gate.armed = false;
        assert.equal(gate.arrived, N, `race not reached: ${gate.arrived} calls reached the insert, not ${N}`);
        assert.deepEqual(codes(got), Array(N).fill('ok'), 'no call fails');
        assert.equal(new Set(got.map((g) => (g as PromiseFulfilledResult<{ id: string }>).value.id)).size, 1, 'one link id');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE subject_type = 'link'`), 1, 'one link row');
        assert.equal(await n(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'share.create' AND decision = 'allow'`), 1, 'one share.create allow');
      } finally { await db.end(); }
    });
  });
}
