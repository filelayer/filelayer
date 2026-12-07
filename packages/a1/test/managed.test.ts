// Managed mode through the SDK (M2), against the local stand-in in test/support. The app mounts
// the same handler as self-hosted; the API answers. Covers the key format, what crosses from the
// browser to the API and what never does, and the API's own rules (key only in Authorization, no
// cookies, no CORS).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { filelayer, FilelayerError } from '../src/index.ts';
import { API_KEY_PATTERN, crc32, generateApiKey, keyChecksum, parseApiKey } from '../src/keys.ts';
import { startManagedService, type ManagedService } from './support/managed-service.ts';

const APP = 'https://app.example';
const here = dirname(fileURLToPath(import.meta.url));
let api: ManagedService;

before(async () => {
  api = await startManagedService();
});
after(async () => {
  await api.close();
});

const actorFrom = (r: Request) => {
  const user = r.headers.get('x-app-user');
  return user ? { user, workspace: 'acme', role: 'member' as const } : null;
};
const app = (key: string, extra: Record<string, unknown> = {}) => filelayer({ apiKey: key, apiUrl: api.url, publicUrl: APP, resolveActor: actorFrom, ...extra });
const call = (fl: ReturnType<typeof app>, method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) =>
  fl.handlers.fetch(new Request(`${APP}/api/filelayer${path}`, {
    method,
    headers: { 'x-app-user': 'ana', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  }));

async function upload(fl: ReturnType<typeof app>, name: string, bytes: string): Promise<{ id: string }> {
  const u = await call(fl, 'POST', '/uploads', { body: { name, size: bytes.length, contentType: 'text/plain; charset=utf-8' } });
  assert.equal(u.status, 201, await u.clone().text());
  const up = (await u.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  assert.ok(up.put.url.startsWith('http://127.0.0.1:'), 'the browser PUTs to the bucket, never through the app or the API');
  const headers = { ...up.put.headers };
  delete headers['content-length'];
  assert.equal((await fetch(up.put.url, { method: 'PUT', headers, body: bytes })).status, 200);
  const done = await call(fl, 'POST', `/uploads/${up.id}/complete`, { body: {} });
  assert.equal(done.status, 200, await done.clone().text());
  return (await done.json()) as { id: string };
}

test('key format: generated keys parse; a changed checksum, prefix or length does not', () => {
  for (let i = 0; i < 50; i++) {
    const k = generateApiKey(i % 2 ? 'live' : 'test');
    assert.equal(k.length, 46);
    assert.deepEqual(parseApiKey(k), { environment: i % 2 ? 'live' : 'test' });
    const last = k.at(-1)!;
    assert.equal(parseApiKey(k.slice(0, -1) + (last === 'a' ? 'b' : 'a')), null, 'checksum changed');
    assert.equal(parseApiKey(k.replace(/^fl_(live|test)_/, 'fl_prod_')), null, 'unknown prefix');
    assert.equal(parseApiKey(k + 'a'), null, 'longer');
    assert.equal(parseApiKey(k.slice(0, -2)), null, 'shorter');
    assert.equal(parseApiKey(k.slice(0, 20) + 'é' + k.slice(21)), null, 'outside base62');
  }
  // CRC-32 against its published check value, and the checksum's width.
  assert.equal(crc32('123456789'), 0xcbf43926);
  assert.equal(keyChecksum('fl_test_'), keyChecksum('fl_test_'));
  assert.equal(keyChecksum('x').length, 6);
});

test('no key with a valid checksum is written anywhere in the package (06)', () => {
  const root = join(here, '..');
  const found: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else for (const m of readFileSync(p, 'utf8').matchAll(new RegExp(API_KEY_PATTERN.source.slice(1, -1), 'g'))) if (parseApiKey(m[0])) found.push(`${p}: ${m[0].slice(0, 12)}...`);
    }
  };
  walk(root);
  assert.deepEqual(found, []);
});

test('a malformed key or a plain-http API fails at start, with nothing sent', async () => {
  const k = generateApiKey('test');
  for (const bad of [k.slice(0, -1) + (k.at(-1) === 'a' ? 'b' : 'a'), 'sk_live_abc', '']) {
    assert.throws(() => filelayer({ apiKey: bad || ' ', apiUrl: api.url, publicUrl: APP, resolveActor: actorFrom }), (e: unknown) => e instanceof FilelayerError && e.code === 'config_api_key');
  }
  for (const url of ['http://api.example', 'ftp://api.example', 'https://api.example/?x=1']) {
    assert.throws(() => filelayer({ apiKey: k, apiUrl: url, publicUrl: APP, resolveActor: actorFrom }), (e: unknown) => e instanceof FilelayerError && e.code === 'config_api_url', url);
  }
});

