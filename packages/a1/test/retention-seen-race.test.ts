// N345. ready() notes the project's audit retention with last_seen = now(), and a trigger refuses a
// last_seen that goes back (AB-2). now() is when the request's transaction began, so of two requests
// of one project at once, the one that began first and writes second set an older last_seen, the
// trigger refused it, and the request failed with a 500. last_seen now never goes back. The trigger
// is unchanged. A stored last_seen newer than this request's now() is the state that other request
// leaves; PGlite is one connection, so the test makes that state directly.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });
const core = (db: PGlite) => new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'retention-seen-race-secret' });

test('a request whose now() is older than the project\'s last_seen still starts, and last_seen does not go back (N345)', async () => {
  const db = new PGlite();
  await migrate(db);
  assert.equal((await createFetchHandler(core(db), resolve)(new Request(`${APP}/api/filelayer/files`))).status, 200);
  // Another request of the project, which began later, has already written.
  await db.query(`UPDATE filelayer.audit_retention_seen SET last_seen = now() + interval '5 seconds'`);
  const ahead = (await db.query<{ t: Date }>(`SELECT last_seen AS t FROM filelayer.audit_retention_seen`)).rows[0]!.t;
  const res = await createFetchHandler(core(db), resolve)(new Request(`${APP}/api/filelayer/files`));
  assert.equal(res.status, 200, await res.clone().text());
  const after = (await db.query<{ t: Date }>(`SELECT last_seen AS t FROM filelayer.audit_retention_seen`)).rows[0]!.t;
  assert.equal(after.getTime(), ahead.getTime(), 'kept, not pulled back');
  // The trigger still refuses a last_seen that goes back.
  await assert.rejects(db.query(`UPDATE filelayer.audit_retention_seen SET last_seen = now() - interval '1 day'`), /audit_retention_seen|only moves forward|P0001|forward/i);
});

test('a start that fails is not kept: the next request starts again (06, with N345)', async () => {
  const db = new PGlite();
  await migrate(db);
  // The first start fails once, at the step N345 was about (a database answer, as the trigger gave).
  let failures = 1;
  const failingOnce = new Proxy(db, {
    get(target, key) {
      if (key === 'query') return (sql: string, params?: unknown[]) => {
        if (failures > 0 && /INSERT INTO filelayer\.audit_retention_seen/.test(sql)) { failures--; return Promise.reject(new Error('start fails once')); }
        return target.query(sql, params);
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const handle = createFetchHandler(core(failingOnce as PGlite), resolve);
  const error = console.error;
  console.error = () => {};
  try {
    assert.equal((await handle(new Request(`${APP}/api/filelayer/files`))).status, 500, 'the failed start');
  } finally {
    console.error = error;
  }
  const again = await handle(new Request(`${APP}/api/filelayer/files`));
  assert.equal(again.status, 200, await again.clone().text());
});
