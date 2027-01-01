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
import { ACCOUNT_TOKEN_PATTERN, API_KEY_PATTERN, apiKeyFormat, crc32, generateAccountToken, generateApiKey, isAccountToken, keyChecksum, parseApiKey } from '../src/keys.ts';
import { ManagedCore, settingsHash } from '../src/managed.ts';
import { RETRY_ATTEMPTS, RETRY_BUDGET_MS } from '../src/retry.ts';
import { createFetchHandler } from '../src/handler.ts';
import { startManagedService, type ManagedService } from './support/managed-service.ts';
import { ROUTES } from '../src/generated/api.ts';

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

test('M4: the account token is fl_acct_, 32 base62 and 6 of checksum, like a key; fixed vectors', () => {
  // Fixed vectors of the checksum (CRC32 in base62, the same as keys); checked apart with zlib.
  // Only the 6 characters are written here: no valid token sits in the package.
  assert.equal(keyChecksum('fl_acct_' + '0'.repeat(32)), '2Y30UZ');
  assert.equal(keyChecksum('fl_acct_' + 'A'.repeat(32)), '2TDFxp');
  assert.equal(keyChecksum('fl_live_' + '0'.repeat(32)), '0uXfBw');
  assert.ok(isAccountToken('fl_acct_' + '0'.repeat(32) + keyChecksum('fl_acct_' + '0'.repeat(32))));
  const scan = /\bfl_(live|test|acct)_[0-9A-Za-z]{38}\b/;
  for (let i = 0; i < 50; i++) {
    const t = generateAccountToken();
    assert.match(t, ACCOUNT_TOKEN_PATTERN);
    assert.match(t, scan, 'the one secret scanning pattern finds it');
    assert.equal(t.length, 46);
    assert.ok(isAccountToken(t));
    const last = t.at(-1)!;
    assert.ok(!isAccountToken(t.slice(0, -1) + (last === 'a' ? 'b' : 'a')), 'checksum changed');
    assert.ok(!isAccountToken(t + 'a') && !isAccountToken(t.slice(0, -2)), 'length');
    assert.ok(!isAccountToken(t.replace('fl_acct_', 'fl_test_')), 'a key prefix');
    // Neither kind passes for the other.
    assert.equal(parseApiKey(t), null);
    assert.equal(apiKeyFormat(t), null);
    assert.ok(!isAccountToken(generateApiKey('live')));
  }
});

test('M4: an account token given as apiKey fails every call with config_api_key, and nothing is sent', async () => {
  let sent = 0;
  const fl = filelayer({ apiKey: generateAccountToken(), apiUrl: 'https://api.example', publicUrl: APP, resolveActor: actorFrom, fetch: (async () => { sent++; return new Response('{}'); }) as typeof fetch } as Parameters<typeof filelayer>[0]);
  await assert.rejects(fl.files.list({ actor: { user: 'u', workspace: 'w', role: 'owner' } } as never), (e: unknown) => e instanceof FilelayerError && e.code === 'config_api_key' && /account token/.test(e.message));
  assert.equal(sent, 0);
});

test('no key with a valid checksum is written anywhere in the package (06)', () => {
  const root = join(here, '..');
  const found: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else for (const m of readFileSync(p, 'utf8').matchAll(/fl_(?:live|test|acct)_[0-9A-Za-z]{38}/g)) if (parseApiKey(m[0]) || isAccountToken(m[0])) found.push(`${p}: ${m[0].slice(0, 12)}...`);
    }
  };
  walk(root);
  assert.deepEqual(found, []);
});