test('the whole flow through the app: upload, list, download, share link and public file', async () => {
  // Settings travel to the API with each call (Filelayer-Settings); public files need allowPublic.
  const fl = app(api.keys.a, { settings: { allowPublic: true } });
  const file = await upload(fl, 'notes.txt', 'hello');
  const list = await call(fl, 'GET', '/files');
  assert.deepEqual(((await list.json()) as { files: { name: string }[] }).files.map((f) => f.name), ['notes.txt']);
  const d = (await (await call(fl, 'POST', `/files/${file.id}/download-url`, { body: {} })).json()) as { url: string };
  assert.equal(await (await fetch(d.url)).text(), 'hello');
  // A share link points at the app, and the app's handler sends the browser on to the bucket.
  const s = (await (await call(fl, 'POST', `/files/${file.id}/shares`, { body: {} })).json()) as { url: string };
  assert.ok(s.url.startsWith(`${APP}/api/filelayer/l/`), s.url);
  const followed = await fl.handlers.fetch(new Request(s.url));
  assert.equal(followed.status, 302);
  assert.equal(await (await fetch(followed.headers.get('location')!)).text(), 'hello');
  // A public file: /p on the app sends the browser to the bucket too.
  const pub = (await (await call(fl, 'PUT', `/files/${file.id}/access`, { body: { access: 'public' } })).json()) as { publicUrl: string };
  assert.ok(pub.publicUrl.startsWith(`${APP}/api/filelayer/p/`), pub.publicUrl);
  const p = await fl.handlers.fetch(new Request(pub.publicUrl));
  assert.equal(p.status, 302);
  assert.equal(await (await fetch(p.headers.get('location')!)).text(), 'hello');
  // Server code calls the same operations with an actor.
  const actor = { user: 'ana', workspace: 'acme', role: 'member' as const };
  assert.equal((await fl.files.get(file.id, { actor })).name, 'notes.txt');
  await assert.rejects(fl.files.get('file_00000000000000000000000000', { actor }), (e: unknown) => e instanceof FilelayerError && (e.code === 'not_found' || e.code === 'invalid_argument'));
});

test("one key's project never sees the other's files", async () => {
  const a = app(api.keys.a);
  const b = app(api.keys.b);
  const file = await upload(a, 'private.txt', 'a only');
  assert.equal((await call(b, 'GET', `/files/${file.id}`)).status, 404);
  assert.deepEqual(((await (await call(b, 'GET', '/files')).json()) as { files: unknown[] }).files, []);
});

test("the browser's credentials and Filelayer-* headers never reach the API; the actor comes from resolveActor", async () => {
  const fl = app(api.keys.a);
  // A browser that sends Filelayer-* headers is refused by the app itself; nothing goes out.
  let before = api.seen.length;
  for (const [h, v] of [['filelayer-user', 'mallory'], ['filelayer-workspace', 'other'], ['filelayer-role', 'owner']] as const) {
    assert.equal((await call(fl, 'GET', '/files', { headers: { [h]: v } })).status, 400, h);
  }
  assert.equal(api.seen.length, before);
  // Its own credentials go nowhere: the API sees the project key and the actor resolveActor gave.
  before = api.seen.length;
  const r = await call(fl, 'GET', '/files', { headers: { authorization: 'Bearer browser-token', cookie: 'session=browser-cookie', 'x-forwarded-host': 'evil.test' } });
  assert.equal(r.status, 200);
  const sent = api.seen.slice(before);
  assert.equal(sent.length, 1);
  const h = sent[0]!.headers;
  assert.equal(h['authorization'], 'Bearer <key>', 'the project key, not the browser token');
  assert.equal(h['cookie'], undefined);
  assert.equal(h['x-forwarded-host'], undefined);
  assert.equal(h['filelayer-user'], 'ana');
  assert.equal(h['filelayer-workspace'], 'acme');
  assert.equal(h['filelayer-role'], 'member');
});

test('a change from another origin is refused by the app before the API is called', async () => {
  const fl = app(api.keys.a);
  const before = api.seen.length;
  const r = await call(fl, 'POST', '/uploads', { body: { name: 'x', size: 1 }, headers: { origin: 'https://evil.test' } });
  assert.equal(r.status, 403);
  assert.equal(api.seen.length, before);
});

test('the API reads the key only from Authorization, sets no cookie and answers no CORS (M3 contract)', async () => {
  const key = api.keys.a;
  const base = { 'filelayer-public-base': `${APP}/api/filelayer`, 'filelayer-user': 'ana', 'filelayer-workspace': 'acme', 'filelayer-role': 'member' };
  assert.equal((await fetch(`${api.url}/files`, { headers: { ...base, authorization: `Bearer ${key}` } })).status, 200);
  assert.equal((await fetch(`${api.url}/files?key=${key}`, { headers: base })).status, 401);
  assert.equal((await fetch(`${api.url}/files`, { headers: { ...base, cookie: `key=${key}` } })).status, 401);
  assert.equal((await fetch(`${api.url}/files`, { method: 'POST', headers: { ...base, 'content-type': 'application/json' }, body: JSON.stringify({ key }) })).status, 401);
  const pre = await fetch(`${api.url}/files`, { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  const ok = await fetch(`${api.url}/files`, { headers: { ...base, authorization: `Bearer ${key}`, origin: 'https://evil.test' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), null);
  assert.equal(ok.headers.get('set-cookie'), null);
});

test('the local service is test-only: never shipped, 127.0.0.1 only, and refuses production (06)', async () => {
  const files = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: join(here, '..'), encoding: 'utf8' })) as { files: { path: string }[] }[];
  const shipped = files[0]!.files.map((f) => f.path);
  assert.ok(shipped.length > 0);
  assert.deepEqual(shipped.filter((p) => p.startsWith('test/') || p.includes('managed-service')), []);
  assert.match(api.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const was = process.env['NODE_ENV'];
  process.env['NODE_ENV'] = 'production';
  try {
    await assert.rejects(startManagedService(), /NODE_ENV=production/);
  } finally {
    if (was === undefined) delete process.env['NODE_ENV']; else process.env['NODE_ENV'] = was;
  }
});
