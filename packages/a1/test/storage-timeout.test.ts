// The S3 client's time limit (N250-A). A control call (create/list/complete/abort/head/delete) that
// does not answer is storage_unavailable -- retryable, not a 500 -- and a whole-request budget stops a
// stalled store from holding a request (and, in Managed, its database connection) open. A byte transfer
// (write, read) is exempt from the fixed deadline, so a large, slow-but-progressing file is not cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { s3 } from '../src/storage-s3.ts';
import { withS3Budget, withS3CleanupBudget, s3BudgetInScope } from '../src/storage-timeout.ts';
import { FilelayerError } from '../src/errors.ts';
import { filelayer, migrate, MemoryStorage, type StorageAdapter } from '../src/index.ts';

const store = s3({ endpoint: 'https://r2.example', bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' });

test('a control call to an unresponsive store is storage_unavailable, retryable, and carries a deadline signal (N250-A)', async () => {
  const real = globalThis.fetch;
  let sawSignal = false;
  // The store never answers: fetch rejects as it does on an abort (the deadline) or a transport failure.
  globalThis.fetch = (async (_url: unknown, init: RequestInit = {}) => {
    sawSignal = init.signal instanceof AbortSignal;
    throw new DOMException('timed out', 'TimeoutError');
  }) as typeof fetch;
  try {
    await assert.rejects(
      store.head('key'),
      (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable' && e.retry === true,
    );
    assert.ok(sawSignal, 'the control call carries an abort signal (the per-call deadline)');
  } finally { globalThis.fetch = real; }
});

test('once the whole-request budget is spent, the next control call is refused without reaching the store (N250-A)', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(null, { status: 200 }); }) as typeof fetch;
  try {
    // A budget of 0: no time is left, so the call is storage_unavailable and never leaves the process.
    await assert.rejects(
      withS3Budget(() => store.delete('key'), 0),
      (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable',
    );
    assert.equal(calls, 0, 'no request is sent once the budget is spent');
  } finally { globalThis.fetch = real; }
});

test('a byte transfer (read) is exempt from the fixed deadline, so a slow download is not cut (N250-A)', async () => {
  const real = globalThis.fetch;
  let signal: unknown = 'unset';
  globalThis.fetch = (async (_url: unknown, init: RequestInit = {}) => {
    signal = init.signal;
    return new Response(new ReadableStream(), { status: 200 });
  }) as typeof fetch;
  try {
    // Even with no budget left, read still reaches the store: its length is the file's, not slowness.
    await withS3Budget(() => store.read('key'), 0);
    assert.equal(signal, undefined, 'read carries no fixed-deadline signal');
  } finally { globalThis.fetch = real; }
});

test('a store that sends the headers then stalls the body is storage_unavailable, not a raw 500 (N278)', async () => {
  // The body is read after fetch resolves (fetch resolves on the headers), so this abort lands in
  // res.text(), outside #fetch's own try. Before the fix it escaped raw (a 500); now it maps.
  const hung = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.write('<InitiateMultipartUploadResult><UploadId>'); // partial, never ends
  });
  await new Promise<void>((r) => hung.listen(0, '127.0.0.1', () => r()));
  const port = (hung.address() as { port: number }).port;
  const stalling = s3({ endpoint: `http://127.0.0.1:${port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  try {
    // A small budget so the stall is cut in a few hundred ms rather than the ten-second ceiling.
    await assert.rejects(
      withS3Budget(() => stalling.createMultipart('key', 'text/plain'), 300),
      (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable' && e.retry === true,
    );
  } finally { hung.close(); }
});

test('the mounted handler enters a whole-request store budget for the request (N278)', async () => {
  // Guards the wiring: if withS3Budget is removed from handler.ts, no budget is in scope when the
  // store is called, so `scoped` is false and this fails. (A single hung call could not catch that:
  // the per-call ceiling would answer storage_unavailable with or without the budget.)
  const db = new PGlite();
  await migrate(db as never);
  let scoped: boolean | null = null;
  const inner = new MemoryStorage();
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'write') {
        return async (...args: Parameters<StorageAdapter['write']>) => {
          scoped = s3BudgetInScope();
          return (target as MemoryStorage).write(...args);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as StorageAdapter;
  const fl = filelayer({ database: db as never, storage, publicUrl: 'http://app.test', signingSecret: 'n278-signing-secret', resolveActor: () => ({ user: 'u1', workspace: 'w1', role: 'member' }) });
  const mount = fl.options.mount;
  const create = await fl.handlers.fetch(new Request(`http://app.test${mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.bin', size: 4 }) }));
  const up = await create.json() as { put: { url: string; headers: Record<string, string> } };
  const put = await fl.handlers.fetch(new Request(up.put.url, { method: 'PUT', headers: { ...up.put.headers }, body: new Uint8Array([1, 2, 3, 4]) }));
  assert.equal(put.status, 200, 'the bytes were written through the handler');
  assert.equal(scoped, true, 'a store budget was in scope while the handler wrote the bytes');
});

test('a cleanup gets a fresh budget of its own even when the request budget is already spent (N278)', async () => {
  const real = globalThis.fetch;
  let deletes = 0;
  globalThis.fetch = (async () => { deletes++; return new Response(null, { status: 204 }); }) as typeof fetch;
  try {
    await withS3Budget(async () => {
      // Budget spent: a plain control call is refused before it reaches the store.
      await assert.rejects(store.delete('k'), (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable');
      assert.equal(deletes, 0);
      // The same call under a cleanup budget reaches the store, so the half-done work is undone.
      await withS3CleanupBudget(() => store.delete('k'));
      assert.equal(deletes, 1, 'the cleanup ran despite the spent request budget');
    }, 0);
  } finally { globalThis.fetch = real; }
});
