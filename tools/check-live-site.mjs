#!/usr/bin/env node
/**
 * THE PAGE THE WORLD SEES, COMPARED WITH THE PAGE IN THIS REPOSITORY.
 *
 * WHY THIS EXISTS, and the correction that produced it. On 4 October 2026 a
 * cached `fetch` of `https://filelayer.dev/` came back as the 0.7.0 page, and
 * that reading was reported as "the deployed site is two releases behind". It
 * was not. A no-cache fetch, diffed against `git show HEAD:web/index.html`,
 * came back BYTE-IDENTICAL: the deploy tracks `main` faithfully and always had.
 * What was actually stale was the FILE -- `v0.7.0` in the eyebrow and the alpha
 * banner, `375 tests across 94 suites` in the prose -- while the trust table on
 * the same page said 0.9.0 and 405/100. The page disagreed with itself, in the
 * repository, and the deploy carried that disagreement out faithfully.
 *
 * So this gate is not a guard against a forgotten manual deploy. It is the
 * answer to a question nothing here could answer at all: IS THE PAGE THE WORLD
 * READS THE PAGE WE THINK WE WROTE? Thirteen gates were green throughout, and
 * every one was right -- they all read the working tree. `check-web.mjs` opens
 * `web/index.html` from disk; `check-version-claims.mjs` reads the same file.
 * Nothing had ever made an HTTP request to the site it describes, so a deploy
 * that silently stopped, served a cached copy, or published the wrong branch
 * would have looked exactly like success.
 *
 * It is also how you tell a cached answer from a stale one, which is the
 * mistake that started this: a human or an agent reading the page through a
 * cache cannot distinguish "the site is behind" from "my fetch is". This can.
 *
 * WHEN IT RUNS. The nightly schedule and manual dispatch. A push to `main`
 * legitimately precedes the deploy by a minute or two, and failing a build for
 * that would train everyone to ignore it.
 *
 * WHAT IT COMPARES. Only facts with a single source of truth in this
 * repository: the filelayer version the A1 pages are pinned to
 * (docs/a1-guides/spec/filelayer.json) and the version in
 * `packages/core/package.json`. The home has stated no test counts since
 * 17 December 2026. It deliberately does NOT diff the whole page --
 * prose changes constantly and a diff would be noise. It checks the numbers,
 * because the numbers are the argument.
 *
 * Usage:
 *   node tools/check-live-site.mjs              # against https://filelayer.dev/
 *   node tools/check-live-site.mjs --url ...    # against a staging origin
 *   node tools/check-live-site.mjs --self-test  # the extractors, on fixtures
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_URL = 'https://filelayer.dev/';

/**
 * Every extractor is a named claim: a pattern over the served HTML, and the
 * value this repository says it should carry.
 *
 * The patterns are the ones that broke. `v0.7.0` appeared in the eyebrow and in
 * the alpha banner while the trust table already said `0.9.0` -- the page
 * disagreed with itself, and the gate that watched the table saw nothing wrong.
 * So each surface is extracted separately and reported separately: "the version
 * is right somewhere on the page" is not the property we want.
 */
// THE EYEBROW EXTRACTOR IS GONE, and this note is here so nobody adds it back
// without knowing why it went. On 6 October 2026 the version was deliberately
// removed from the eyebrow: the page said "alpha" three times and the version
// three times, and repetition makes evidence weigh less rather than more. The
// pattern then matched nothing and this gate reported `not found`, correctly.
//
// What replaced it is better than a pattern per location. `check:versions`
// sweeps every public surface for any version presented as the current one and
// requires it to be the current one, so a version returning to the eyebrow is
// covered the moment it is typed, with no extractor to remember. This file
// keeps the ones that read the DEPLOYED page, which is a question no sweep over
// the working tree can answer.
// THE TRUST TABLE LEFT THE HOME on 17 December 2026 with the redesign
// (direction D): the page states no test counts, so the four extractors that
// read the table and the banner went with it, and this gate no longer needs
// `.measured/suite-counts.json`. What the home states now, and what has one
// source of truth here, is the release it describes: the JSON-LD version and
// the footer line, both read from the deployed page.
const extractors = [
  {
    name: 'JSON-LD softwareVersion',
    re: /"softwareVersion":\s*"([^"]+)"/,
    want: (c) => c.version,
  },
  {
    name: 'footer filelayer version',
    // A whole version, x.y.z with any prerelease: a fragment such as "1.0" or "0" is never read as one.
    re: /<p class="fine">\s*filelayer (\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)\s/,
    want: (c) => c.version,
  },
  {
    name: 'footer @filelayer/core version',
    // Only from the version line, the paragraph that starts with "filelayer <version>". Until 27 December 2026
    // this read the first fine paragraph naming @filelayer/core, and the home gained one before the version line
    // ("Start with filelayer. @filelayer/core 0.38 is the previous library", 576eaae): it read "0" out of
    // "0.38 is", and the daily CI failed from 22 December on a page that was right.
    re: /<p class="fine">\s*filelayer \d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?\s[^<]*?@filelayer\/core (\d+\.\d+\.\d+)\./,
    want: (c) => c.core,
  },
];