test('a malformed key, a plain-http API or no backend at all: importing works, every call fails with the code and nothing is sent (P1 W50)', async () => {
  // A build (next build) imports the setup file without the production environment. It must not fail
  // there; the first real call does, with the error and its fix.
  const k = generateApiKey('test');
  const nowhere = 'http://127.0.0.1:1';
  const cases: Array<[string, Parameters<typeof filelayer>[0]]> = [
    ...[k.slice(0, -1) + (k.at(-1) === 'a' ? 'b' : 'a'), 'sk_live_abc', ' '].map((bad): [string, Parameters<typeof filelayer>[0]] => ['config_api_key', { apiKey: bad, apiUrl: nowhere, publicUrl: APP, resolveActor: actorFrom }]),
    ...['http://api.example', 'ftp://api.example', 'https://api.example/?x=1'].map((url): [string, Parameters<typeof filelayer>[0]] => ['config_api_url', { apiKey: k, apiUrl: url, publicUrl: APP, resolveActor: actorFrom }]),
    ['config_no_backend', { publicUrl: APP, resolveActor: actorFrom }],
  ];
  const saved = process.env['FILELAYER_API_KEY'];
  delete process.env['FILELAYER_API_KEY'];
  try {
    for (const [code, options] of cases) {
      const fl = filelayer(options);
      assert.equal(fl.options.mount, '/api/filelayer');
      await assert.rejects(fl.files.list({ actor: { user: 'ana', workspace: 'acme', role: 'member' } }), (e: unknown) => e instanceof FilelayerError && e.code === code, code);
      await assert.rejects(fl.uploads.create({ actor: { user: 'ana', workspace: 'acme', role: 'member' }, name: 'a.txt', size: 1, contentType: 'text/plain' }), (e: unknown) => e instanceof FilelayerError && e.code === code);
      await assert.rejects(fl.ready(), (e: unknown) => e instanceof FilelayerError && e.code === code);
      const answer = await fl.handlers.next.GET(new Request(`${APP}/api/filelayer/files`));
      const body = await answer.json() as { error: { code: string; fix: string } };
      assert.equal(answer.status, 500);
      assert.equal(body.error.code, code);
      assert.ok(body.error.fix.length > 10, 'the fix travels with it');
      // To a visitor of a link, the same failure says no more than its code: the fix is for the developer.
      const visit = await fl.handlers.next.GET(new Request(`${APP}/api/filelayer/l/${'A'.repeat(43)}`));
      const seen = await visit.json() as { error: Record<string, unknown> };
      assert.equal(seen.error['code'], code);
      assert.equal('fix' in seen.error, false, `${code}: no fix to a visitor`);
    }
  } finally {
    if (saved !== undefined) process.env['FILELAYER_API_KEY'] = saved;
  }
  // Errors in the code itself still fail at once.
  assert.throws(() => filelayer({} as never), (e: unknown) => e instanceof FilelayerError && e.code === 'config_no_resolve_actor');
  assert.throws(() => filelayer({ apiKey: 'sk_bad', resolveActor: actorFrom, settings: { maxUploadBytes: 'big' as never } }), (e: unknown) => e instanceof FilelayerError && e.code !== 'config_api_key');
});

test('D097 2c: a key in a later format (fl2_...) reaches the service, which judges it; format 1 copied wrong still fails locally', async () => {
  const { apiKeyFormat, generateApiKey: gen } = await import('../src/keys.ts');
  const k = gen('live');
  assert.equal(apiKeyFormat(k), 1);
  assert.equal(apiKeyFormat('fl2_live_' + 'A'.repeat(40)), 'later');
  assert.equal(apiKeyFormat('fl10_test_abcdefgh123'), 'later');
  for (const bad of [k.slice(0, -1) + (k.at(-1) === 'a' ? 'b' : 'a'), 'fl_live_short', 'fl_agent_' + 'A'.repeat(38), 'fl1_live_' + 'A'.repeat(38), 'fl2_', 'sk_live_abc', '']) {
    assert.equal(apiKeyFormat(bad), null, bad);
  }
  // The service does not know this key: the answer is its own 401, not the SDK's config_api_key.
  const fl = app('fl2_live_' + 'A'.repeat(40));
  await assert.rejects(fl.files.list({ actor: { user: 'ana', workspace: 'acme', role: 'member' } }), (e: unknown) => e instanceof FilelayerError && e.code === 'unauthenticated');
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
  const sent = api.seen.slice(before).filter((r) => !r.path.startsWith('/v1/settings/'));
  assert.equal(sent.length, 1);
  const h = sent[0]!.headers;
  assert.equal(h['authorization'], 'Bearer <key>', 'the project key, not the browser token');
  assert.equal(h['cookie'], undefined);
  assert.equal(h['x-forwarded-host'], undefined);
  assert.equal(h['filelayer-user'], 'ana');
  assert.equal(h['filelayer-workspace'], 'acme');
  assert.equal(h['filelayer-role'], 'member');
});

