// fl.handlers.express in a real Express 5 app, driven by the browser client over HTTP: the mount,
// bodies streamed and bodies a parser read first, bytes both ways, HEAD, errors, and resolveActor
// receiving Express's req.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, DiskStorage, type ActorContext, type StorageAdapter } from '../src/index.ts';
import { createClient, FilelayerError } from '../src/client.ts';

let db: PGlite;
let root = '';
const servers: http.Server[] = [];
before(async () => {
  db = new PGlite();
  root = await mkdtemp(join(tmpdir(), 'fl-express-'));
});
after(async () => {
  for (const s of servers) s.close();
  await db.close();
});

const seen: unknown[] = [];
const SESSIONS: Record<string, ActorContext> = {
  ana: { user: 'ana', workspace: 'acme', role: 'member' },
  out: { user: 'out', workspace: 'other', role: 'member' },
};

/** An Express app with the handler mounted, after the given middleware, signed in as `who`. */
async function app(who: string, first: express.RequestHandler[] = [], storage: StorageAdapter = new DiskStorage(root)) {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const fl = filelayer({
    database: db,
    storage,
    publicUrl: base,
    signingSecret: 'express-test-signing-secret',
    // Express's req, as an Express session library would read it.
    resolveActor: (req: express.Request) => {
      seen.push(req);
      return SESSIONS[who] ?? null;
    },
  });
  const a = express();
  for (const m of first) a.use(m);
  a.use(fl.options.mount, fl.handlers.express);
  a.get('/', (_req, res) => { res.send('the app'); });
  // The app's own error handler: what fl.handlers.express passes to next(error) lands here.
  a.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).send(`app error: ${error.message}`); });
  server.on('request', a);
  return { client: createClient({ baseUrl: `${base}${fl.options.mount}` }), base, mount: fl.options.mount };
}

const bytes = (n: number, seed = 5) => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 13 + seed) & 0xff;
  return b;
};

test('express: the client uploads, lists, reads back, shares and deletes through the mounted handler', async () => {
  const { client, base, mount } = await app('ana');
  const data = bytes(70_000);
  const file = await client.upload(new File([data], 'plan.pdf', { type: 'application/pdf' }), { access: 'workspace' });
  assert.deepEqual([file.name, file.size, file.state], ['plan.pdf', 70_000, 'ready']);
  const req = seen.at(-1) as express.Request;
  assert.equal(typeof req.originalUrl, 'string', 'resolveActor received Express\'s req');
  assert.ok(req.originalUrl.startsWith(mount), req.originalUrl);

  assert.deepEqual((await client.list()).files.map((f) => f.id), [file.id]);
  const content = await fetch(client.contentUrl(file.id));
  assert.equal(content.status, 200);
  assert.ok(Buffer.from(await content.arrayBuffer()).equals(Buffer.from(data)), 'the same bytes back');
  const head = await fetch(client.contentUrl(file.id), { method: 'HEAD' });
  assert.deepEqual([head.status, head.headers.get('content-length')], [200, '70000']);
  const ranged = await fetch(client.contentUrl(file.id), { headers: { range: 'bytes=10-19' } });
  assert.equal(ranged.status, 206);
  assert.ok(Buffer.from(await ranged.arrayBuffer()).equals(Buffer.from(data.subarray(10, 20))));

  const link = await client.share(file.id, { expiresIn: '1h' });
  assert.ok(link.url!.startsWith(`${base}${mount}/l/`));
  const viaLink = await fetch(link.url!, { redirect: 'follow' });
  assert.ok(Buffer.from(await viaLink.arrayBuffer()).equals(Buffer.from(data)));
  await client.delete(file.id);
  assert.deepEqual((await client.list()).files, []);

  // The rest of the app is untouched, and an unknown route under the mount is the handler's 404.
  assert.equal(await (await fetch(`${base}/`)).text(), 'the app');
  const missing = await fetch(`${base}${mount}/nothing-here`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'not_found');
});

