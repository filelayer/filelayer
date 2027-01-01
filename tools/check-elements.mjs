#!/usr/bin/env node
/**
 * The Web Components served at filelayer.dev/elements/v1/ (web/elements/v1/).
 *
 *     node tools/check-elements.mjs              # the gate (part of npm run check:ui-registry)
 *     node tools/check-elements.mjs --self-test  # the checks, against the ways they can go wrong
 *
 * web/ is served exactly as committed and nothing builds it, so these files are
 * the code a user's page runs, byte for byte. This gate fails on:
 *
 *   - the elements not typechecking, strict, against the published filelayer
 *     pinned in registry/package.json (registry/tsconfig.elements.json). Each
 *     element file starts with // @ts-check; one without it would be skipped
 *     silently, so a file without it fails here;
 *   - web/elements/v1/filelayer/ holding anything but filelayer/client from
 *     that same pinned version: its four files, byte for byte, and no other.
 *     A copy edited by hand, or left behind when the version moves, is a second
 *     client nobody released;
 *   - an element source that parses a string as HTML (innerHTML, outerHTML,
 *     insertAdjacentHTML, document.write, DOMParser, createContextualFragment).
 *     These elements show names and ids other people typed; base.js h() builds
 *     every node from text, and nothing else may;
 *   - an element file that registry/test/elements.test.mjs does not load: an
 *     element with no test is an element nobody checked. The files are
 *     discovered from the folder, not taken from a list.
 *
 * The "two at once" guards of each element are checked by
 * registry/test/sabotage.mjs, with the React components' guards.
 *
 * The pinned filelayer is read from registry/node_modules, installed from
 * registry/package-lock.json with `npm ci --ignore-scripts` when it is not
 * there, as tools/build-registry.mjs does: npm checks each package against
 * the lockfile's integrity hash, so the comparison is with the published
 * 1.0.0-alpha.6 and not with whatever a checkout happens to hold. The first
 * version of this gate assumed the folder was installed, passed on the
 * machine that wrote it and failed in CI, whose job had never installed it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const V1 = join(ROOT, 'web', 'elements', 'v1');
const REGISTRY = join(ROOT, 'registry');
const PINNED = join(REGISTRY, 'node_modules', 'filelayer');
/** filelayer/client and what it imports, as the published package lays them out under dist/. */
export const CLIENT_FILES = ['client.js', 'errors.js', 'retry.js', 'generated/api.js'];
export const PARSES_HTML = /\b(innerHTML|outerHTML|insertAdjacentHTML|createContextualFragment|DOMParser)\b|document\.write/;

/** @returns {string[]} every file under dir, relative to it, with forward slashes */
function walk(dir, base = dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p).split('\\').join('/')];
  });
}

/** Pure: the problems in a set of element sources. */
export function sourceProblems(sources, testSource) {
  const out = [];
  for (const [name, src] of Object.entries(sources)) {
    if (!src.startsWith('// @ts-check\n')) out.push(`${name}: does not start with // @ts-check, so typecheck skips it`);
    const m = src.match(PARSES_HTML);
    if (m) out.push(`${name}: parses a string as HTML (${m[0]}); build nodes with h() from base.js`);
    const element = name.replace(/\.js$/, '');
    if (element !== 'base' && !testSource.includes(`loadElement('${element}')`)) out.push(`${name}: registry/test/elements.test.mjs does not load it`);
  }
  return out;
}

/** Pure: the problems in the vendored client, given both file sets as { path: Buffer }. */
export function clientProblems(vendored, published) {
  const out = [];
  for (const f of CLIENT_FILES) {
    if (!(f in published)) out.push(`the pinned filelayer has no dist/${f}`);
    else if (!(f in vendored)) out.push(`web/elements/v1/filelayer/${f} is missing`);
    else if (!vendored[f].equals(published[f])) out.push(`web/elements/v1/filelayer/${f} differs from the pinned filelayer's dist/${f}`);
  }
  for (const f of Object.keys(vendored)) if (!CLIENT_FILES.includes(f)) out.push(`web/elements/v1/filelayer/${f} is not part of filelayer/client`);
  return out;
}

