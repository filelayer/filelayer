// B3 inside a request's transaction (09 and 06, 29 Dec 2026). Each request runs in one transaction
// (projectScoped, as Managed and an app with row security do). A call that finds no prior row for its
// Idempotency-Key and then meets the winner's row at the unique index gets 23505, and in a transaction
// Postgres then refuses every later statement (25P02): the read that answers as a retry failed. Two calls
// at once from the same user do not reach that window on Postgres today, because the actor upsert locks
// the user's row first; so the window is made here, not waited for: the winner is committed, and the
// loser's first lookup is answered with no rows. Shared by the suite (PGlite) and by a run against a real
// Postgres with several connections, which the suite does not have.
import assert from 'node:assert/strict';
import { MemoryStorage } from '../../src/index.ts';
import { Core, migrate } from '../../src/core.ts';
import { createFetchHandler } from '../../src/handler.ts';
import { projectScoped } from '../../src/project-scope.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import type { Database } from '../../src/db.ts';

const APP = 'http://app.test';
const P = '0193a6f0-0000-7000-8000-0000000000b3';
const LOOKUP = /^SELECT id, request_hash FROM filelayer\.(upload_session|"grant") WHERE workspace_id/;

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** The database with one switch: while hide is set, the next idempotency lookup answers no rows. */
function hiding(database: Database) {
  const state = { hide: false, hidden: 0 };
  const wrapQ = <T extends object>(q: T): T => new Proxy(q, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (prop === 'query') {
        return async (sql: string, params?: unknown[]) => {
          if (state.hide && typeof sql === 'string' && LOOKUP.test(sql)) { state.hide = false; state.hidden += 1; return { rows: [] }; }
          return (v as Q['query']).call(target, sql, params);
        };
      }
      if (typeof v !== 'function') return v;
      if (prop === 'transaction') return (fn: (tx: object) => Promise<unknown>) => (v as (f: (tx: object) => Promise<unknown>) => Promise<unknown>).call(target, (tx) => fn(wrapQ(tx)));
      if (prop === 'connect') return async () => wrapQ(await (v as () => Promise<object>).call(target));
      return (v as (...a: unknown[]) => unknown).bind(target);
    },
  });
  return { db: wrapQ(database as object) as Database, state };
}

/**
 * Runs both cases. admin: an empty database as its owner (migrated and granted here). app(): the same
 * database as filelayer_app, a role that exists and owns nothing, as a project-scoped database needs:
 * PGlite after SET ROLE, or a pg Pool that logs in as that role.
 */
export async function idempotencyInRequestTransaction(admin: Database, app: () => Promise<Database>): Promise<void> {
  await migrate(admin);
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await admin.query(sql);
  await admin.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [P]);
  const { db, state } = hiding(await app());
  const scoped = projectScoped(db, P, { strict: true });
  const core = new Core({ database: scoped, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'b3-in-transaction-secret-32-chars!', migrations: 'deploy' });
  const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'org_b3', role: 'member' as const }));
  const post = (path: string, key: string, body: unknown) => handle(new Request(`${APP}/api/filelayer${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) }));

  // uploads.create
  const input = { name: 'a.txt', size: 3, contentType: 'text/plain' };
  const first = await post('/uploads', 'in-tx-upload', input);
  assert.equal(first.status, 201, await first.clone().text());
  const won = (await first.json()) as { id: string; fileId: string; put: { url: string; headers: Record<string, string> } };
  state.hide = true;
  const again = await post('/uploads', 'in-tx-upload', input);
  assert.equal(state.hidden, 1, 'the loser looked and was told there was no prior upload');
  assert.equal(again.status, 201, `a retry's answer, not ${await again.clone().text()}`);
  assert.equal(((await again.json()) as { id: string }).id, won.id);
  state.hide = true;
  const other = await post('/uploads', 'in-tx-upload', { ...input, name: 'b.txt' });
  assert.equal(other.status, 409, await other.clone().text());
  assert.equal(((await other.json()) as { error: { code: string } }).error.code, 'idempotency_key_reused');

  // shares.link, on the file the upload makes
  const put = await handle(new Request(won.put.url, { method: 'PUT', headers: won.put.headers, body: new TextEncoder().encode('abc') }));
  assert.equal(put.status, 200, await put.clone().text());
  const done = await handle(new Request(`${APP}/api/filelayer/uploads/${won.id}/complete`, { method: 'POST' }));
  assert.equal(done.status, 200, await done.clone().text());
  const link = await post(`/files/${won.fileId}/shares`, 'in-tx-link', { expiresIn: 3600 });
  assert.equal(link.status, 201, await link.clone().text());
  const linkId = ((await link.json()) as { id: string }).id;
  state.hide = true;
  const linkAgain = await post(`/files/${won.fileId}/shares`, 'in-tx-link', { expiresIn: 3600 });
  assert.equal(state.hidden, 3);
  assert.equal(linkAgain.status, 201, `a retry's answer, not ${await linkAgain.clone().text()}`);
  const second = (await linkAgain.json()) as { id: string; url?: string };
  assert.equal(second.id, linkId);
  assert.equal(second.url, undefined, 'a retry is not shown the secret');
  const n = await scoped.run(() => scoped.query<{ uploads: number; links: number }>(`SELECT (SELECT count(*)::int FROM filelayer.upload_session) AS uploads, (SELECT count(*)::int FROM filelayer."grant" WHERE subject_type = 'link') AS links`));
  assert.deepEqual(n.rows[0], { uploads: 1, links: 1 });
}
