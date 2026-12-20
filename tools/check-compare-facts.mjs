#!/usr/bin/env node
/**
 * EVERY FACT ABOUT ANOTHER PRODUCT ON /compare HAS A SOURCE AND A DATE.
 *
 *     node tools/check-compare-facts.mjs
 *     node tools/check-compare-facts.mjs --self-test
 *
 * `node tools/build-guides.mjs` runs both, so `npm run check:guides` (in
 * `npm run verify` and in CI) fails with them.
 *
 * WHY THIS EXISTS. On 18 December 2026 every /compare page gained a section,
 * "Access record, self-hosting and licence", on one condition:
 * each fact about another product links to that vendor's own page and says
 * when it was checked, and where the vendor's pages say nothing the line says
 * "not stated in its documentation" instead of a guess. The first version of
 * the section met it, and nothing held it there: in review, "checked 18 Dec
 * 2026" was deleted from one fact, the page regenerated, and every gate
 * passed. A condition that
 * holds only while everyone is careful is a habit, not a rule.
 *
 * WHAT IT READS. The pages are discovered, not listed: every
 * docs/a1-guides/*.md whose front matter says `path: /compare/<slug>`. Each
 * must have the section, once, under exactly that heading. Inside it, the
 * only lines it accepts are a product heading (**Name.**) and three bullets
 * under it, in order: "- Access record: ...", "- Self-hosting: ...",
 * "- Licence: ...". Any other line fails: a bullet written with `*`, a fourth
 * fact, raw HTML or an HTML comment, free text. So a fact cannot step out of
 * the gate by being written in another shape.
 *
 * WHAT A FACT NEEDS.
 *   - About another product: either the literal "not stated in its
 *     documentation." and nothing else, or at least one markdown link to an
 *     https page and a date "checked <d Mon yyyy>" (the form these pages
 *     already used, e.g. "checked 18 Dec 2026"): a real calendar date, not
 *     later than today.
 *   - About Filelayer (one block per page): a link to the source, a page of
 *     this site (/guides/...) or an https page. No date: the source is this
 *     repository at the version the page describes.
 *   - Everywhere: no http:// link, and no URL outside a markdown link.
 *   - Every link in the section is also listed, as the same address, under
 *     the page's "## Sources" (a review found three licences missing from
 *     Sources by hand on 18 December 2026; a reader who reads only Sources must see
 *     every page the section rests on).
 *
 * /compare ITSELF is the index of those pages, so it has no such section. It
 * must link every one of them, every product with a column in its table has a
 * line under Sources, and each line of its Sources about another
 * product has an https page and a date, "checked" or "last updated".
 *
 * It cannot tell whether the page linked says what the line says. That is
 * the reviewer's work, line by line; this gate only makes sure every line can be
 * checked by someone.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'docs/a1-guides';
export const HEADING = '## Access record, self-hosting and licence';
const LABELS = ['Access record', 'Self-hosting', 'Licence'];
const NOT_STATED = 'not stated in its documentation.';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Today as YYYY-MM-DD, UTC. */
export function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

/** The /compare pages, found by their front matter. */
export function comparePages(root = ROOT) {
  return readdirSync(join(root, DIR))
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({ file: `${DIR}/${f}`, text: readFileSync(join(root, DIR, f), 'utf8') }))
    .filter(({ text }) => /^---\n[\s\S]*?^path:\s*\/compare\/[a-z0-9-]+\s*$[\s\S]*?^---$/m.test(text));
}

/** The page at /compare, or null. Its file name does not matter. */
export function compareIndex(root = ROOT) {
  return readdirSync(join(root, DIR))
    .filter((f) => f.endsWith('.md'))
    .map((f) => ({ file: `${DIR}/${f}`, text: readFileSync(join(root, DIR, f), 'utf8') }))
    .find(({ text }) => /^---\n[\s\S]*?^path:\s*\/compare\s*$[\s\S]*?^---$/m.test(text)) ?? null;
}

