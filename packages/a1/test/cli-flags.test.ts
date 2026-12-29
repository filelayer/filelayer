// A flag a tool does not take is refused by the CLI before anything runs (06, 28 Dec 2026): keys create
// --project prj_... sent no project id and the answer was the API's unauthenticated /
// project_key_required, which says nothing about the flag. And npx filelayer <tool> --help shows that
// tool's flags instead of running it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, toolHelp, unknownFlag } from '../src/build-tools/cli.ts';

const refused = (line: string) => {
  const { tool, input, stray } = parseArgs(line.split(' '));
  return unknownFlag(tool!, input, stray) as { output: { error: { code: string; message: string; param: string; fix: string } } } | null;
};

test('keys create --project: refused as invalid_argument on project, with the flag it meant, before any call', () => {
  const r = refused('keys create --project prj_123');
  assert.ok(r);
  assert.equal(r.output.error.code, 'invalid_argument');
  assert.equal(r.output.error.param, 'project');
  assert.match(r.output.error.message, /keys create takes no --project\. Did you mean --projectId\?/);
  assert.match(r.output.error.fix, /--projectId, --name, --envFile, --json\. npx filelayer keys create --help lists them with what each takes\./);
});

test('a slip in case or a letter is refused with its guess; a flag like no other with none', () => {
  assert.match(refused('init --aply')!.output.error.message, /Did you mean --apply\?/);
  assert.match(refused('keys create --projectid prj_1')!.output.error.message, /Did you mean --projectId\?/);
  assert.doesNotMatch(refused('check --zzzzzz')!.output.error.message, /Did you mean/);
});

test('the flags a tool takes, --json and a positional word are not refused', () => {
  for (const line of ['keys create prj_1 --name ci --envFile .env.local --json', 'keys create --projectId prj_1', 'init --managed --apply --region eu', 'check --baseUrl http://localhost:3000', 'prove_isolation --baseUrl http://localhost:3000 --a-file a.json --b-file b.json', 'explain_error not_found', 'projects create shop --region eu']) {
    assert.equal(refused(line), null, line);
  }
});

test('--a and --b on prove_isolation are left to its own refusal, which says why a session is not read from argv', () => {
  assert.equal(refused('prove_isolation --a {}'), null);
});

