#!/usr/bin/env node
/**
 * THE SPECIFICATION THE A1 GUIDES ARE GENERATED FROM, PINNED TO WHAT NPM SERVES.
 *
 *     node tools/a1-spec.mjs              # check the pinned copy and its JSON
 *     node tools/a1-spec.mjs --write      # regenerate the JSON from the pinned YAML
 *     node tools/a1-spec.mjs --published  # also check against filelayer@VERSION on npm, and that it is npm's latest
 *     node tools/a1-spec.mjs --downloads  # after editing the downloads on /stability: fails unless npm gives that figure
 *     node tools/a1-spec.mjs --self-test
 *
 * The guides for filelayer@1.0.0-alpha.6 are generated from the specification
 * that version was built from (D099), not from whatever packages/a1 holds today.
 * docs/a1-guides/spec/filelayer.yaml is that file, byte for byte, from the tag
 * filelayer-v1.0.0-alpha.6. Its sha256 is pinned below, and it is the hash the
 * published package names in the header of dist/generated/examples.js, so the
 * pin ties the guides to what an installer gets, not only to a tag.
 *
 * docs/a1-guides/spec/filelayer.json is the same specification as data, with
 * {{package}} and {{install}} replaced exactly as the generator of that version
 * replaced them (packages/a1/tools/spec.mjs at the tag). tools/build-guides.mjs
 * reads the JSON, so it needs no YAML parser; this tool keeps the two equal.
 *
 * --published downloads the package from the registry and checks that its
 * examples name the pinned hash and equal guides.examples in the JSON.
 *
 * THREE STATES OF packages/a1 ON MAIN, and until 2 January 2027 this knew one.
 * Until then main only mirrored a version published from a1-core: private, the
 * pinned specification, its files byte for byte the tarball's. For 1.0.0,
 * tools/check-a1-release-tag.mjs publishes a final version only from a commit
 * on main, so main must hold the release being prepared, which npm cannot have
 * yet. Holding that to the published files asks "does this checkout match what
 * is published?" before a publish, which has no answer (AGENTS.md), and it
 * failed the merge of a1-core into main. So packages/a1 is either:
 *   - the MIRROR of VERSION: private, version VERSION, the pinned spec, and
 *     with --published its MIRRORED files equal to the tarball's; or
 *   - the NEXT RELEASE: named filelayer, not private, a version newer than
 *     VERSION. Nothing here compares it with npm; check:a1 holds its generated
 *     files to its own spec, and check:a1-api-frozen compares its API; or
 *   - the PUBLISHED release: not private, version VERSION, the pinned spec, and
 *     with --published its MIRRORED files equal to the tarball's. The mirror
 *     without "private": main holds exactly what npm serves.
 * Main goes MIRROR (until the merge of a1-core for 1.0.0), NEXT (from that
 * merge until VERSION and PIN move to the release npm now serves), PUBLISHED
 * (from then until the next release is prepared, which is NEXT again).
 * Anything else (private with another version, public at VERSION with another
 * spec, public and older than VERSION) fails. The guides stay pinned to VERSION in all three states: they describe what
 * npm installs, and move only when the pin moves.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The published release (version, tag, spec hash) lives in tools/a1-published.mjs, which imports nothing.
import { VERSION, TAG, PIN } from './a1-published.mjs';
export { VERSION, TAG, PIN };
export const YAML_PATH = 'docs/a1-guides/spec/filelayer.yaml';
export const JSON_PATH = 'docs/a1-guides/spec/filelayer.json';

// Documents the package ships that the site serves verbatim: the README's
// Stability section at /stability and the browser method at /prove-isolation.
// Pinned by sha256 here, and compared byte for byte with the package on npm by
// --published.
export const VENDORED = [
  { file: 'docs/a1-guides/vendor/README.md', inPackage: 'README.md', sha256: '37bd719dd030b578d2b72f7769b7b68374b538a061e982a54f6dda579dabfad8' },
  { file: 'docs/a1-guides/vendor/PROVE-ISOLATION.md', inPackage: 'docs/PROVE-ISOLATION.md', sha256: 'e1df0dc0fad573b15e1b60d844be9018ecf8f1afe8210028a69ce659eb05bc5d' },
];

// packages/a1 on main is the published package's specification and what it generates, as at TAG
// (08, 17 Dec: its llms.txt had drifted to @filelayer/core and a Managed that is not open). The
// specification must be the pinned file, so check:a1 (check:generated) holds every generated file
// to it; --published also compares these with the files filelayer@VERSION ships.
export const MIRRORED = ['llms.txt', 'llms-full.txt', 'README.md', 'LIMITATIONS.md', 'openapi.yaml', 'skills/filelayer/SKILL.md', 'docs/REFERENCE.md', 'mcp/build-tools.json'];
export const A1_SPEC = 'packages/a1/spec/filelayer.yaml';

/** Orders two versions the way semver does, pre-releases before their release. */
export function versionOrder(a, b) {
  const split = (v) => { const [core, pre] = v.split('-', 2); return [core.split('.').map(Number), pre]; };
  const [ca, pa] = split(a); const [cb, pb] = split(b);
  for (let i = 0; i < 3; i++) if (ca[i] !== cb[i]) return ca[i] - cb[i];
  if (pa === pb) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  const xa = pa.split('.'); const xb = pb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    if (xa[i] === undefined) return -1;
    if (xb[i] === undefined) return 1;
    const na = /^\d+$/.test(xa[i]); const nb = /^\d+$/.test(xb[i]);
    if (na && nb && Number(xa[i]) !== Number(xb[i])) return Number(xa[i]) - Number(xb[i]);
    if (na !== nb) return na ? -1 : 1;
    if (xa[i] !== xb[i]) return xa[i] < xb[i] ? -1 : 1;
  }
  return 0;
}
/** Whether --published holds packages/a1's MIRRORED files to the tarball in this state. */
export const comparesMirrored = (state) => state === 'mirror' || state === 'published';
/** 'mirror', 'next', 'published', or what is wrong with packages/a1 on main (see the header). */
export function a1State(pkg, specHash) {
  if (pkg.name !== 'filelayer') return { problem: `packages/a1/package.json names ${pkg.name}, not filelayer` };
  if (pkg.private === true) {
    if (pkg.version !== VERSION) return { problem: `packages/a1/package.json says filelayer@${pkg.version} and private; a private folder mirrors filelayer@${VERSION}` };
    if (specHash !== PIN) return { problem: `${A1_SPEC} has sha256 ${specHash}; filelayer@${VERSION} was built from ${PIN}. Copy ${YAML_PATH} over it and run npm run --prefix packages/a1 generate.` };
    return { state: 'mirror' };
  }
  if (pkg.version === VERSION) {
    if (specHash !== PIN) return { problem: `packages/a1/package.json says filelayer@${VERSION}, the published version, and ${A1_SPEC} has sha256 ${specHash}, not ${PIN}: the published release must be the specification it was built from` };
    return { state: 'published' };
  }
  if (versionOrder(pkg.version, VERSION) < 0) return { problem: `packages/a1/package.json says filelayer@${pkg.version}, not private; older than the published filelayer@${VERSION}` };
  return { state: 'next' };
}

