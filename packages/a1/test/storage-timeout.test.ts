// The S3 client's time limit (N250-A). A control call (create/list/complete/abort/head/delete) that
// does not answer is storage_unavailable -- retryable, not a 500 -- and a whole-request budget stops a
// stalled store from holding a request (and, in Managed, its database connection) open. A byte transfer
// (write, read) is exempt from the fixed deadline, so a large, slow-but-progressing file is not cut.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { s3 } from '../src/storage-s3.ts';
import { withS3Budget } from '../src/storage-timeout.ts';
import { FilelayerError } from '../src/errors.ts';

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