/** Problems in the index: a comparison it does not link, or a source with no https page or date. */
export function indexProblems(text, file, paths, today = todayUTC()) {
  const out = [];
  const linked = new Set([...text.matchAll(/\]\((\/compare\/[a-z0-9-]+)\)/g)].map((m) => m[1]));
  for (const p of paths) if (!linked.has(p)) out.push(`${file}: does not link ${p}`);
  for (const p of linked) if (!paths.includes(p)) out.push(`${file}: links ${p}, which is not a comparison here`);
  const at = text.indexOf('\n## Sources\n');
  const sources = at < 0 ? [] : text.slice(at).split('\n').filter((l) => l.startsWith('- '));
  if (!sources.length) out.push(`${file}: no "## Sources" with a line per source`);
  // Every product with a column in the table has a source: its line starts with
  // the first word of the product's name, or with AWS for your own code on S3.
  const head = text.split('\n').slice(text.split('\n').indexOf('## Side by side') + 1).find((l) => l.startsWith('| |'));
  const products = head && text.includes('\n## Side by side\n') ? head.split('|').map((c) => c.trim()).filter(Boolean) : [];
  if (products.length < 2) out.push(`${file}: no "## Side by side" table with a column per product`);
  for (const name of products) {
    const by = /\bS3$/.test(name) ? 'AWS' : name.split(' ')[0];
    if (!sources.some((l) => new RegExp(`^- ${by}[ ,]`).test(l))) out.push(`${file}: ${name} has a column and no line under Sources that starts with "${by}"`);
  }
  for (const l of sources) {
    if (!/: https:\/\/\S+/.test(l)) out.push(`${file}: a source without an https page: ${l}`);
    if (l.startsWith('- Filelayer ')) continue;
    const dp = dateProblem(l.replace('(last updated ', '(checked '), today);
    if (dp) out.push(`${file}: ${dp}: ${l}`);
  }
  return out;
}

const pathOf = (text) => /^path:\s*(\S+)\s*$/m.exec(text)[1];

function dateProblem(text, today) {
  const words = [...text.matchAll(/\bchecked\b/gi)];
  if (!words.length) return 'no date: a fact about another product says when it was checked ("checked 18 Dec 2026")';
  for (const w of words) {
    const m = /^checked (\d{1,2}) ([A-Z][a-z]{2}) (\d{4})\b/.exec(text.slice(w.index));
    if (!m) return `a date not in the form "checked <d Mon yyyy>": "${text.slice(w.index, w.index + 24)}"`;
    const month = MONTHS.indexOf(m[2]);
    const day = Number(m[1]);
    const year = Number(m[3]);
    const d = new Date(Date.UTC(year, month, day));
    if (month < 0 || d.getUTCDate() !== day || d.getUTCMonth() !== month) return `not a calendar date: "${m[0]}"`;
    if (d.toISOString().slice(0, 10) > today) return `a date after today (${today}): "${m[0]}"`;
  }
  return null;
}

