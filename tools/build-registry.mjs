#!/usr/bin/env node
/**
 * The shadcn registry (D089): `npx shadcn add https://filelayer.dev/r/<item>.json`.
 *
 *     node tools/build-registry.mjs              # the gate (npm run check:ui-registry)
 *     node tools/build-registry.mjs --write      # rebuild web/r/ from registry/
 *     node tools/build-registry.mjs --self-test  # the comparison, against the ways it can go wrong
 *
 * web/r/*.json is code a user's project runs: `shadcn add` writes it into their
 * source tree. So it is never written by hand. It is built from registry/ by
 * shadcn's own CLI, pinned in registry/package-lock.json (its format is theirs),
 * and this gate rebuilds it in memory and fails on:
 *
 *   - a byte of difference between what it builds and what web/r/ holds;
 *   - a JSON in web/r/ that the build does not make, or one it makes that web/r/
 *     lacks;
 *   - a component directory under registry/ that registry.json does not list:
 *     the items are discovered from the directories, not taken from the list,
 *     so a component added without its entry is not silently left unbuilt;
 *   - an item whose dependencies are not filelayer, @filelayer/* or react, or
 *     whose registryDependencies point at another host: the user installs what
 *     an item names, so it names nothing but us and React;
 *   - the sources not typechecking, strict, against the published filelayer
 *     pinned in registry/package.json (registry/tsconfig.json);
 *   - an item that installs filelayer without naming one exact version, or one
 *     other than the version the sources typecheck against, or one the guide
 *     (docs/a1-guides/ui-components.md) does not name as tested for that item,
 *     or one npm does not have (UNVERIFIED, never a pass, when npm cannot be
 *     reached).
 *
 * Why an exact version. "filelayer" alone installs the latest dist-tag and
 * "filelayer@next" whatever next is that day: either way the same served JSON
 * installs a different filelayer tomorrow with no commit here, and the guide's
 * "tested with" line becomes false on its own. Moving the version is a commit
 * that changes the item, registry/package.json and the guide together.
 *
 * History. Until 27 December 2026 this ran `npx -y shadcn@4.24.0`, fetched from
 * the network on every run with no lockfile, was in no step of verify or CI, and
 * the one component imported "@filelayer/core/client", a path no published
 * package has. A build that never runs cannot notice that.
 *
 * registry/ has its own package.json and lockfile, installed with
 * `npm ci --ignore-scripts`: nothing in it reaches packages/, and it changes
 * nothing a user of filelayer or @filelayer/core installs.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'registry');
const OUT = join(ROOT, 'web', 'r');
// types/ holds the shapes of shadcn's base components and test/ the components' tests (registry/test/sabotage.mjs):
// neither is served, and neither is a component a user installs.
const NOT_COMPONENTS = new Set(['node_modules', 'types', 'test']);
const ALLOWED_DEP = /^(filelayer|@filelayer\/[a-z0-9-]+|react)(@[\w.^~<>=-]+)?$/;
/** Whether web/r/ is served. It was not until the components had a reviewed guide (/guides/ui-components):
 *  while false, the gate builds in memory and requires that web/r/ does not exist. Now true, web/r/ is
 *  committed, built by --write only, and compared byte for byte. */
const SERVED = true;
const GUIDE = join(ROOT, 'docs', 'a1-guides', 'ui-components.md');
const EXACT = /^filelayer@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
// What an item may say, and nothing else (06, 27 Dec 2026): envVars, a target outside registry/, another
// registry's namespace or a plain http URL all passed the first version of this gate.
const ITEM_KEYS = new Set(['$schema', 'name', 'type', 'title', 'description', 'dependencies', 'registryDependencies', 'files']);
const FILE_KEYS = new Set(['path', 'type', 'content']);
const TYPES = new Set(['registry:component', 'registry:ui', 'registry:hook', 'registry:lib']);
// shadcn's own components an item may build on, by name. Any other registry dependency is one of ours, by its full URL.
const BASE = new Set(['accordion', 'alert', 'alert-dialog', 'badge', 'button', 'card', 'checkbox', 'dialog', 'dropdown-menu', 'input', 'label', 'popover', 'progress', 'scroll-area', 'select', 'separator', 'skeleton', 'sonner', 'table', 'tabs', 'tooltip']);
const OURS = /^https:\/\/filelayer\.dev\/r\/[a-z0-9-]+\.json$/;

