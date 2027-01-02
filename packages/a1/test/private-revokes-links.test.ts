// Making a file private revokes its links (D209). Until alpha.6 a link was a grant of its own and kept
// opening once its file was made private; LIMITATIONS said so. Now files.setAccess revokes them when
// the file becomes private, unless revokeLinks is false, and answers how many are still open.
// And two at once: a member's shares.link that checked the file while it was still workspace-access,
// and wrote its link after the uploader made it private, left an open link on a private file that no
// files.setAccess had seen. shares.link now reads the access again under the file's row lock, the one
// setAccess takes, so the link is either written first and revoked, or refused.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, type ActorContext, type Settings } from '../src/index.ts';

const APP = 'http://app.test';
const opened: PGlite[] = [];
after(async () => { for (const o of opened) await o.close(); });

const ana: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const ben: ActorContext = { user: 'ben', workspace: 'org_1', role: 'member' };

/** gate: called before a link's INSERT, on the database or inside a transaction; it may hold it. */
function watched(db: PGlite, gate: () => Promise<void>) {
  const isLinkInsert = (sql: unknown) => typeof sql === 'string' && /INSERT INTO filelayer\."grant"/.test(sql) && /'link'/.test(sql);
  const wrap = <T extends { query: (...a: any[]) => any }>(q: T): T => new Proxy(q, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (prop === 'query') return async (sql: string, params?: unknown[]) => { if (isLinkInsert(sql)) await gate(); return (v as Function).call(target, sql, params); };
      if (prop === 'transaction') return (fn: (tx: unknown) => Promise<unknown>) => (v as Function).call(target, (tx: { query: (...a: any[]) => any }) => fn(wrap(tx)));
      return typeof v === 'function' ? (v as Function).bind(target) : v;
    },
  });
  return wrap(db);
}

async function setup(settings: Settings = {}, gate: () => Promise<void> = async () => {}) {
  const db = new PGlite();
  opened.push(db);
  const fl = filelayer({ database: watched(db, gate) as unknown as PGlite, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'd209-signing-secret-of-32-characters', resolveActor: () => ana, settings });
  await fl.ready();
  const body = new TextEncoder().encode('hello');
  const u = await fl.uploads.create({ actor: ana, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' }) as any;
  assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }))).status, 200);
  const file = await fl.uploads.complete(u.id, { actor: ana }) as any;
  const open = async (url: string) => (await fl.handlers.fetch(new Request(url))).status;
  const openLinks = async () => (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE subject_type = 'link' AND revoked_at IS NULL`)).rows[0]!.n;
  return { db, fl, file, open, openLinks };
}

test('making a file private revokes its links: the next request is refused, and the answer says none is open', async () => {
  const { db, fl, file, open } = await setup();
  const a = await fl.shares.link(file.id, { actor: ana }) as any;
  const b = await fl.shares.link(file.id, { actor: ana }) as any;
  assert.equal(await open(a.url), 200);
  const r = await fl.files.setAccess(file.id, { actor: ana, access: 'private' }) as any;
  assert.equal(r.access, 'private');
  assert.equal(r.openLinks, 0);
  assert.equal(await open(a.url), 404);
  assert.equal(await open(b.url), 404);
  const why = await db.query<{ reason: string }>(`SELECT reason FROM filelayer.audit_event WHERE action = 'link.download' AND decision = 'deny' ORDER BY id`);
  assert.deepEqual(why.rows.map((x) => x.reason), ['link_revoked', 'link_revoked']);
});

test('revokeLinks: false keeps the links of a file made private, and openLinks counts them', async () => {
  const { fl, file, open } = await setup();
  const a = await fl.shares.link(file.id, { actor: ana }) as any;
  const r = await fl.files.setAccess(file.id, { actor: ana, access: 'private', revokeLinks: false }) as any;
  assert.equal(r.openLinks, 1);
  assert.equal(await open(a.url), 200);
});

test('other changes keep the links unless revokeLinks is true, and a call that changes nothing can still revoke', async () => {
  const { fl, file, open } = await setup();
  const a = await fl.shares.link(file.id, { actor: ana }) as any;
  const kept = await fl.files.setAccess(file.id, { actor: ana, access: 'workspace' }) as any;
  assert.equal(kept.openLinks, 1);
  assert.equal(await open(a.url), 200);
  const gone = await fl.files.setAccess(file.id, { actor: ana, access: 'workspace', revokeLinks: true }) as any;
  assert.equal(gone.openLinks, 0);
  assert.equal(await open(a.url), 404);
});

test('a file already private keeps its links when set private again, and revokeLinks: true revokes them (08, 06)', async () => {
  const { fl, file, open } = await setup();
  await fl.files.setAccess(file.id, { actor: ana, access: 'private' });
  const a = await fl.shares.link(file.id, { actor: ana }) as any;
  const again = await fl.files.setAccess(file.id, { actor: ana, access: 'private' }) as any;
  assert.equal(again.openLinks, 1, 'nothing changed, nothing revoked');
  assert.equal(await open(a.url), 200);
  const revoked = await fl.files.setAccess(file.id, { actor: ana, access: 'private', revokeLinks: true }) as any;
  assert.equal(revoked.openLinks, 0);
  assert.equal(await open(a.url), 404);
});

test('changing a public file to private revokes its links too', async () => {
  const { fl, file, open } = await setup({ allowPublic: true });
  await fl.files.setAccess(file.id, { actor: ana, access: 'public' });
  const a = await fl.shares.link(file.id, { actor: ana }) as any;
  const r = await fl.files.setAccess(file.id, { actor: ana, access: 'private' }) as any;
  assert.equal(r.openLinks, 0);
  assert.equal(await open(a.url), 404);
});

test('a link made after the file was made private stays open: revoking is what setAccess did, not a rule on the file', async () => {
  const { fl, file, open } = await setup();
  await fl.files.setAccess(file.id, { actor: ana, access: 'private' });
  const a = await fl.shares.link(file.id, { actor: ana }) as any;
  assert.equal(await open(a.url), 200);
});

test('two at once: a member links while the uploader makes the file private, and no open link is left on it', async () => {
  // See the support file; a run against a real Postgres uses it too.
  const { privateLinkRace } = await import('./support/private-link-race.ts');
  const db = new PGlite();
  opened.push(db);
  await privateLinkRace(db);
});

test('two setAccess(private) at once: the second measures from the first, and keeps a link made in between (08)', async () => {
  const { staleAccessRace } = await import('./support/private-link-race.ts');
  const db = new PGlite();
  opened.push(db);
  await staleAccessRace(db);
});
