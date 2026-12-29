// The S3 client's time limits (N250-A, N278, N285, N286). A control call that does not answer is
// storage_unavailable -- retryable, not a 500 -- and a whole-request budget stops a stalled store from
// holding a request (and, in Managed, its database connection) open. The budget counts only time
// spent INSIDE store calls (N285), so a slow database never spends it. A byte transfer (write, read)
// is off the fixed limit; completing a multipart gets a larger limit of its own (N286). A best-effort
// cleanup after a failure runs with a fresh budget of its own, so a spent budget cannot strand an orphan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { s3 } from '../src/storage-s3.ts';
import {
  withS3Budget, withS3CleanupBudget, s3BudgetInScope, s3BudgetRemainingMs, s3CallTimeoutMs,
  S3_CALL_TIMEOUT_MS, S3_COMPLETE_TIMEOUT_MS, S3_CLEANUP_BUDGET_MS, S3_REQUEST_BUDGET_MS,
} from '../src/storage-timeout.ts';
import { FilelayerError } from '../src/errors.ts';
import { filelayer, migrate, MemoryStorage, S3Storage, type StorageAdapter } from '../src/index.ts';
import { createLocalS3 } from './support/local-s3.mjs';

const store = s3({ endpoint: 'https://r2.example', bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' });

test('a control call to an unresponsive store is storage_unavailable, retryable, and carries a deadline signal', async () => {
  const real = globalThis.fetch;
  let sawSignal = false;
  globalThis.fetch = (async (_url: unknown, init: RequestInit = {}) => {
    sawSignal = init.signal instanceof AbortSignal;
    throw new DOMException('timed out', 'TimeoutError');
  }) as typeof fetch;
  try {
    await assert.rejects(store.head('key'), (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable' && e.retry === true);
    assert.ok(sawSignal, 'the control call carries an abort signal (the per-call deadline)');
  } finally { globalThis.fetch = real; }
});

test('once the whole-request budget is spent, the next control call is refused without reaching the store', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(null, { status: 200 }); }) as typeof fetch;
  try {
    await assert.rejects(withS3Budget(() => store.delete('key'), 0), (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable');
    assert.equal(calls, 0, 'no request is sent once the budget is spent');
  } finally { globalThis.fetch = real; }
});

test('a byte transfer is exempt from the fixed deadline: read and the upload PUT carry no deadline signal', async () => {
  const real = globalThis.fetch;
  const signals: Array<unknown> = [];
  globalThis.fetch = (async (_url: unknown, init: RequestInit = {}) => {
    signals.push(init.signal);
    return new Response(new ReadableStream(), { status: 200 });
  }) as typeof fetch;
  try {
    // Even with no budget left, a byte transfer still reaches the store: its length is the file's.
    await withS3Budget(() => store.read('key'), 0);
    const bytes = new Blob([new Uint8Array([1, 2, 3, 4])]).stream() as unknown as ReadableStream<Uint8Array>;
    await withS3Budget(() => store.write('key', bytes, 'application/octet-stream', 1000), 0);
    assert.deepEqual(signals, [undefined, undefined], 'neither read nor the upload PUT carries a fixed-deadline signal');
  } finally { globalThis.fetch = real; }
});

test('a byte transfer does not spend the budget: read, the upload PUT and a failed PUT\'s error body leave it whole', async () => {
  // The signal test above shows no fixed deadline is set; this shows the time is not charged either.
  // Remove the noDeadline guard in #fetch's finally, or the one passed to s3Error for PutObject, and
  // the budget goes down here.
  const real = globalThis.fetch;
  const slow = () => new Promise((r) => setTimeout(r, 60));
  try {
    await withS3Budget(async () => {
      const whole = s3BudgetRemainingMs();
      globalThis.fetch = (async () => { await slow(); return new Response(new ReadableStream(), { status: 200 }); }) as typeof fetch;
      await store.read('key');
      globalThis.fetch = (async () => { await slow(); return new Response(null, { status: 200 }); }) as typeof fetch;
      await store.write('key', new Blob([new Uint8Array([1, 2, 3])]).stream() as unknown as ReadableStream<Uint8Array>, 'application/octet-stream', 1000);
      // A refused PUT whose error body is slow to arrive.
      globalThis.fetch = (async () => new Response(new ReadableStream({
        async start(c) { await slow(); c.enqueue(new TextEncoder().encode('<Error><Code>SlowDown</Code></Error>')); c.close(); },
      }), { status: 503 })) as typeof fetch;
      await assert.rejects(store.write('key', new Blob([new Uint8Array([1])]).stream() as unknown as ReadableStream<Uint8Array>, 'application/octet-stream', 1000));
      assert.equal(s3BudgetRemainingMs(), whole, 'no byte transfer was charged to the budget');
    }, S3_REQUEST_BUDGET_MS);
  } finally { globalThis.fetch = real; }
});

test('every control-call body read maps a mid-body stall to storage_unavailable, not a raw 500', async () => {
  // The body is read after fetch resolves (fetch resolves on the headers), in res.text(), outside
  // #fetch's own try. Each of the five control reads must map the abort; a table so none is missed.
  const hung = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.write('<Result><UploadId>'); // partial, never ends
  });
  await new Promise<void>((r) => hung.listen(0, '127.0.0.1', () => r()));
  const port = (hung.address() as { port: number }).port;
  const st = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  const cases: Array<{ name: string; run: () => Promise<unknown> }> = [
    { name: 'createMultipart', run: () => st.createMultipart('k', 'text/plain') },
    { name: 'listParts', run: () => st.listParts('k', 'uploadid') },
    { name: 'completeMultipart', run: () => st.completeMultipart('k', 'uploadid', []) },
    { name: 'listKeys', run: () => st.listKeys('') },
    { name: 'listOpenUploads', run: () => st.listOpenUploads('') },
  ];
  try {
    for (const c of cases) {
      // A small budget so the stall is cut in a few hundred ms rather than at the ceiling.
      await assert.rejects(
        withS3Budget(c.run, 300),
        (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable',
        `${c.name}: a mid-body stall must be storage_unavailable`,
      );
    }
  } finally { hung.close(); }
});

test('the per-call ceiling holds: ten seconds ordinarily, the larger limit for completing, never past the budget', () => {
  // No budget in scope (a job, a direct call): the ceiling alone applies.
  assert.equal(s3CallTimeoutMs(), S3_CALL_TIMEOUT_MS);
  assert.equal(s3CallTimeoutMs(S3_COMPLETE_TIMEOUT_MS), S3_COMPLETE_TIMEOUT_MS);
  // A large budget does not raise the per-call ceiling; completing still gets its larger one, capped
  // at what is left of the budget.
  return withS3Budget(async () => {
    assert.equal(s3CallTimeoutMs(), S3_CALL_TIMEOUT_MS, 'an ordinary call is held to ten seconds even with budget to spare');
    assert.equal(s3CallTimeoutMs(S3_COMPLETE_TIMEOUT_MS), 100_000, 'completing is held to what is left of the budget');
  }, 100_000);
});

test('completeMultipart asks #fetch for its larger ceiling, not the ordinary ten seconds', async () => {
  // Not the function in isolation (s3CallTimeoutMs is unit-tested above) but that completeMultipart
  // passes it: remove the { perCallMs } argument and this goes red. We read the deadline completeMultipart
  // sets by intercepting AbortSignal.timeout, which #fetch calls with the computed ms.
  const srv = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end('<CompleteMultipartUploadResult></CompleteMultipartUploadResult>');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const st = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  const realTimeout = AbortSignal.timeout.bind(AbortSignal);
  const seen: number[] = [];
  (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout = (ms: number) => { seen.push(ms); return realTimeout(ms); };
  try {
    // No budget in scope: an ordinary call would ask for ten seconds; completing must ask for its own larger ceiling.
    await st.completeMultipart('k', 'u', [{ partNumber: 1, size: 1, etag: 'e' }]);
    assert.ok(seen.includes(S3_COMPLETE_TIMEOUT_MS), `completeMultipart set its own ceiling (${S3_COMPLETE_TIMEOUT_MS} ms); saw ${JSON.stringify(seen)}`);
    assert.ok(!seen.includes(S3_CALL_TIMEOUT_MS), `completing fell back to the ordinary ten-second ceiling; saw ${JSON.stringify(seen)}`);
  } finally {
    (AbortSignal as unknown as { timeout: (ms: number) => AbortSignal }).timeout = realTimeout;
    srv.close();
  }
});

test('many pages of slow bodies cannot outrun the budget: the body-read time counts too', async () => {
  // fetch() resolves at the headers, so #fetch alone counts only up to there; a paged operation
  // (listParts loops) with a slow body read page after page would otherwise never spend the budget,
  // holding the request -- in Managed, its database connection -- open. The body-read time must count.
  // Remove the addS3Used in readText's finally and this goes green (the loop runs to its last page).
  const bodyMs = 500;
  const maxPages = 8;
  let n = 0;
  const srv = createServer((_req, res) => {
    n++;
    const last = n >= maxPages;
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.write('<ListPartsResult>'); // headers and the opening tag at once; the rest after a stall
    setTimeout(
      () => res.end(`<Part><PartNumber>${n}</PartNumber><ETag>e</ETag><Size>1</Size></Part><IsTruncated>${!last}</IsTruncated><NextPartNumberMarker>${n}</NextPartNumberMarker></ListPartsResult>`),
      bodyMs,
    );
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const st = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  try {
    // A budget that two or three slow bodies exhaust. With the body time counted, listParts stops with
    // storage_unavailable; without it, it would page all the way to maxPages and return.
    await assert.rejects(
      withS3Budget(() => st.listParts('k', 'u'), 1200),
      (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable',
      `the paged read must be cut by the budget (reached page ${n} of ${maxPages})`,
    );
    assert.ok(n < maxPages, `the budget cut the paging early (stopped at page ${n} of ${maxPages})`);
  } finally { srv.close(); }
});

test('wall-clock time outside store calls does not spend the budget; a store call does', async () => {
  await withS3Budget(async () => {
    const r0 = s3BudgetRemainingMs();
    assert.equal(r0, S3_REQUEST_BUDGET_MS, 'a fresh budget is whole');
    await new Promise((r) => setTimeout(r, 120)); // a slow database, say, with no store call
    assert.equal(s3BudgetRemainingMs(), r0, 'a wait with no store call did not spend the budget');
    const real = globalThis.fetch;
    globalThis.fetch = (async () => { await new Promise((r) => setTimeout(r, 40)); return new Response(null, { status: 204 }); }) as typeof fetch;
    try { await store.delete('k'); } finally { globalThis.fetch = real; }
    assert.ok(s3BudgetRemainingMs()! < r0!, 'a store call did spend the budget');
  }, S3_REQUEST_BUDGET_MS);
});

test('the mounted handler enters a whole-request store budget for the request', async () => {
  const db = new PGlite();
  await migrate(db as never);
  let scoped: boolean | null = null;
  const inner = new MemoryStorage();
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'write') {
        return async (...args: Parameters<StorageAdapter['write']>) => { scoped = s3BudgetInScope(); return (target as MemoryStorage).write(...args); };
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

test('a cleanup gets a fresh budget of its own even when the request budget is already spent', async () => {
  const real = globalThis.fetch;
  let deletes = 0;
  globalThis.fetch = (async () => { deletes++; return new Response(null, { status: 204 }); }) as typeof fetch;
  try {
    await withS3Budget(async () => {
      await assert.rejects(store.delete('k'), (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable');
      assert.equal(deletes, 0);
      await withS3CleanupBudget(() => store.delete('k'));
      assert.equal(deletes, 1, 'the cleanup ran despite the spent request budget');
    }, 0);
  } finally { globalThis.fetch = real; }
});

test('core runs the write-path rollback (delete) under the cleanup budget, not the request budget', async () => {
  // Site core.ts:940. A wrong-size object is deleted in a catch; the delete must run under the fresh
  // ~5s cleanup budget, not the ~20s request budget -- so if the cleanup-budget wrapper is removed, the remaining
  // seen here jumps to the request budget and this fails.
  const db = new PGlite();
  await migrate(db as never);
  let remainingAtDelete: number | null = null;
  const inner = new MemoryStorage();
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'delete') {
        return async (...args: Parameters<StorageAdapter['delete']>) => { remainingAtDelete = s3BudgetRemainingMs(); return (target as MemoryStorage).delete(...args); };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as StorageAdapter;
  const fl = filelayer({ database: db as never, storage, publicUrl: 'http://app.test', signingSecret: 'n278-signing-secret', resolveActor: () => ({ user: 'u1', workspace: 'w1', role: 'member' }) });
  const mount = fl.options.mount;
  const create = await fl.handlers.fetch(new Request(`http://app.test${mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.bin', size: 4 }) }));
  const up = await create.json() as { put: { url: string; headers: Record<string, string> } };
  // Three bytes against a declared four: a size mismatch, so core deletes the wrong-size object.
  const put = await fl.handlers.fetch(new Request(up.put.url, { method: 'PUT', headers: { ...up.put.headers }, body: new Uint8Array([1, 2, 3]) }));
  assert.notEqual(put.status, 200, 'the wrong size was refused');
  assert.ok(remainingAtDelete !== null && remainingAtDelete <= S3_CLEANUP_BUDGET_MS, `the rollback delete ran under the cleanup budget (saw ${remainingAtDelete} ms left, want <= ${S3_CLEANUP_BUDGET_MS})`);
});

test('core runs the create-path rollback (abortMultipart) under the cleanup budget, not the request budget', async () => {
  // Site core.ts:687, on a signing store. createMultipart succeeds, the row insert fails, and the
  // store upload is aborted in the catch -- under the fresh cleanup budget, not the request budget.
  const ls3 = createLocalS3({ accessKeyId: 'AK', secretAccessKey: 'sk', bucket: 'b' });
  await ls3.listen();
  const pg = new PGlite();
  await migrate(pg as never);
  let remainingAtAbort: number | null = null;
  const inner = new S3Storage({ endpoint: ls3.endpoint(), bucket: 'b', region: 'auto', accessKeyId: 'AK', secretAccessKey: 'sk' });
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'abortMultipart') {
        return async (...args: Parameters<S3Storage['abortMultipart']>) => { remainingAtAbort = s3BudgetRemainingMs(); return (target as S3Storage).abortMultipart(...args); };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as StorageAdapter;
  // A database that throws on the create insert, so the catch rollback runs. Its SELECT (did the row
  // get written?) still works, so the rollback sees "not written" and aborts the store upload.
  const db = new Proxy(pg, {
    get(target, prop) {
      if (prop === 'query') {
        return async (sql: string, params?: unknown[]) => {
          if (sql.trimStart().startsWith('WITH s AS (INSERT INTO filelayer.upload_session')) throw new Error('refused the row, for the test');
          return (target as PGlite).query(sql, params as never);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  const fl = filelayer({ database: db as never, storage, publicUrl: 'http://app.test', signingSecret: 'n278-signing-secret', resolveActor: () => ({ user: 'u1', workspace: 'w1', role: 'member' }) });
  const mount = fl.options.mount;
  try {
    const create = await fl.handlers.fetch(new Request(`http://app.test${mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.bin', size: 4 }) }));
    assert.notEqual(create.status, 200, 'the create failed on the row insert');
    assert.ok(remainingAtAbort !== null && remainingAtAbort <= S3_CLEANUP_BUDGET_MS, `the rollback abort ran under the cleanup budget (saw ${remainingAtAbort} ms left, want <= ${S3_CLEANUP_BUDGET_MS})`);
  } finally { await ls3.close(); }
});

// External review, 29 Dec 2026: on Node 22 a body that stalled after the headers hung for about 300 s,
// holding the request (in Managed, its database connection). Forcing a GC while the body is read hung
// 5 runs of 5 on Node 22.23 before the fix; Node 24 and 26 were not affected. The cause, found later the
// same day, was redirect 'error': a fetch made with it stops acting on its signal once the collector
// has run. readText's own limit cut the read; the next test is for the connection it left open. The a1 suite
// runs on Node 24 in CI (29 Dec 2026): this test has to be run on Node 22 to see the fault.
test('a stalled body is still cut at the limit when the garbage collector runs while it is read', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const hung = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.write('<Result><UploadId>'); // partial, never ends
    for (const ms of [20, 60, 120, 200]) setTimeout(gc, ms);
  });
  await new Promise<void>((r) => hung.listen(0, '127.0.0.1', () => r()));
  const port = (hung.address() as { port: number }).port;
  const st = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  const t0 = Date.now();
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    const hangs = new Promise<never>((_, reject) => { guard = setTimeout(() => reject(new Error('still hanging after 5 s')), 5000); });
    await assert.rejects(
      Promise.race([withS3Budget(() => st.createMultipart('k', 'text/plain'), 300), hangs]),
      (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable',
    );
    assert.ok(Date.now() - t0 < 3000, `cut after ${Date.now() - t0} ms`);
  } finally { clearTimeout(guard); hung.closeAllConnections(); hung.close(); }
});

// After the fix above, the call answered at its limit but its connection stayed open until the store
// gave up, about 300 s: cancelling a body does not close its connection, only the fetch's signal does,
// and a fetch made with redirect 'error' ignored it on Node 22 once the collector had run (a run of this
// file under a forced GC took 304 s instead of 6, its sockets still open). #fetch uses 'manual' now.
test('a call cut at its limit closes its connection, also when the garbage collector has run', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  let closed!: () => void;
  const gone = new Promise<void>((r) => { closed = r; });
  const hung = createServer((req, res) => {
    req.socket.on('close', () => closed());
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.write('<Result><UploadId>'); // partial, never ends
    for (const ms of [20, 60, 120, 200]) setTimeout(gc, ms);
  });
  await new Promise<void>((r) => hung.listen(0, '127.0.0.1', () => r()));
  const port = (hung.address() as { port: number }).port;
  const st = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  let guard: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(withS3Budget(() => st.createMultipart('k', 'text/plain'), 300), (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable');
    for (const ms of [0, 50]) setTimeout(gc, ms);
    const open = new Promise<never>((_, reject) => { guard = setTimeout(() => reject(new Error('the connection is still open 2 s after the call was cut')), 2000); });
    await Promise.race([gone, open]);
  } finally { clearTimeout(guard); hung.closeAllConnections(); hung.close(); }
});

// redirect 'manual' must not follow either: the signature covers this request only. A 301 with a
// Location is an answer that is not ok, and the call fails with its status; the other host never sees it.
test('a redirect from the store is not followed: the call fails with its 301', async () => {
  let followed = 0;
  const other = createServer((_req, res) => { followed++; res.writeHead(200); res.end(); });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()));
  const moved = createServer((_req, res) => {
    res.writeHead(301, { location: `http://127.0.0.1:${(other.address() as { port: number }).port}/b/k`, 'content-type': 'application/xml' });
    res.end('<Error><Code>PermanentRedirect</Code></Error>');
  });
  await new Promise<void>((r) => moved.listen(0, '127.0.0.1', () => r()));
  const st = new S3Storage({ endpoint: `http://127.0.0.1:${(moved.address() as { port: number }).port}`, bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's', pathStyle: true });
  try {
    await assert.rejects(st.createMultipart('k', 'text/plain'), /failed with 301 PermanentRedirect/);
    await assert.rejects(st.head('k'), /failed with 301/);
    assert.equal(followed, 0);
  } finally { moved.close(); other.close(); }
});

// Through the mounted handler, completing gets what is left of the request's 20 s, not its own 120 s,
// and a store slower than that is storage_unavailable. The answer says to repeat it, so repeating must
// work whether the store finished the upload before the call was cut or not (06).
for (const finished of [true, false]) {
  test(`a complete cut at its limit can be repeated: the store ${finished ? 'had' : 'had not'} finished the upload`, async () => {
    const ls3 = createLocalS3({ accessKeyId: 'AK', secretAccessKey: 'sk', bucket: 'b' });
    await ls3.listen();
    const pg = new PGlite();
    await migrate(pg as never);
    const inner = new S3Storage({ endpoint: ls3.endpoint(), bucket: 'b', region: 'auto', accessKeyId: 'AK', secretAccessKey: 'sk' });
    let cut = 1;
    const storage = new Proxy(inner, {
      get(target, prop) {
        if (prop === 'completeMultipart') {
          return async (...args: Parameters<S3Storage['completeMultipart']>) => {
            if (cut > 0) {
              cut--;
              if (finished) await (target as S3Storage).completeMultipart(...args);
              throw new FilelayerError('storage_unavailable', 'Storage did not answer within the time limit.');
            }
            return (target as S3Storage).completeMultipart(...args);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as StorageAdapter;
    const actor = { user: 'u1', workspace: 'w1', role: 'member' as const };
    const fl = filelayer({ database: pg as never, storage, publicUrl: 'http://app.test', signingSecret: 'complete-retry-signing-secret', resolveActor: () => actor });
    try {
      const body = new TextEncoder().encode('the bytes of the upload');
      const u = await fl.uploads.create({ actor, name: 'a.txt', size: body.length, contentType: 'text/plain' }) as { id: string; put: { url: string; headers: Record<string, string> } };
      assert.equal((await fetch(u.put.url, { method: 'PUT', headers: u.put.headers, body })).status, 200);
      await assert.rejects(fl.uploads.complete(u.id, { actor }), (e: unknown) => e instanceof FilelayerError && e.code === 'storage_unavailable' && e.retry === true);
      const file = await fl.uploads.complete(u.id, { actor }) as { id: string; size: number };
      assert.equal(file.size, body.length);
      const stored = [...ls3.objects.values()].map((o) => Buffer.from(o.body).toString());
      assert.deepEqual(stored, ['the bytes of the upload']);
    } finally { await ls3.close(); }
  });
}
