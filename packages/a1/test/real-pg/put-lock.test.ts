// A PUT to an upload that already has its bytes replaces the object: its statement locks the
// session row, then it deletes the object it replaces, held here until released. While that
// delete is held, uploads.complete is sent. With a project-scoped database each request is one
// transaction, so the PUT's row lock is held until its request commits, and complete waits on
// it: the test sees complete as a Lock waiter in pg_stat_activity and not finished. With a
// database of its own, no transaction is open around the store calls, so complete does not
// wait. The store here does not sign (MemoryStorage): Managed's s3() signs, and its uploads go
// to the bucket and never reach this PUT. This records what the code does today; it is not a
// claim that either order is the better one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Core, migrate } from '../../src/core.ts';
import { createFetchHandler } from '../../src/handler.ts';
import { projectScoped } from '../../src/project-scope.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import { MemoryStorage } from '../../src/index.ts';
import { APP_ROLE, ROUNDS, asDatabase, freshDatabase, lockWaiters, pool, urlFor } from './support.ts';

const APP = 'https://app.example';
const P = '0193a6f0-0000-7000-8000-0000000000cd';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function round(mode: 'project-scoped' | 'own') {
  return freshDatabase('put_lock', async ({ name, admin }) => {
    await migrate(asDatabase(admin));
    let hold: Promise<void> | null = null;
    let release!: () => void;
    let entered!: () => void;
    const inDelete = new Promise<void>((r) => { entered = r; });
    const inner = new MemoryStorage();
    const storage = new Proxy(inner, {
      get(t, prop) {
        const v = Reflect.get(t, prop, t);
        if (typeof v !== 'function') return v;
        if (prop === 'delete') return async (key: string) => { if (hold) { entered(); await hold; } return v.call(t, key); };
        return v.bind(t);
      },
    });
    let database: unknown = admin;
    let app: ReturnType<typeof pool> | null = null;
    if (mode === 'project-scoped') {
      for (const sql of managedGrantsSql(APP_ROLE.name, 'filelayer_maintenance')) await admin.query(sql);
      await admin.query('INSERT INTO filelayer.project (id) VALUES ($1)', [P]);
      app = pool(urlFor(name, APP_ROLE), 8);
      database = projectScoped(asDatabase(app), P, { strict: true });
    }
    try {
      const core = new Core({ database: database as never, storage, publicUrl: APP, signingSecret: 'put-lock-signing-secret-32-chars!', migrations: 'deploy' });
      const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'acme', role: 'member' as const }));
      const create = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'twice.txt', size: 3, contentType: 'text/plain' }) }));
      assert.equal(create.status, 201, await create.clone().text());
      const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
      const headers = { ...u.put.headers };
      delete headers['content-length'];
      const put = () => handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }));
      assert.equal((await put()).status, 200, 'the first PUT');
      hold = new Promise<void>((r) => { release = r; });
      const second = put();
      await inDelete;
      let completeDone = false;
      const complete = handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).then((r) => { completeDone = true; return r; });
      let waiters = 0;
      for (let k = 0; k < 100 && !completeDone; k++) {
        waiters = await lockWaiters(admin);
        if (waiters) break;
        await sleep(20);
      }
      const doneWhileHeld = completeDone;
      hold = null;
      release();
      const [s2, c] = await Promise.all([second, complete]);
      return { waiters, doneWhileHeld, put2: s2.status, complete: c.status };
    } finally { await app?.end(); }
  });
}

for (let r = 1; r <= ROUNDS; r++) {
  test(`project-scoped database, store that does not sign, round ${r}: complete waits on the session row a PUT's open request transaction locked`, async () => {
    const got = await round('project-scoped');
    assert.equal(got.put2, 200);
    assert.equal(got.complete, 200);
    assert.ok(got.waiters >= 1, `complete was seen waiting on a lock (${got.waiters} waiters)`);
    assert.equal(got.doneWhileHeld, false, 'complete did not finish while the PUT held the row');
  });
  test(`database of its own, store that does not sign, round ${r}: complete does not wait on a PUT that is still calling the store`, async () => {
    const got = await round('own');
    assert.equal(got.put2, 200);
    assert.equal(got.complete, 200);
    assert.equal(got.waiters, 0, 'nothing waited on a lock');
    assert.equal(got.doneWhileHeld, true, 'complete finished while the PUT was held in its store call');
  });
}
