#!/usr/bin/env node
/**
 * EASY. SECURE. RELIABLE. PORTABLE. EACH WORD ONLY WITH ITS PROOF (D094).
 *
 *     node tools/build-proofs.mjs              # check, exit 1 on any problem
 *     node tools/build-proofs.mjs --write      # rewrite the generated lines from web/proofs.json
 *     node tools/build-proofs.mjs --self-test  # every refusal, seen failing on its own
 *
 * The four words stand beside the category line ("the file layer for SaaS
 * applications"), never in its place, and each links to what proves it. The
 * proofs are data, in web/proofs.json, which the site serves so that an agent
 * can read what backs each word. The line on the home page, in the README and
 * in the package's README is generated from that file, between
 * <!-- proofs:start --> and <!-- proofs:end -->. A word whose proof is not in
 * the file is not generated, so a word without its proof cannot be shown.
 *
 * What this refuses:
 *   - web/proofs.json not naming exactly the four words, in order;
 *   - a word with a link and no evidence, or evidence and no link, or a link
 *     that is not one of its own evidence URLs;
 *   - a proof that is not ours to check: it must be a page of filelayer.dev
 *     (with its #anchor, if any, on that page) or a file in this repository;
 *   - a generated line that differs from what the data renders, or is missing;
 *   - two of the words used as a positioning line anywhere outside a generated
 *     line: the home page, the READMEs, and the guides and blog, which keep the
 *     words of the problem (D094).
 *
 * Whether each proof answers on the live site is checked after a deploy by
 * tools/check-live-pages.mjs, which reads the same file.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const WORDS = ['Easy', 'Secure', 'Reliable', 'Portable'];
export const DATA = 'web/proofs.json';
export const SITE = 'https://filelayer.dev';
export const GH = 'https://github.com/filelayer/filelayer/blob/main/';
export const TARGETS = [
  { file: 'web/index.html', kind: 'html' },
  // Not README.md since 24 December 2026: the proofs line is @filelayer/core's, and the root README
  // stopped being the same text as packages/core/README.md (tools/package-copies.mjs).
  { file: 'packages/core/README.md', kind: 'md' },
];
const START = '<!-- proofs:start -->';
const END = '<!-- proofs:end -->';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export const shown = (data) => data.words.filter((w) => w.href && (w.evidence ?? []).length > 0);

export function render(data, kind) {
  const ws = shown(data);
  if (!ws.length) return '';
  return kind === 'html'
    ? `<p class="proofs">${ws.map((w) => `<a href="${esc(w.href)}">${w.word}.</a>`).join(' ')}</p>`
    : `**${ws.map((w) => `[${w.word}.](${absolute(w.href)})`).join(' ')}**`;
}

// A README is read on GitHub and on npm, where /trust is not filelayer.dev's.
// So the markdown line carries absolute URLs; the home page keeps site paths.
const absolute = (href) => (href.startsWith('/') ? `${SITE}${href}` : href);

export const region = (data, kind) => {
  const r = render(data, kind);
  return `${START}\n${r ? `${r}\n` : ''}${END}`;
};

/**
 * Where a proof URL lives, as a file of this repository, or a reason it is not
 * one we can check. Site paths resolve the way Cloudflare Pages serves web/:
 * /x is web/x.html, /x/ is web/x/index.html.
 */
export function locate(url) {
  const [base, hash = ''] = url.split('#');
  if (base.startsWith(GH)) return { file: base.slice(GH.length), hash, site: false };
  let path = base.startsWith(SITE) ? base.slice(SITE.length) || '/' : base;
  if (!path.startsWith('/')) return { error: 'a proof must be a page of filelayer.dev or a file in this repository' };
  if (path === '/') return { file: 'web/index.html', hash, site: true };
  if (path.endsWith('/')) return { file: `web${path}index.html`, hash, site: true };
  if (/\.[a-z0-9]+$/i.test(path)) return { file: `web${path}`, hash, site: true };
  return { file: `web${path}.html`, hash, site: true };
}