test('actor ids cross as percent-encoded Filelayer-* headers: distinct ids stay distinct, a lone surrogate is invalid_argument not internal', async () => {
  const fl = app(api.keys.a);
  const sentUser = async (user: string): Promise<string> => {
    const before = api.seen.length;
    await fl.files.list({ actor: { user, workspace: 'acme', role: 'member' } });
    const sent = api.seen.slice(before).filter((r) => !r.path.startsWith('/v1/settings/'));
    assert.equal(sent.length, 1);
    return sent[0]!.headers['filelayer-user']!;
  };
  // Ids a raw header would fold together or mangle: edge whitespace (fetch trims it), an NFC and an
  // NFD spelling of the same accent, Japanese, an emoji, an email, and an id that already holds a
  // percent escape. Each must reach the wire as its own encodeURIComponent, and no two may collide.
  const ids = ['ana', ' ana', 'ana ', '\u00e4', 'a\u0308', '\u65e5\u672c\u8a9e', 'a\u{1f464}b', 'ana@example.com', 'user%40raw'];
  const wire = new Map<string, string>();
  for (const id of ids) {
    const w = await sentUser(id);
    assert.equal(w, encodeURIComponent(id), id);
    wire.set(id, w);
  }
  assert.equal(new Set(wire.values()).size, wire.size, 'distinct ids must send distinct header values');

  // workspace travels the same way, edge whitespace and all.
  const before = api.seen.length;
  await fl.files.list({ actor: { user: 'ana', workspace: 'acm\u00e9 ', role: 'member' } });
  const ws = api.seen.slice(before).filter((r) => !r.path.startsWith('/v1/settings/'));
  assert.equal(ws[0]!.headers['filelayer-workspace'], encodeURIComponent('acm\u00e9 '));
  // Every call that carries an actor declares the encoding, so the service decodes the ids once and
  // can refuse a call from an SDK too old to send it (N242).
  assert.equal(ws[0]!.headers['filelayer-actor-encoding'], 'percent');

  // A lone (unpaired) surrogate is the app's bad argument, not an internal fault: invalid_argument,
  // the field named, the value in neither the message nor what is sent -- and nothing goes out.
  for (const [param, actor] of [
    ['actor.user', { user: 'a\ud800b', workspace: 'acme', role: 'member' as const }],
    ['actor.workspace', { user: 'ana', workspace: 'a\udc00', role: 'member' as const }],
  ] as const) {
    const n = api.seen.length;
    await assert.rejects(
      fl.files.list({ actor }),
      (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument' && e.param === param && !/[\ud800-\udfff]/.test(e.message),
      param,
    );
    assert.equal(api.seen.length, n, 'nothing is sent for a malformed id');
  }
});

test('a 429 is retried after Retry-After, the same request each time, so an idempotency key is kept', async () => {
  let injected = 0;
  const keysSeen: (string | undefined)[] = [];
  const real = globalThis.fetch;
  const spy: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/v1/uploads') && (init?.method ?? 'GET') === 'POST') {
      keysSeen.push((init?.headers as Record<string, string> | undefined)?.['idempotency-key']);
      if (injected === 0) {
        injected++;
        return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
      }
    }
    return real(input, init);
  };
  const fl = new ManagedCore({ apiKey: api.keys.a, apiUrl: api.url, publicUrl: APP, mount: '/api/filelayer', fetch: spy });
  const created = await fl.uploads.create(
    { actor: { user: 'ana', workspace: 'acme', role: 'member' }, name: 'x.txt', size: 5, contentType: 'text/plain; charset=utf-8' },
    { idempotencyKey: 'idem-n238' },
  );
  assert.ok((created as { id: string }).id.startsWith('upl_'));
  assert.equal(injected, 1, 'the 429 was injected exactly once');
  assert.deepEqual(keysSeen, ['idem-n238', 'idem-n238'], 'the retry carried the same idempotency key');
});

test('a 429 that never clears is retried a bounded number of times, each after its Retry-After, then thrown as rate_limited (N250)', async () => {
  // Managed answers rate_limited with Retry-After when a region cannot start a transaction in time
  // (N250 b1). The app's server code must see what the error table promises: the waits taken, a
  // limit on tries, and at the end the code rate_limited -- not a 5xx and not a generic error.
  const sends: number[] = [];
  const real = globalThis.fetch;
  const spy: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/v1/uploads') && (init?.method ?? 'GET') === 'POST') {
      sends.push(Date.now());
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0.2' } });
    }
    return real(input, init);
  };
  const fl = new ManagedCore({ apiKey: api.keys.a, apiUrl: api.url, publicUrl: APP, mount: '/api/filelayer', fetch: spy });
  const create = () => fl.uploads.create({ actor: { user: 'ana', workspace: 'acme', role: 'member' }, name: 'x.txt', size: 5, contentType: 'text/plain; charset=utf-8' });
  await assert.rejects(create(), (e: unknown) => e instanceof FilelayerError && e.code === 'rate_limited' && e.status === 429 && e.retry === true);
  assert.equal(sends.length, RETRY_ATTEMPTS + 1, 'sent once and retried RETRY_ATTEMPTS times, no more');
  for (let i = 1; i < sends.length; i++) assert.ok(sends[i]! - sends[i - 1]! >= 190, `retry ${i} waited Retry-After (${sends[i]! - sends[i - 1]!} ms)`);
});

