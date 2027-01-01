#!/usr/bin/env node
/**
 * Fail the build if the website in `web/` is broken, misleading, or points a
 * reader at something that is not there.
 *
 *   node tools/check-web.mjs               # check, exit 1 on a hit
 *   node tools/check-web.mjs --list        # every link found, and where it goes
 *   node tools/check-web.mjs --self-test   # the negative controls only
 *
 * -----------------------------------------------------------------------------
 * WHY THIS EXISTS
 * -----------------------------------------------------------------------------
 *
 * The site's whole argument is that it is accurate. A landing page that links to
 * `docs/QUICKSTART.md#6-going-to-production` after §6 was renumbered is not a
 * cosmetic defect here -- it is the same class of error as a stale version
 * stamp, on the surface with the widest audience.
 *
 * The load-bearing check is REPO LINKS: every `github.com/filelayer/filelayer/
 * blob/main/<path>` URL is resolved against the actual working tree, and a link
 * to a file that does not exist fails the build. That catches the failure mode
 * a browser test never would, because GitHub answers 404 with a 200-looking
 * page and nobody clicks every link.
 *
 * The rest is hygiene a reviewer would otherwise have to hold in their head:
 * one h1, no skipped heading levels, alt text on every image, the meta tags a
 * social preview needs, and no content that only exists once JavaScript runs.
 *
 * WHAT THIS DOES NOT CHECK. Whether the copy is true. That is what
 * check-version-claims.mjs, check-internal-language.mjs and human review are
 * for. A page can pass every assertion here and still overclaim.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The start pages, /start/<channel>, copies of one guide (see the canonical check).
const START_PAGE = /^web\/start\/[a-z0-9-]+\.html$/;
const START_GUIDE = 'guides/add-file-uploads';
// The versions a page footer names (see "the footer names the current version").
const A1_VERSION = JSON.parse(readFileSync(join(ROOT, 'docs/a1-guides/spec/filelayer.json'), 'utf8')).version;
const CORE_VERSION = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).version;
const WEB = join(ROOT, 'web');
const PAGE = join(WEB, 'index.html');

const problems = [];
const fail = (where, msg) => problems.push(`${where}: ${msg}`);

if (!existsSync(PAGE)) {
  console.error('check-web: web/index.html is missing.');
  process.exit(1);
}
const html = readFileSync(PAGE, 'utf8');
const lineOf = (i) => html.slice(0, i).split('\n').length;
const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

// -----------------------------------------------------------------------------
// EVERY PAGE, NOT JUST THE ONE SOMEBODY REMEMBERED
// -----------------------------------------------------------------------------
//
// This gate read `web/index.html` and nothing else. That was right when the
// site was one file. It stopped being right on 5 October 2026, when five
// generated guide pages shipped carrying their own titles, descriptions,
// canonicals, Open Graph tags and JSON-LD — none of which any gate looked at.
// The commit that added them said so as a known gap, which is better than
// silence and is not a substitute for checking.
//
// Registration is not coverage, once more and at the level of a filename: a
// check hard-coded to one path reports clean on every path it does not open.
// Sections 1 to 3 apply to any HTML page and now run over all of them.
// Sections 4 and 5 are about the site as a whole and stay where they were.
function checkPage(page, html) {
  const lineOf = (i) => html.slice(0, i).split('\n').length;

  // -----------------------------------------------------------------------------
  // 1. Document shape
  // -----------------------------------------------------------------------------
  if (!/^<!doctype html>/i.test(html.trim())) fail(page, 'no doctype on the first line');
  if (!/<html[^>]+lang="[a-z-]+"/i.test(html)) fail(page, '<html> has no lang attribute (screen readers need it)');
  if (!/<meta charset="utf-8">/i.test(html)) fail(page, 'no <meta charset>');
  if (!/name="viewport"/i.test(html)) fail(page, 'no viewport meta — the page will not be responsive on a phone');

  const h1s = [...html.matchAll(/<h1[\s>]/gi)];
  if (h1s.length !== 1) fail(page, `expected exactly 1 <h1>, found ${h1s.length}`);

  // MARKUP THAT ESCAPED INTO THE PROSE.
  //
  // `&lt;!--` is an HTML comment that was escaped instead of dropped, so the
  // reader sees `<!-- ... -->` as a paragraph. That is what every guide page
  // did with its `<!-- doccheck-setup ... -->` block from the day the pages
  // went live until 7 October 2026 -- internal tooling vocabulary, published,
  // on five pages, caught by nothing. It was caught by reading the page, which
  // is the check this file exists to stop depending on.
  //
  // Deliberately not limited to `doccheck`: the defect is escaped markup
  // reaching the reader, and the next one will have a different marker in it.
  for (const m of html.matchAll(/&lt;!--/g)) {
    fail(
      `${page}:${lineOf(m.index)}`,
      'an HTML comment was escaped into visible text rather than dropped. The reader sees ' +
        '`<!-- ... -->` as a paragraph. A comment is invisible by definition.',
    );
  }

  // Heading order: never skip a level on the way down.
  const heads = [...html.matchAll(/<h([1-6])[\s>]/gi)].map((m) => ({ level: +m[1], line: lineOf(m.index) }));
  for (let i = 1; i < heads.length; i++) {
  const jump = heads[i].level - heads[i - 1].level;
  if (jump > 1) fail(`${page}:${heads[i].line}`, `heading jumps h${heads[i - 1].level} → h${heads[i].level}`);
  }

  // Every image needs alt text. (None today; this is the guard for the first one added.)
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
  if (!/\balt=/.test(m[0])) fail(`${page}:${lineOf(m.index)}`, `<img> without alt: ${m[0].slice(0, 70)}`);
  }

  // THE FOOTER NAMES THE CURRENT VERSION. A page footer that states the licence
  // names filelayer at the version the A1 pages are pinned to
  // (docs/a1-guides/spec/filelayer.json), and @filelayer/core, if it names it,
  // at the version in packages/core/package.json. "0.37.3, alpha" stood on
  // every page after filelayer 1.0.0-alpha.2 was the current release.
  for (const m of html.matchAll(/<p class="fine">\s*([^<]*?)\. Apache-2\.0, with a patent grant\./g)) {
    const names = m[1];
    const want = `filelayer ${A1_VERSION}`;
    if (!names.startsWith(want)) fail(`${page}:${lineOf(m.index)}`, `the footer says "${names}"; it must name ${want} first`);
    const core = /@filelayer\/core ([\w.-]+)/.exec(names);
    if (core && core[1] !== CORE_VERSION) fail(`${page}:${lineOf(m.index)}`, `the footer names @filelayer/core ${core[1]}, not ${CORE_VERSION}`);
    if (/,\s*alpha\b/.test(names)) fail(`${page}:${lineOf(m.index)}`, 'the footer calls a version "alpha" on its own; the version string says what it is');
  }

  // Content must not depend on JavaScript: AI crawlers do not reliably run it.
  // ONE EXCEPTION, the price calculator (D105): /pricing loads its own
  // /pricing-calculator.js, which only adds the estimate form. Every price and
  // unit example is in the HTML, the page says what works without it in a
  // <noscript>, and tools/build-pricing.mjs keeps the script free of figures.
  const CALCULATOR = '<script type="module" src="/pricing-calculator.js"></script>';
  for (const m of html.matchAll(/<script\b(?![^>]*type="application\/ld\+json")[^>]*>/gi)) {
  if (page === 'web/pricing.html' && html.slice(m.index, m.index + CALCULATOR.length) === CALCULATOR && /<noscript>/.test(html) && existsSync(join(ROOT, 'web/pricing-calculator.js'))) continue;
  fail(`${page}:${lineOf(m.index)}`, 'a <script> other than JSON-LD — content must render without JavaScript');
  }
  for (const m of html.matchAll(/\son(click|load|error|mouseover)=/gi)) {
  fail(`${page}:${lineOf(m.index)}`, `inline event handler ${m[1]} — same reason`);
  }

  // -----------------------------------------------------------------------------
  // 2. The meta a search result and a social preview actually need
  // -----------------------------------------------------------------------------
  const meta = (re, label, { min = 1, max = Infinity } = {}) => {
  const m = html.match(re);
  if (!m) return fail(page, `missing ${label}`);
  const v = m[1].trim();
  if (v.length < min) fail(page, `${label} is too short (${v.length} chars)`);
  if (v.length > max) fail(page, `${label} is ${v.length} chars; search results truncate around ${max}`);
  return v;
  };

  meta(/<title>([^<]+)<\/title>/i, '<title>', { min: 10, max: 70 });
  meta(/<meta name="description" content="([^"]+)"/i, 'meta description', { min: 70, max: 320 });
  meta(/<link rel="canonical" href="([^"]+)"/i, 'canonical link');

  for (const tag of ['og:type', 'og:url', 'og:title', 'og:description', 'og:image', 'og:image:alt']) {
  if (!new RegExp(`property="${tag}"`).test(html)) fail(page, `missing ${tag}`);
  }
  for (const tag of ['twitter:card', 'twitter:title', 'twitter:description', 'twitter:image']) {
  if (!new RegExp(`name="${tag}"`).test(html)) fail(page, `missing ${tag}`);
  }

  // The structured data must parse, and must not claim a rating we do not have.
  const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
  if (!ld) fail(page, 'no JSON-LD block');
  else {
  try {
    const obj = JSON.parse(ld[1]);
    for (const banned of ldClaims(obj))
      fail(page, `JSON-LD contains "${banned}" — we have no ratings, reviews or price, and inventing them is the one thing that would destroy this page's argument`);
    // A page that describes filelayer (the home, since 17 December 2026, and
    // the A1 guides) names the release the A1 pages are pinned to; one that
    // describes @filelayer/core names that package's version.
    // The package is the alternateName, as on the A1 guides (check-guide-api
    // reads the same field). A page about Filelayer has to name it (N150).
    if (/^filelayer$/i.test(obj.name ?? '') && !obj.alternateName)
      fail(page, 'JSON-LD names Filelayer but has no alternateName; say which package the page is stamped for');
    const a1 = obj.alternateName === 'filelayer';
    const want = a1 ? A1_VERSION : CORE_VERSION;
    const source = a1 ? 'docs/a1-guides/spec/filelayer.json' : 'packages/core/package.json';
    if (obj.softwareVersion && obj.softwareVersion !== want)
      fail(page, `JSON-LD softwareVersion is ${obj.softwareVersion}; ${source} says ${want}`);
  } catch (e) {
    fail(page, `JSON-LD does not parse: ${e.message}`);
  }
  }

  // -----------------------------------------------------------------------------
  // 3. Links — the load-bearing part
  // -----------------------------------------------------------------------------
  // `[^"#\s<]` rather than `[^"#\s]`: these URLs also appear as plain text inside
  // <code> blocks, and without excluding `<` the match swallows the closing tag.
  const REPO_BLOB = /https:\/\/github\.com\/filelayer\/filelayer\/(blob|tree)\/main\/([^"#\s<]+)(#[^"\s<]*)?/g;
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const links = [];

  for (const m of html.matchAll(/href="([^"]+)"/g)) {
  const href = m[1];
  const line = lineOf(m.index);
  links.push({ href, line });

  if (href.startsWith('#')) {
    const id = href.slice(1);
    if (id && !ids.has(id)) fail(`${page}:${line}`, `anchor ${href} has no matching id on the page`);
  } else if (href.startsWith('./') || href.startsWith('/')) {
    if (href === '/') continue; // the brand link
    const rel = href.replace(/^\.?\//, '').split(/[?#]/)[0];
    // RESOLVE THE WAY THE HOST RESOLVES, not the way the filesystem does. The
    // guide pages are linked as clean URLs (`/guides/private-file-uploads`),
    // and the static host answers those from `<path>.html` and a trailing
    // slash from `<path>/index.html`. Checking only for the literal path would
    // fail every one of them, and "fix" it by putting `.html` in URLs that are
    // also the canonical URLs in the sitemap and the JSON-LD.
    //
    // The three candidates below were not assumed. On 5 October 2026
    // `https://filelayer.dev/index` was requested and the host served
    // `index.html` and canonicalised the URL to `/`, which is the behaviour
    // this encodes. If the site ever moves to a host that serves paths
    // literally, this check goes green while the links 404, so the candidate
    // list is the thing to re-verify on a move.
    const candidates = rel.endsWith('/') || rel === ''
      ? [join(rel, 'index.html')]
      : [rel, `${rel}.html`, join(rel, 'index.html')];
    const hit = candidates.find((c) => existsSync(join(WEB, c)));
    if (!hit) {
      fail(
        `${page}:${line}`,
        `relative link ${href} does not resolve in web/ (tried ${candidates.join(', ')})`,
      );
      continue;
    }

    // AND THE FRAGMENT, ON THE PAGE IT LANDS ON.
    //
    // A same-page `#id` was checked from the first version of this gate. A
    // CROSS-page one -- `/quickstart#0-install` -- had its fragment stripped
    // before the lookup and was never examined, so the half of the link that
    // decides where the reader ends up was the half nothing read. It cost
    // nothing while every deep link pointed at GitHub; it started costing on
    // 17 October 2026, when the landing page's two most prominent buttons
    // became deep links into a page on this site.
    //
    // A wrong fragment does not 404. The browser serves the page and scrolls
    // nowhere, which is the failure mode a reader reports as "the link is
    // broken" and a maintainer cannot reproduce.
    const frag = (href.split('#')[1] ?? '').split('?')[0];
    if (frag) {
      const target = readFileSync(join(WEB, hit), 'utf8');
      const has = new Set([...target.matchAll(/\bid="([^"]+)"/g)].map((x) => x[1]));
      if (!has.has(frag))
        fail(`${page}:${line}`, `links to ${href}, and web/${hit} has no id="${frag}"`);
    }
  }
  }

  // Repo links must point at files that exist in this working tree.
  let repoLinks = 0;
  for (const m of html.matchAll(REPO_BLOB)) {
  repoLinks++;
  const target = decodeURIComponent(m[2]);
  const line = lineOf(m.index);
  if (!existsSync(join(ROOT, target)))
    fail(`${page}:${line}`, `links to ${target}, which does not exist in this repository`);
  }
  if (repoLinks === 0) fail(page, 'no links into the repository at all — the page cannot hand off');

  // A GitHub anchor is derived from the heading text; a stale one lands at the top
  // of a long file and silently loses the reader. Check the ones we can.
  for (const m of html.matchAll(REPO_BLOB)) {
  const [, , target, hash] = m;
  if (!hash) continue;
  const path = join(ROOT, decodeURIComponent(target));
  if (!existsSync(path) || !/\.md$/.test(target)) continue;
  const slugs = new Set(
    readFileSync(path, 'utf8')
      .split('\n')
      .filter((l) => /^#{1,6}\s/.test(l))
      .map((l) =>
        l.replace(/^#{1,6}\s+/, '').toLowerCase()
          .replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-'),
      ),
  );
  const want = hash.slice(1).toLowerCase();
  if (!slugs.has(want))
    fail(`${page}:${lineOf(m.index)}`, `anchor ${hash} not found in ${target} (headings moved?)`);
  }
  return { ids, links, repoLinks };
}

// The landing page plus everything generated under web/guides/. Discovered
// rather than listed, so a sixth guide is covered the moment it is built.
// Discovered over what git TRACKS, not over the directory. The distinction is
// small here and it points the same way as everything else today: a guide
// generated but never committed would be validated by this gate and would
// never reach the deployed site, so `clean` would be describing a page no
// reader can open. What ships is what is tracked.
// EVERY tracked HTML page under web/, which is one step further than the
// comment above had gone. That comment says "not just the one somebody
// remembered" and the code then named `web/index.html` and the `guides`
// directory -- so a page added anywhere else under web/ was still invisible,
// and the gate would still have printed clean. Discovering the whole tree
// closes the filename hole instead of widening it by one directory.
const PAGES = execFileSync('git', ['ls-files', '-z', '--', 'web'], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\0')
  .filter((f) => f.endsWith('.html'))
  .sort()
  .map((f) => [f, join(ROOT, f)]);

if (!PAGES.some(([label]) => label === 'web/index.html')) {
  fail('web/index.html', 'not tracked. The landing page is the one page this site cannot be missing.');
}
// The landing page's own figures feed the sections below and the summary; the
// guide pages are checked and their totals added. One number for the whole
// site, because "48 links checked" that silently meant one page was the thing
// this refactor exists to stop.
let ids = new Set();
let links = [];
let repoLinks = 0;
for (const [label, file] of PAGES) {
  const r = checkPage(label, readFileSync(file, 'utf8'));
  if (label === 'web/index.html') ids = r.ids;
  links = links.concat(r.links);
  repoLinks += r.repoLinks;
}

// -----------------------------------------------------------------------------
// 3b. No orphans — a page nothing links to
// -----------------------------------------------------------------------------
//
// Everything above asks whether the links on a page reach something. This asks
// the reverse, and nothing did: whether anything reaches the PAGE. A page can
// be well-formed, correctly described, listed in the sitemap, swept for stale
// versions, and unreachable by anybody who did not already have the URL.
//
// Written because `web/skill.html` was exactly that for about ten minutes, and
// the only thing that noticed was its author remembering. A crawler would have
// found it through the sitemap and a reader never would.
//
// The landing page is exempt by definition: it is what the links come FROM.
{
  const linkedTo = new Set();
  for (const [, file] of PAGES) {
    const html = readFileSync(file, 'utf8');
    for (const m of html.matchAll(/href="(\/[^"#?]*)/g)) {
      let p = m[1];
      if (p.endsWith('/')) p += 'index.html';
      else if (!/\.[a-z0-9]+$/i.test(p)) p += '.html';
      linkedTo.add(`web${p}`);
    }
  }
  for (const [label] of PAGES) {
    if (label === 'web/index.html') continue;
    // The not-found page is reached by a URL that does not exist; linking to it
    // would make it a page.
    if (label === 'web/404.html') continue;
    // A start page (/start/<channel>, built by tools/build-guides.mjs) is
    // reached from a post somewhere else, which is its whole purpose; a reader
    // browsing the site reaches the same text at the guide it copies.
    if (START_PAGE.test(label)) continue;
    if (!linkedTo.has(label)) {
      fail(
        label,
        'no other page on this site links to it. It is in the sitemap and reachable by ' +
          'URL, and a reader browsing the site cannot get to it. Link it from the ' +
          'masthead, the footer, or a page it belongs under -- or delete it.',
      );
    }
  }
}

// -----------------------------------------------------------------------------
// 3c. A missing page is a 404, not the homepage
// -----------------------------------------------------------------------------
//
// Cloudflare Pages treats a site with no top-level 404.html as a single-page
// application and answers EVERY unknown path with index.html and a 200. Until
// 3 November 2026 that was this site: /no-such-page returned the homepage, which
// a search engine reads as a soft 404, which hides every broken link, and which
// makes "the new page answers 200" true of a page that was never deployed.
// The fix is a file, so the guard is that the file exists and asks not to be
// indexed. Whether the deployed site honours it is `npm run live:pages`.
{
  const nf = join(WEB, '404.html');
  if (!existsSync(nf)) {
    fail('web/404.html', 'missing. Without it Cloudflare Pages serves the homepage with a 200 for every unknown path (a soft 404).');
  } else if (!/<meta name="robots" content="noindex"/i.test(readFileSync(nf, 'utf8'))) {
    fail('web/404.html', 'must carry <meta name="robots" content="noindex">: a not-found page is not content.');
  }
}

// -----------------------------------------------------------------------------
// 3d. No placeholder ships
// -----------------------------------------------------------------------------
//
// The pricing page was drafted before its checkout links, its addresses and its
// terms existed, with markers where they would go. A marker that reaches the
// site is a buy button that goes nowhere or an address that bounces, on the one
// page where that costs money. So no tracked page may carry one: a
// PENDING-... token, a #...-pending anchor, or a [LEGAL ...] / [TODO ...] note.
for (const [label, file] of PAGES) {
  const html = readFileSync(file, 'utf8');
  const m = /PENDING-[A-Z-]+|#[a-z-]+-pending\b|\[(?:LEGAL|TODO)\b/.exec(html);
  if (m) fail(label, `placeholder "${m[0]}" would ship. Replace it with the real value before this page is published.`);
}

// -----------------------------------------------------------------------------
// 4. Companion files
// -----------------------------------------------------------------------------
for (const f of ['styles.css', 'robots.txt', 'sitemap.xml', 'og.png']) {
  if (!existsSync(join(WEB, f))) fail(`web/${f}`, 'missing');
}

// The OG card must actually be 1200x630. A social preview at the wrong aspect
// ratio is cropped by every platform differently, and nobody notices until the
// first shared link looks wrong. Read the PNG IHDR rather than trusting a
// filename. (8-byte signature, then a 4-byte length, "IHDR", width, height.)
if (existsSync(join(WEB, 'og.png'))) {
  const png = readFileSync(join(WEB, 'og.png'));
  if (png.subarray(12, 16).toString() !== 'IHDR') fail('web/og.png', 'not a PNG');
  else {
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    if (w !== 1200 || h !== 630) fail('web/og.png', `is ${w}x${h}; Open Graph wants 1200x630`);
  }
}

// EVERY PAGE'S CANONICAL IS ITS OWN URL, AND EVERY PAGE IS IN THE SITEMAP.
//
// Except a start page, /start/<channel> (24 Dec 2026): the Managed start guide
// again, under an address only one channel's posts link to, so the site can
// tell which post brought a reader without a tracking parameter. Its canonical
// is the guide, it asks not to be indexed and it is in no sitemap, all three or
// it fails: a start page that kept its own canonical, or went into the
// sitemap, would compete with the guide in a search. tools/build-guides.mjs
// --check holds its text to the guide's, byte for byte, but for the noindex.
//
// Added for the blog (D070, 21 Nov 2026): an article published here first and
// copied elsewhere relies on this page's canonical pointing at this page. A
// canonical copied from a template, or pointing at another page, would hand
// the original to the copy. The URL is derived from the path the same way the
// host serves it and the sitemap lists it: `x.html` is `/x`, `dir/index.html`
// is `/dir/`. The not-found page is the one page not in the sitemap.
{
  const sitemapXml = existsSync(join(WEB, 'sitemap.xml')) ? readFileSync(join(WEB, 'sitemap.xml'), 'utf8') : '';
  const locs = new Set([...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  const root = [...locs].find((u) => /^https:\/\/[^/]+\/$/.test(u));
  if (!root) fail('web/sitemap.xml', 'has no root URL to derive canonical URLs from');
  else {
    for (const [label, file] of PAGES) {
      const html = readFileSync(file, 'utf8');
      const path = label.replace(/^web\//, '').replace(/\.html$/, '');
      const want = path === 'index' ? root : path.endsWith('/index') ? `${root}${path.slice(0, -'/index'.length)}/` : `${root}${path}`;
      const got = /<link rel="canonical" href="([^"]+)"/i.exec(html)?.[1];
      if (START_PAGE.test(label)) {
        const guide = `${root}${START_GUIDE}`;
        if (got !== guide) fail(label, `a start page's canonical must be the guide it copies, ${guide}; it is ${got ?? 'missing'}`);
        if (!/<meta name="robots" content="noindex"/i.test(html)) fail(label, 'a start page must ask not to be indexed');
        if (locs.has(want)) fail(label, `${want} is in web/sitemap.xml, and a start page asks not to be indexed`);
        continue;
      }
      if (got && got !== want) fail(label, `canonical is ${got}; this page is served at ${want}`);
      // A fixed version of a legal text (tools/legal-versions.mjs) is linked from
      // the page in force and asks not to be indexed, so it is in no sitemap.
      // Both or neither: a noindex on any other page would hide it unnoticed.
      const fixedVersion = /^web\/managed\/[a-z-]+-v\d+\.html$/.test(label);
      const hidden = /<meta name="robots" content="noindex"/i.test(html);
      if (fixedVersion !== hidden && label !== 'web/404.html') fail(label, fixedVersion ? 'a fixed version of a legal text must ask not to be indexed' : 'asks not to be indexed; only the not-found page and the fixed versions of a legal text do');
      if (fixedVersion) { if (locs.has(want)) fail(label, `${want} is in web/sitemap.xml, and the page asks not to be indexed`); continue; }
      if (label !== 'web/404.html' && !locs.has(want)) fail(label, `${want} is not in web/sitemap.xml. Run \`npm run build:guides\` after tracking the page.`);
    }
  }
}

// The domain must be identical in the canonical link, the OG/Twitter URLs, the
// sitemap and robots.txt. A canonical pointing one way and a sitemap another is
// invisible in a browser and expensive in an index. `tools/set-site-domain.mjs`
// changes all of them at once; this is what stops a partial edit shipping.
// Hosts that are not the site's are named below. stackblitz.com joined on
// 31 December 2026, when the home page linked the in-browser example: without
// it the link read as a second own domain and the check failed on a correct
// page, so the list grows by the one host and the rule itself is unchanged.
// The list matches whole hosts, with or without www. Until 31 December 2026 it
// matched any host that merely contained one of the names, so a second own
// domain such as github-filelayer.dev or npmjs.filelayer.dev was taken for a
// third party and the disagreement it should have caught passed unseen.
const OWN_HOST = /https:\/\/([a-z0-9.-]+\.[a-z]{2,})\//g;
const thirdParty = /^(?:www\.)?(?:github\.com|npmjs\.com|apache\.org|schema\.org|sitemaps\.org|w3\.org|stackblitz\.com)$/;
// The Managed panel, app.filelayer.dev, is the service's and not the site's
// (1 January 2027, when the home page linked its sign-up page). It is allowed
// as that exact host and only as the href of an <a>; in a src, a <link> (a
// stylesheet, a preload),
// a script or any other place it still counts as a second own domain, and so
// does any other subdomain.
const PANEL_LINK = /(<a\b[^>]*?\s)href="https:\/\/app\.filelayer\.dev\//g;
const ownHosts = (texts) => {
  const found = new Set();
  for (const text of texts) {
    for (const m of text.replace(PANEL_LINK, '$1href="/').matchAll(OWN_HOST)) {
      if (!thirdParty.test(m[1])) found.add(m[1]);
    }
  }
  return found;
};
const hosts = ownHosts(['index.html', 'robots.txt', 'sitemap.xml'].filter((f) => existsSync(join(WEB, f))).map((f) => readFileSync(join(WEB, f), 'utf8')));
if (hosts.size > 1)
  fail('web/', `the site's own domain disagrees across files: ${[...hosts].join(', ')} — run tools/set-site-domain.mjs`);
if (hosts.size === 0) fail('web/', 'no canonical domain found at all');
const robots = existsSync(join(WEB, 'robots.txt')) ? readFileSync(join(WEB, 'robots.txt'), 'utf8') : '';
if (/^\s*Disallow:\s*\/\s*$/m.test(robots))
  fail('web/robots.txt', 'Disallow: / — this blocks the entire distribution channel');
for (const bot of ['GPTBot', 'ClaudeBot', 'Bingbot']) {
  if (!robots.includes(bot)) fail('web/robots.txt', `${bot} is not named; being retrievable by models is the point`);
}

// -----------------------------------------------------------------------------
// 5. Countable claims about the repository
// -----------------------------------------------------------------------------
// THE DEFECT THIS EXISTS TO PREVENT. The page said "All five run from the
// repository with one command each". There are four examples and four
// `example:*` scripts. The fifth rung of the ladder -- lifecycle and audit --
// is illustrated in prose and demonstrated inside the vault example; it has no
// command of its own. Nobody noticed, because no gate counted and the sentence
// had been true of an earlier plan.
//
// check-version-claims.mjs already stops a version or test count from drifting.
// This is the same class of defect one field over: a number about the repository
// stated on a page whose entire argument is that its numbers are checkable. The
// cheapest permanent fix is to make the page unable to name a count that the
// repository does not have.
//
// The rule: every example the page says runs with a command must have that
// command, and any count the page attaches to the examples must be the real one.
const exampleScripts = Object.keys(rootPkg.scripts ?? {}).filter((k) => k.startsWith('example:'));
const exampleDirs = existsSync(join(ROOT, 'examples'))
  ? readdirSync(join(ROOT, 'examples'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  : [];

if (exampleDirs.length !== exampleScripts.length)
  fail(
    'package.json',
    `examples/ holds ${exampleDirs.length} director(ies) (${exampleDirs.join(', ')}) but there are ` +
      `${exampleScripts.length} example:* script(s) (${exampleScripts.join(', ')}). An example nobody can ` +
      `run with one command is an example the site must not claim runs with one command.`,
  );

// "Tiers 1 to 3 each run ... with one command" -> example:tier1..3 must exist.
const tierRange = html.match(/Tiers?\s+(\d)\s+to\s+(\d)\s+each run/i);
if (tierRange) {
  for (let t = Number(tierRange[1]); t <= Number(tierRange[2]); t++) {
    if (!exampleScripts.includes(`example:tier${t}`))
      fail(
        'web/index.html',
        `claims tiers ${tierRange[1]}–${tierRange[2]} each run with one command, but there is no ` +
          `\`example:tier${t}\` script. Present: ${exampleScripts.join(', ')}`,
      );
  }
}

// Any spelled-out or numeric count attached to the examples must be the real one.
const WORD_NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT_CLAIM = /\b(?:all|every)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:of\s+them\s+)?run\b/gi;
for (const m of html.matchAll(COUNT_CLAIM)) {
  const claimed = WORD_NUMBERS[m[1].toLowerCase()] ?? Number(m[1]);
  if (claimed !== exampleScripts.length)
    fail(
      `web/index.html:${lineOf(m.index)}`,
      `says "${m[0]}" — that is ${claimed} runnable examples, and the repository has ` +
        `${exampleScripts.length} (${exampleScripts.join(', ')}).`,
    );
}

// A rating, a review or a price claimed in JSON-LD: a property or a type, at any
// depth. Until 30 December 2026 this was a substring search of the whole block,
// so a post titled "Presigned URLs pass the demo and fail the security review"
// failed the build for the word in its headline while claiming nothing. The
// claim is a property or a @type, so that is what is read; text is not.
function ldClaims(obj) {
  // Properties that carry a rating, a review or a price. Types are read by what
  // they end in, so a subtype (UserReview, CriticReview, AggregateOffer) and a
  // type written as a URL (https://schema.org/Review) are caught without a list
  // that the next subtype would be missing from. A query, then any trailing
  // slash, hash, colon or space, is dropped first (a hash inside is a separator:
  // goodrelations/v1#Offer is an Offer):
  // "http://schema.org/AggregateRating/" left an empty last segment and passed,
  // and "https://schema.org/Review/?x=1" left "?x=1" (30 December 2026).
  const KEYS = ['aggregaterating', 'review', 'reviews', 'reviewrating', 'ratingvalue', 'offers', 'price', 'pricespecification'];
  const TYPE_END = /(review|rating|offer)$/;
  const found = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    for (const [k, x] of Object.entries(v)) {
      if (KEYS.includes(k.toLowerCase())) found.add(k);
      if (k === '@type')
        for (const t of [x].flat())
          if (typeof t === 'string' && TYPE_END.test(t.replace(/\?.*$/s, '').replace(/[/#:\s]+$/, '').split(/[/#:]/).pop().toLowerCase())) found.add(`@type ${t}`);
      walk(x);
    }
  };
  walk(obj);
  return [...found];
}

// -----------------------------------------------------------------------------
// 5b. web/_redirects — each retired address goes to a page that is served
// -----------------------------------------------------------------------------
// Cloudflare Pages reads this file from the published folder. A rule whose
// target is not a page sends the reader from one 404 to another, and a rule
// whose source is still a page never fires (the file wins). Neither shows in a
// browser test of the pages themselves, so they are checked here, from the
// same file (1 January 2027, when /integrations was added).
/** The file that serves a site path, or null: /a -> a.html, /a/ or /a -> a/index.html. */
const servedFile = (path) => {
  const clean = path.replace(/[#?].*$/, '').replace(/^\//, '');
  const tries = clean === '' ? ['index.html'] : clean.endsWith('/') ? [`${clean}index.html`] : [clean, `${clean}.html`, `${clean}/index.html`];
  return tries.find((t) => existsSync(join(WEB, t)) && statSync(join(WEB, t)).isFile()) ?? null;
};
const redirectProblems = (text) => {
  const out = [];
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [from, to, code, ...rest] = line.split(/\s+/);
    const at = `web/_redirects:${i + 1}`;
    if (!from?.startsWith('/') || !to?.startsWith('/') || !/^30[12]$/.test(code ?? '') || rest.length) { out.push(`${at}: a rule is "/from /to 301" (or 302), got "${line}"`); continue; }
    if (!servedFile(to)) out.push(`${at}: sends ${from} to ${to}, which is not a page in web/`);
    const shadow = servedFile(from);
    if (shadow) out.push(`${at}: ${from} is still a page (web/${shadow}), so the rule never applies`);
  }
  return out;
};
if (existsSync(join(WEB, '_redirects'))) for (const p of redirectProblems(readFileSync(join(WEB, '_redirects'), 'utf8'))) problems.push(p);

// -----------------------------------------------------------------------------
// 5c. The header — every page has the home page's, link for link
// -----------------------------------------------------------------------------
// The header is copied into each page (the generators and the hand-written
// pages), so a page can drift from it. Each page's <nav class="nav"> must give
// the home page's links, in the same order (1 January 2027, when Managed was
// added to all of them).
const navLinks = (html) => {
  const m = /<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
  return m ? [...m[1].matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map((a) => `${a[1]} ${a[2].trim()}`) : null;
};
const navProblems = (pages, home) => {
  const want = navLinks(home);
  const out = [];
  for (const [file, html] of pages) {
    const got = navLinks(html);
    if (got === null) continue; // a page with no site header (a redirect stub, a feed)
    if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${file}: its header links are ${got.join(', ')}; the home page's are ${want.join(', ')}`);
  }
  return out;
};
const htmlPages = (dir, rel = '') => readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? htmlPages(dir, join(rel, e.name)) : e.name.endsWith('.html') ? [[`web/${join(rel, e.name)}`, readFileSync(join(dir, rel, e.name), 'utf8')]] : []));
const HOME_HTML = readFileSync(join(WEB, 'index.html'), 'utf8');
for (const p of navProblems(htmlPages(WEB), HOME_HTML)) problems.push(p);