function expected() {
  const read = (f) => JSON.parse(readFileSync(join(ROOT, f), 'utf8')).version;
  // filelayer 1.0 is the release the home describes; the A1 pages are pinned
  // to it in docs/a1-guides/spec/filelayer.json.
  return { version: read('docs/a1-guides/spec/filelayer.json'), core: read('packages/core/package.json') };
}

function check(html, want) {
  const problems = [];
  for (const e of extractors) {
    const m = e.re.exec(html);
    if (!m) {
      problems.push(
        `${e.name}: not found on the served page. Either the markup changed and ` +
          `this pattern needs updating in the same commit, or the page no longer ` +
          `states it.`,
      );
      continue;
    }
    const got = m[1].replace(/,/g, '');
    const should = e.want(want);
    if (got !== should) {
      problems.push(`${e.name}: the page says ${got}, this repository says ${should}.`);
    }
  }
  return problems;
}

// --- self-test: the extractors, against the markup that actually broke ------
if (process.argv.includes('--self-test')) {
  const stale = `
    <script type="application/ld+json">{ "softwareVersion": "0.37.3" }</script>
    <p class="fine">filelayer 1.0.0-alpha.1 · @filelayer/core 0.36.0. Apache-2.0, with a patent grant.</p>
  `;
  const current = readFileSync(join(ROOT, 'web/index.html'), 'utf8');
  const want = expected();

  const onStale = check(stale, want);
  const onCurrent = check(current, want);

  let bad = 0;
  // The stale fixture is a page one release behind. Every extractor must fire on it.
  if (onStale.length !== extractors.length) {
    console.log(`FAIL  stale fixture: ${onStale.length} of ${extractors.length} extractors fired`);
    for (const p of onStale) console.log(`        ${p}`);
    bad++;
  } else {
    console.log(`PASS  stale fixture: all ${extractors.length} extractors fired`);
  }
  // And none may fire on the file as it stands, or the patterns are wrong.
  if (onCurrent.length > 0) {
    console.log('FAIL  web/index.html as it stands:');
    for (const p of onCurrent) console.log(`        ${p}`);
    bad++;
  } else {
    console.log('PASS  web/index.html as it stands: clean');
  }
  // A fine paragraph that names @filelayer/core before the version line (the home since 576eaae) is not the
  // version line: with the version line right, nothing fires; with it one release behind, the core extractor does.
  const decoy = '<p class="fine">Start with filelayer. @filelayer/core 0.38 is the previous library.</p>';
  const line = (v, c) => `<script type="application/ld+json">{ "softwareVersion": "${want.version}" }</script>${decoy}<p class="fine">filelayer ${v} · @filelayer/core ${c}. Apache-2.0.</p>`;
  const decoyRight = check(line(want.version, want.core), want);
  const decoyStale = check(line(want.version, '0.36.0'), want);
  if (decoyRight.length !== 0 || decoyStale.length !== 1 || !/core/.test(decoyStale[0] ?? '')) {
    console.log(`FAIL  paragraph before the version line: ${decoyRight.length} fired on the right line, ${decoyStale.length} on the stale one`);
    for (const p of [...decoyRight, ...decoyStale]) console.log(`        ${p}`);
    bad++;
  } else {
    console.log('PASS  paragraph before the version line: the version line alone is read');
  }
  // A version line with fragments ("1.0", "0.38") states no version: both footer extractors report it missing.
  const fragment = check(`<script type="application/ld+json">{ "softwareVersion": "${want.version}" }</script><p class="fine">filelayer 1.0 · @filelayer/core 0.38. Apache-2.0.</p>`, want);
  if (fragment.length !== 2 || !fragment.every((p) => /footer/.test(p) && /not found/.test(p))) {
    console.log(`FAIL  fragments of versions: ${fragment.length} footer extractors reported not found`);
    for (const p of fragment) console.log(`        ${p}`);
    bad++;
  } else {
    console.log('PASS  fragments of versions: read as no version');
  }
  // The current page against a repository that says other versions: every
  // extractor must read its value from the repository, not hold one (N124a).
  const moved = check(current, { version: '9.9.9-x', core: '9.9.9' });
  if (moved.length !== extractors.length) {
    console.log(`FAIL  repository moved on: ${moved.length} of ${extractors.length} extractors fired`);
    bad++;
  } else {
    console.log(`PASS  repository moved on: all ${extractors.length} extractors fired`);
  }
  // A page that states none of it: every extractor must report it missing (N124b).
  const bare = check('<html><body><p>Filelayer</p></body></html>', want);
  if (bare.length !== extractors.length || !bare.every((p) => /not found/.test(p))) {
    console.log(`FAIL  bare page: ${bare.length} of ${extractors.length} reported not found`);
    bad++;
  } else {
    console.log(`PASS  bare page: all ${extractors.length} reported not found`);
  }
  process.exit(bad ? 1 : 0);
}