// The YAML parser packages/a1 already depends on (installed for check:a1).
const { parse } = createRequire(join(ROOT, 'packages/a1/package.json'))('yaml');

// As packages/a1/tools/spec.mjs did at the tag: a pre-release installs name@next.
export const installSpec = (pkg, version) => (/^\d+\.\d+\.\d+-/.test(version) ? `${pkg}@next` : pkg);
function substitute(value, pkg, install) {
  if (typeof value === 'string') return value.replaceAll('{{package}}', pkg).replaceAll('{{install}}', install);
  if (Array.isArray(value)) return value.map((v) => substitute(v, pkg, install));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, pkg, install)]));
  return value;
}

export const STABILITY = 'docs/a1-guides/stability.md';
const DAY = (s) => new Date(`${s}T00:00:00Z`);
const long = (s, opts) => DAY(s).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', ...opts });
/** The two figures /stability gives about the package on npm, or what is wrong with them. */
export function stabilityFigures(md) {
  const deps = md.match(/^\| Runtime dependencies \| \*\*(\d+)\*\* \|$/m);
  const row = md.match(/^\| npm downloads, (.+?) \| ([\d,]+), from \[npm\]\((https:\/\/api\.npmjs\.org\/downloads\/point\/(\d{4}-\d\d-\d\d):(\d{4}-\d\d-\d\d)\/filelayer)\) \|$/m);
  if (!deps) return { problem: 'no row "Runtime dependencies"' };
  if (!row) return { problem: 'no row "npm downloads, <dates>" with the figure and the link to npm for those days' };
  const [, said, n, url, from, to] = row;
  if ((DAY(to) - DAY(from)) / 864e5 !== 6) return { problem: `the downloads are of ${from} to ${to}, which is not 7 days` };
  const same = from.slice(0, 7) === to.slice(0, 7);
  const dates = `${long(from, same ? {} : { month: 'long' })} to ${long(to, { month: 'long', year: 'numeric' })}`;
  if (said !== dates) return { problem: `the downloads are dated "${said}", and the link asks npm for ${dates}` };
  return { dependencies: Number(deps[1]), downloads: Number(n.replaceAll(',', '')), url };
}
/**
 * Whether npm gives the downloads /stability gives. `differs` is null when npm did not answer.
 * npm being down, refusing us or revising a figure says nothing about the change under test, so
 * --published prints this and passes; --downloads, run when the figure is edited, fails on it.
 */