// -----------------------------------------------------------------------------
// 6. Negative controls — a gate that cannot fail is not a gate
// -----------------------------------------------------------------------------
const controls = [
  // The JSON-LD claim check: each way of claiming a rating, review or price is
  // caught, and a headline that only uses the word is not.
  ['a JSON-LD review, rating or price', () =>
    [
      { '@type': 'Article', review: { '@type': 'Review' } },
      { '@type': 'SoftwareApplication', aggregateRating: { ratingValue: 5 } },
      { '@type': 'SoftwareApplication', offers: { price: 0 } },
      { '@graph': [{ '@type': ['Thing', 'Review'] }] },
      { '@type': 'Product', Reviews: [] },
      { subjectOf: { '@type': 'UserReview' } },
      { subjectOf: { '@type': 'CriticReview' } },
      { subjectOf: { '@type': 'https://schema.org/Review' } },
      { '@type': 'Product', price: '0' },
      { '@type': 'Product', priceSpecification: { price: 0 } },
      { '@graph': [{ subjectOf: { '@type': 'UserReview' } }] },
      { '@graph': [{ '@type': 'schema:CriticReview' }] },
      { '@type': 'http://schema.org/AggregateRating/' },
      { '@type': 'https://schema.org/Review/?x=1' },
      { '@graph': [{ '@type': 'https://schema.org/Offer?ref=a#b' }] },
      { '@type': 'http://purl.org/goodrelations/v1#Offer' },
      { '@graph': [{ '@type': 'https://schema.org/#Review' }] },
      { '@graph': [{ '@type': 'https://schema.org/Review#' }] },
      { '@graph': [{ '@type': 'Thing', price: 0 }] },
      { '@graph': [{ '@type': 'Thing', reviewRating: { ratingValue: 5 } }] },
    ].every((o) => ldClaims(o).length > 0) &&
    ldClaims({ '@type': 'BlogPosting', headline: 'Presigned URLs pass the demo and fail the security review', description: 'reviews, offers and ratings' }).length === 0],
  ['a repo link to a file that does not exist', () => !existsSync(join(ROOT, 'docs/THIS-FILE-DOES-NOT-EXIST.md'))],
  ['an anchor with no matching id', () => !ids.has('there-is-no-such-section-on-this-page')],
  ['a relative link to a missing asset', () => !existsSync(join(WEB, 'no-such-asset.css'))],
  ['a redirect to a page that is not there', () => redirectProblems('/old /no-such-page 301\n').length === 1],
  ['a redirect from a page that is still served', () => redirectProblems('/pricing /guides/ 301\n').length === 1],
  ['a redirect rule with no status', () => redirectProblems('/old /guides/\n').length === 1],
  ['the panel\'s sign-up linked from the site', () => ownHosts(['<link rel="canonical" href="https://filelayer.dev/"><a href="https://app.filelayer.dev/signup">x</a>']).size === 1],
  ['the panel\'s host in a script', () => ownHosts(['<link rel="canonical" href="https://filelayer.dev/"><script src="https://app.filelayer.dev/x.js"></script>']).size === 2],
  ['another subdomain linked', () => ownHosts(['<link rel="canonical" href="https://filelayer.dev/"><a href="https://admin.filelayer.dev/">x</a>']).size === 2],
  ['the panel\'s host as a stylesheet', () => ownHosts(['<link rel="canonical" href="https://filelayer.dev/"><link rel="stylesheet" href="https://app.filelayer.dev/x.css">']).size === 2],
  ['the panel\'s host as a preload', () => ownHosts(['<link rel="canonical" href="https://filelayer.dev/"><link rel="preload" as="font" href="https://app.filelayer.dev/f.woff2">']).size === 2],
  ['the panel\'s host in text', () => ownHosts(['<link rel="canonical" href="https://filelayer.dev/"><p>https://app.filelayer.dev/signup</p>']).size === 2],
  ['a page whose header leaves out a link', () => navProblems([['web/x.html', HOME_HTML.replace(/<a href="\/pricing">Pricing<\/a>/, '')]], HOME_HTML).length === 1],
  ['a page whose header has its links in another order', () => navProblems([['web/x.html', HOME_HTML.replace(/(<a href="\/guides\/">Guides<\/a>)([\s\S]*?)(<a href="\/pricing">Pricing<\/a>)/, '$3$2$1')]], HOME_HTML).length === 1],
  ['the home page itself', () => navProblems([['web/index.html', HOME_HTML]], HOME_HTML).length === 0],
  ['a correct redirect', () => redirectProblems('# a comment\n/no-such-old-page /guides/ 301\n').length === 0],
  // A COUNT THAT IS WRONG BY CONSTRUCTION.
  //
  // This control used the exact sentence that shipped, "All five run from the
  // repository with one command each", because five was a miscount at the time.
  // Adding a fifth example on 3 October 2026 made that sentence TRUE, the
  // control stopped failing, and the gate reported itself broken -- correctly,
  // and one commit before anyone would have noticed the count check had gone
  // quiet.
  //
  // A control pinned to a historical fact expires when the fact changes. One
  // built from the current count cannot: whatever the real number is, the
  // sentence names one more.
  [
    'a count that does not match the repository',
    () => {
      const wrong = exampleScripts.length + 1;
      const m = /\b(?:all|every)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:of\s+them\s+)?run\b/i.exec(
        `All ${wrong} run from the repository with one command each`,
      );
      return m !== null && (WORD_NUMBERS[m[1].toLowerCase()] ?? Number(m[1])) !== exampleScripts.length;
    },
  ],
];
const controlsPass = controls.every(([, f]) => f());

if (process.argv.includes('--self-test')) {
  console.log(controlsPass ? 'check-web: negative controls passed.' : 'check-web: CONTROLS DID NOT FAIL');
  process.exit(controlsPass ? 0 : 1);
}

if (process.argv.includes('--list')) {
  for (const l of links) console.log(`  web/index.html:${l.line}  ${l.href}`);
}

// -----------------------------------------------------------------------------
if (problems.length) {
  console.error('\ncheck-web: FAILED\n');
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`\n  ${problems.length} problem(s).\n`);
  process.exit(1);
}
if (!controlsPass) {
  console.error('check-web: the negative controls did not fail. The gate is not working.');
  process.exit(1);
}

const files = readdirSync(WEB).length;
console.log(
  `check-web: clean. ${files} file(s) in web/; ${links.length} link(s) checked, ` +
    `${repoLinks} into the repository and all resolving; ${ids.size} anchor target(s); ` +
    `meta, JSON-LD, headings and robots.txt correct; negative controls correct.`,
);