function selfTest() {
  const ok = '// @ts-check\nimport { h } from "./base.js"\n';
  const test = "await loadElement('a')";
  const cases = [
    ['a clean element passes', sourceProblems({ 'a.js': ok }, test).length === 0],
    ['base.js needs no test', sourceProblems({ 'base.js': ok }, '').length === 0],
    ['an element without // @ts-check fails', sourceProblems({ 'a.js': 'import x from "y"\n' }, test).length === 1],
    ['innerHTML fails', sourceProblems({ 'a.js': ok + 'el.innerHTML = name\n' }, test).length === 1],
    ['insertAdjacentHTML fails', sourceProblems({ 'a.js': ok + 'el.insertAdjacentHTML("beforeend", n)\n' }, test).length === 1],
    ['document.write fails', sourceProblems({ 'a.js': ok + 'document.write(n)\n' }, test).length === 1],
    ['DOMParser fails', sourceProblems({ 'a.js': ok + 'new DOMParser()\n' }, test).length === 1],
    ['an element the tests do not load fails', sourceProblems({ 'b.js': ok }, test).length === 1],
  ];
  const b = (s) => Buffer.from(s);
  const pub = Object.fromEntries(CLIENT_FILES.map((f) => [f, b(f)]));
  cases.push(
    ['the same client passes', clientProblems({ ...pub }, pub).length === 0],
    ['a byte changed fails', clientProblems({ ...pub, 'retry.js': b('retry.js ') }, pub).length === 1],
    ['a missing file fails', clientProblems(Object.fromEntries(Object.entries(pub).slice(1)), pub).length === 1],
    ['an extra file fails', clientProblems({ ...pub, 'core.js': b('x') }, pub).length === 1],
  );
  let bad = 0;
  for (const [name, pass] of cases) {
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
    if (!pass) bad++;
  }
  process.exit(bad ? 1 : 0);
}

if (process.argv.includes('--self-test')) selfTest();

const problems = [];
if (!existsSync(join(REGISTRY, 'node_modules', '.bin', 'tsc')) || !existsSync(join(PINNED, 'package.json'))) {
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: REGISTRY, stdio: 'pipe' });
}
const sources = Object.fromEntries(readdirSync(V1).filter((n) => n.endsWith('.js')).map((n) => [n, readFileSync(join(V1, n), 'utf8')]));
problems.push(...sourceProblems(sources, readFileSync(join(REGISTRY, 'test', 'elements.test.mjs'), 'utf8')));
const vendored = Object.fromEntries(walk(join(V1, 'filelayer')).map((f) => [f, readFileSync(join(V1, 'filelayer', f))]));
const published = Object.fromEntries(CLIENT_FILES.map((f) => [f, join(PINNED, 'dist', f)]).filter(([, p]) => { try { return statSync(p).isFile(); } catch { return false; } }).map(([f, p]) => [f, readFileSync(p)]));
problems.push(...clientProblems(vendored, published));
try {
  execFileSync(join(REGISTRY, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.elements.json'], { cwd: REGISTRY, stdio: 'pipe' });
} catch (e) {
  problems.push(`the elements do not typecheck:\n${String(e.stdout || e.message).trim()}`);
}
const version = existsSync(join(PINNED, 'package.json')) ? JSON.parse(readFileSync(join(PINNED, 'package.json'), 'utf8')).version : null;
if (!version) problems.push('registry/node_modules/filelayer is not installed after npm ci in registry/: nothing to compare the client copy with');
if (problems.length) {
  for (const p of problems) console.log(`FAIL  ${p}`);
  process.exit(1);
}
console.log(`elements: ${Object.keys(sources).length} files typecheck against filelayer ${version}, build no HTML from strings, each element is tested, and filelayer/client is that version's, byte for byte.`);