test('<tool> --help is that tool: its description and one line per flag, saying what it takes', () => {
  const help = toolHelp('keys_create')!;
  assert.match(help, /^npx filelayer keys create \[projectId\]\n/);
  assert.match(help, /\n  --envFile    Where to write it, relative to the app's folder\./);
  assert.match(help, /\n  --projectId  a string\n/);
  assert.match(toolHelp('init')!, /\n  --framework +one of auto, next, express, default auto\n/);
  assert.match(toolHelp('init')!, /\n  --mode +one of managed, selfHosted\. Default: selfHosted/);
  assert.equal(toolHelp('no_such_tool'), null);
  for (const t of ['init', 'check', 'prove_isolation', 'explain_error', 'example', 'keys_create', 'export', 'projects_create']) {
    for (const line of toolHelp(t)!.split('Flags:\n')[1]!.replace(/\n+$/, '').split('\n')) assert.match(line, /^ {2}--\S+ +\S/, `${t}: every flag says something: ${line}`);
  }
});

// 06 H2, 08 P1: export writes every user's data, and is not in mcp/build-tools.json; it has its own list.
test('export: a mistyped flag is refused before anything is written, and export --help lists its own flags', () => {
  const r = refused('export --outt /tmp/somewhere');
  assert.ok(r);
  assert.match(r.output.error.message, /export takes no --outt\. Did you mean --out\?/);
  assert.match(refused('export --dsk ./files')!.output.error.message, /Did you mean --disk\?/);
  assert.equal(refused('export --out dir --disk ./files --includeTrashed --json'), null);
  const help = toolHelp('export')!;
  for (const f of ['--out', '--disk', '--includeTrashed', '--json']) assert.match(help, new RegExp(`\\n  ${f} `));
});

// 06 N1: a word a tool does not take on its own is refused, not dropped.
test('a word on its own where the tool takes none is refused; the tool\'s positional word is not', () => {
  const r = refused('check http://localhost:3000');
  assert.ok(r);
  assert.equal(r.output.error.code, 'invalid_argument');
  assert.match(r.output.error.message, /check takes no word "http:\/\/localhost:3000" on its own/);
  assert.equal(refused('keys create prj_1'), null);
  assert.ok(refused('keys create prj_1 prj_2'), 'a second word');
});

// 06 H1: the bin itself, not only the function: keys create --project refuses before any request.
test('the bin: keys create --project exits 1 with invalid_argument on project, says no API, and opens no connection', () => {
  const home = mkdtempSync(join(tmpdir(), 'fl-cli-flags-'));
  try {
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    // Port 9 on localhost: nothing listens, and a connection attempt would fail with a network error.
    const r = spawnSync(process.execPath, [cli, 'keys', 'create', '--project', 'prj_x'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: home, FILELAYER_API_URL: 'http://127.0.0.1:9' } });
    assert.equal(r.status, 1, r.stderr);
    const out = JSON.parse(r.stdout) as { error: { code: string; param: string } };
    assert.equal(out.error.code, 'invalid_argument');
    assert.equal(out.error.param, 'project');
    assert.doesNotMatch(r.stderr, /API:/);
    assert.doesNotMatch(r.stdout + r.stderr, /ECONNREFUSED|fetch failed|network|storage_unavailable/i);
    const help = spawnSync(process.execPath, [cli, 'export', '--help'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: home } });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /^npx filelayer export\n/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// Registration is not coverage: every CLI line this package's documents show must still pass.
test('every npx filelayer line in the package documents uses only flags its tool takes', () => {
  const root = new URL('..', import.meta.url).pathname;
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      // CHANGELOG.md is left out: it quotes the wrong flags it fixed, on purpose.
      else if (/\.(md|txt)$/.test(name) && name !== 'CHANGELOG.md') files.push(p);
    }
  };
  walk(root);
  let lines = 0;
  for (const f of files) {
    for (const m of readFileSync(f, 'utf8').matchAll(/npx filelayer(?:@[\w.-]+)? ([a-z_]+(?: [a-z_]+)?(?: (?:--[A-Za-z-]+(?:[ =][^\s`'"),;]+)?|[a-z0-9_]+))*)/g)) {
      const words = m[1]!.split(' ').filter((w) => w !== '--help' && w !== '-h');
      const { tool, input } = parseArgs(words);
      if (!tool || !toolHelp(tool)) continue;
      lines++;
      const r = unknownFlag(tool, input);
      assert.equal(r, null, `${f}: npx filelayer ${m[1]} -> ${JSON.stringify(r?.output)}`);
    }
  }
  assert.ok(lines > 10, `only ${lines} documented lines found: the pattern no longer reads the documents`);
});

// 06, N4: the bin itself refuses a word on its own, before anything runs.
test('the bin: check with a bare URL exits 1 with invalid_argument and runs no check', () => {
  const home = mkdtempSync(join(tmpdir(), 'fl-cli-flags-'));
  try {
    const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
    const r = spawnSync(process.execPath, [cli, 'check', 'http://127.0.0.1:9'], { encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: home } });
    assert.equal(r.status, 1, r.stderr);
    const out = JSON.parse(r.stdout) as { error: { code: string; message: string } };
    assert.equal(out.error.code, 'invalid_argument');
    assert.match(out.error.message, /check takes no word "http:\/\/127\.0\.0\.1:9" on its own/);
    assert.doesNotMatch(r.stdout + r.stderr, /ECONNREFUSED|fetch failed|findings/i);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// 06, N5: export's flags are ExportInput's fields, no more and no fewer (the compiler holds the same).
test('export takes exactly the fields of ExportInput, and --json', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src', 'build-tools', 'export.ts'), 'utf8');
  const body = /export interface ExportInput \{([\s\S]*?)\n\}/.exec(src)![1]!;
  const fields = [...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]!);
  assert.deepEqual(fields.sort(), ['disk', 'includeTrashed', 'out']);
  const help = toolHelp('export')!;
  assert.deepEqual([...help.matchAll(/^ {2}--(\w+)/gm)].map((m) => m[1]!).sort(), [...fields, 'json'].sort());
});
