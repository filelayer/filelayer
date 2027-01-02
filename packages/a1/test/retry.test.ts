// The Retry-After helpers shared by the server SDK and the browser client (N238). A 429 is returned
// before the request runs, so a retry is safe; these decide how long to wait and keep it bounded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RETRY_ATTEMPTS, RETRY_BUDGET_MS, nextRetryWait, retryAfterMs, sleep } from '../src/retry.ts';

test('retryAfterMs: delta-seconds, HTTP-date, missing values, and never shortened', () => {
  // A plain count of seconds.
  assert.equal(retryAfterMs('0'), 0);
  assert.equal(retryAfterMs('2'), 2000);
  // An HTTP-date, measured from a fixed "now".
  const now = Date.parse('2026-12-19T12:00:00Z');
  assert.equal(retryAfterMs('Sat, 19 Dec 2026 12:00:03 GMT', now), 3000);
  // A date in the past is floored at 0, never negative.
  assert.equal(retryAfterMs('Sat, 19 Dec 2026 11:59:00 GMT', now), 0);
  // Missing or unparseable falls back to a second, so a retry still happens.
  assert.equal(retryAfterMs(null), 1000);
  assert.equal(retryAfterMs(''), 1000);
  assert.equal(retryAfterMs('soon'), 1000);
  // No ceiling here: the value is honoured whole, and nextRetryWait decides whether it fits the budget.
  assert.equal(retryAfterMs('60'), 60_000);
  assert.equal(retryAfterMs('999999'), 999_999_000);
});

test('nextRetryWait: never below Retry-After, jitter above it, and bounded by attempts and the budget', () => {
  const noJitter = () => 0;
  const maxJitter = () => 0.999;
  // The wait is Retry-After plus a little jitter, always strictly within [Retry-After, Retry-After + jitterCap).
  assert.equal(nextRetryWait(0, 0, '1', noJitter), 1000);
  const j = nextRetryWait(0, 0, '1', maxJitter)!;
  assert.ok(j > 1000 && j < 1500, `jitter sits above Retry-After: ${j}`);
  // Out of attempts: no more retries.
  assert.equal(nextRetryWait(RETRY_ATTEMPTS, 0, '1'), null);
  // A single wait past the whole budget (60 s > 10 s): return at once, do not wait.
  assert.equal(nextRetryWait(0, 0, '60', noJitter), null);
  assert.equal(nextRetryWait(0, 0, '3600', noJitter), null);
  // The budget is cumulative: once enough has been waited, the next wait that would cross it stops.
  assert.equal(nextRetryWait(1, RETRY_BUDGET_MS - 500, '1', noJitter), null);
  assert.ok(RETRY_BUDGET_MS === 10_000);
});

test('sleep resolves after the delay and rejects at once if the signal is already aborted', async () => {
  const t0 = Date.now();
  await sleep(10);
  assert.ok(Date.now() - t0 >= 9);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(sleep(1000, ac.signal));
});

test('an abort during a wait rejects the sleep without waiting it out', async () => {
  const ac = new AbortController();
  const started = Date.now();
  const waiting = assert.rejects(sleep(5000, ac.signal));
  setTimeout(() => ac.abort(), 10);
  await waiting;
  assert.ok(Date.now() - started < 5000, 'the abort cut the wait short');
});

test('RETRY_ATTEMPTS is a small positive bound', () => {
  assert.ok(Number.isInteger(RETRY_ATTEMPTS) && RETRY_ATTEMPTS >= 1 && RETRY_ATTEMPTS <= 10);
});
