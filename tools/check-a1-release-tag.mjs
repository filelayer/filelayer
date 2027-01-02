#!/usr/bin/env node
/**
 * THE TAG `filelayer-vX.Y.Z` NAMES THE VERSION IN packages/a1/package.json, AND
 * DECIDES THE npm DIST-TAG.
 *
 *     node tools/check-a1-release-tag.mjs filelayer-v1.0.0-alpha.0     prints the dist-tag
 *     node tools/check-a1-release-tag.mjs --self-test
 *
 * Run by .github/workflows/publish.yml before anything else in the job that
 * publishes the `filelayer` package (packages/a1). Same reasoning as
 * check-release-tag.mjs for @filelayer/core: the tag is the maintainer's
 * approval of one named version, so only that version may go out. Two more
 * rules, because this package starts with pre-releases:
 *
 *   - a pre-release (a version with `-`) is published under the dist-tag `next`,
 *     never `latest`, so `npm install filelayer` does not pick it up by accident;
 *   - the package must be named `filelayer` and must not be private, or the
 *     publish would fail after every gate has run;
 *   - where the commit is: a final version (latest) only from a commit on main;
 *     from a1-core, where the 1.0 line is built until it merges, only
 *     pre-releases; from anywhere else, nothing.
 *
 *     node tools/check-a1-release-tag.mjs <tag> --on-main yes|no --on-a1-core yes|no
 *
 *   - the commit contains the release before it. The previous release is the
 *     highest `filelayer-v*` tag whose version is lower than this one, found
 *     with git, not written anywhere; it must be an ancestor of the tagged
 *     commit. 1.0.0-alpha.3.1, a security fix, was published from a1-core while
 *     alpha.4 was being prepared on a branch that did not contain it: tagged
 *     from there, alpha.4 would have published the hole again, and every other
 *     rule here would have passed. A git that cannot answer is a refusal, not a
 *     pass. The checkout needs the tags and the history (publish.yml checks out
 *     with fetch-depth 0).
 *
 * Prints the dist-tag on success; prints the reason and exits 1 otherwise.
 */