export async function compareDownloads({ downloads, url }, ask = fetch) {
  try {
    const res = await ask(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`npm answered ${res.status}`);
    const said = (await res.json()).downloads;
    if (!Number.isInteger(said)) throw new Error('npm gave no figure');
    return said === downloads
      ? { differs: false, text: `npm gives the same ${downloads} downloads` }
      : { differs: true, text: `WARNING: ${STABILITY} gives ${downloads} downloads, and npm now says ${said} for those days` };
  } catch (e) {
    return { differs: null, text: `UNVERIFIED: the ${downloads} downloads ${STABILITY} gives (${e.message})` };
  }
}

export const hashOf = (text) => createHash('sha256').update(text).digest('hex');

export function toJson(text, version = VERSION) {
  const raw = parse(text, { maxAliasCount: 1000 });
  const pkg = raw?.info?.package;
  if (typeof pkg !== 'string') throw new Error('the specification has no info.package');
  const spec = substitute(raw, pkg, installSpec(pkg, version));
  return `${JSON.stringify({ $generated: `From ${YAML_PATH} (sha256 ${hashOf(text).slice(0, 16)}, tag ${TAG}) by tools/a1-spec.mjs. Do not edit.`, version, spec }, null, 2)}\n`;
}

/** What is wrong with npm's dist-tags answer for the version the guides cite, or null. Only latest counts: it is what "npm install filelayer" installs. */
export function latestProblem(distTagsJson, version = VERSION) {
  let tags;
  try {
    tags = JSON.parse(distTagsJson);
  } catch {
    return `npm's dist-tags answer for filelayer is not JSON: ${String(distTagsJson).slice(0, 80)}`;
  }
  const latest = tags && typeof tags === 'object' ? tags.latest : undefined;
  if (typeof latest !== 'string') return 'npm names no latest version of filelayer';
  if (latest !== version) return `the guides cite filelayer@${version}, and npm's latest is ${latest}. Pin the guides to ${latest} (VERSION, TAG and PIN here, the YAML, the vendored files, then build-guides).`;
  return null;
}