test('express: another workspace reads nothing, and identity headers from the browser are refused', async () => {
  const { client } = await app('ana');
  const mine = await client.upload(new Blob([bytes(10)]), { name: 'mine.bin' });
  const { client: outsider, base, mount } = await app('out');
  await assert.rejects(outsider.get(mine.id), (e: unknown) => e instanceof FilelayerError && e.code === 'not_found');
  const forged = await fetch(`${base}${mount}/files`, { headers: { 'filelayer-workspace': 'acme' } });
  assert.equal(forged.status, 400);
});

test('express: mounted after express.json() or express.raw(), it still works', async () => {
  for (const parser of [express.json(), express.raw({ type: '*/*', limit: '10mb' })]) {
    const { client } = await app('ana', [parser]);
    const data = bytes(4096, 9);
    const file = await client.upload(new Blob([data]), { name: 'parsed.bin', metadata: { case: 'parser first' } });
    assert.equal(file.metadata?.['case'], 'parser first', 'the JSON body reached the handler');
    assert.ok(Buffer.from(await (await fetch(client.contentUrl(file.id))).arrayBuffer()).equals(Buffer.from(data)), 'and the bytes too');
  }
});

test('express: a body a parser consumed and kept nothing of fails with a message that says what to do', async () => {
  // A parser that reads the body and drops it.
  const swallow: express.RequestHandler = (req, _res, next) => { req.on('data', () => {}); req.on('end', () => next()); };
  const { base, mount } = await app('ana', [swallow]);
  const errors: string[] = [];
  const res = await fetch(`${base}${mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', size: 1 }) });
  errors.push(await res.text());
  assert.equal(res.status, 500);
  assert.match(errors[0]!, /^app error: fl\.handlers\.express: a body parser read this request first.*before express\.json\(\)/);
});

test('express: a file\'s bytes are never rebuilt from what a parser kept; the upload is refused instead (I1)', async () => {
  // 26 bytes whose number does not fit a double: parsed and written again, it would read
  // {"n":12345678901234567000}, also 26 bytes, so the size check would not catch it.
  const content = '{"n":12345678901234567891}';
  assert.equal(content.length, 26);
  const { client } = await app('ana', [express.json()]);
  await assert.rejects(client.upload(new Blob([content], { type: 'application/json' }), { name: 'big-number.json' }));
  assert.ok(!(await client.list()).files.some((f) => f.name === 'big-number.json' && f.state === 'ready'), 'nothing other than the bytes sent is ever stored');

  // express.raw() keeps the bytes as they came: the upload goes through, identical.
  const { client: raw } = await app('ana', [express.raw({ type: '*/*' })]);
  const file = await raw.upload(new Blob([content], { type: 'application/json' }), { name: 'big-number-raw.json' });
  assert.equal(await (await fetch(raw.contentUrl(file.id))).text(), content);
});

test('express: a download the client leaves stops the read from the store (N34)', async () => {
  let cancelled = 0;
  const disk = new DiskStorage(root);
  const watched = new Proxy(disk, {
    get(target, prop) {
      if (prop === 'read') {
        return async (key: string, range?: unknown) => {
          const inner = await target.read(key, range as never);
          const reader = inner.getReader();
          return new ReadableStream<Uint8Array>({
            async pull(c) { const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value); },
            cancel(reason) { cancelled += 1; return reader.cancel(reason); },
          }, { highWaterMark: 0 });
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const { client } = await app('ana', [], watched);
  const file = await client.upload(new Blob([bytes(8 * 1024 * 1024)]), { name: 'big.bin' });
  const controller = new AbortController();
  const res = await fetch(client.contentUrl(file.id), { signal: controller.signal });
  const reader = res.body!.getReader();
  await reader.read();
  controller.abort();
  for (let i = 0; i < 50 && cancelled === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(cancelled, 1, 'the store read was cancelled');
});