/** Problems in one page's text. */
export function factProblems(text, file, today = todayUTC()) {
  const out = [];
  const lines = text.split('\n');
  const starts = lines.map((l, i) => (l === HEADING ? i : -1)).filter((i) => i >= 0);
  if (starts.length !== 1) return [`${file}: the heading "${HEADING}" must appear exactly once, found ${starts.length}`];
  const start = starts[0];
  let end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l));
  if (end < 0) end = lines.length;
  const blocks = [];
  for (let i = start + 1; i < end; i++) {
    const l = lines[i];
    const at = `${file}:${i + 1}`;
    if (l.trim() === '') continue;
    const head = /^\*\*([^*<>[\]]+)\.\*\*$/.exec(l);
    const fact = /^- (Access record|Self-hosting|Licence): (.+)$/.exec(l);
    if (head) blocks.push({ name: head[1], at, facts: [] });
    else if (fact && blocks.length) blocks[blocks.length - 1].facts.push({ label: fact[1], body: fact[2], at });
    else out.push(`${at}: a line this section does not accept (only **Name.** and the three "- Label: ..." facts): ${l}`);
  }
  if (!blocks.length) out.push(`${file}: the section has no product`);
  // Every link of the section is listed under Sources, as the same address.
  const src = lines.findIndex((l) => l === '## Sources');
  const srcEnd = src < 0 ? -1 : lines.findIndex((l, i) => i > src && /^#{1,2} /.test(l));
  const srcText = src < 0 ? '' : lines.slice(src + 1, srcEnd < 0 ? lines.length : srcEnd).join('\n');
  const listed = new Set([...srcText.matchAll(/(?:^|\s)(https:\/\/[^\s)]+|\/[a-z0-9][^\s)]*)/gm)].map((m) => m[1]));
  if (src < 0) out.push(`${file}: no "## Sources" heading, so the section's links are listed nowhere`);
  for (let i = start + 1; i < end; i++)
    for (const m of lines[i].matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g))
      if (src >= 0 && !listed.has(m[1])) out.push(`${file}:${i + 1}: ${m[1]} is not listed under Sources`);
  const fl = blocks.filter((b) => b.name === 'Filelayer');
  if (fl.length !== 1) out.push(`${file}: the section needs exactly one Filelayer block, found ${fl.length}`);
  if (blocks.length - fl.length < 1) out.push(`${file}: the section compares nothing: no product other than Filelayer`);
  for (const b of blocks) {
    const labels = b.facts.map((f) => f.label);
    if (JSON.stringify(labels) !== JSON.stringify(LABELS))
      out.push(`${b.at}: ${b.name} must have exactly the facts ${LABELS.join(', ')}, in that order, found ${JSON.stringify(labels)}`);
    for (const f of b.facts) {
      const where = `${f.at}: ${b.name}, ${f.label}`;
      if (/</.test(f.body)) { out.push(`${where}: HTML in a fact; write it as markdown`); continue; }
      if (/http:\/\//i.test(f.body)) out.push(`${where}: an http:// link; the source must be https`);
      const links = [...f.body.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)].map((m) => m[1]);
      const bare = f.body.replace(/\[[^\]]+\]\(([^)\s]+)\)/g, '');
      if (/\bhttps?:\/\//i.test(bare)) out.push(`${where}: a URL outside a markdown link`);
      if (b.name === 'Filelayer') {
        if (!links.length) out.push(`${where}: no source: link the page that says it`);
        for (const u of links) if (!/^(https:\/\/|\/)/.test(u)) out.push(`${where}: the source must be a page of this site or an https page: ${u}`);
        continue;
      }
      if (f.body === NOT_STATED) continue;
      if (/not stated in its documentation/.test(f.body) && !links.length)
        out.push(`${where}: "not stated in its documentation." must stand alone, or the rest of the line needs a source and a date`);
      else if (!links.length) out.push(`${where}: no source: link the vendor's page, or write "${NOT_STATED}"`);
      for (const u of links) if (!/^https:\/\//.test(u)) out.push(`${where}: the source must be an https page: ${u}`);
      const dp = dateProblem(f.body, today);
      if (dp) out.push(`${where}: ${dp}`);
    }
  }
  return out;
}

/**
 * The section's facts, read for others to quote (tools/build-pricing.mjs
 * quotes them on /pricing). Each product: { name, facts: { [label]: { body,
 * claim, links: [{ text, url }], checked } } }. `claim` is the fact without
 * its closing parenthesis of sources; `checked` is its date as written
 * ("18 Dec 2026"), or null. Only what factProblems accepts is read here, so
 * run that first: this does not judge.
 */