import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TAG = /^filelayer-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** Semver order: -1, 0 or 1. A pre-release sorts before its release; identifiers compare numerically when both are numbers. */
export function compareVersions(a, b) {
  const [ma, pa] = splitVersion(a);
  const [mb, pb] = splitVersion(b);
  for (let i = 0; i < 3; i++) if (ma[i] !== mb[i]) return ma[i] < mb[i] ? -1 : 1;
  if (!pa.length || !pb.length) return pa.length === pb.length ? 0 : pa.length ? -1 : 1;
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (i >= pa.length) return -1;
    if (i >= pb.length) return 1;
    const x = pa[i], y = pb[i], nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (x === y) continue;
    if (nx && ny) return Number(x) < Number(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
function splitVersion(v) {
  const i = v.indexOf('-');
  const main = (i < 0 ? v : v.slice(0, i)).split('.').map(Number);
  return [main, i < 0 ? [] : v.slice(i + 1).split('.')];
}

/** The previous release: the highest filelayer-v tag whose version is lower than `version`, or null. */
export function previousTag(tags, version) {
  let best = null;
  for (const t of tags) {
    const m = TAG.exec(t);
    if (!m || compareVersions(m[1], version) >= 0) continue;
    if (!best || compareVersions(m[1], best.version) > 0) best = { tag: t, version: m[1] };
  }
  return best?.tag ?? null;
}

/** { tag, ancestor } for the previous release seen from `commit` in the repository at `cwd`; throws when git cannot answer. */
export function previousRelease(cwd, commit, version) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const tag = previousTag(git('tag', '--list', 'filelayer-v*').split('\n').filter(Boolean), version);
  if (!tag) return { tag: null, ancestor: true };
  try {
    git('merge-base', '--is-ancestor', `${tag}^{commit}`, commit);
    return { tag, ancestor: true };
  } catch (e) {
    if (e.status === 1) return { tag, ancestor: false };
    throw new Error(`git could not tell whether ${tag} is an ancestor of ${commit}: ${String(e.stderr ?? e.message).trim()}`);
  }
}

/** { distTag } when the tag may publish this manifest from where its commit is, { error } otherwise. */
export function judge(tag, manifest, where = { main: false, a1core: false }) {
  if (!tag) return { error: 'no tag given; pass the tag that triggered the release ($GITHUB_REF_NAME)' };
  const m = TAG.exec(tag);
  if (!m) return { error: `"${tag}" is not a release tag of the filelayer package (expected filelayer-v<major>.<minor>.<patch>[-pre])` };
  if (manifest.name !== 'filelayer') return { error: `packages/a1/package.json is named ${JSON.stringify(manifest.name)}, not "filelayer"` };
  if (manifest.private) return { error: 'packages/a1/package.json is private' };
  if (m[1] !== manifest.version) return { error: `tag ${tag} names ${m[1]}, and packages/a1/package.json says ${manifest.version}` };
  const pre = manifest.version.includes('-');
  if (pre && manifest.publishConfig?.tag !== 'next') return { error: `${manifest.version} is a pre-release; publishConfig.tag must be "next"` };
  if (!where.main && !where.a1core) return { error: `the tagged commit is on neither main nor a1-core` };
  if (!pre && !where.main) return { error: `${manifest.version} is a final version: it is published only from a commit on main, and this one is only on a1-core` };
  if (!where.previous) return { error: 'the previous release was not looked up' };
  if (!where.previous.ancestor) return { error: `the tagged commit does not contain ${where.previous.tag}, the release before ${manifest.version}: what that release fixed would be published undone. Merge it first` };
  return { distTag: pre ? 'next' : 'latest' };
}

if (process.argv.includes('--self-test')) {
  const ok = { name: 'filelayer', version: '1.0.0-alpha.0', publishConfig: { tag: 'next' } };
  const final = { name: 'filelayer', version: '1.0.0' };
  const prev = { tag: 'filelayer-v0.9.0', ancestor: true };
  const a1 = { main: false, a1core: true, previous: prev };
  const main = { main: true, a1core: true, previous: prev };
  const cases = [
    { name: 'pre-release from a1-core', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, where: a1, expect: 'next' },
    { name: 'pre-release from main', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, where: main, expect: 'next' },
    { name: 'final version from main', tag: 'filelayer-v1.0.0', manifest: final, where: main, expect: 'latest' },
    { name: 'final version from a1-core only', tag: 'filelayer-v1.0.0', manifest: final, where: a1, expect: null },
    { name: 'a commit on neither branch', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, where: { main: false, a1core: false, previous: prev }, expect: null },
    { name: 'the commit does not contain the previous release', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, where: { ...a1, previous: { tag: 'filelayer-v0.9.0', ancestor: false } }, expect: null },
    { name: 'the previous release was not looked up', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, where: { main: false, a1core: true }, expect: null },
    { name: 'the first release, no previous one', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, where: { ...a1, previous: { tag: null, ancestor: true } }, expect: 'next' },
    { name: 'tag ahead of package.json', tag: 'filelayer-v1.0.0-alpha.1', manifest: ok, expect: null },
    { name: "a tag of @filelayer/core", tag: 'v1.0.0-alpha.0', manifest: ok, expect: null },
    { name: 'no v', tag: 'filelayer-1.0.0-alpha.0', manifest: ok, expect: null },
    { name: 'two-part version', tag: 'filelayer-v1.0', manifest: ok, expect: null },
    { name: 'empty', tag: '', manifest: ok, expect: null },
    { name: 'still the dev name', tag: 'filelayer-v1.0.0-alpha.0', manifest: { ...ok, name: '@filelayer/a1-dev' }, expect: null },
    { name: 'still private', tag: 'filelayer-v1.0.0-alpha.0', manifest: { ...ok, private: true }, expect: null },
    { name: 'pre-release without the next dist-tag', tag: 'filelayer-v1.0.0-alpha.0', manifest: { name: 'filelayer', version: '1.0.0-alpha.0' }, expect: null },
  ];
  let bad = 0;
  for (const c of cases) {
    const r = judge(c.tag, c.manifest, c.where ?? a1);
    const got = r.distTag ?? null;
    const pass = got === c.expect;
    if (!pass) bad++;
    console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${c.name} (expected ${c.expect ?? 'refusal'}, got ${got ?? 'refusal'})`);
  }
  // Which tag is the previous release: the order of versions, not of names or of dates.
  const tags = ['filelayer-v1.0.0-alpha.0', 'filelayer-v1.0.0-alpha.2', 'filelayer-v1.0.0-alpha.10', 'filelayer-v1.0.0-alpha.3', 'filelayer-v1.0.0-alpha.3.1', 'filelayer-v1.0.0', 'v0.38.2', 'filelayer-v1.0.0-beta.1', 'filelayer-v1.0.0-alpha.4-x'];
  for (const [version, expect] of [
    ['1.0.0-alpha.4', 'filelayer-v1.0.0-alpha.3.1'],
    ['1.0.0-alpha.3.1', 'filelayer-v1.0.0-alpha.3'],
    ['1.0.0-alpha.11', 'filelayer-v1.0.0-alpha.10'],
    ['1.0.0-alpha.10', 'filelayer-v1.0.0-alpha.3.1'],
    ['1.0.0-beta.2', 'filelayer-v1.0.0-beta.1'],
    ['1.0.1', 'filelayer-v1.0.0'],
    ['1.0.0', 'filelayer-v1.0.0-beta.1'],
    ['1.0.0-alpha.0', null],
  ]) {
    const got = previousTag(tags, version);
    const pass = got === expect;
    if (!pass) bad++;
    console.log(`  ${pass ? 'ok  ' : 'FAIL'} the release before ${version} is ${expect ?? 'none'} (got ${got ?? 'none'})`);
  }
  // The lookup itself, against a real repository: a branch made before a release does not contain it.
  const dir = mkdtempSync(join(tmpdir(), 'a1-release-tag-'));
  try {
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' });
    const commit = (name) => { writeFileSync(join(dir, name), name); git('add', name); git('commit', '-q', '-m', name); };
    git('init', '-q', '-b', 'a1-core');
    commit('base'); git('tag', '-a', 'filelayer-v1.0.0-alpha.3', '-m', 'r');
    git('checkout', '-q', '-b', 'feature'); commit('feature');
    git('checkout', '-q', 'a1-core'); commit('fix'); git('tag', '-a', 'filelayer-v1.0.0-alpha.3.1', '-m', 'r');
    const real = [
      ['a branch without the fix release', 'feature', false],
      ['the line that has it', 'a1-core', true],
    ];
    for (const [name, ref, expect] of real) {
      const r = previousRelease(dir, ref, '1.0.0-alpha.4');
      const pass = r.tag === 'filelayer-v1.0.0-alpha.3.1' && r.ancestor === expect;
      if (!pass) bad++;
      console.log(`  ${pass ? 'ok  ' : 'FAIL'} git: ${name} (expected ${expect ? 'contains' : 'does not contain'} filelayer-v1.0.0-alpha.3.1, got ${r.tag} ${r.ancestor})`);
    }
    let threw = false;
    try { previousRelease(dir, 'no-such-commit', '1.0.0-alpha.4'); } catch { threw = true; }
    if (!threw) bad++;
    console.log(`  ${threw ? 'ok  ' : 'FAIL'} git: a commit git cannot find is a refusal, not a pass`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (bad) {
    console.error(`check-a1-release-tag --self-test: ${bad} case(s) wrong`);
    process.exit(1);
  }
  console.log(`check-a1-release-tag --self-test: ${cases.length} tag cases (${cases.filter((c) => c.expect === null).length} refused), 8 previous-release cases, 3 against a real repository`);
} else {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'packages', 'a1', 'package.json'), 'utf8'));
  const flag = (name) => {
    const i = process.argv.indexOf(name);
    const v = i > 0 ? process.argv[i + 1] : undefined;
    if (v !== 'yes' && v !== 'no') {
      console.error(`check-a1-release-tag: ${name} yes|no is required`);
      process.exit(1);
    }
    return v === 'yes';
  };
  let previous;
  try {
    previous = previousRelease(ROOT, 'HEAD', manifest.version);
  } catch (e) {
    console.error(`check-a1-release-tag: ${e.message}`);
    process.exit(1);
  }
  const r = judge(process.argv[2], manifest, { main: flag('--on-main'), a1core: flag('--on-a1-core'), previous });
  if (r.error) {
    console.error(`check-a1-release-tag: ${r.error}`);
    process.exit(1);
  }
  console.log(r.distTag);
}
