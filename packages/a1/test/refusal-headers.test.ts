// N337 (06). A refusal says nothing of the work behind it. The same not_found came back for a
// teammate's private file and for an id that does not exist, but Server-Timing counted the queries
// (3 against 4 self-hosted), which told the two apart. No answer of 400 or more carries Server-Timing
// now, and a link's answer never does (N313). Eight operations, asked by a member of the same
// workspace and by one of another, for a private file of someone else and for an invented id: the
// status, body and headers are the same, but for the request's own id and the date.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const MOUNT = `${APP}/api/filelayer`;

const resolve = (r: Request) => {
  const user = r.headers.get('x-user') ?? 'ana';
  return { user, workspace: r.headers.get('x-workspace') ?? 'acme', role: 'member' as const };
};

const seen = async (r: Response) => {
  const headers: string[] = [];
  r.headers.forEach((v, k) => { if (k !== 'x-request-id' && k !== 'date') headers.push(`${k}: ${v}`); });
  return { status: r.status, body: (await r.text()).replace(/"requestId":"[^"]*"/, '"requestId":"*"'), headers: headers.sort() };
};

const OPERATIONS: Array<[string, string, (id: string) => string, unknown?]> = [
  ['files.get', 'GET', (id) => `/files/${id}`],
  ['files.content', 'GET', (id) => `/files/${id}/content`],
  ['files.downloadUrl', 'POST', (id) => `/files/${id}/download-url`, {}],
  ['files.delete', 'DELETE', (id) => `/files/${id}`],
  ['files.restore', 'POST', (id) => `/files/${id}/restore`, {}],
  ['files.setAccess', 'PUT', (id) => `/files/${id}/access`, { access: 'workspace' }],
  ['shares.link', 'POST', (id) => `/files/${id}/shares`, { expiresIn: '1d' }],
  ['shares.list', 'GET', (id) => `/files/${id}/shares`],
];

test('a refusal carries no Server-Timing: a teammate\'s private file, another workspace\'s and an invented id answer alike, in eight operations (N337)', async () => {
  const db = new PGlite();
  await migrate(db);
  const handle = createFetchHandler(new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'refusal-headers-signing-secret' }), resolve);
  const send = (user: string, workspace: string, method: string, path: string, body?: unknown) =>
    handle(new Request(`${MOUNT}${path}`, { method, headers: { 'x-user': user, 'x-workspace': workspace, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));

  // Ana's private file in acme.
  const create = await send('ana', 'acme', 'POST', '/uploads', { name: 'private.txt', size: 3, contentType: 'text/plain', access: 'private' });
  assert.equal(create.status, 201, await create.clone().text());
  const u = (await create.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
  const done = await send('ana', 'acme', 'POST', `/uploads/${u.id}/complete`, {});
  assert.equal(done.status, 200, await done.clone().text());
  const fileId = ((await done.json()) as { id: string }).id;
  const invented = `file_${'7'.repeat(26)}`;

  // A served answer still has it.
  assert.match((await send('ana', 'acme', 'GET', `/files/${fileId}`)).headers.get('server-timing') ?? '', /queries/);

  for (const [op, method, path, body] of OPERATIONS) {
    for (const [user, workspace] of [['bea', 'acme'], ['eve', 'globex']] as const) {
      const real = await seen(await send(user, workspace, method, path(fileId), body));
      const none = await seen(await send(user, workspace, method, path(invented), body));
      assert.equal(real.status, 404, `${op} by ${user} of ${workspace}`);
      assert.deepEqual(real, none, `${op} by ${user} of ${workspace}: the same answer for an existing file and none`);
      assert.ok(!real.headers.some((h) => h.startsWith('server-timing:')), `${op}: no Server-Timing on a refusal`);
    }
  }
});