export function problemsOf(yamlText, jsonText) {
  const p = [];
  const got = hashOf(yamlText).slice(0, 16);
  if (got !== PIN) p.push(`${YAML_PATH} has sha256 ${got}; filelayer@${VERSION} was built from ${PIN}. It must be the file at ${TAG}, unchanged.`);
  if (jsonText !== toJson(yamlText)) p.push(`${JSON_PATH} differs from what ${YAML_PATH} parses to. Run node tools/a1-spec.mjs --write.`);
  return p;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (p) => readFileSync(join(ROOT, p), 'utf8');

  if (process.argv.includes('--self-test')) {
    const yamlText = read(YAML_PATH);
    const json = toJson(yamlText);
    const cases = [
      ['the pinned copy', yamlText, json, true],
      ['one byte added to the YAML', `${yamlText} `, json, false],
      ['the JSON edited by hand', yamlText, json.replace('"filelayer"', '"filelayer-x"'), false],
      ['the JSON left from another YAML', yamlText.replace('Private user files', 'Private user filez'), json, false],
    ];
    let bad = 0;
    // The latest rule, on dist-tags given here rather than asked of npm (N109).
    const latestCases = [
      ['latest is the cited version', { latest: VERSION, next: VERSION }, true],
      ['latest moved on, next still cited', { latest: '9.9.9', next: VERSION }, false],
      ['no latest at all', { next: VERSION }, false],
    ];
    const order = [['1.0.0', '1.0.0-alpha.6', 1], ['1.0.0-alpha.6', '1.0.0-alpha.10', -1], ['1.0.0-alpha.6', '1.0.0-alpha.6', 0], ['1.1.0', '1.0.9', 1], ['1.0.0-alpha.3.1', '1.0.0-alpha.3', 1], ['1.0.0-rc.1', '1.0.0-alpha.9', 1]];
    for (const [a, b, sign] of order) {
      if (Math.sign(versionOrder(a, b)) !== sign) { bad++; console.error(`  self-test FAILED: ${a} against ${b} ordered ${versionOrder(a, b)}, not ${sign}`); }
    }
    const states = [
      ['the mirror', { name: 'filelayer', version: VERSION, private: true }, PIN, 'mirror'],
      ['the next release', { name: 'filelayer', version: '1.0.0' }, 'other', 'next'],
      ['a mirror of another version', { name: 'filelayer', version: '1.0.0', private: true }, PIN, null],
      ['a mirror whose spec is not the pinned one', { name: 'filelayer', version: VERSION, private: true }, 'other', null],
      ['public at the published version, pinned spec', { name: 'filelayer', version: VERSION }, PIN, 'published'],
      ['public at the published version, another spec', { name: 'filelayer', version: VERSION }, 'other', null],
      ['public at an older version', { name: 'filelayer', version: '1.0.0-alpha.5' }, 'other', null],
      ['another name', { name: '@filelayer/a1-dev', version: '1.0.0' }, 'other', null],
    ];
    const compares = [['mirror', true], ['published', true], ['next', false], [undefined, false]];
    for (const [state, want] of compares) {
      if (comparesMirrored(state) !== want) { bad++; console.error(`  self-test FAILED: in state ${state} --published ${want ? 'skips' : 'makes'} the comparison of MIRRORED with the tarball`); }
    }
    for (const [name, pkg, hash, want] of states) {
      const got = a1State(pkg, hash).state ?? null;
      if (got !== want) { bad++; console.error(`  self-test FAILED: packages/a1 as ${name} gave ${got}, not ${want}`); }
    }
    for (const [name, tags, ok] of latestCases) {
      if ((latestProblem(JSON.stringify(tags)) === null) !== ok) { bad++; console.error(`  self-test FAILED: dist-tags with ${name} was ${ok ? 'refused' : 'accepted'}`); }
    }
    if (latestProblem('npm ERR! 503') === null) { bad++; console.error('  self-test FAILED: an answer that is not JSON was accepted'); }
    for (const [name, y, j, ok] of cases) {
      const clean = problemsOf(y, j).length === 0;
      if (clean !== ok) {
        bad++;
        console.error(`  self-test FAILED: ${name} was ${clean ? 'accepted' : 'refused'}`);
      }
    }
    if (/\{\{(?:package|install)\}\}/.test(json)) {
      bad++;
      console.error('  self-test FAILED: a {{package}} or {{install}} was left in the JSON');
    }
    if (bad) process.exit(1);
    const page = read(STABILITY);
    const figures = [
      ['the page as it is', page, true],
      ['no downloads row', page.replace(/^\| npm downloads.*\n/m, ''), false],
      ['dates other than the ones the link asks for', page.replace(/(npm downloads, )\d+/, '$11'), false],
      ['a link for more than seven days', page.replace(/point\/\d{4}/, 'point/2025'), false],
      ['no row for the dependencies', page.replace('| Runtime dependencies |', '| Dependencies |'), false],
    ];
    for (const [name, md, ok] of figures) {
      if (!stabilityFigures(md).problem !== ok) { bad++; console.error(`  self-test FAILED: ${STABILITY} with ${name} was ${ok ? 'refused' : 'accepted'}`); }
    }
    const answer = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });
    const npm = [
      ['npm down', async () => { throw new Error('fetch failed'); }, null],
      ['npm answering 429', answer(429, {}), null],
      ['npm answering without a figure', answer(200, {}), null],
      ['another figure', answer(200, { downloads: 471 }), true],
      ['the same figure', answer(200, { downloads: 468 }), false],
    ];
    for (const [name, ask, differs] of npm) {
      const got = await compareDownloads({ downloads: 468, url: 'https://api.npmjs.org/' }, ask);
      if (got.differs !== differs) { bad++; console.error(`  self-test FAILED: ${name} gave differs: ${got.differs}`); }
    }
    if (bad) process.exit(1);
    console.log(`a1-spec --self-test: ${cases.length + latestCases.length + figures.length + npm.length + 1 + order.length + states.length + compares.length} cases; the pin refuses any other file, and the JSON must be the YAML's.`);
    process.exit(0);
  }

  if (process.argv.includes('--write')) {
    writeFileSync(join(ROOT, JSON_PATH), toJson(read(YAML_PATH)));
    console.log(`a1-spec: wrote ${JSON_PATH}.`);
    process.exit(0);
  }

  const problems = problemsOf(read(YAML_PATH), read(JSON_PATH));
  const a1Spec = hashOf(read(A1_SPEC)).slice(0, 16);
  // packages/a1/package.json on main said "@filelayer/a1-dev, not published" until 27 Dec 2026. Since
  // 2 January 2027 it is the mirror of VERSION, the next release or the published one (the header).
  const a1Pkg = JSON.parse(read('packages/a1/package.json'));
  const a1 = a1State(a1Pkg, a1Spec);
  if (a1.problem) problems.push(a1.problem);
  for (const v of VENDORED) {
    const got = hashOf(readFileSync(join(ROOT, v.file)));
    if (got !== v.sha256) problems.push(`${v.file} has sha256 ${got.slice(0, 16)}; the one filelayer@${VERSION} ships is ${v.sha256.slice(0, 16)}. It is served verbatim, so it is not edited here.`);
  }

  if (process.argv.includes('--published') && !problems.length) {
    // The guides cite the version npm installs by default (08, 17 Dec): a reader who runs
    // "npm install filelayer" must get the version the pages describe. A new release to latest
    // fails here until the guides are pinned to it.
    let answer = '';
    try {
      answer = execFileSync('npm', ['view', 'filelayer', 'dist-tags', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      problems.push(`could not ask npm for filelayer's dist-tags: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
    }
    const p = answer ? latestProblem(answer) : null;
    if (p) problems.push(p);
  }
  // /stability gives two figures npm can be asked for (20 Dec 2026). Until that day it quoted three
  // rows of TRUST.md, and build-guides compared the two pages; those rows are gone from both.
  const stability = stabilityFigures(read(STABILITY));
  if (stability.problem) problems.push(`${STABILITY}: ${stability.problem}`);
  let downloadsSaid = '';
  if ((process.argv.includes('--published') || process.argv.includes('--downloads')) && !stability.problem) {
    const { differs, text } = await compareDownloads(stability);
    downloadsSaid = ` ${text}.`;
    if (differs !== false && process.argv.includes('--downloads')) problems.push(text);
  }
  if (process.argv.includes('--published') && !problems.length) {
    const dir = mkdtempSync(join(tmpdir(), 'fl-a1-spec-'));
    try {
      execFileSync('npm', ['pack', `filelayer@${VERSION}`, '--silent'], { cwd: dir, stdio: 'pipe' });
      execFileSync('tar', ['xzf', `filelayer-${VERSION}.tgz`], { cwd: dir });
      const file = join(dir, 'package/dist/generated/examples.js');
      const head = readFileSync(file, 'utf8').split('\n')[0];
      if (!head.includes(`sha256 ${PIN}`)) problems.push(`filelayer@${VERSION} on npm names another specification: ${head}`);
      for (const v of VENDORED) {
        if (!readFileSync(join(dir, 'package', v.inPackage)).equals(readFileSync(join(ROOT, v.file)))) problems.push(`${v.file} is not byte for byte the ${v.inPackage} that filelayer@${VERSION} ships`);
      }
      for (const f of comparesMirrored(a1.state) ? MIRRORED : []) {
        if (!readFileSync(join(dir, 'package', f)).equals(readFileSync(join(ROOT, 'packages/a1', f)))) problems.push(`packages/a1/${f} is not byte for byte the ${f} that filelayer@${VERSION} ships`);
      }
      const deps = Object.keys(JSON.parse(readFileSync(join(dir, 'package/package.json'), 'utf8')).dependencies ?? {});
      if (deps.length !== stability.dependencies) problems.push(`${STABILITY}: says ${stability.dependencies} runtime dependencies, and filelayer@${VERSION} has ${deps.length}`);
      const { EXAMPLES } = await import(pathToFileURL(file).href);
      const { guides } = JSON.parse(read(JSON_PATH)).spec;
      // The generator expands "*" (any auth library) to each one A1 lists.
      const expand = (byAuth) => (byAuth['*'] ? Object.fromEntries(guides.auths.map((a) => [a, byAuth['*']])) : byAuth);
      const mine = Object.fromEntries(
        Object.entries(guides.examples).map(([task, v]) => [task, Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'summary').map(([fw, byAuth]) => [fw, expand(byAuth)]))]),
      );
      if (JSON.stringify(mine) !== JSON.stringify(EXAMPLES)) problems.push(`the examples in ${JSON_PATH} are not the ones filelayer@${VERSION} ships in dist/generated/examples.js`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  if (problems.length) {
    console.error(`a1-spec: FAILED\n${problems.map((x) => `  - ${x}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`a1-spec: clean. ${YAML_PATH} is the specification of filelayer@${VERSION} (sha256 ${PIN})${process.argv.includes('--published') ? ', the package on npm ships its examples and the documents served verbatim' : ''}; the JSON matches it, and ${VENDORED.length} vendored documents match their pins.${downloadsSaid}`);
}