/** Every way the built set and web/r/ can disagree, as sentences. Pure: the self-test drives it. */
export function compare(built, served) {
  const out = [];
  for (const name of Object.keys(built).sort()) {
    if (!(name in served)) out.push(`web/r/${name} is missing: the build makes it. Run node tools/build-registry.mjs --write.`);
    else if (served[name] !== built[name]) out.push(`web/r/${name} differs from what registry/ builds: it was edited by hand, or registry/ changed without --write.`);
  }
  for (const name of Object.keys(served).sort()) {
    if (!(name in built)) out.push(`web/r/${name} is not built from registry/: remove it, or add its item to registry/registry.json.`);
  }
  return out;
}

/** What an item may ask the user's project to install. Pure. */
export function itemProblems(name, item) {
  const out = [];
  for (const k of Object.keys(item)) if (!ITEM_KEYS.has(k)) out.push(`${name}: key ${k} is not one an item may carry (${[...ITEM_KEYS].join(', ')}).`);
  if (!TYPES.has(item.type)) out.push(`${name}: type ${item.type} is not ${[...TYPES].join(', ')}.`);
  for (const d of item.dependencies ?? []) if (!ALLOWED_DEP.test(d)) out.push(`${name}: dependency ${d} is not filelayer, @filelayer/* or react.`);
  for (const r of item.registryDependencies ?? []) if (!BASE.has(r) && !OURS.test(r)) out.push(`${name}: registryDependency ${r} is neither one of shadcn's base components nor https://filelayer.dev/r/<name>.json.`);
  for (const f of item.files ?? []) {
    for (const k of Object.keys(f)) if (!FILE_KEYS.has(k)) out.push(`${name}: file key ${k} is not path, type or content.`);
    if (!TYPES.has(f.type)) out.push(`${name}: file type ${f.type} is not ${[...TYPES].join(', ')}.`);
    if (typeof f.path !== 'string' || !/^registry\/[a-z0-9-]+\/[\w-][\w.-]*$/.test(f.path)) out.push(`${name}: file path ${f.path} is not registry/<item>/<file>.`);
  }
  return out;
}

/** The filelayer an item installs: one exact version, the one the sources typecheck against, and the one the
 *  guide names as tested for that item. Pure: tested is { <item name>: <version> } read from the guide. */
export function pinProblems(name, item, typechecked, tested) {
  const deps = (item.dependencies ?? []).filter((d) => d === 'filelayer' || d.startsWith('filelayer@'));
  if (!deps.length) return [];
  const out = [];
  for (const d of deps) {
    const m = EXACT.exec(d);
    if (!m) { out.push(`${name}: dependency ${d} does not name one exact filelayer version (filelayer@x.y.z): the same JSON would install a different filelayer later, with no commit.`); continue; }
    if (m[1] !== typechecked) out.push(`${name}: installs filelayer ${m[1]}, and the sources typecheck against ${typechecked} (registry/package.json).`);
    if (tested[item.name] !== m[1]) out.push(`${name}: installs filelayer ${m[1]}, and the guide ${tested[item.name] ? `names ${tested[item.name]}` : 'names no tested version'} for ${item.name}.`);
  }
  return out;
}

/** The tested version the guide names for each item: in the section that holds the item's add command, the
 *  line "Tested with `filelayer@<version>`". Pure over the guide's text. */