const anchorIn = (text, id) => new RegExp(`\\bid=["']${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(text);

const POSITIONING = new RegExp(`\\b(?:${WORDS.join('|')})\\.\\s+(?:${WORDS.join('|')})\\.`);
const plain = (s) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*/g, '');

/** fsx: { exists(path), read(path), list(dir) } over the repository. */
export function problemsOf(data, fsx) {
  const p = [];
  if (!data || !Array.isArray(data.words) || data.words.map((w) => w.word).join() !== WORDS.join()) {
    p.push(`${DATA} must name exactly ${WORDS.join(', ')}, in that order`);
    return p;
  }
  for (const w of data.words) {
    const ev = w.evidence ?? [];
    if (w.href && !ev.length) p.push(`${DATA}: ${w.word} has a link and no evidence`);
    if (!w.href && ev.length) p.push(`${DATA}: ${w.word} has evidence and no link`);
    if (w.href && ev.length && !ev.some((e) => e.url === w.href)) p.push(`${DATA}: ${w.word} links to ${w.href}, which is not one of its evidence URLs`);
    for (const e of ev) {
      if (!e.url || !e.label) {
        p.push(`${DATA}: ${w.word} has an evidence entry without url and label`);
        continue;
      }
      const at = locate(e.url);
      if (at.error) {
        p.push(`${DATA}: ${w.word}: ${e.url}: ${at.error}`);
        continue;
      }
      if (!fsx.exists(at.file)) {
        p.push(`${DATA}: ${w.word}: ${e.url} resolves to ${at.file}, which does not exist`);
        continue;
      }
      if (at.hash && at.site && !anchorIn(fsx.read(at.file), at.hash)) p.push(`${DATA}: ${w.word}: ${e.url}: ${at.file} has no id="${at.hash}"`);
    }
  }
  for (const t of TARGETS) {
    const text = fsx.read(t.file);
    const a = text.indexOf(START);
    const b = text.indexOf(END);
    if (a < 0 || b < a || text.indexOf(START, a + 1) >= 0) {
      p.push(`${t.file}: needs exactly one generated line between ${START} and ${END}`);
      continue;
    }
    if (text.slice(a, b + END.length) !== region(data, t.kind)) p.push(`${t.file}: the generated line differs from what ${DATA} renders. Run node tools/build-proofs.mjs --write.`);
    const outside = plain(text.slice(0, a) + text.slice(b + END.length));
    if (POSITIONING.test(outside)) p.push(`${t.file}: the four words are used as a positioning line outside the generated one`);
  }
  for (const dir of ['docs/guides', 'blog', 'web/guides', 'web/blog']) {
    for (const f of fsx.list(dir)) {
      if (POSITIONING.test(plain(fsx.read(`${dir}/${f}`)))) p.push(`${dir}/${f}: a guide or article keeps the words of the problem; the four words are not used there (D094)`);
    }
  }
  return p;
}

export function write(data, fsx, save) {
  for (const t of TARGETS) {
    const text = fsx.read(t.file);
    const a = text.indexOf(START);
    const b = text.indexOf(END);
    if (a < 0 || b < a) throw new Error(`${t.file}: no generated line to rewrite; add ${START} and ${END} where it belongs`);
    save(t.file, text.slice(0, a) + region(data, t.kind) + text.slice(b + END.length));
  }
}

const disk = {
  exists: (p) => existsSync(join(ROOT, p)),
  read: (p) => readFileSync(join(ROOT, p), 'utf8'),
  list: (d) => (existsSync(join(ROOT, d)) ? readdirSync(join(ROOT, d)).filter((f) => /\.(md|html)$/.test(f)) : []),
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const data = JSON.parse(disk.read(DATA));

  if (process.argv.includes('--self-test')) {
    // A small repository in memory: two site pages, one with the anchors, and
    // the three targets with their generated lines as the data renders them.
    const pages = {
      'web/trust.html': '<h2 id="security">Security</h2><h2 id="reliability">Reliability</h2>',
      'web/quickstart.html': '<h1 id="quickstart">Quickstart</h1>',
      'docs/MIGRATION.md': '# Migration',
    };
    const full = {
      words: [
        { word: 'Easy', href: '/quickstart', evidence: [{ label: 'One command', url: '/quickstart' }] },
        { word: 'Secure', href: '/trust#security', evidence: [{ label: 'Isolation', url: '/trust#security' }] },
        { word: 'Reliable', href: '/trust#reliability', evidence: [{ label: 'Conformance', url: '/trust#reliability' }] },
        { word: 'Portable', href: `${GH}docs/MIGRATION.md`, evidence: [{ label: 'Migration', url: `${GH}docs/MIGRATION.md` }] },
      ],
    };
    const empty = { words: WORDS.map((word) => ({ word, href: null, evidence: [] })) };
    const repo = (d, edit = {}) => {
      const files = { ...pages };
      for (const t of TARGETS) files[t.file] = `<h1>The file layer for SaaS applications.</h1>\n${region(d, t.kind)}\nmore`;
      files['docs/guides/a.md'] = '# How do I share a file with an expiring link?';
      Object.assign(files, edit);
      return {
        exists: (p) => p in files,
        read: (p) => files[p] ?? '',
        list: (dir) => Object.keys(files).filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
      };
    };
    const w = (i, over) => ({ words: full.words.map((x, j) => (j === i ? { ...x, ...over } : x)) });
    const cases = [
      ['empty, nothing shown', empty, repo(empty), true],
      ['all four with proofs', full, repo(full), true],
      ['two words only', w(2, { href: null, evidence: [] }), repo(w(2, { href: null, evidence: [] })), true],
      ['words out of order', { words: [full.words[1], full.words[0], ...full.words.slice(2)] }, repo(full), false],
      ['a word missing', { words: full.words.slice(0, 3) }, repo(full), false],
      ['a link and no evidence', w(0, { evidence: [] }), repo(w(0, { evidence: [] })), false],
      ['evidence and no link', w(0, { href: null }), repo(w(0, { href: null })), false],
      ['a link that is not its evidence', w(0, { href: '/trust' }), repo(w(0, { href: '/trust' })), false],
      ['a proof page that does not exist', w(0, { href: '/nope', evidence: [{ label: 'x', url: '/nope' }] }), repo(w(0, { href: '/nope', evidence: [{ label: 'x', url: '/nope' }] })), false],
      ['an anchor that is not on the page', w(1, { href: '/trust#nope', evidence: [{ label: 'x', url: '/trust#nope' }] }), repo(w(1, { href: '/trust#nope', evidence: [{ label: 'x', url: '/trust#nope' }] })), false],
      ['a proof somewhere else', w(3, { href: 'https://example.com/p', evidence: [{ label: 'x', url: 'https://example.com/p' }] }), repo(w(3, { href: 'https://example.com/p', evidence: [{ label: 'x', url: 'https://example.com/p' }] })), false],
      ['a repository file that does not exist', w(3, { href: `${GH}nope.md`, evidence: [{ label: 'x', url: `${GH}nope.md` }] }), repo(w(3, { href: `${GH}nope.md`, evidence: [{ label: 'x', url: `${GH}nope.md` }] })), false],
      ['a line written by hand with no data', empty, repo(empty, { 'web/index.html': `${START}\n<p class="proofs"><a href="/trust">Secure.</a></p>\n${END}` }), false],
      ['a generated line missing from a README', empty, repo(empty, { 'packages/core/README.md': 'The file layer for SaaS applications.' }), false],
      ['two generated lines in one file', empty, repo(empty, { 'packages/core/README.md': `${region(empty, 'md')}\n${region(empty, 'md')}` }), false],
      ['the words outside the generated line', empty, repo(empty, { 'packages/core/README.md': `${region(empty, 'md')}\n**[Easy.](/x) Secure.**` }), false],
      ['the words in a guide', empty, repo(empty, { 'docs/guides/a.md': '# Files\n\nEasy. Secure. Reliable.' }), false],
    ];
    let bad = 0;
    for (const [name, d, fsx, ok] of cases) {
      const clean = problemsOf(d, fsx).length === 0;
      if (clean !== ok) {
        bad++;
        console.error(`  self-test FAILED: ${name} was ${clean ? 'accepted' : 'refused'}`);
      }
    }
    if (render(empty, 'html') !== '' || render(empty, 'md') !== '') {
      bad++;
      console.error('  self-test FAILED: with no proofs the line is not empty');
    }
    if (render(w(2, { href: null, evidence: [] }), 'md') !== `**[Easy.](${SITE}/quickstart) [Secure.](${SITE}/trust#security) [Portable.](${GH}docs/MIGRATION.md)**`) {
      bad++;
      console.error('  self-test FAILED: a word without proof was generated, a README link was not absolute, or the line changed shape');
    }
    if (bad) process.exit(1);
    console.log(`build-proofs --self-test: ${cases.length + 2} cases; a word without its proof is never generated, and each refusal fails on its own.`);
    process.exit(0);
  }

  if (process.argv.includes('--write')) {
    write(data, disk, (p, text) => writeFileSync(join(ROOT, p), text));
    console.log(`build-proofs: wrote the line to ${TARGETS.map((t) => t.file).join(', ')} (${shown(data).length} of 4 words have proofs).`);
    process.exit(0);
  }

  const problems = problemsOf(data, disk);
  if (problems.length) {
    console.error(`build-proofs: FAILED\n${problems.map((x) => `  - ${x}`).join('\n')}`);
    process.exit(1);
  }
  const n = shown(data).length;
  console.log(`build-proofs: clean. ${n} of 4 words have proofs and are shown${n ? `: ${shown(data).map((w) => w.word).join(', ')}` : ''}; the line matches ${DATA} in ${TARGETS.length} files.`);
}