test('a 429 on the settings registration is waited out like any call, and a handler-served call forwards it (N250)', async () => {
  // The registration is the first request a process sends. A rate_limited there used to fail the
  // call it was made for at once, though the changelog says a 429 is waited out (09, N250).
  let puts = 0;
  const real = globalThis.fetch;
  const spy: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/v1/settings/') && init?.method === 'PUT' && puts++ === 0) {
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
    }
    return real(input, init);
  };
  const fl = new ManagedCore({ apiKey: api.keys.a, apiUrl: api.url, publicUrl: APP, mount: '/api/filelayer', fetch: spy });
  const created = await fl.uploads.create({ actor: { user: 'ana', workspace: 'acme', role: 'member' }, name: 'x.txt', size: 5, contentType: 'text/plain; charset=utf-8' });
  assert.ok((created as { id: string }).id.startsWith('upl_'));
  assert.equal(puts, 2, 'the registration was sent again after its 429');

  // Through the mounted handler the registration's 429 is forwarded with its Retry-After, not
  // waited: the browser client is the one layer that waits (N256).
  let busy = 0;
  const always: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/v1/settings/') && init?.method === 'PUT') {
      busy++;
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } });
    }
    return real(input, init);
  };
  const proxied = new ManagedCore({ apiKey: api.keys.a, apiUrl: api.url, publicUrl: APP, mount: '/api/filelayer', fetch: always });
  const res = await createFetchHandler(proxied, () => ({ user: 'ana', workspace: 'acme', role: 'member' }))(new Request(`${APP}/api/filelayer/files`));
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '1');
  assert.equal(busy, 1, 'the handler path sent the registration once');
});

test('a call whose registration and operation are both rate limited waits ten seconds in all, not ten for each (N250)', async () => {
  // The changelog promises "no longer than ten seconds in all". The registration and the operation
  // of one call share that budget: with separate ones the first call of a process could wait twenty.
  const busy = (after: string) => new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': after } });
  let puts = 0;
  let creates = 0;
  const real = globalThis.fetch;
  const spy: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('/v1/settings/') && init?.method === 'PUT' && puts++ === 0) return busy('4');
    if (url.endsWith('/v1/uploads') && init?.method === 'POST') {
      creates++;
      return busy('4');
    }
    return real(input, init);
  };
  const fl = new ManagedCore({ apiKey: api.keys.a, apiUrl: api.url, publicUrl: APP, mount: '/api/filelayer', fetch: spy });
  const started = Date.now();
  await assert.rejects(
    fl.uploads.create({ actor: { user: 'ana', workspace: 'acme', role: 'member' }, name: 'x.txt', size: 5, contentType: 'text/plain; charset=utf-8' }),
    (e: unknown) => e instanceof FilelayerError && e.code === 'rate_limited',
  );
  const took = Date.now() - started;
  assert.equal(puts, 2, 'the registration waited its 429 once and then succeeded');
  assert.ok(creates >= 2, `the operation was retried in what was left of the budget (${creates} sends)`);
  // A wait is only taken if it ends inside the budget, so the call ends within it plus one send.
  // With Retry-After 4: shared, the registration's 4 s leave room for one more wait (about 8.5 s in
  // all); with a budget of its own the operation would wait twice more (about 12.5 s).
  assert.ok(took <= RETRY_BUDGET_MS + 1000, `the whole call took ${took} ms, more than the ${RETRY_BUDGET_MS} ms budget`);
});

test('the mounted handler forwards a 429 with its Retry-After and does not retry: the browser client is the one layer that waits', async () => {
  let calls = 0;
  const real = globalThis.fetch;
  const spy: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    // Only the operation is busy; settings registration reaches the real service, so the retry path
    // for the operation itself is what this exercises. Retry-After is 1s, inside the whole retry
    // budget: if the handler path retried, this would be hit RETRY_ATTEMPTS + 1 times, not once. (A
    // larger Retry-After would be past the budget and give up after one send even without the guard,
    // so it would not catch a handler that wrongly retries -- the point of this test, N256.)
    if (url.endsWith('/v1/files') && (init?.method ?? 'GET') === 'GET') {
      calls++;
      return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' } });
    }
    return real(input, init);
  };
  const fl = new ManagedCore({ apiKey: api.keys.a, apiUrl: api.url, publicUrl: APP, mount: '/api/filelayer', fetch: spy });
  const handle = createFetchHandler(fl, () => ({ user: 'ana', workspace: 'acme', role: 'member' }));
  const res = await handle(new Request(`${APP}/api/filelayer/files`));
  assert.equal(res.status, 429, 'the 429 is passed through, not waited out');
  assert.equal(res.headers.get('retry-after'), '1', 'the service Retry-After reaches the client');
  assert.equal((await res.json()).error.code, 'rate_limited');
  assert.equal(calls, 1, 'the handler called the service once and did not retry');
});

