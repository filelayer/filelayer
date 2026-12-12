// Two projects on one database and one bucket, as Managed runs them (M1): the same user and
// workspace names in both, the same signing secret, and every way one project could reach the
// other's files refused. Self-hosted keeps its one fixed project and its storage keys as they were.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { DiskStorage, filelayer } from '../src/index.ts';
import { Core } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { ROUTES, type OperationName } from '../src/generated/api.ts';
import { decodeId } from '../src/ids.ts';

const APP = 'https://app.example';
const PROJECT_A = '0193a6f0-0000-7000-8000-00000000000a';
const PROJECT_B = '0193a6f0-0000-7000-8000-00000000000b';
const AS = { user: 'ana', workspace: 'acme' };

let dir: string;
let db: PGlite;
interface P { core: Core; fetch: (r: Request) => Promise<Response> }
let a: P;
let b: P;
let selfHosted: P;

function project(projectId?: string, signingSecret: ConstructorParameters<typeof Core>[0]['signingSecret'] = 'shared-signing-secret'): P {
  const core = new Core({ database: db, storage: new DiskStorage(dir), publicUrl: APP, signingSecret, ...(projectId ? { projectId } : {}) });
  const handle = createFetchHandler(core, (request) => {
    const user = request.headers.get('x-test-user');
    const workspace = request.headers.get('x-test-workspace');
    return user && workspace ? { user, workspace, role: 'member' } : null;
  });
  return { core, fetch: (r) => handle(r) };
}

async function call(p: P, op: OperationName, path: Record<string, string> = {}, body?: unknown): Promise<{ status: number; json: any }> {
  const r = ROUTES[op];
  const url = `${APP}/api/filelayer${r.path.replace(/\{(\w+)\}/g, (_m, k: string) => encodeURIComponent(path[k] ?? ''))}`;
  const hasBody = r.method === 'POST' || r.method === 'PUT';
  const res = await p.fetch(new Request(url, {
    method: r.method,
    headers: { 'x-test-user': AS.user, 'x-test-workspace': AS.workspace, ...(hasBody ? { 'content-type': 'application/json' } : {}) },
    ...(hasBody ? { body: JSON.stringify(body ?? {}) } : {}),
  }));
  const text = await res.text();
  return { status: res.status, json: res.headers.get('content-type')?.startsWith('application/json') && text ? JSON.parse(text) : null };
}

const put = (p: P, signed: { url: string; headers: Record<string, string> }, bytes: Uint8Array) => {
  const headers = { ...signed.headers };
  delete headers['content-length'];
  return p.fetch(new Request(signed.url, { method: 'PUT', headers, body: new Uint8Array(bytes) }));
};

async function upload(p: P, name: string): Promise<any> {
  const bytes = new TextEncoder().encode(`${name} bytes`);
  const u = await call(p, 'uploads.create', {}, { name, size: bytes.length, contentType: 'text/plain' });
  assert.equal(u.status, 201, JSON.stringify(u.json));
  assert.equal((await put(p, u.json.put, bytes)).status, 200);
  const done = await call(p, 'uploads.complete', { uploadId: u.json.id });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  return done.json;
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fl-projects-'));
  db = new PGlite();
  selfHosted = project();
  await selfHosted.core.ready();
  a = project(PROJECT_A);
  b = project(PROJECT_B);
  await a.core.ready();
  await b.core.ready();
});

