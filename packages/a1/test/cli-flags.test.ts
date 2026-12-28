// A flag a tool does not take is refused by the CLI before anything runs (06, 28 Dec 2026): keys create
// --project prj_... sent no project id and the answer was the API's unauthenticated /
// project_key_required, which says nothing about the flag. And npx filelayer <tool> --help shows that
// tool's flags instead of running it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, toolHelp, unknownFlag } from '../src/build-tools/cli.ts';

const refused = (line: string) => {
  const { tool, input } = parseArgs(line.split(' '));
  return unknownFlag(tool!, input) as { output: { error: { code: string; message: string; param: string; fix: string } } } | null;
};

test('keys create --project: refused as invalid_argument on project, with the flag it meant, before any call', () => {
  const r = refused('keys create --project prj_123');
  assert.ok(r);
  assert.equal(r.output.error.code, 'invalid_argument');
  assert.equal(r.output.error.param, 'project');
  assert.match(r.output.error.message, /keys create takes no --project\. Did you mean --projectId\?/);
  assert.match(r.output.error.fix, /--projectId, --name, --envFile, --json/);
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

test('<tool> --help is that tool: its description and flags', () => {
  const help = toolHelp('keys_create')!;
  assert.match(help, /^npx filelayer keys create \[projectId\]\n/);
  assert.match(help, /Flags: --projectId --name --envFile --json/);
  assert.equal(toolHelp('no_such_tool'), null);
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
