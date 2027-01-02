// Run only in the GC pass, after the suite: the pass is real only if the preload was loaded into
// this process and the collector has run on its interval. A pass started without --import of
// test/support/gc-every.ts, or without FILELAYER_GC_EVERY_MS, fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('the GC pass: the collector runs on its interval in every test process', async () => {
  const every = Number(process.env.FILELAYER_GC_EVERY_MS ?? 0);
  assert.ok(every > 0, 'FILELAYER_GC_EVERY_MS is set');
  const state = (globalThis as { __filelayerGcPass?: { runs: number; every: number } }).__filelayerGcPass;
  assert.ok(state, 'test/support/gc-every.ts was loaded into this process with --import');
  const before = state.runs;
  await new Promise((r) => setTimeout(r, every * 6));
  assert.ok(state.runs - before >= 3, `the collector ran ${state.runs - before} times in ${every * 6} ms`);
});