export function testedIn(md) {
  const out = {};
  for (const section of md.split(/^### /m).slice(1)) {
    const item = /https:\/\/filelayer\.dev\/r\/([a-z0-9-]+)\.json/.exec(section)?.[1];
    const v = /Tested with `filelayer@([^`]+)`/.exec(section)?.[1];
    if (item && v) out[item] = v;
  }
  return out;
}

/** Whether web/r/ may exist. Pure. */
export function servedProblems(served, exists) {
  if (!served && exists) return ['web/r/ exists, and the registry is not served yet: remove it (SERVED in tools/build-registry.mjs says when it is).'];
  return [];
}

/** Component directories under registry/ that registry.json does not list. Pure over names. */
export function unlisted(dirs, items) {
  const listed = new Set(items.flatMap((i) => (i.files ?? []).map((f) => f.path.split('/')[1])));
  return dirs.filter((d) => !listed.has(d)).map((d) => `registry/${d}/ is a component directory that registry/registry.json does not list.`);
}

function readJsonDir(dir) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
}

if (process.argv.includes('--self-test')) {
  const a = '{"name":"a"}\n', b = '{"name":"b"}\n';
  const cases = [
    ['the same set', compare({ 'a.json': a }, { 'a.json': a }).length === 0],
    ['a JSON edited by hand', compare({ 'a.json': a }, { 'a.json': a.replace('a', 'x') }).length === 1],
    ['a JSON too many in web/r/', compare({ 'a.json': a }, { 'a.json': a, 'b.json': b }).length === 1],
    ['a JSON missing from web/r/', compare({ 'a.json': a, 'b.json': b }, { 'a.json': a }).length === 1],
    ['a component directory not listed', unlisted(['x', 'y'], [{ files: [{ path: 'registry/x/x.tsx' }] }]).length === 1],
    ['dependencies of us and React pass', itemProblems('a', { type: 'registry:component', dependencies: ['filelayer', '@filelayer/core', 'react'], registryDependencies: ['button'] }).length === 0],
    ['another package fails', itemProblems('a', { type: 'registry:component', dependencies: ['left-pad'] }).length === 1],
    ['a registryDependency on another host fails', itemProblems('a', { type: 'registry:component', registryDependencies: ['https://elsewhere.example/r/x.json'] }).length === 1],
    ['another registry namespace fails', itemProblems('a', { type: 'registry:component', registryDependencies: ['@other/thing'] }).length === 1],
    ['a plain http URL fails', itemProblems('a', { type: 'registry:component', registryDependencies: ['http://filelayer.dev/r/x.json'] }).length === 1],
    ['one of ours by its exact URL passes', itemProblems('a', { type: 'registry:component', registryDependencies: ['https://filelayer.dev/r/filelayer-uploader.json'] }).length === 0],
    ['envVars fail', itemProblems('a', { type: 'registry:component', envVars: { X: '1' } }).length === 1],
    ['a type other than component, ui, hook or lib fails', itemProblems('a', { type: 'registry:style' }).length === 1],
    ['a file with a target fails', itemProblems('a', { type: 'registry:component', files: [{ path: 'registry/a/a.tsx', type: 'registry:component', content: 'x', target: '~/.bashrc' }] }).length === 1],
    ['a file path outside registry/<item>/ fails', itemProblems('a', { type: 'registry:component', files: [{ path: '../a.tsx', type: 'registry:component', content: 'x' }] }).length === 1],
    ['a file name that starts with a dot fails', itemProblems('a', { type: 'registry:component', files: [{ path: 'registry/a/..', type: 'registry:component', content: 'x' }] }).length === 1],
    ['web/r/ present while not served fails', servedProblems(false, true).length === 1],
    ['web/r/ absent while not served passes', servedProblems(false, false).length === 0],
    ['an exact version, typechecked and named by the guide, passes', pinProblems('a', { name: 'a', dependencies: ['filelayer@1.0.0-alpha.5'] }, '1.0.0-alpha.5', { a: '1.0.0-alpha.5' }).length === 0],
    ['filelayer with no version fails', pinProblems('a', { name: 'a', dependencies: ['filelayer'] }, '1.0.0-alpha.5', { a: '1.0.0-alpha.5' }).length === 1],
    ['filelayer@next fails', pinProblems('a', { name: 'a', dependencies: ['filelayer@next'] }, '1.0.0-alpha.5', { a: '1.0.0-alpha.5' }).length === 1],
    ['a range fails', pinProblems('a', { name: 'a', dependencies: ['filelayer@^1.0.0-alpha.5'] }, '1.0.0-alpha.5', { a: '1.0.0-alpha.5' }).length === 1],
    ['a version the sources do not typecheck against fails', pinProblems('a', { name: 'a', dependencies: ['filelayer@1.0.0-alpha.4'] }, '1.0.0-alpha.5', { a: '1.0.0-alpha.4' }).length === 1],
    ['a version the guide does not name fails', pinProblems('a', { name: 'a', dependencies: ['filelayer@1.0.0-alpha.5'] }, '1.0.0-alpha.5', { a: '1.0.0-alpha.6' }).length === 1],
    ['an item the guide has no tested line for fails', pinProblems('a', { name: 'a', dependencies: ['filelayer@1.0.0-alpha.5'] }, '1.0.0-alpha.5', {}).length === 1],
    ['an item without filelayer has nothing to pin', pinProblems('a', { name: 'a', dependencies: ['react'] }, '1.0.0-alpha.5', {}).length === 0],
    ['the guide line is read per section', JSON.stringify(testedIn('# G\n### A\nnpx shadcn add https://filelayer.dev/r/a.json\nTested with `filelayer@1.0.0`.\n### B\nnpx shadcn add https://filelayer.dev/r/b.json\n')) === '{"a":"1.0.0"}'],
  ];
  let bad = 0;
  for (const [what, ok] of cases) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) bad++; }
  process.exit(bad ? 1 : 0);
}

const problems = [];
if (!existsSync(join(SRC, 'node_modules', '.bin', 'shadcn'))) {
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: SRC, stdio: 'pipe' });
}
try {
  execFileSync(join(SRC, 'node_modules', '.bin', 'tsc'), ['-p', 'tsconfig.json'], { cwd: SRC, stdio: 'pipe' });
} catch (e) {
  problems.push(`registry/ does not typecheck against the pinned filelayer:\n${String(e.stdout ?? '').trim()}`);
}
const registry = JSON.parse(readFileSync(join(SRC, 'registry.json'), 'utf8'));
const dirs = readdirSync(SRC).filter((d) => !NOT_COMPONENTS.has(d) && statSync(join(SRC, d)).isDirectory());
problems.push(...unlisted(dirs, registry.items));
for (const i of registry.items) problems.push(...itemProblems(`registry.json item ${i.name}`, i));
const typechecked = JSON.parse(readFileSync(join(SRC, 'package.json'), 'utf8')).devDependencies.filelayer;
const tested = existsSync(GUIDE) ? testedIn(readFileSync(GUIDE, 'utf8')) : {};
for (const i of registry.items) problems.push(...pinProblems(`registry.json item ${i.name}`, i, typechecked, tested));
// That npm has each pinned version: read-only, and a registry npm cannot reach is UNVERIFIED in the output, never a pass.
const unverified = [];
for (const v of new Set(registry.items.flatMap((i) => (i.dependencies ?? []).map((d) => EXACT.exec(d)?.[1]).filter(Boolean)))) {
  let got;
  try {
    got = execFileSync('npm', ['view', `filelayer@${v}`, 'version'], { stdio: 'pipe', timeout: 30000 }).toString().trim();
  } catch (e) {
    if (/E404|No match found/.test(String(e.stderr ?? ''))) problems.push(`filelayer ${v}, pinned by the registry, is not on npm.`);
    else unverified.push(`UNVERIFIED: whether npm has filelayer ${v} (npm view did not answer).`);
    continue;
  }
  if (got !== v) problems.push(`filelayer ${v}, pinned by the registry, is not on npm (npm view answered "${got}").`);
}

const tmp = mkdtempSync(join(tmpdir(), 'fl-registry-'));
try {
  execFileSync(join(SRC, 'node_modules', '.bin', 'shadcn'), ['build', 'registry/registry.json', '-o', tmp], { cwd: ROOT, stdio: 'pipe' });
  const built = readJsonDir(tmp);
  for (const [name, text] of Object.entries(built)) {
    if (name === 'registry.json') continue;
    const item = JSON.parse(text);
    if (!item.files?.every((f) => typeof f.content === 'string' && f.content.length > 0)) problems.push(`${name} carries a file with no content.`);
    problems.push(...itemProblems(name, item));
  }
  if (process.argv.includes('--write') && !SERVED) {
    problems.push('--write refused: the registry is not served yet (SERVED in tools/build-registry.mjs).');
  } else if (process.argv.includes('--write')) {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    for (const [name, text] of Object.entries(built)) writeFileSync(join(OUT, name), text);
  } else if (SERVED) {
    problems.push(...compare(built, readJsonDir(OUT)));
  } else {
    problems.push(...servedProblems(SERVED, existsSync(OUT)));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`build-registry: ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
for (const u of unverified) console.log(u);
console.log(`build-registry: ${registry.items.length} item(s) built from registry/ with the pinned shadcn${SERVED ? (process.argv.includes('--write') ? ', written to web/r/' : ', identical to web/r/') : ' in memory; web/r/ is not served yet and does not exist'}; dependencies only filelayer and React; every item installs filelayer ${typechecked} exactly, the version the sources typecheck against and the guide names${unverified.length ? ' (whether npm has it: UNVERIFIED)' : ', which npm has'}.`);
