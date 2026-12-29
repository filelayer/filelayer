// D209, two at once: a member's shares.link that has checked the file (workspace access, linkSharing
// members) is held just before it writes its link, while the uploader makes the file private. Before the
// fix the link was written after setAccess had revoked the others, and opened on a private file. The
// hold ends when setAccess answers, or after 150 ms if setAccess is waiting on the member's call, which is
// what the fix makes it do. Shared by the suite (PGlite, one transaction at a time) and a run against a
// real Postgres with a pool, where the two calls are on different connections and only the row lock
// orders them.
import assert from 'node:assert/strict';
import { filelayer, MemoryStorage, type ActorContext } from '../../src/index.ts';
import type { Database } from '../../src/db.ts';

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const ben: ActorContext = { user: 'ben', workspace: 'org_1', role: 'member' };
const isLinkInsert = (sql: unknown) => typeof sql === 'string' && /INSERT INTO filelayer\."grant"/.test(sql) && /'link'/.test(sql);

/** The database, with gate awaited before a link's INSERT, on the database, a transaction or a pool's client. */
export function gated<T extends object>(q: T, gate: () => Promise<void>): T {
  return new Proxy(q, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== 'function') return v;
      if (prop === 'query') return async (sql: string, params?: unknown[]) => { if (isLinkInsert(sql)) await gate(); return (v as (s: string, p?: unknown[]) => unknown).call(target, sql, params); };
      if (prop === 'transaction') return (fn: (tx: object) => Promise<unknown>) => (v as (f: (tx: object) => Promise<unknown>) => unknown).call(target, (tx) => fn(gated(tx, gate)));
      if (prop === 'connect') return async () => gated(await (v as () => Promise<object>).call(target), gate);
      return (v as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

/** database: an empty one. Returns how the member's call ended. */
export async function privateLinkRace(database: Database): Promise<'refused' | 'revoked'> {
  let making: Promise<unknown> | undefined;
  let start!: () => void;
  const begun = new Promise<void>((r) => { start = r; });
  let armed = false;
  const gate = async () => {
    if (!armed) return;
    armed = false;
    start();
    await Promise.race([new Promise((r) => setTimeout(r, 150)), (async () => { while (!making) await new Promise((r) => setTimeout(r, 1)); await making.catch(() => {}); })()]);
  };
  const fl = filelayer({ database: gated(database as object, gate) as Database, storage: new MemoryStorage(), publicUrl: 'http://app.test', signingSecret: 'd209-signing-secret-of-32-characters', resolveActor: () => ana, settings: { linkSharing: 'members' } });
  await fl.ready();
  const body = new TextEncoder().encode('hello');
  const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' }) as { id: string; put: { url: string; headers: Record<string, string> } };
  assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
  const file = await fl.uploads.complete(u.id, { actor: ana }) as { id: string };
  armed = true;
  const linking = fl.shares.link(file.id, { actor: ben }).then((s) => s as { url?: string }, (e: { code?: string }) => e);
  await begun;
  making = fl.files.setAccess(file.id, { actor: ana, access: 'private' });
  const [link, made] = await Promise.all([linking, making]) as [{ url?: string; code?: string }, { access: string; openLinks: number }];
  assert.equal(made.access, 'private');
  const open = (await database.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE subject_type = 'link' AND revoked_at IS NULL`)).rows[0]!.n;
  assert.equal(open, 0, 'no link is open on the private file');
  assert.equal(made.openLinks, 0);
  if (link.url) {
    assert.equal((await fl.handlers.fetch(new Request(link.url))).status, 404, "the member's link was written first and revoked");
    return 'revoked';
  }
  assert.equal(link.code, 'forbidden', 'or the member was refused, as on a private file');
  return 'refused';
}