export function factBlocks(text) {
  const lines = text.split('\n');
  const start = lines.indexOf(HEADING);
  if (start < 0) return [];
  let end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l));
  if (end < 0) end = lines.length;
  const blocks = [];
  for (const l of lines.slice(start + 1, end)) {
    const head = /^\*\*([^*<>[\]]+)\.\*\*$/.exec(l);
    const fact = /^- (Access record|Self-hosting|Licence): (.+)$/.exec(l);
    if (head) blocks.push({ name: head[1], facts: {} });
    else if (fact && blocks.length) {
      const body = fact[2];
      const tail = /\s*\((?:\[[^\]]+\]\([^)\s]+\)[;,]?\s*)+(?:checked [^)]*)?\)\s*$/.exec(body);
      blocks[blocks.length - 1].facts[fact[1]] = {
        body,
        claim: tail ? body.slice(0, tail.index) : body,
        links: [...body.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({ text: m[1], url: m[2] })),
        checked: /checked (\d{1,2} [A-Z][a-z]{2} \d{4})/.exec(body)?.[1] ?? null,
      };
    }
  }
  return blocks;
}

/** Every /compare page, checked. */
export function checkAll(root = ROOT, today = todayUTC()) {
  const pages = comparePages(root);
  if (pages.length === 0) return [`no /compare page found in ${DIR}: the discovery is broken`];
  const index = compareIndex(root);
  return [
    ...pages.flatMap(({ file, text }) => factProblems(text, file, today)),
    ...(index ? indexProblems(index.text, index.file, pages.map((p) => pathOf(p.text)), today) : [`no page with "path: /compare" in ${DIR}`]),
  ];
}

