#!/usr/bin/env node
/**
 * WHAT THE filelayer TARBALL TELLS SOMEONE WHO INSTALLS IT, read from what npm would pack.
 *
 *     node tools/check-a1-package-docs.mjs
 *     node tools/check-a1-package-docs.mjs --self-test
 *
 * filelayer@1.0.0-alpha.0 shipped the README written for people working on the
 * package: "under construction", "Not published", and packages/core (0.37.x)
 * named as the released library. npmjs.com showed it, and five agents out of
 * five read it first. Its install lines also said `npm i filelayer`, which
 * installs the latest dist-tag, not a pre-release published under next.
 *
 * This fails when, in the files npm would pack for packages/a1:
 *   1. README.md is missing, or says "not published" or "under construction";
 *   2. any shipped text presents 0.37 or packages/core as the released,
 *      current or stable library (a code comment saying where something came
 *      from is fine);
 *   3. the version is a pre-release and an install line (npm, pnpm, yarn or
 *      bun) of filelayer lacks @next; or the version is final and
 *      one still says @next;
 *   4. README.md has no install line at all;
 *   5. package.json lists dependencies, optionalDependencies or bundled ones:
 *      filelayer installs nothing beside itself at run time. Optional peers
 *      (pg, the app's own driver) are the app's choice.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = join(ROOT, 'packages', 'a1');
const TEXT = /\.(md|txt|json|yaml|js|ts)$/;
const INSTALL = /\b(?:npm (?:i|install|add)|pnpm (?:add|i|install)|yarn add|bun (?:add|i|install))(?: -[-\w]+)* filelayer(@[\w.-]+)?(?![\w/@-])/g;

/** Problems for one set of shipped files ({path: text}) at one version. */
export function judge(files, version) {
  const out = [];
  const manifest = files['package.json'] === undefined ? null : JSON.parse(files['package.json']);
  if (!manifest) out.push('package.json is not in the tarball');
  else {
    for (const field of ['dependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies']) {
      const listed = manifest[field];
      if (listed && (Array.isArray(listed) ? listed.length : Object.keys(listed).length)) out.push(`package.json lists ${field} (${(Array.isArray(listed) ? listed : Object.keys(listed)).join(', ')}): filelayer installs nothing beside itself`);
    }
    for (const name of Object.keys(manifest.peerDependencies ?? {})) if (!manifest.peerDependenciesMeta?.[name]?.optional) out.push(`package.json lists ${name} as a required peer: peers are the app's choice, so mark it optional`);
  }
  const pre = /^\d+\.\d+\.\d+-/.test(version);
  const readme = files['README.md'];
  if (readme === undefined) out.push('README.md is not in the tarball');
  else {
    if (/not published/i.test(readme)) out.push('README.md says "not published"');
    if (/under construction/i.test(readme)) out.push('README.md says "under construction"');
    if (![...readme.matchAll(INSTALL)].length) out.push('README.md has no install line for filelayer');
  }
  for (const [path, text] of Object.entries(files)) {
    if (/\b0\.37\b[^\n]{0,80}\b(released|current|stable)\b|\b(released|current|stable)\b[^\n]{0,80}\b0\.37\b/i.test(text)) out.push(`${path} presents 0.37 as the current library`);
    if (/(released|current|stable) library is [`'"]?packages\/core/i.test(text)) out.push(`${path} calls packages/core the released library`);
    for (const m of text.matchAll(INSTALL)) {
      const tag = m[1];
      if (pre && tag !== '@next') out.push(`${path}: "${m[0]}" in a pre-release; it installs latest, not ${version}. Use filelayer@next`);
      if (!pre && tag === '@next') out.push(`${path}: "${m[0]}" in the final version ${version}`);
    }
  }
  return out;
}

function packed() {
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: PKG, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const files = {};
  for (const { path } of JSON.parse(raw)[0].files) if (TEXT.test(path)) files[path] = readFileSync(join(PKG, path), 'utf8');
  return files;
}

if (process.argv.includes('--self-test')) {
  const good = {
    'package.json': JSON.stringify({ name: 'filelayer', peerDependencies: { pg: '>=8' }, peerDependenciesMeta: { pg: { optional: true } }, devDependencies: { ajv: '^8' } }),
    'README.md': '# filelayer\n\n```sh\nnpm i filelayer@next\nnpx filelayer init --apply\n```\n\nThe current stable library is `@filelayer/core` (0.x).\n',
    'llms.txt': 'Install: `npm i filelayer@next`, then `npx filelayer init`.',
    'dist/build-tools/init.js': 'const x = "npm i filelayer@next pg";',
    'dist/storage-s3.js': '// Carried over from the 0.37 adapter, which is tested against live S3',
  };
  const cases = [
    ['the alpha.0 README', { ...good, 'README.md': '# Filelayer 1.0, slice A1 (under construction)\n\nNot published.\n\nThe released library is `packages/core` (0.37.x).\n' }, '1.0.0-alpha.0', /under construction/],
    ['"Not published" alone', { ...good, 'README.md': good['README.md'] + '\nNot published.\n' }, '1.0.0-alpha.1', /not published/],
    ['0.37 as the current version', { ...good, 'llms-full.txt': 'The current version is 0.37.x.' }, '1.0.0-alpha.1', /0\.37 as the current/],
    ['0.37 as stable, the other way round', { ...good, 'docs/REFERENCE.md': 'Use 0.37, the stable one.' }, '1.0.0-alpha.1', /0\.37 as the current/],
    ['packages/core as the released library', { ...good, 'docs/REFERENCE.md': 'The released library is packages/core.' }, '1.0.0-alpha.1', /released library/],
    ['no README', { 'llms.txt': good['llms.txt'] }, '1.0.0-alpha.1', /README\.md is not in the tarball/],
    ['a README with no install line', { ...good, 'README.md': '# filelayer\n' }, '1.0.0-alpha.1', /no install line/],
    ['a bare install line in a pre-release README', { ...good, 'README.md': good['README.md'].replace('filelayer@next', 'filelayer') }, '1.0.0-alpha.1', /README\.md: "npm i filelayer" in a pre-release/],
    ['a bare install line in llms.txt', { ...good, 'llms.txt': 'Install: `npm i filelayer`, then init.' }, '1.0.0-alpha.1', /llms\.txt: "npm i filelayer"/],
    ['a bare install line in init', { ...good, 'dist/build-tools/init.js': 'const x = "npm i filelayer pg";' }, '1.0.0-alpha.1', /init\.js: "npm i filelayer"/],
    ['pnpm add without @next', { ...good, 'skills/filelayer/SKILL.md': 'pnpm add filelayer' }, '1.0.0-alpha.1', /"pnpm add filelayer" in a pre-release/],
    ['yarn add without @next', { ...good, 'llms-full.txt': 'yarn add filelayer pg' }, '1.0.0-alpha.1', /"yarn add filelayer" in a pre-release/],
    ['bun add -d without @next', { ...good, 'README.md': good['README.md'] + 'Or: bun add -d filelayer\n' }, '1.0.0-alpha.1', /"bun add -d filelayer" in a pre-release/],
    ['npm install --save filelayer@latest', { ...good, 'llms.txt': 'npm install --save filelayer@latest' }, '1.0.0-alpha.1', /in a pre-release/],
    ['@next left in a final version', good, '1.0.0', /@next" in the final version/],
    ['a runtime dependency (ajv, as in alpha.0)', { ...good, 'package.json': JSON.stringify({ name: 'filelayer', dependencies: { ajv: '^8', 'ajv-formats': '^3' } }) }, '1.0.0-alpha.1', /lists dependencies \(ajv, ajv-formats\)/],
    ['an optional dependency', { ...good, 'package.json': JSON.stringify({ name: 'filelayer', optionalDependencies: { sharp: '^0.33' } }) }, '1.0.0-alpha.1', /lists optionalDependencies/],
    ['a required peer', { ...good, 'package.json': JSON.stringify({ name: 'filelayer', peerDependencies: { pg: '>=8' } }) }, '1.0.0-alpha.1', /pg as a required peer/],
  ];
  let failed = 0;
  if (judge(good, '1.0.0-alpha.1').length) { failed++; console.error('FAIL: a good pre-release tarball is refused:', judge(good, '1.0.0-alpha.1')); }
  const final = Object.fromEntries(Object.entries(good).map(([k, v]) => [k, k === 'package.json' ? v : v.replaceAll('filelayer@next', 'filelayer')]));
  if (judge(final, '1.0.0').length) { failed++; console.error('FAIL: a good final tarball is refused:', judge(final, '1.0.0')); }
  for (const [name, files, version, want] of cases) {
    const got = judge(files, version);
    if (!got.some((p) => want.test(p))) { failed++; console.error(`FAIL: ${name}: ${JSON.stringify(got)}`); }
  }
  console.log(`check-a1-package-docs self-test: ${cases.length} refused cases and 2 good tarballs, ${failed} failure(s).`);
  process.exit(failed ? 1 : 0);
}

const version = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')).version;
const files = packed();
const problems = judge(files, version);
if (problems.length) {
  for (const p of problems) console.error(`check-a1-package-docs: ${p}`);
  process.exit(1);
}
console.log(`check-a1-package-docs: clean. filelayer ${version}, ${Object.keys(files).length} shipped text file(s), no runtime dependencies, README for people who install it, every install line ${/^\d+\.\d+\.\d+-/.test(version) ? 'on @next' : 'bare'}.`);
