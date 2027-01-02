#!/usr/bin/env node
// Runs test/components.test.mjs and test/elements.test.mjs (the React
// components and the Web Components) once with nothing removed, which must pass,
// then once per guard in harness.mjs SABOTAGE with that guard removed, which
// must fail. A guard whose removal no test notices fails this run.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SABOTAGE } from './harness.mjs';

// The React components' tests and the Web Components' tests, in one run: a guard of either is caught by one of them.
const TESTS = ['components.test.mjs', 'elements.test.mjs'].map((f) => join(dirname(fileURLToPath(import.meta.url)), f));
const run = (sabotage) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-timeout=20000', ...TESTS], { env: { ...process.env, FL_SABOTAGE: sabotage ?? '' }, encoding: 'utf8' });

let bad = 0;
const plain = run(null);
console.log(`${plain.status === 0 ? 'PASS' : 'FAIL'}  the components as written pass their tests`);
if (plain.status !== 0) { bad++; process.stdout.write(plain.stdout); }
for (const name of Object.keys(SABOTAGE)) {
  const r = run(name);
  const noticed = r.status !== 0 && /not ok/.test(r.stdout) && !/does not match|no sabotage named/.test(r.stdout + r.stderr);
  console.log(`${noticed ? 'PASS' : 'FAIL'}  without "${name}", a test fails`);
  if (!noticed) { bad++; process.stdout.write(r.stdout.slice(-2000)); process.stderr.write(r.stderr.slice(-2000)); }
}
console.log(bad ? `registry tests: ${bad} problem(s).` : `registry tests: the components pass, and each of the ${Object.keys(SABOTAGE).length} guards is caught by a test when removed, on Node ${process.versions.node}.`);
process.exit(bad ? 1 : 0);
