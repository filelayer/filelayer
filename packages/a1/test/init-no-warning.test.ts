// npx filelayer init in a JavaScript app turns the TypeScript setup into JavaScript with Node's own
// stripTypeScriptTypes, which prints an ExperimentalWarning the first time it runs, on Node 22 and
// 26. That was the first line a person trying it saw (05, 31 Dec 2026). The CLI is run here as a
// process, in a new Express app written in JavaScript, and its stderr must not carry that warning,
// while the files it would write still come out as JavaScript.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('init in a JavaScript Express app prints no ExperimentalWarning, and still writes JavaScript', () => {
  const app = mkdtempSync(join(tmpdir(), 'fl-init-js-'));
  dirs.push(app);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'app', type: 'module', main: 'server.js', dependencies: { express: '^5.0.0' } }));
  writeFileSync(join(app, 'server.js'), "import express from 'express';\nconst app = express();\napp.listen(3000);\n");
  const r = spawnSync(process.execPath, [cli, 'init', '--mode', 'selfHosted', '--json'], { cwd: app, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: app } });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /ExperimentalWarning|stripTypeScriptTypes/, r.stderr);
  const out = JSON.parse(r.stdout) as { files: Array<{ path: string; content?: string }> };
  const setup = out.files.find((f) => /filelayer\.(m?js)$/.test(f.path));
  assert.ok(setup, `no JavaScript setup file in ${out.files.map((f) => f.path).join(', ')}`);
});