test('an id query filter crosses as a Filelayer-Query-* header, percent-encoded and out of the query string', async () => {
  const fl = app(api.keys.a);
  const actor = { user: 'ana', workspace: 'acme', role: 'owner' as const };
  const grab = async (run: () => Promise<unknown>) => {
    const before = api.seen.length;
    await run().catch(() => {});
    const sent = api.seen.slice(before).filter((r) => !r.path.startsWith('/v1/settings/'));
    assert.equal(sent.length, 1);
    return sent[0]!;
  };

  // files.list?uploadedBy -> Filelayer-Query-Uploaded-By. A non-ASCII, edge-spaced id survives, and
  // uploadedBy is no longer in the query string the service logs and could not read back exactly.
  const u = 'us\u00e9r ';
  let r = await grab(() => fl.files.list({ actor, uploadedBy: u }));
  assert.equal(r.path, '/v1/files');
  assert.equal(r.headers['filelayer-query-uploaded-by'], encodeURIComponent(u));
  assert.ok(!r.search.includes('uploadedBy'), `uploadedBy must leave the query string, got ${r.search}`);

  // audit.list?user -> Filelayer-Query-User. The prefix keeps it clear of the actor's own
  // Filelayer-User: the two are different headers and never overwrite each other.
  const who = '\u65e5\u672c';
  r = await grab(() => fl.audit.list({ actor, user: who }));
  assert.equal(r.path, '/v1/audit');
  assert.equal(r.headers['filelayer-query-user'], encodeURIComponent(who));
  assert.equal(r.headers['filelayer-user'], 'ana', "the actor's own header is untouched");
  assert.ok(!r.search.includes('user'), `user must leave the query string, got ${r.search}`);

  // The filter is encoded by the same guard as the actor: a lone surrogate is invalid_argument and
  // nothing is sent.
  const n = api.seen.length;
  await assert.rejects(
    fl.files.list({ actor, uploadedBy: 'a\ud800' }),
    (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument' && e.param === 'query.uploadedBy',
  );
  assert.equal(api.seen.length, n, 'nothing is sent for a malformed filter');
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
  const base = `${APP}/api/filelayer`;
  const hash = settingsHash(base, {});
  const reg = await fetch(`${api.url}/v1/settings/${hash}`, { method: 'PUT', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'filelayer-public-base': base }, body: '{}' });
  assert.equal(reg.status, 204);
  const h = { 'filelayer-user': 'ana', 'filelayer-workspace': 'acme', 'filelayer-role': 'member', 'filelayer-settings-hash': hash };
  assert.equal((await fetch(`${api.url}/v1/files`, { headers: { ...h, authorization: `Bearer ${key}` } })).status, 200);
  assert.equal((await fetch(`${api.url}/v1/files?key=${key}`, { headers: h })).status, 401);
  assert.equal((await fetch(`${api.url}/v1/files`, { headers: { ...h, cookie: `key=${key}` } })).status, 401);
  assert.equal((await fetch(`${api.url}/v1/files`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ key }) })).status, 401);
  const pre = await fetch(`${api.url}/v1/files`, { method: 'OPTIONS', headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET' } });
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  const ok = await fetch(`${api.url}/v1/files`, { headers: { ...h, authorization: `Bearer ${key}`, origin: 'https://evil.test' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), null);
  assert.equal(ok.headers.get('set-cookie'), null);
  // The public base is only ever taken from the registration: sent on a call, it changes nothing.
  const s = await fetch(`${api.url}/v1/files`, { headers: { ...h, authorization: `Bearer ${key}`, 'filelayer-public-base': 'https://evil.test' } });
  assert.equal(s.status, 200);
});

test('settings are registered once per process, by hash; neither they nor the public base travel on calls; the service lowers them to the plan', async () => {
  const fl = app(api.keys.a, { settings: { maxUploadBytes: 10 * 1024 ** 3, linkSharing: 'members' } });
  const before = api.seen.length;
  for (let i = 0; i < 3; i++) assert.equal((await call(fl, 'GET', '/files')).status, 200);
  const sent = api.seen.slice(before);
  assert.deepEqual(sent.map((r) => `${r.method} ${r.path.replace(/sha256-[0-9a-f]{64}/, '<hash>')}`), ['PUT /v1/settings/<hash>', 'GET /v1/files', 'GET /v1/files', 'GET /v1/files']);
  assert.equal(sent[0]!.headers['filelayer-public-base'], `${APP}/api/filelayer`);
  const registeredAs = sent[0]!.path.slice('/v1/settings/'.length);
  for (const r of sent.slice(1)) {
    assert.equal(r.headers['filelayer-settings-hash'], registeredAs, 'every call names the hash it registered (S1)');
    assert.equal(r.headers['filelayer-public-base'], undefined);
    assert.equal(r.headers['filelayer-settings'], undefined);
  }
  // 10 GiB in the code, 1 GiB on the plan: a 2 GiB upload is refused.
  const big = await call(fl, 'POST', '/uploads', { body: { name: 'big.bin', size: 2 * 1024 ** 3 } });
  assert.equal(big.status, 413);
  // After a restart of the service the SDK registers again, once, and the call goes through.
  api.forgetSettings();
  const n = api.seen.length;
  assert.equal((await call(fl, 'GET', '/files')).status, 200);
  assert.deepEqual(api.seen.slice(n).map((r) => r.method), ['GET', 'PUT', 'GET']);
});

test('S1: settings are kept per project and hash, and every call names its hash: two deployments of one project with different settings keep their own', async () => {
  const strict = app(api.keys.a, { settings: { linkSharing: 'owner', maxUploadBytes: 1024 } });
  const loose = app(api.keys.a, { settings: { linkSharing: 'members', maxUploadBytes: 4096 } });
  // Interleaved: each one's limit holds, whichever registered last.
  assert.equal((await call(strict, 'GET', '/files')).status, 200);
  assert.equal((await call(loose, 'GET', '/files')).status, 200);
  assert.equal((await call(strict, 'POST', '/uploads', { body: { name: 'a.bin', size: 2048 } })).status, 413, 'strict keeps 1 KiB');
  assert.equal((await call(loose, 'POST', '/uploads', { body: { name: 'a.bin', size: 2048 } })).status, 201, 'loose keeps 4 KiB');
  // The header's own rules: missing or malformed is a 400; a hash nobody registered is a 409.
  const h = { authorization: `Bearer ${api.keys.a}`, 'filelayer-user': 'ana', 'filelayer-workspace': 'acme', 'filelayer-role': 'member' };
  assert.equal((await fetch(`${api.url}/v1/files`, { headers: h })).status, 400);
  assert.equal((await fetch(`${api.url}/v1/files`, { headers: { ...h, 'filelayer-settings-hash': 'f'.repeat(64) } })).status, 400, 'without sha256-');
  const unknown = await fetch(`${api.url}/v1/files`, { headers: { ...h, 'filelayer-settings-hash': `sha256-${'0'.repeat(64)}` } });
  assert.equal(unknown.status, 409);
  assert.equal(((await unknown.json()) as { error: { code: string } }).error.code, 'settings_not_registered');
  assert.match(settingsHash(`${APP}/api/filelayer`, {}), /^sha256-[0-9a-f]{64}$/);
});

// A fake API for the checks the SDK makes on its own (M2-1, M2-2, M2-3).
function fakeApi(answer: (url: string, init: RequestInit) => Response) {
  const calls: string[] = [];
  const core = new ManagedCore({
    apiKey: generateApiKey('test'), apiUrl: 'https://api.example', publicUrl: APP, mount: '/api/filelayer',
    fetch: (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      return String(url).includes('/v1/settings/') ? new Response(null, { status: 204 }) : answer(String(url), init);
    }) as typeof fetch,
  });
  return { core, calls };
}