// --- the real thing ---------------------------------------------------------
const urlArg = process.argv.indexOf('--url');
const url = urlArg >= 0 ? process.argv[urlArg + 1] : DEFAULT_URL;
const want = expected();

let html;
try {
  const res = await fetch(url, { headers: { 'user-agent': 'filelayer-check-live-site' } });
  if (!res.ok) {
    console.error(`\ncheck-live-site: ${url} answered ${res.status}.\n`);
    process.exit(1);
  }
  html = await res.text();
} catch (e) {
  console.error(
    `\ncheck-live-site: could not reach ${url}: ${e.message}\n\n` +
      '  A site that is down is a different problem from a site that is stale,\n' +
      '  and this gate cannot tell you which numbers are on a page it cannot read.\n',
  );
  process.exit(1);
}

const problems = check(html, want);
let livePages = 0;

// -----------------------------------------------------------------------------
// EVERY PAGE, NOT JUST THE ONE WITH THE EXTRACTORS
// -----------------------------------------------------------------------------
//
// The extractors above are specific to the landing page -- its eyebrow, its
// alpha banner, its trust table -- and that is right, because "the version is
// correct somewhere on the page" is not the property we want. But it meant this
// gate fetched exactly one URL, so six guide pages and, as of today, the Agent
// Skill page were never compared against anything served. A deploy that dropped
// a page, or served last week's copy of one, looked exactly like success.
//
// Two questions are asked of each additional page, and deliberately not more:
//
//   1. Is the page the host serves actually THAT page? The first version of
//      this asked only whether the response was 200, and that assertion could
//      never have fired: this host answers 200 with the LANDING PAGE for any
//      unknown path. Measured, not assumed -- `/zz-no-existe-nada` returns 200
//      and the landing page's own title.
//
//      A soft 404 is worse than a hard one here, because it means every guide
//      URL could stop being served and a status check would see nothing wrong.
//      So the assertion is on the `<title>`: the served title must equal the
//      one in our copy of that file. That catches the soft 404 and a page
//      replaced by a different page, and it is exact rather than heuristic.
//   2. Do the version strings on it match the version strings on OUR copy of
//      the same page? Not "is every version the current one" -- that was the
//      first attempt and it was wrong on its first run against production. It
//      flagged `/guides/private-file-uploads` for serving `0.10.0`, which is
//      correct: the page says direct upload exists "as of `0.10.0`", a dated
//      claim that stays true. Asking whether a number is CURRENT needs the
//      dating logic that `check:versions` already owns, and duplicating that
//      here would be a second, worse copy of it.
//
//      Comparing the served set against the local set needs none of it, and it
//      is the sharper question anyway: a stale deploy serves a version string
//      our file does not have, whatever the prose around it says.
//
// What it does NOT do is compare the served bytes to the tree. A host that
// appends a trailing newline or injects anything at all would fail that, and a
// gate that goes red for a non-defect stops being read.
{
  const pages = execFileSync('git', ['ls-files', '-z', '--', 'web'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((f) => f.endsWith('.html'))
    .map((f) => ({ file: f, slug: f.replace(/^web\//, '').replace(/\.html$/, '') }))
    .filter((p) => p.slug !== 'index') // already fetched above, with the extractors
    .map((p) => ({
      ...p,
      slug: p.slug.endsWith('/index') ? `${p.slug.slice(0, -'/index'.length)}/` : p.slug,
    }));

  const origin = url.replace(/\/$/, '');
  const VERSION_RE = /\bv?(0\.\d+\.\d+)\b/g;
  const versionsIn = (s) => new Set([...s.matchAll(VERSION_RE)].map((m) => m[1]));

  livePages = pages.length;
  for (const { file, slug } of pages) {
    const pageUrl = `${origin}/${slug}`;
    let body;
    try {
      const res = await fetch(pageUrl, { headers: { 'user-agent': 'filelayer-check-live-site' } });
      if (!res.ok) {
        problems.push(
          `${pageUrl} answered ${res.status}. It is a tracked page and it is in sitemap.xml, ` +
            'so this is a 404 we are pointing crawlers at.',
        );
        continue;
      }
      body = await res.text();
    } catch (e) {
      problems.push(`${pageUrl} could not be reached: ${e.message}`);
      continue;
    }
    const local = readFileSync(join(ROOT, file), 'utf8');
    const titleOf = (s) => (/<title>([^<]*)<\/title>/i.exec(s) ?? [, null])[1];
    const ourTitle = titleOf(local);
    const servedTitle = titleOf(body);
    if (ourTitle !== null && servedTitle !== ourTitle) {
      problems.push(
        `${pageUrl} serves a page titled ${JSON.stringify(servedTitle)}; ${file} is titled ` +
          `${JSON.stringify(ourTitle)}. This host answers 200 with the landing page for ` +
          'any unknown path, so a title mismatch is how a missing page looks here.',
      );
      continue;
    }

    const ours = versionsIn(local);
    const extra = [...versionsIn(body)].filter((v) => !ours.has(v));
    const missing = [...ours].filter((v) => !versionsIn(body).has(v));
    if (extra.length || missing.length) {
      problems.push(
        `${pageUrl} does not carry the same version strings as ${file}.` +
          (extra.length ? ` Served but not ours: ${extra.join(', ')}.` : '') +
          (missing.length ? ` Ours but not served: ${missing.join(', ')}.` : '') +
          ' A served page naming a version our file does not is a stale deploy.',
      );
    }
  }
}

if (problems.length) {
  console.error(`\ncheck-live-site: FAILED against ${url}\n`);
  for (const p of problems) console.error(`  - ${p}`);
  console.error(
    `\n  ${problems.length} problem(s). This repository says version ${want.version}, ` +
      `${want.tests} tests, ${want.suites} suites.\n` +
      '  The deploy tracks `main`, so a push precedes the served page by a minute or\n' +
      '  two and this gate runs nightly rather than on push. (It said "deploys are\n' +
      '  manual" until 11 October 2026, when the Agent Skill page answered 200 minutes\n' +
      '  after being pushed and settled it. web/README.md had the right version of this\n' +
      '  fact and this message had the wrong one.)\n' +
      '  A correct file and a stale page are two different things, and only this\n' +
      '  check can tell them apart.\n',
  );
  process.exit(1);
}

console.log(
  // The page count is in here because it was not, and this gate fetched one
  // URL while printing a sentence that read like it had checked the site.
  // No test counts since the trust table left the home (17 Dec 2026): this printed "undefined tests" until 27 Dec.
  `check-live-site: clean. ${url} serves filelayer ${want.version} and @filelayer/core ${want.core} ` +
    `on all ${extractors.length} surfaces that state them, and ${livePages} further page(s) serve their own ` +
    'title and the same version strings as our copies.',
);
