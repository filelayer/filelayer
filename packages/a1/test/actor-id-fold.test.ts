// Two different ids must never reach one actor. A lone (unpaired) surrogate is malformed UTF-16,
// and encoding it as UTF-8 for the database writes U+FFFD in its place, so "x\ud800" and "x\udc00"
// arrive as the same bytes: before this release, the second user was read as the first and could
// list and open the first user's private file. Such an id is now refused with invalid_argument
// before anything reads or writes the database.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const json = { 'content-type': 'application/json' };
const who: Record<string, { user: string; workspace: string; role: 'member' }> = {
  // ana's id is well-formed: U+FFFD is an ordinary character. eve's folds into it.
  ana: { user: 'x\ufffd', workspace: 'acme', role: 'member' },
  eve: { user: 'x\udc00', workspace: 'acme', role: 'member' },
  wseve: { user: 'eve', workspace: 'acme\udc00', role: 'member' },
};

test('an id with a lone surrogate is refused, so it cannot be read as another user and open their file', async () => {
  const db = new PGlite();
  await migrate(db);
  const core = new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'actor-id-fold-secret' });
  const handle = createFetchHandler(core, (req: Request) => who[req.headers.get('x-as')!]!);
  const as = (n: string, url: string, init: RequestInit = {}) =>
    handle(new Request(`${APP}/api/filelayer${url}`, { ...init, headers: { ...json, 'x-as': n } }));

  // ana's private file. The lone surrogate is on the other side, as it would be for a user whose id
  // the app built from text it did not check.
  const c = await as('ana', '/uploads', { method: 'POST', body: JSON.stringify({ name: 'payroll.pdf', size: 3, contentType: 'text/plain' }) });
  assert.equal(c.status, 201, await c.clone().text());
  const u = (await c.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const h = { ...u.put.headers };
  delete h['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers: h, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await as('ana', `/uploads/${u.id}/complete`, { method: 'POST', body: '{}' });
  assert.equal(done.status, 200, await done.clone().text());
  const f = (await done.json()) as { file?: { id: string }; id?: string };
  const id = f.file?.id ?? f.id!;

  for (const [n, param] of [['eve', 'actor.user'], ['wseve', 'actor.workspace']] as const) {
    for (const url of [`/files/${id}`, '/files']) {
      const r = await as(n, url);
      assert.equal(r.status, 400, `${n} ${url}`);
      const body = (await r.json()) as { error: { code: string; param?: string; message: string } };
      assert.equal(body.error.code, 'invalid_argument');
      assert.equal(body.error.param, param);
      assert.doesNotMatch(body.error.message, /[\ud800-\udfff]/, 'the value is not echoed');
    }
  }
  // Nothing was written for them: still one actor, one workspace.
  assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM filelayer.actor')).rows[0]!.n, 1);
  assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM filelayer.workspace')).rows[0]!.n, 1);
  await db.close();
});

test('the CHANGELOG queries find ids that were stored with U+FFFD', async () => {
  // Before this release a lone surrogate was stored as U+FFFD. U+FFFD itself is still accepted, so
  // writing it stands in for an upgraded database; the two queries must list those rows only.
  const db = new PGlite();
  await migrate(db);
  const core = new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'actor-id-fold-secret' });
  const ids: Record<string, { user: string; workspace: string; role: 'member' }> = {
    folded: { user: 'x\ufffd', workspace: 'acme\ufffd', role: 'member' },
    plain: { user: 'bob', workspace: 'beta', role: 'member' },
  };
  const handle = createFetchHandler(core, (req: Request) => ids[req.headers.get('x-as')!]!);
  for (const n of ['folded', 'plain']) {
    const r = await handle(new Request(`${APP}/api/filelayer/files`, { headers: { ...json, 'x-as': n } }));
    assert.equal(r.status, 200, await r.clone().text());
  }
  const actors = await db.query<{ external_id: string }>(
    'SELECT id, external_id FROM filelayer.actor     WHERE position(chr(65533) in external_id) > 0');
  const workspaces = await db.query<{ external_id: string }>(
    'SELECT id, external_id FROM filelayer.workspace WHERE position(chr(65533) in external_id) > 0');
  assert.deepEqual(actors.rows.map((r) => r.external_id), ['x\ufffd']);
  assert.deepEqual(workspaces.rows.map((r) => r.external_id), ['acme\ufffd']);
  await db.close();
});