test('settings_not_registered: the SDK registers again and repeats once; if the service still has none, the caller gets that code with its fix, not internal', async () => {
  const notRegistered = () => new Response(JSON.stringify({ error: { code: 'settings_not_registered', message: 'Register the settings first.' } }), { status: 409, headers: { 'content-type': 'application/json' } });
  const f = fakeApi(notRegistered);
  await assert.rejects(f.core.files.list({ actor: { user: 'ana', workspace: 'acme', role: 'member' } }), (e: unknown) =>
    e instanceof FilelayerError && e.code === 'settings_not_registered' && e.status === 409 && e.retry === false && /PUT \/v1\/settings\/sha256-<hex>/.test(e.fix) && /Filelayer-Settings-Hash/.test(e.fix));
  assert.deepEqual(f.calls.map((c) => c.split(' ')[0] + ' ' + new URL(c.split(' ')[1]!).pathname.replace(/sha256-[0-9a-f]{64}/, '<hash>')),
    ['PUT /v1/settings/<hash>', 'GET /v1/files', 'PUT /v1/settings/<hash>', 'GET /v1/files']);
});

test('a delivery from the API is a redirect, a 304 or a HEAD; bytes from the API are refused (M2-1)', async () => {
  const fid = 'file_' + '0'.repeat(26);
  const secret = 'A'.repeat(43);
  const bytes = fakeApi(() => new Response('<script>steal()</script>', { status: 200, headers: { 'content-type': 'text/html' } }));
  for (const get of [
    () => bytes.core.links.resolve(secret, 'GET', null),
    () => bytes.core.public.content(fid, null, 'GET', 'a.txt'),
    () => bytes.core.files.content(fid, { actor: { user: 'ana', workspace: 'acme', role: 'member' } }, null),
  ]) await assert.rejects(get(), (e: unknown) => e instanceof FilelayerError && e.code === 'internal');
  const redirect = fakeApi(() => new Response(null, { status: 302, headers: { location: 'https://x.filelayercontent.com/t/a.txt', 'set-cookie': 'a=b' } }));
  const d = await redirect.core.links.resolve(secret, 'GET', null);
  assert.equal(d.status, 302);
  assert.equal(d.headers['location'], 'https://x.filelayercontent.com/t/a.txt');
  assert.equal(d.headers['set-cookie'], undefined);
  assert.equal(d.body, null);
  const head = fakeApi(() => new Response(null, { status: 200, headers: { 'content-length': '5' } }));
  assert.equal((await head.core.links.resolve(secret, 'HEAD', null)).status, 200);
  assert.equal((await fakeApi(() => new Response(null, { status: 304 })).core.links.resolve(secret, 'GET', null)).status, 304);
});

