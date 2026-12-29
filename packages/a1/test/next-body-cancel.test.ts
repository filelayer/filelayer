// Inside Next.js the fetch Next patches returns responses whose body.cancel() never resolves (next
// dev and next start, Node 22 and 26, measured 29 Dec 2026). Managed's deliveries awaited that
// cancel, so every share link, public file and byte URL served from a Next app hung until the
// visitor gave up. These tests inject such a fetch and hold each call to a bound well under the
// suite's timeout, so putting the await back fails here by its bound, not by a hang.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { FilelayerError } from '../src/index.ts';
import { ManagedCore } from '../src/managed.ts';
import { createFetchHandler } from '../src/handler.ts';
import { generateApiKey } from '../src/keys.ts';
import { createClient } from '../src/client.ts';

const APP = 'https://app.example';
const BOUND_MS = 1000;
const FID = 'file_' + '0'.repeat(26);
const SECRET = 'A'.repeat(43);
const actor = { actor: { user: 'ana', workspace: 'acme', role: 'member' as const } };

/** The response as Next's patched fetch hands it over: its body's cancel() never settles. */
function stuck(res: Response, counter: { cancels: number }): Response {
  Object.defineProperty(res, 'body', {
    value: { cancel: () => { counter.cancels++; return new Promise<void>(() => {}); } },
  });
  return res;
}

/** The call's own result, or a failure naming the bound once it has passed. */
async function within<T>(what: string, p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not return within ${BOUND_MS} ms: a body.cancel() is being awaited`)), BOUND_MS);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

function nextLikeApi(answer: () => Response) {
  const counter = { cancels: 0 };
  const core = new ManagedCore({
    apiKey: generateApiKey('test'), apiUrl: 'https://api.example', publicUrl: APP, mount: '/api/filelayer',
    fetch: (async (url: string) => String(url).includes('/v1/settings/') ? new Response(null, { status: 204 }) : stuck(answer(), counter)) as typeof fetch,
  });
  return { core, counter };
}

const redirect = () => new Response(null, { status: 302, headers: { location: 'https://x.filelayercontent.com/t/a.txt' } });

test('Managed under a fetch whose body.cancel() never resolves: link, public file and byte URL return their redirect, and HEAD its 200, within the bound', async () => {
  const api = nextLikeApi(redirect);
  for (const [what, call] of [
    ['links.resolve GET', () => api.core.links.resolve(SECRET, 'GET', null)],
    ['public.content GET', () => api.core.public.content(FID, null, 'GET', 'a.txt')],
    ['files.content GET', () => api.core.files.content(FID, actor, null)],
  ] as const) {
    const d = await within(what, call());
    assert.equal(d.status, 302, what);
    assert.equal(d.headers['location'], 'https://x.filelayercontent.com/t/a.txt', what);
    assert.equal(d.body, null, what);
  }
  const head = nextLikeApi(() => new Response(null, { status: 200, headers: { 'content-length': '5' } }));
  assert.equal((await within('links.resolve HEAD', head.core.links.resolve(SECRET, 'HEAD', null))).status, 200);
  assert.equal((await within('public.content HEAD', head.core.public.content(FID, null, 'HEAD', 'a.txt'))).status, 200);
  // The cancel is still sent: only the wait for it is gone.
  assert.equal(api.counter.cancels, 3);
  assert.equal(head.counter.cancels, 2);
});

test('Managed under the same fetch: bytes from the API are still refused as internal, at once, and the cancel is sent (M2-1)', async () => {
  const api = nextLikeApi(() => new Response('<script>steal()</script>', { status: 200, headers: { 'content-type': 'text/html' } }));
  for (const [what, call] of [
    ['links.resolve GET', () => api.core.links.resolve(SECRET, 'GET', null)],
    ['public.content GET', () => api.core.public.content(FID, null, 'GET', 'a.txt')],
    ['files.content GET', () => api.core.files.content(FID, actor, null)],
  ] as const) {
    await within(what, assert.rejects(call(), (e: unknown) => e instanceof FilelayerError && e.code === 'internal'));
  }
  assert.equal(api.counter.cancels, 3);
});

test('a visitor through the mounted handler, as Next serves the route: 20 link GETs in a row and 5 at once each get the 302 within the bound', async () => {
  const api = nextLikeApi(redirect);
  const handler = createFetchHandler(api.core as never, () => null);
  const get = (i: number) => within(`link GET ${i}`, handler(new Request(`${APP}/api/filelayer/l/${SECRET}`)));
  for (let i = 0; i < 20; i++) assert.equal((await get(i)).status, 302);
  const together = await Promise.all([20, 21, 22, 23, 24].map(get));
  assert.deepEqual(together.map((r) => r.status), [302, 302, 302, 302, 302]);
  const head = await within('link HEAD', handler(new Request(`${APP}/api/filelayer/l/${SECRET}`, { method: 'HEAD' })));
  assert.equal(head.status, 302);
  assert.equal(api.counter.cancels, 26);
});

const servers: http.Server[] = [];
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

test('the browser client waits out a 429 whose body.cancel() never resolves and still answers within the bound', async () => {
  let sends = 0;
  const server = http.createServer((_req, res) => {
    sends++;
    if (sends === 1) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
      res.end(JSON.stringify({ error: { code: 'rate_limited', message: 'busy' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ files: [], nextCursor: null }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  const counter = { cancels: 0 };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await real(input, init);
    return res.status === 429 ? stuck(res, counter) : res;
  }) as typeof fetch;
  try {
    const client = createClient({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
    const got = await within('client.list after a 429', client.list());
    assert.deepEqual(got, { files: [], nextCursor: null });
    assert.equal(sends, 2, 'sent, rate limited, sent again');
    assert.equal(counter.cancels, 1);
  } finally {
    globalThis.fetch = real;
  }
});