/** One sabotage per case; each must produce a problem on a page that is otherwise clean. */
export function selfTest(root = ROOT) {
  const today = '2026-12-18';
  const pages = comparePages(root);
  const pick = pages.find((p) => p.file.endsWith('compare-uploadthing.md')) ?? pages[0];
  const failed = [];
  if (!pick) return { failed: ['no /compare page to sabotage'], count: 0 };
  const base = factProblems(pick.text, pick.file, today);
  if (base.length) return { failed: base.map((p) => `the real page fails: ${p}`), count: 0 };
  const s = pick.text;
  const fact = (label) => s.split('\n').find((l) => l.startsWith(`- ${label}: `) && /checked \d/.test(l));
  const lic = fact('Licence');
  const sabotage = [
    ['a fact with its date removed', () => s.replace(lic, lic.replace(/,? ?checked \d{1,2} [A-Z][a-z]{2} \d{4}/g, ''))],
    ['a fact with its link removed', () => s.replace(lic, lic.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'))],
    ['a malformed date (ISO instead of d Mon yyyy)', () => s.replace(lic, lic.replace(/checked \d{1,2} [A-Z][a-z]{2} \d{4}/, 'checked 2026-12-18'))],
    ['a date that is not a calendar date', () => s.replace(lic, lic.replace(/checked \d{1,2} [A-Z][a-z]{2} \d{4}/, 'checked 31 Feb 2026'))],
    ['a date in the future', () => s.replace(lic, lic.replace(/checked \d{1,2} [A-Z][a-z]{2} \d{4}/, 'checked 19 Dec 2026'))],
    ['an http link', () => s.replace(lic, lic.replace('(https://', '(http://'))],
    ['a URL outside a link', () => s.replace(lic, `${lic} See https://example.com/terms.`)],
    ['a fact written as a * bullet', () => s.replace(lic, lic.replace(/^- /, '* '))],
    ['a fact hidden in an HTML comment', () => s.replace(lic, `<!-- ${lic} -->`)],
    ['a fact with raw HTML', () => s.replace(lic, lic.replace(/\[([^\]]+)\]\(([^)]+)\)/, '<a href="$2">$1</a>'))],
    ['free text in the section', () => s.replace(HEADING + '\n', `${HEADING}\n\nUploadThing keeps a full access log.\n`)],
    ['a fourth fact', () => s.replace(lic, `${lic}\n- Licence: MIT.`)],
    ['a fact label renamed', () => s.replace(lic, lic.replace('- Licence: ', '- License: '))],
    ['the section heading renamed', () => s.replace(HEADING, '## Access, hosting and licence')],
    ['the section removed', () => s.replace(new RegExp(`${HEADING}[\\s\\S]*?(?=\\n## )`), '')],
    ['the heading twice', () => s.replace(HEADING, `${HEADING}\n\n${HEADING}`)],
    ['"not stated" with more claims and no source', () => s.replace(lic, '- Licence: not stated in its documentation, but it is surely MIT.')],
    ['a Filelayer fact with no source', () => s.replace(/(- Self-hosting: it runs inside your app[^\n]*?) \(\[[^\]]+\]\([^)]+\)\)/, '$1')],
    ['a link of the section missing from Sources', () => s.split('\n').filter((l) => !(l.startsWith('- ') && l.includes(': https://') && lic.includes(l.match(/: (https:\/\/\S+)/)[1]))).join('\n')],
    ['the Sources heading removed', () => s.replace('\n## Sources\n', '\n## Further reading\n')],
    ['the Filelayer block removed', () => s.replace(/\n\*\*Filelayer\.\*\*\n(- [^\n]*\n){3}/, '\n')],
  ];
  for (const [what, f] of sabotage) {
    const t = f();
    if (t === s) failed.push(`${what}: the sabotage did not apply`);
    else if (factProblems(t, pick.file, today).length === 0) failed.push(`${what}: not caught`);
  }
  const index = compareIndex(root);
  const paths = pages.map((p) => pathOf(p.text));
  const day = '2026-12-31';
  const source = index?.text.split('\n').find((l) => / \(checked \d/.test(l) && l.startsWith('- '));
  const onIndex = !index || !source ? [] : [
    ['the index without one of the comparisons', (t) => t.replaceAll(`](${paths[0]})`, '](/pricing)')],
    ['the index with a comparison that does not exist', (t) => t.replace(`](${paths[0]})`, '](/compare/nobody)')],
    ['a source of the index without its date', (t) => t.replace(source, source.replace(/ \(checked [^)]*\)/, ''))],
    ['a source of the index over http', (t) => t.replace(source, source.replace('https://', 'http://'))],
    ...['AWS', 'Supabase', 'UploadThing', 'Vercel', 'Filelayer'].map((by) => [
      `the index without its ${by} sources`, (t) => t.split('\n').filter((l) => !new RegExp(`^- ${by}[ ,].*https://`).test(l)).join('\n'),
    ]),
    ['the index without its table', (t) => t.replace('\n## Side by side\n', '\n## Table\n')],
    ['the index without Sources', (t) => t.replace('\n## Sources\n', '\n## Reading\n')],
  ];
  if (!onIndex.length) failed.push('no index, or no dated source in it, to sabotage');
  else if (indexProblems(index.text, index.file, paths, day).length) failed.push('the real index fails');
  for (const [what, f] of onIndex) {
    const t = f(index.text);
    if (t === index.text) failed.push(`${what}: the sabotage did not apply`);
    else if (!indexProblems(t, index.file, paths, day).length) failed.push(`${what}: not caught`);
  }
  // Discovery: a /compare page added under another file name is still read.
  const found = pages.length;
  const named = readdirSync(join(root, DIR)).filter((f) => f.startsWith('compare-') && f.endsWith('.md')).length;
  if (found < named) failed.push(`discovery found ${found} pages, but ${named} files are named compare-*.md`);
  return { failed, count: sabotage.length + onIndex.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    const { failed, count } = selfTest();
    if (failed.length) {
      for (const f of failed) console.error(`  check-compare-facts self-test FAILED: ${f}`);
      process.exit(1);
    }
    console.log(`check-compare-facts --self-test: ${count} sabotaged copies of a /compare page each fail.`);
  } else {
    const p = checkAll();
    if (p.length) {
      console.error(`check-compare-facts: ${p.length} problem(s):`);
      for (const x of p) console.error(`  ${x}`);
      process.exit(1);
    }
    console.log(`check-compare-facts: clean. ${comparePages().length} /compare pages; every fact about another product has an https source and a date, or says it is not stated.`);
  }
}
