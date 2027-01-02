// N330: a Managed project's files are stored in the region its customer chose, so there is no default.
// projects create and init --managed --apply stop before signing in, before the network and before
// writing anything when the region is missing, and say what to add.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../src/build-tools/cli.ts';
import { REGION_REQUIRED } from '../src/build-tools/account.ts';

const temp = () => mkdtempSync(join(tmpdir(), 'fl-region-'));
/** A fetch that must not be called, and a login that must not start. */
function noNetwork() {
  const calls: string[] = [];
  const fetch = (async (url: string) => { calls.push(String(url)); throw new Error('no network expected'); }) as unknown as typeof globalThis.fetch;
  return { calls, options: { apiUrl: 'https://api.example', fetch, sleep: async () => {}, notify: () => { throw new Error('no login expected'); } } };
}
const refusal = (out: { output: unknown; ok: boolean }) => {
  assert.equal(out.ok, false);
  const e = (out.output as { error: { code: string; message: string; details?: { param?: string } } }).error;
  assert.equal(e.code, 'invalid_argument');
  assert.equal(e.message, REGION_REQUIRED);
  assert.match(e.message, /--region eu or --region us/);
};

test('init --managed --apply without a region stops before signing in or writing anything (N330)', async () => {
  const cwd = temp();
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'app', dependencies: { next: '15.0.0', '@clerk/nextjs': '6.0.0' } }));
  const { calls, options } = noNetwork();
  refusal(await run('init', { managed: true, apply: true }, { ...options, cwd, env: { HOME: temp() } }));
  assert.deepEqual(calls, [], 'nothing went to the network');
  assert.deepEqual(readdirSync(cwd), ['package.json'], 'nothing was written');
  assert.equal(existsSync(join(cwd, '.env')), false);
});

test('projects create without a region stops before the network, even with no session (N330)', async () => {
  const { calls, options } = noNetwork();
  refusal(await run('projects_create', { name: 'x' }, { ...options, cwd: temp(), env: { HOME: temp() } }));
  assert.deepEqual(calls, []);
  // With a region the same call goes on to the next check: no session here.
  const out = await run('projects_create', { name: 'x', region: 'eu' }, { ...options, cwd: temp(), env: { HOME: temp() } });
  assert.equal((out.output as { error: { code: string } }).error.code, 'unauthenticated');
});

test('init without apply, in managed mode with no key, says to add the region; with a key it does not ask for one (N330)', async () => {
  const cwd = temp();
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'app', dependencies: { next: '15.0.0', '@clerk/nextjs': '6.0.0' } }));
  const dry = (await run('init', { managed: true }, { cwd, env: { HOME: temp() } })).output as { next: string[] };
  assert.ok(dry.next.some((l) => l.includes('--managed --apply --region eu')), dry.next.join('\n'));
  writeFileSync(join(cwd, '.env'), 'FILELAYER_API_KEY=fl_test_x\n');
  const keyed = (await run('init', { managed: true }, { cwd, env: { HOME: temp() } })).output as { next: string[] };
  assert.ok(keyed.next.some((l) => l.includes('npx filelayer init --managed --apply)')), keyed.next.join('\n'));
  assert.ok(!keyed.next.some((l) => l.includes('--region')), 'a key is there: no project to create, no region to ask for');
});

test('what an agent is given says the region is the person\'s choice: the tool schemas, the error and the example (N334)', async () => {
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync(new URL('../mcp/build-tools.json', import.meta.url), 'utf8')) as { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] };
  for (const name of ['init', 'projects_create']) {
    const region = manifest.tools.find((t) => t.name === name)!.inputSchema.properties['region'];
    assert.match(region?.description ?? '', /files\b.*\bstored\b/, `${name}: where the files are stored`);
    assert.match(region?.description ?? '', /agent asks the person/, `${name}: the agent asks`);
    assert.match(region?.description ?? '', /cannot be changed later/, `${name}: it is for good (09)`);
    assert.doesNotMatch(region?.description ?? '', /data is kept|keeps its data/, name);
  }
  assert.match(REGION_REQUIRED, /An agent asks the person which one; it does not choose\./);
  const { EXAMPLES } = await import('../src/generated/examples.ts');
  for (const framework of ['next', 'express'] as const) {
    const shell = Object.values(EXAMPLES['setupManaged']![framework]!).flat().find((f) => f.path === '(shell)')!;
    assert.match(shell.code, /--region eu {3}# or us: ask the user/, framework);
  }
});
