#!/usr/bin/env node
/**
 * WHICH CHANGES MAY MERGE THEMSELVES (D111).
 *
 *     node tools/content-paths.mjs < files.txt     exit 0 only if every path is content
 *     node tools/content-paths.mjs --self-test
 *
 * Content of filelayer.dev (the guides, the blog, the Climb) is published
 * without a push approved by hand once it is reviewed and CI is green. Code
 * and configuration never are. .github/workflows/content-automerge.yml runs
 * this, from the base branch and never from the pull request, on the list of
 * paths a content/* pull request changes, and turns on auto-merge only when
 * every one of them is in CONTENT below. Auto-merge then waits for the checks
 * the branch protection requires; a red check leaves the pull request open.
 *
 * CONTENT is a closed list. A path that matches none of it (a script, a
 * stylesheet, a JSON other than the Climb's data, anything under .github or
 * tools, a package, the home page, the pricing page, the legal texts) keeps
 * the pull request waiting for a review by hand. Changing this list is itself a change
 * outside it.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Every path a content pull request may change, as anchored patterns. */
export const CONTENT = [
  // The A1 guides and their pages (not their specification, captures or vendored files).
  /^docs\/a1-guides\/[a-z0-9-]+\.md$/,
  /^web\/guides\/[a-z0-9-]+\.html$/,
  /^web\/integrations\/[a-z0-9-]+\.html$/,
  // The blog.
  /^blog\/[a-z0-9-]+\.md$/,
  /^web\/blog\/[a-z0-9-]+\.html$/,
  // The Climb: its dispatches, its data and its pages and feed.
  /^climb\/[a-z0-9-]+\.md$/,
  /^climb\/climb\.json$/,
  /^web\/climb\/[a-z0-9-]+\.html$/,
  /^web\/climb\/feed\.xml$/,
  // What the generator rewrites when a page is added or retitled.
  /^web\/sitemap\.xml$/,
  /^llms\.txt$/,
  /^packages\/core\/llms\.txt$/,
];

const isContent = (path) => CONTENT.some((re) => re.test(path));

/** The paths that are not content. Empty means the pull request may merge itself. */
export function outside(paths) {
  return paths.filter((p) => p.trim() !== '').filter((p) => !isContent(p.trim()));
}

function selfTest() {
  const cases = [
    ['a new guide and its page', ['docs/a1-guides/upload-limits.md', 'web/guides/upload-limits.html', 'web/sitemap.xml', 'web/guides/index.html', 'llms.txt', 'packages/core/llms.txt'], true],
    ['a Climb update', ['climb/update-2026-12-18.md', 'climb/climb.json', 'web/climb/update-2026-12-18.html', 'web/climb/index.html', 'web/climb/feed.xml', 'web/sitemap.xml'], true],
    ['a blog post', ['blog/a-post.md', 'web/blog/a-post.html', 'web/blog/index.html'], true],
    ['a script', ['docs/a1-guides/x.md', 'web/pricing-calculator.js'], false],
    ['a workflow', ['climb/climb.json', '.github/workflows/ci.yml'], false],
    ['a tool', ['tools/build-guides.mjs'], false],
    ['the specification of the A1 guides', ['docs/a1-guides/spec/filelayer.json'], false],
    ['an init capture', ['docs/a1-guides/init/next.clerk.json'], false],
    ['a vendored file', ['docs/a1-guides/vendor/README.md'], false],
    ['the home page', ['web/index.html'], false],
    ['the stylesheet', ['web/styles.css'], false],
    ['the pricing file', ['web/pricing.json'], false],
    ['a legal text', ['legal/managed/terms.md'], false],
    ['a package manifest', ['package.json'], false],
    ['the redirects', ['web/_redirects'], false],
    ['a path that only starts like content', ['web/guides/../index.html'], false],
    ['a nested guide path', ['web/guides/a/b.html'], false],
    ['this file', ['tools/content-paths.mjs'], false],
  ];
  const bad = [];
  for (const [what, paths, ok] of cases) {
    const got = outside(paths).length === 0;
    if (got !== ok) bad.push(`${what}: ${ok ? 'refused' : 'accepted'}`);
  }
  if (outside([]).length !== 0) bad.push('an empty list is not content-only');
  if (bad.length) {
    for (const b of bad) console.error(`  self-test FAILED: ${b}`);
    process.exit(1);
  }
  console.log(`content-paths --self-test: ${cases.filter((c) => c[2]).length} content changes accepted, ${cases.filter((c) => !c[2]).length} changes outside the list each refused.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    const paths = readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!paths.length) {
      console.error('content-paths: no changed path given; nothing merges itself.');
      process.exit(1);
    }
    const out = outside(paths);
    if (out.length) {
      console.error(`content-paths: ${out.length} of ${paths.length} changed path(s) are not content, so this pull request waits for a review by hand:`);
      for (const p of out) console.error(`  ${p}`);
      process.exit(1);
    }
    console.log(`content-paths: all ${paths.length} changed path(s) are content.`);
  }
}
