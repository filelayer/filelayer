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
 *     publish would fail after every gate has run.
 *
 * Prints the dist-tag on success; prints the reason and exits 1 otherwise.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TAG = /^filelayer-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** { distTag } when the tag may publish this manifest, { error } otherwise. */
export function judge(tag, manifest) {
  if (!tag) return { error: 'no tag given; pass the tag that triggered the release ($GITHUB_REF_NAME)' };
  const m = TAG.exec(tag);
  if (!m) return { error: `"${tag}" is not a release tag of the filelayer package (expected filelayer-v<major>.<minor>.<patch>[-pre])` };
  if (manifest.name !== 'filelayer') return { error: `packages/a1/package.json is named ${JSON.stringify(manifest.name)}, not "filelayer"` };
  if (manifest.private) return { error: 'packages/a1/package.json is private' };
  if (m[1] !== manifest.version) return { error: `tag ${tag} names ${m[1]}, and packages/a1/package.json says ${manifest.version}` };
  const pre = manifest.version.includes('-');
  if (pre && manifest.publishConfig?.tag !== 'next') return { error: `${manifest.version} is a pre-release; publishConfig.tag must be "next"` };
  return { distTag: pre ? 'next' : 'latest' };
}

if (process.argv.includes('--self-test')) {
  const ok = { name: 'filelayer', version: '1.0.0-alpha.0', publishConfig: { tag: 'next' } };
  const cases = [
    { name: 'matching pre-release', tag: 'filelayer-v1.0.0-alpha.0', manifest: ok, expect: 'next' },
    { name: 'matching release', tag: 'filelayer-v1.0.0', manifest: { name: 'filelayer', version: '1.0.0' }, expect: 'latest' },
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
    const r = judge(c.tag, c.manifest);
    const got = r.distTag ?? null;
    const pass = got === c.expect;
    if (!pass) bad++;
    console.log(`  ${pass ? 'ok  ' : 'FAIL'} ${c.name} (expected ${c.expect ?? 'refusal'}, got ${got ?? 'refusal'})`);
  }
  if (bad) {
    console.error(`check-a1-release-tag --self-test: ${bad} case(s) wrong`);
    process.exit(1);
  }
  console.log(`check-a1-release-tag --self-test: ${cases.length} cases, 8 refused`);
} else {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'packages', 'a1', 'package.json'), 'utf8'));
  const r = judge(process.argv[2], manifest);
  if (r.error) {
    console.error(`check-a1-release-tag: ${r.error}`);
    process.exit(1);
  }
  console.log(r.distTag);
}