after(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

test('the same user and workspace names in two projects are two different people', async () => {
  const file = await upload(a, 'a-only.txt');
  assert.equal((await call(a, 'files.list')).json.files.length, 1);
  assert.equal((await call(b, 'files.list')).json.files.length, 0);
  assert.equal((await call(b, 'files.get', { fileId: file.id })).status, 404);
  assert.equal((await call(b, 'files.content', { fileId: file.id })).status, 404);
  assert.equal((await call(b, 'files.delete', { fileId: file.id })).status, 404);
  assert.equal((await call(b, 'shares.link', { fileId: file.id })).status, 404);
  assert.equal((await call(a, 'files.get', { fileId: file.id })).status, 200);
});

test("one project's upload cannot be read, completed, signed or aborted from another", async () => {
  const u = await call(a, 'uploads.create', {}, { name: 'half.txt', size: 4, contentType: 'text/plain' });
  assert.equal(u.status, 201);
  for (const op of ['uploads.get', 'uploads.complete', 'uploads.signParts', 'uploads.abort'] as const) {
    assert.equal((await call(b, op, { uploadId: u.json.id }, op === 'uploads.signParts' ? { partNumbers: [1] } : undefined)).status, 404, op);
  }
  // The signed PUT is bound to its project: the same URL through the other project's handler is refused.
  assert.equal((await put(b, u.json.put, new Uint8Array(4))).status, 404);
  assert.equal((await put(a, u.json.put, new Uint8Array(4))).status, 200);
});

test("a signed download and a share link work only in the project that made them", async () => {
  const file = await upload(a, 'shared.txt');
  const d = await call(a, 'files.downloadUrl', { fileId: file.id });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  assert.equal((await b.fetch(new Request(d.json.url))).status, 404);
  assert.equal((await a.fetch(new Request(d.json.url))).status, 200);
  const s = await call(a, 'shares.link', { fileId: file.id });
  assert.equal(s.status, 201, JSON.stringify(s.json));
  assert.equal((await b.fetch(new Request(s.json.url))).status, 404);
  assert.equal((await a.fetch(new Request(s.json.url))).status, 200);
  assert.equal((await call(b, 'shares.revoke', { shareId: s.json.id })).status, 404);
});

test("a project's keys live under its own prefix; self-hosted keys are unchanged", async () => {
  const fa = await upload(a, 'keyed.txt');
  const fs = await upload(selfHosted, 'self.txt');
  const key = async (id: string) => (await db.query<{ storage_key: string }>('SELECT storage_key FROM filelayer.file_version WHERE file_id = $1', [decodeId('file', id, 'fileId')])).rows[0]!.storage_key;
  assert.match(await key(fa.id), new RegExp(`^p/${PROJECT_A}/w/`));
  assert.match(await key(fs.id), /^w\//);
});

test("one project's jobs never purge or expire another project's rows", async () => {
  const file = await upload(a, 'trash.txt');
  assert.equal((await call(a, 'files.delete', { fileId: file.id })).status, 204);
  const open = await call(a, 'uploads.create', {}, { name: 'stale.txt', size: 4, contentType: 'text/plain' });
  await db.query(`UPDATE filelayer.file SET purge_after = now() - interval '1 second' WHERE id = $1`, [decodeId('file', file.id, 'fileId')]);
  await db.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 second' WHERE id = $1`, [decodeId('upl', open.json.id, 'uploadId')]);
  const state = async () => ({
    file: (await db.query<{ state: string }>('SELECT state FROM filelayer.file WHERE id = $1', [decodeId('file', file.id, 'fileId')])).rows[0]!.state,
    upload: (await db.query<{ state: string }>('SELECT state FROM filelayer.upload_session WHERE id = $1', [decodeId('upl', open.json.id, 'uploadId')])).rows[0]!.state,
  });
  await b.core.jobs.run();
  await selfHosted.core.jobs.run();
  assert.deepEqual(await state(), { file: 'trashed', upload: 'open' });
  await a.core.jobs.run();
  const after = await state();
  assert.equal(after.file, 'purged');
  assert.notEqual(after.upload, 'open');
});

test("a token signed with one project's key, its project changed, does not verify in the other (06)", async () => {
  const file = await upload(a, 'forged.txt');
  const d = await call(a, 'files.downloadUrl', { fileId: file.id });
  const url = new URL(d.json.url);
  const token = decodeURIComponent(url.pathname.split('/').find((seg) => seg.includes('.'))!);
  const payload = JSON.parse(Buffer.from(token.split('.')[2]!, 'base64url').toString('utf8'));
  const key = (project: string) => createHmac('sha256', 'shared-signing-secret').update(`filelayer-token\0${project}`).digest();
  const forge = (signWith: string, p = PROJECT_B) => {
    const signed = `f1.0.${Buffer.from(JSON.stringify({ ...payload, p })).toString('base64url')}`;
    return `${signed}.${createHmac('sha256', key(signWith)).update(signed).digest('base64url')}`;
  };
  const at = (t: string) => new Request(d.json.url.replace(encodeURIComponent(token), encodeURIComponent(t)).replace(token, t));
  assert.equal((await b.fetch(at(forge(PROJECT_A)))).status, 404, "A's key cannot speak for B");
  assert.equal((await b.fetch(at(forge(PROJECT_B)))).status, 404, "even with B's key, an object outside B's prefix is not served");
  assert.equal((await a.fetch(at(forge(PROJECT_A, PROJECT_A)))).status, 200, 'the forgery has the right shape: re-signed for A, A serves it');
});

// D097: the core's tokens say which format and which key made them, so a key or an algorithm can
// change without breaking the URLs in flight.

/** The token in a download URL of this core, and a copy of the URL with another token in its place. */
async function downloadToken(p: P, name: string): Promise<{ token: string; at: (t: string) => Request }> {
  const file = await upload(p, name);
  const d = await call(p, 'files.downloadUrl', { fileId: file.id });
  const token = decodeURIComponent(new URL(d.json.url).pathname.split('/').find((seg) => seg.includes('.'))!);
  return { token, at: (t) => new Request(d.json.url.replace(encodeURIComponent(token), encodeURIComponent(t)).replace(token, t)) };
}

test('D097: a core token is f1.<kid>.<body>.<mac>, and the MAC covers the format and the kid', async () => {
  const p = project(PROJECT_A);
  const { token, at } = await downloadToken(p, 'f1.txt');
  const [format, kid, body, mac] = token.split('.');
  assert.equal(format, 'f1');
  assert.equal(kid, '0', 'a plain string secret is kid 0');
  assert.equal((await p.fetch(at(token))).status, 200);
  const key = createHmac('sha256', 'shared-signing-secret').update(`filelayer-token\0${PROJECT_A}`).digest();
  assert.equal(mac, createHmac('sha256', key).update(`f1.0.${body}`).digest('base64url'));
  for (const bad of [`f2.0.${body}.${mac}`, `f1.9.${body}.${mac}`, `f1.0.${body}.${mac}.x`, `${body}.${mac}`, `f1..${body}.${mac}`]) {
    assert.equal((await p.fetch(at(bad))).status, 404, bad.slice(0, 12));
  }
});

test('D097: from 1.0.0-alpha.2, a token in the format of 1.0.0-alpha.0 (body.mac) is refused, even signed with the current key', async () => {
  const p = project(PROJECT_A);
  const { token, at } = await downloadToken(p, 'legacy.txt');
  const body = token.split('.')[2]!;
  const key = createHmac('sha256', 'shared-signing-secret').update(`filelayer-token\0${PROJECT_A}`).digest();
  assert.equal((await p.fetch(at(`${body}.${createHmac('sha256', key).update(body).digest('base64url')}`))).status, 404);
  assert.equal((await p.fetch(at(token))).status, 200, 'format 1 still works');
  const other = createHmac('sha256', 'another').update(`filelayer-token\0${PROJECT_A}`).digest();
  assert.equal((await p.fetch(at(`${body}.${createHmac('sha256', other).update(body).digest('base64url')}`))).status, 404);
});

test('D097: rotation without a cut: sign with the new key, accept both, then drop the old one', async () => {
  const before = project(PROJECT_A, { current: 'k1', keys: { k1: 'old-secret-0123456789' } });
  const { token, at } = await downloadToken(before, 'rotate.txt');
  assert.match(token, /^f1\.k1\./);
  const during = project(PROJECT_A, { current: 'k2', keys: { k1: 'old-secret-0123456789', k2: 'new-secret-0123456789' } });
  assert.equal((await during.fetch(at(token))).status, 200, 'a URL signed with k1 still works');
  const fresh = await downloadToken(during, 'rotate2.txt');
  assert.match(fresh.token, /^f1\.k2\./, 'new URLs are signed with k2');
  const after = project(PROJECT_A, { current: 'k2', keys: { k2: 'new-secret-0123456789' } });
  assert.equal((await after.fetch(at(token))).status, 404, 'k1 dropped: its URLs stop');
  assert.equal((await after.fetch(fresh.at(fresh.token))).status, 200);
  for (const [secret, want] of [
    [{ current: 'k3', keys: { k1: 'old-secret-0123456789' } }, /current must name one of/],
    [{ current: 'K1', keys: { K1: 'old-secret-0123456789' } }, /key id "K1"/],
    [{ current: 'k1', keys: { k1: 'short' } }, /16 characters or more/],
  ] as const) assert.throws(() => project(PROJECT_A, secret as never), want);
});

test('A1-2: a string signingSecret needs 16 characters; an empty one is a configuration error, not a silent random key', async () => {
  for (const bad of ['', 'short', 'fifteen-chars-x']) {
    assert.throws(() => project(PROJECT_A, bad), /signingSecret must be a string of 16 characters or more/, JSON.stringify(bad));
    assert.throws(() => filelayer({ database: db, storage: new DiskStorage(dir), publicUrl: APP, signingSecret: bad, resolveActor: () => null }), /signingSecret must be a string of 16 characters or more/, `filelayer() with ${JSON.stringify(bad)}`);
  }
  const ok = project(PROJECT_A, 'sixteen-chars-xx');
  const { token } = await downloadToken(ok, 'sixteen.txt');
  assert.match(token, /^f1\.0\./);
  const random = project(PROJECT_A, undefined);
  assert.ok(random.core, 'left out: a random key per process, as before');
});

test('signingSecretFrom: SIGNING_KEYS and SIGNING_KID rotate without a cut, SIGNING_SECRET alone is kid 0, a mistake fails without showing a secret', async () => {
  const { signingSecretFrom } = await import('../src/index.ts');
  const k1 = 'first-secret-0123456789', k2 = 'second-secret-0123456789';
  assert.equal(signingSecretFrom({}), undefined);
  assert.equal(signingSecretFrom({ SIGNING_SECRET: k1 }), k1);
  assert.deepEqual(signingSecretFrom({ SIGNING_KEYS: JSON.stringify({ k1, k2 }), SIGNING_KID: 'k2' }), { current: 'k2', keys: { k1, k2 } });
  // A rotation done only with variables, as a deployment does it.
  const before = project(PROJECT_A, signingSecretFrom({ SIGNING_KEYS: JSON.stringify({ k1 }), SIGNING_KID: 'k1' }));
  const { token, at } = await downloadToken(before, 'env-rotate.txt');
  const during = project(PROJECT_A, signingSecretFrom({ SIGNING_KEYS: JSON.stringify({ k1, k2 }), SIGNING_KID: 'k2' }));
  assert.equal((await during.fetch(at(token))).status, 200);
  for (const [env, want] of [
    [{ SIGNING_KEYS: '{not json', SIGNING_KID: 'k1' }, /SIGNING_KEYS must be a JSON object/],
    [{ SIGNING_KEYS: '["k1"]', SIGNING_KID: 'k1' }, /SIGNING_KEYS must be a JSON object/],
    [{ SIGNING_KEYS: JSON.stringify({ k1 }) }, /SIGNING_KID must name/],
    [{ SIGNING_KID: 'k1' }, /SIGNING_KID is set without SIGNING_KEYS/],
    [{ SIGNING_KEYS: JSON.stringify({ k1 }), SIGNING_KID: 'k1', SIGNING_SECRET: k2 }, /not both/],
  ] as const) {
    assert.throws(() => signingSecretFrom(env), (e: unknown) => want.test((e as Error).message) && !(e as Error).message.includes('secret-0123456789'));
  }
  assert.throws(() => project(PROJECT_A, signingSecretFrom({ SIGNING_KEYS: JSON.stringify({ k1 }), SIGNING_KID: 'k9' })), /current must name one of/);
});

test('self-hosted keeps a refusal at once, with the request id the answer carries; a call from server code has none', async () => {
  const p = project(PROJECT_A);
  const viewer = createFetchHandler(p.core, () => ({ user: 'vic', workspace: 'acme-audit', role: 'viewer' }));
  const answer = await viewer(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'v.txt', size: 3, contentType: 'text/plain' }) }));
  assert.equal(answer.status, 403);
  const rows = (await db.query<{ reason: string; request_id: string | null }>(`SELECT reason, request_id FROM filelayer.audit_event WHERE project_id = $1 AND decision = 'deny' AND action = 'upload.create' ORDER BY id DESC LIMIT 1`, [PROJECT_A])).rows;
  assert.deepEqual(rows[0], { reason: 'role_too_low', request_id: answer.headers.get('x-request-id') });
  await assert.rejects(p.core.uploads.create({ actor: { user: 'vic', workspace: 'acme-audit', role: 'viewer' }, name: 'w.txt', size: 3, contentType: 'text/plain' }));
  const direct = (await db.query<{ request_id: string | null }>(`SELECT request_id FROM filelayer.audit_event WHERE project_id = $1 AND decision = 'deny' ORDER BY id DESC LIMIT 1`, [PROJECT_A])).rows[0]!;
  assert.equal(direct.request_id, null);
});