test('a HEAD on a dead link is the API\'s 404, not a 500: an error with no body is read from its status (N338)', async () => {
  const secret = 'A'.repeat(43);
  const gone = fakeApi(() => new Response(null, { status: 404 }));
  await assert.rejects(gone.core.links.resolve(secret, 'HEAD', null), (e: unknown) => e instanceof FilelayerError && e.code === 'not_found');
  // Through the app's handler, as a visitor's HEAD arrives.
  const res = await createFetchHandler(gone.core as never, () => null)(new Request(`${APP}/api/filelayer/l/${secret}`, { method: 'HEAD' }));
  assert.equal(res.status, 404);
  // A status that names no single code stays internal.
  await assert.rejects(fakeApi(() => new Response(null, { status: 409 })).core.links.resolve(secret, 'HEAD', null), (e: unknown) => e instanceof FilelayerError && e.code === 'internal');
});

test('a visitor of a link, a public file or a byte URL gets no details and no fix, whatever the code; a member still gets both (staging-e2e 26 Dec)', async () => {
  // Managed answers a visitor 402 with neither; FilelayerError filled fix from the catalog again, and the
  // handler sent "On Free, move to Pro; on Pro, raise the spend limit..." to anyone holding a link.
  const secret = 'A'.repeat(43);
  const fid = 'file_' + '0'.repeat(26);
  const answers: Array<[string, () => Response]> = [
    ['plan_limit_reached', () => new Response(JSON.stringify({ error: { code: 'plan_limit_reached', message: 'This file is not available right now.' } }), { status: 402, headers: { 'content-type': 'application/json' } })],
    // Were the service ever to send them, they would not pass either.
    ['plan_limit_reached', () => new Response(JSON.stringify({ error: { code: 'plan_limit_reached', message: 'x', details: { limit: 'spend', used: 5000, max: 5000 }, fix: 'raise it' } }), { status: 402, headers: { 'content-type': 'application/json' } })],
    ['storage_unavailable', () => new Response(JSON.stringify({ error: { code: 'storage_unavailable', message: 'The storage did not answer.' } }), { status: 503, headers: { 'content-type': 'application/json' } })],
    // No body at all: the SDK falls back to the catalog's meaning, which names the plan.
    ['plan_limit_reached', () => new Response(null, { status: 402 })],
    ['not_found', () => new Response(null, { status: 404 })],
  ];
  for (const [code, answer] of answers) {
    const handler = createFetchHandler(fakeApi(answer).core as never, () => ({ user: 'ana', workspace: 'acme', role: 'member' }));
    for (const [method, path] of [['GET', `/l/${secret}`], ['HEAD', `/l/${secret}`], ['GET', `/p/${fid}/a.txt`], ['HEAD', `/p/${fid}/a.txt`], ['GET', '/_get/sometoken'], ['HEAD', '/_get/sometoken']] as const) {
      const res = await handler(new Request(`${APP}/api/filelayer${path}`, { method }));
      const text = await res.text();
      if (method === 'HEAD' && text === '') continue;
      const body = JSON.parse(text) as { error: Record<string, unknown> };
      const expected = path.startsWith('/_get/') ? 'not_found' : code;
      assert.equal(body.error['code'], expected, `${code} ${path}`);
      assert.equal('fix' in body.error, false, `${code} ${path}: no fix`);
      assert.equal('details' in body.error, false, `${code} ${path}: no details`);
      assert.match(String(body.error['requestId']), /^req_/);
      if (code === 'plan_limit_reached' && !path.startsWith('/_get/')) {
        assert.equal(body.error['message'], 'This file is not available right now.', path);
        // Not the requestId: it is 16 random base64url characters, and one in a few thousand spells "pro" or "plan"
        // (req_CH4CMfQpXRevoprO failed the battery of 02/tope-gasto on 1 Jan 2027). It is checked above, as req_.
        const { code: _code, requestId: _requestId, ...rest } = body.error;
        assert.deepEqual(Object.keys(rest), ['message'], path);
        assert.doesNotMatch(JSON.stringify(rest), /plan|limit|period|Pro|spend|5000/i, path);
      }
    }
    // The same answer to a signed-in member, on an API route, keeps the fix: it is meant for them.
    const member = await handler(new Request(`${APP}/api/filelayer/files/${fid}`));
    const mb = await member.json() as { error: Record<string, unknown> };
    assert.equal(mb.error['code'], code);
    assert.equal(typeof mb.error['fix'], 'string', `${code}: a member keeps the fix`);
  }
});

