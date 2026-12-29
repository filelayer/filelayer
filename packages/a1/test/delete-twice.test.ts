// Two deletes of the same file at once. Each read the file as ready before either moved it to the
// trash, so both answered 204, and the second left a second purge job and a second file.trash in the
// audit trail. A delete sent after the first gets not_found, and so does Managed's second of two at
// once (07, 29 Dec 2026): one contract, so the delete whose update finds the file already trashed
// now answers that not_found and changes nothing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, FilelayerError, MemoryStorage, type ActorContext } from '../src/index.ts';

const APP = 'http://app.test';
const opened: PGlite[] = [];
after(async () => { for (const o of opened) await o.close(); });

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const admin: ActorContext = { user: 'eva', workspace: 'org_1', role: 'admin' };

/** While armed, each transaction waits until `want` have started or 2 s pass: both deletes have read the file. */
function barrier(db: PGlite) {
  const state = { armed: false, want: 2, arrived: 0, release: () => {} };
  let gate = new Promise<void>((r) => { state.release = r; });
  const wrapped = new Proxy(db, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (prop === 'transaction') {
        return async (fn: (tx: unknown) => Promise<unknown>) => {
          if (state.armed) {
            state.arrived++;
            if (state.arrived >= state.want) state.release();
            await Promise.race([gate, new Promise((r) => setTimeout(r, 2000))]);
          }
          return (v as Function).call(target, fn);
        };
      }
      return typeof v === 'function' ? (v as Function).bind(target) : v;
    },
  });
  return { wrapped, state, reset: () => { state.arrived = 0; gate = new Promise<void>((r) => { state.release = r; }); } };
}

async function setup() {
  const db = new PGlite();
  opened.push(db);
  const b = barrier(db);
  const fl = filelayer({ database: b.wrapped as unknown as PGlite, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'delete-twice-signing-secret-32-chars', resolveActor: () => ana });
  await fl.ready();
  const body = new TextEncoder().encode('hello');
  const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' }) as any;
  assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
  const file = await fl.uploads.complete(u.id, { actor: ana }) as any;
  const count = async (sql: string) => (await db.query<{ n: number }>(sql, [])).rows[0]!.n;
  return { db, fl, file, b, count };
}

const notFound = (e: unknown) => e instanceof FilelayerError && e.code === 'not_found';

test('a delete after a delete is not_found (the documented answer the race must match)', async () => {
  const { fl, file } = await setup();
  await fl.files.delete(file.id, { actor: ana });
  await assert.rejects(fl.files.delete(file.id, { actor: ana }), notFound);
});

for (const [label, second] of [['the same member twice', ana], ['the uploader and an admin', admin]] as const) {
  test(`two deletes at once, ${label}: one 204, one not_found, one purge job, one file.trash allow`, async () => {
    const { fl, file, b, count } = await setup();
    b.state.armed = true;
    const results = await Promise.allSettled([fl.files.delete(file.id, { actor: ana }), fl.files.delete(file.id, { actor: second })]);
    b.state.armed = false;
    // Control: both deletes reached the trash transaction, so both had read the file as ready.
    assert.equal(b.state.arrived, 2, 'race not reached: the two deletes did not both read the file before either trashed it');
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(notFound(lost.reason), `the losing delete got ${String(lost.reason)}`);
    assert.equal(await count(`SELECT count(*)::int AS n FROM filelayer.file WHERE state = 'trashed'`), 1);
    assert.equal(await count(`SELECT count(*)::int AS n FROM filelayer.job WHERE kind = 'purge_file'`), 1, 'one purge job');
    assert.equal(await count(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'file.trash' AND decision = 'allow'`), 1, 'one file.trash allow');
    assert.equal(await count(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action = 'file.trash' AND decision = 'deny'`), 1, 'the loser is recorded as a deny');
    // And the trash holds the file once: restore brings it back.
    const back = await fl.files.restore(file.id, { actor: ana }) as any;
    assert.equal(back.id, file.id);
  });
}
