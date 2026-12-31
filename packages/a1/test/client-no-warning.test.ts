// The browser client is also run from Node: scripts, tests, the StackBlitz example. Node 26 has a
// globalThis.localStorage whose read prints "ExperimentalWarning: localStorage is not available"
// unless --localstorage-file is given, and the client reads it to keep an upload resumable. Found
// running examples/try on Node 26.13.1 (31 Dec 2026). Run as a process, resuming an upload, its stderr must not
// carry that warning. On Node 22, with no such global, it passes either way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../src/client.ts', import.meta.url));

test('the client, run from Node, prints no localStorage warning when it resumes an upload', () => {
  const script = `
    import { createClient } from ${JSON.stringify(client)};
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'x' } }), { status: 401, headers: { 'content-type': 'application/json' } });
    const files = createClient({ baseUrl: 'http://127.0.0.1:9/api/filelayer' });
    try { await files.resume('upl_01mb00000000000000000000aa', new Blob(['x'])); } catch {}
    console.log('done');
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /done/);
  assert.doesNotMatch(r.stderr, /localStorage/, r.stderr);
});