test('every path parameter is checked before it is put in a URL; ".." never reaches the API (M2-2)', async () => {
  const f = fakeApi(() => new Response(null, { status: 302, headers: { location: 'https://x' } }));
  const actor = { actor: { user: 'ana', workspace: 'acme', role: 'member' as const } };
  for (const bad of ['..', '../files', 'file_..', 'file_' + '0'.repeat(25) + '/', '%2e%2e']) {
    await assert.rejects(f.core.files.get(bad, actor), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument', bad);
    await assert.rejects(f.core.shares.revoke(bad, actor), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument', bad);
    await assert.rejects(f.core.links.resolve(bad, 'GET', null), (e: unknown) => e instanceof FilelayerError && e.code === 'not_found', bad);
  }
  for (const name of ['..', '.', 'a/b', 'a\\b', '', 'x'.repeat(256), 'a\u0000b']) {
    await assert.rejects(f.core.public.content('file_' + '0'.repeat(26), null, 'GET', name), (e: unknown) => e instanceof FilelayerError && e.code === 'not_found', JSON.stringify(name));
  }
  assert.deepEqual(f.calls.filter((c) => !c.includes('/v1/settings/')), [], 'nothing was sent');
});

test("the actor is checked as self-hosted checks it, before anything is sent (M2-3)", async () => {
  const f = fakeApi(() => new Response('{"files":[]}', { status: 200, headers: { 'content-type': 'application/json' } }));
  for (const actor of [undefined, null, {}, { user: 'ana', workspace: 'acme' }, { user: '', workspace: 'acme', role: 'member' }, { user: 'ana\n', workspace: 'acme', role: 'member' }, { user: 'ana', workspace: 'acme', role: 'emperor' }, { user: 'ana', workspace: 'acme', role: 'member', extra: 1 }]) {
    await assert.rejects(f.core.files.list({ actor } as never), (e: unknown) => e instanceof FilelayerError && (e.code === 'invalid_argument' || e.code === 'actor_role_missing'), JSON.stringify(actor));
  }
  assert.deepEqual(f.calls.filter((c) => c.includes('/v1/files')), []);
  await f.core.files.list({ actor: { user: 'ana', workspace: 'acme', role: null } });
  assert.equal(f.calls.filter((c) => c.includes('/v1/files')).length, 1);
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

test('audit.export never goes through the app\'s handler in Managed: the browser cannot reach the project\'s trail with the key', async () => {
  const fl = app(generateApiKey('test'));
  const before = api.seen.length;
  for (const path of ['/audit/export', '/audit/export?limit=1']) {
    const r = await call(fl, 'GET', path);
    assert.equal(r.status, 404);
    assert.doesNotMatch(await r.text(), /aud_/);
  }
  assert.equal(api.seen.slice(before).filter((r) => r.path.includes('/audit/export')).length, 0, 'nothing was asked of the API');
  // audit.list does go through, with the actor.
  const list = await call(fl, 'GET', '/audit');
  assert.notEqual(list.status, 404);
});

// Managed's API keeps a log of request paths. A share link's secret is a credential for as long as
// the link lives, and a file's name is the customer's data, so neither is ever in a path the SDK
// asks it at. The URLs the app's handler serves keep both: they are what a person opens.
test('no path Managed is asked at carries a link secret or a file name', () => {
  for (const [op, route] of Object.entries(ROUTES)) {
    assert.doesNotMatch(route.managedPath, /\{(secret|name)\}/, `${op}: ${route.managedPath}`);
  }
  assert.equal(ROUTES['links.content'].path, '/l/{secret}', 'the URL the handler serves is unchanged');
  assert.equal(ROUTES['public.content'].path, '/p/{fileId}/{name}', 'the URL the handler serves is unchanged');
});

test('a share link goes to GET /l with its secret in Filelayer-Link-Secret, and a public file to GET /p/{fileId}', async () => {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const core = new ManagedCore({
    apiKey: generateApiKey('test'), apiUrl: 'https://api.example', publicUrl: APP, mount: '/api/filelayer',
    fetch: (async (url: string, init: RequestInit) => {
      if (String(url).includes('/v1/settings/')) return new Response(null, { status: 204 });
      sent.push({ url: String(url), headers: { ...(init.headers as Record<string, string>) } });
      return new Response(null, { status: 302, headers: { location: 'https://content.example/x' } });
    }) as typeof fetch,
  });
  const secret = 'Jb2mQ0dY3n1c7Kx9T5vE8hR4wZ6aP0sUqL2gF1oNdXk';
  const fileId = 'file_01jdz3v8k7t5a0q2f8x9z3e4dh';
  await core.links.resolve(secret, 'GET', null);
  await core.public.content(fileId, null, 'GET', 'quarterly report.pdf');
  assert.equal(sent[0]!.url, 'https://api.example/v1/l');
  assert.equal(sent[0]!.headers['filelayer-link-secret'], secret);
  assert.ok(!sent[0]!.url.includes(secret), 'the secret is not in the URL');
  assert.equal(sent[1]!.url, `https://api.example/v1/p/${fileId}`);
  assert.ok(!sent[1]!.url.includes('quarterly'), 'the name is not in the URL');
});
