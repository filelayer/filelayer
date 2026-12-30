#!/usr/bin/env node
/**
 * THE FILELAYER MANAGED LEGAL PAGES ARE THE REVIEWED TEXTS, WITH ONLY DECLARED CHANGES.
 *
 *     node tools/managed-legal.mjs                       check (CI): the pages are what the manifest records
 *     node tools/managed-legal.mjs --sources <dir> --internal <dir>
 *         also check the approved texts in <dir> against their pins, and that no
 *         page would carry a line of the internal procedure
 *     node tools/managed-legal.mjs --write --sources <dir> --internal <dir>
 *         write legal/managed/*.md, only with approved fills
 *         with --out <dir>, write them there and touch nothing else: how the texts of
 *         a version that is announced and not in force yet are made
 *     node tools/managed-legal.mjs --self-test           every rule and every refusal, on a synthetic text
 *
 * The texts (terms, privacy, data processing agreement, acceptable use) are
 * reviewed outside this repository, and each reviewed file is pinned below by
 * the start of its sha256. A page is that file with these changes and no
 * other:
 *
 *   1. an HTML comment the file opens with is removed;
 *   2. a line **DRAFT** or **BORRADOR** is removed;
 *   3. a part marked as not published ("(not published)", "(no se publica)")
 *      is removed, heading and all;
 *   4. each reviewer's note, a blockquote that opens "> ABOGADO", is removed,
 *      and each must have a resolution in the fills (they are not printed);
 *   5. each [HUECO ...] gap is replaced, in order, by the value the fills give;
 *   6. a page that is one section of a text (the sub-processors, how to report
 *      abuse) takes that section, with its heading as the page title.
 *
 * After the rules, a page may not still call itself a draft, carry a
 * reviewer's **check** mark, or refer to the part that is not published
 * (RESIDUE). Those are not edits this tool makes: the text has to change.
 *
 * The fills are legal/managed/fills.json. Pages are written only when it says
 * "status": "approved" with the decision that approved it; the fills of a
 * trial run are "status": "test" and never reach legal/ or web/. Each page
 * written is recorded in legal/managed/manifest.json with the sha256 of its
 * reviewed text, of the fills and of the page, and the check fails on a page
 * that is not exactly what was recorded, or on a page or entry without the
 * other. tools/build-guides.mjs renders each page under /managed/.
 *
 * Once a text has published versions (tools/legal-versions.mjs), its entry says
 * which one the page shows, and the page is held to that version's bytes there:
 * the pins and fills above are then those of the next version.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'legal/managed';
const FILLS = `${DIR}/fills.json`;
const MANIFEST = `${DIR}/manifest.json`;
const sha = (s) => createHash('sha256').update(s).digest('hex');

/** The approved texts, by the start of their sha256, as approved for version 1, with the day of publication written in the privacy policy. */
export const PINS = {
  '02-TERMS-MANAGED.en.md': '545bd2bd2370',
  '02-TERMINOS-MANAGED.es.md': '35e763b33aff',
  '03-PRIVACY.en.md': 'ea4d50a37e69',
  '03-PRIVACIDAD.es.md': '025bf0b071f7',
  '04-DPA.en.md': 'ef70c35d928a',
  '04-DPA.es.md': '2500fc3e6d75',
  '05-AUP-ABUSE.en.md': '7bed94362486',
  '05-USO-ACEPTABLE-ABUSO.es.md': 'a2ba7f1c2f75',
};

/** Where each text is served: /managed/<slug>, or its route. A section page takes one "## " section of its text. */
export const PAGES = [
  { slug: 'terms', from: '02-TERMS-MANAGED.en.md', lang: 'en' },
  { slug: 'terminos', from: '02-TERMINOS-MANAGED.es.md', lang: 'es' },
  { slug: 'privacy', from: '03-PRIVACY.en.md', lang: 'en' },
  { slug: 'privacidad', from: '03-PRIVACIDAD.es.md', lang: 'es' },
  { slug: 'dpa', from: '04-DPA.en.md', lang: 'en' },
  { slug: 'encargo-de-tratamiento', from: '04-DPA.es.md', lang: 'es' },
  // The data processing agreement names https://filelayer.dev/subprocessors as
  // where the list is published, so the list is served there, not under /managed/.
  { slug: 'subprocessors', from: '04-DPA.en.md', lang: 'en', section: 'Annex III.', route: '/subprocessors' },
  { slug: 'subencargados', from: '04-DPA.es.md', lang: 'es', section: 'Anexo III.', route: '/subencargados' },
  { slug: 'acceptable-use', from: '05-AUP-ABUSE.en.md', lang: 'en' },
  { slug: 'uso-aceptable', from: '05-USO-ACEPTABLE-ABUSO.es.md', lang: 'es' },
  { slug: 'abuse', from: '05-AUP-ABUSE.en.md', lang: 'en', section: 'Part B.' },
  { slug: 'abusos', from: '05-USO-ACEPTABLE-ABUSO.es.md', lang: 'es', section: 'Parte B.' },
];

class Refused extends Error {}
const refuse = (file, what) => { throw new Refused(`${file}: ${what}`); };

/** The [HUECO ...] gaps of a text, with nested brackets, as [start, end) offsets. */
function gaps(text) {
  const out = [];
  let i = text.indexOf('[HUECO');
  while (i >= 0) {
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      if (text[j] === '[') depth++;
      else if (text[j] === ']' && --depth === 0) break;
    }
    if (depth !== 0) return null;
    out.push([i, j + 1]);
    i = text.indexOf('[HUECO', j + 1);
  }
  return out;
}

/** Rules 1 to 5: the published text of a reviewed file, with its fills. Throws Refused. */
export function publishedText(file, source, fill) {
  let lines = source.replace(/\r\n/g, '\n').split('\n');
  // 1. the opening comment, if there is one
  if (lines[0].trim() === '<!--') {
    const close = lines.findIndex((l) => l.includes('-->'));
    if (close < 0) refuse(file, 'its opening comment is not closed');
    lines = lines.slice(close + 1);
    while (lines[0]?.trim() === '') lines.shift();
  }
  // 2. the draft line, if there is one
  const draft = lines.map((l, i) => (/^\*\*(DRAFT|BORRADOR)\*\*\s*$/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (draft.length > 1) refuse(file, `has ${draft.length} **DRAFT**/**BORRADOR** lines`);
  if (draft.length) lines.splice(draft[0], lines[draft[0] + 1]?.trim() === '' ? 2 : 1);
  // 3. the parts that are not published
  let cut = false;
  for (;;) {
    const at = lines.findIndex((l) => /^## .*\((not published|no se publica)\)\s*$/.test(l));
    if (at < 0) break;
    let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
    if (end < 0) end = lines.length;
    lines.splice(at, end - at);
    cut = true;
  }
  // A text with no part removed keeps its ending too: what is published is the approved file, byte for byte.
  if (cut || source.at(-1) !== '\n') while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  else lines.pop();
  // 4. the reviewer's notes
  const notes = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^>\s*ABOGADO\b/.test(lines[i])) {
      let end = i;
      while (end < lines.length && /^>/.test(lines[end])) end++;
      notes.push(lines.slice(i, end).join('\n'));
      const from = i > 0 && lines[i - 1].trim() === '' ? i - 1 : i;
      lines.splice(from, end - from);
      i = from - 1;
    }
  }
  const resolutions = fill?.abogado ?? [];
  if (resolutions.length !== notes.length) refuse(file, `has ${notes.length} reviewer's note(s) and the fills resolve ${resolutions.length}`);
  resolutions.forEach((r, k) => { if (typeof r !== 'string' || !r.trim()) refuse(file, `reviewer's note ${k + 1} has no resolution: ${notes[k].slice(0, 80)}`); });
  let text = `${lines.join('\n')}\n`;
  if (/ABOGADO/.test(text)) refuse(file, 'a reviewer\'s note is left outside a "> ABOGADO" blockquote');
  // 5. the gaps
  const at = gaps(text);
  if (at === null) refuse(file, 'has a [HUECO that is not closed');
  const values = fill?.huecos ?? [];
  if (values.length !== at.length) refuse(file, `has ${at.length} gap(s) and the fills give ${values.length}`);
  for (let k = at.length - 1; k >= 0; k--) {
    const v = values[k];
    if (typeof v !== 'string' || !v.trim() || /HUECO|ABOGADO|\n/.test(v)) refuse(file, `gap ${k + 1} (${text.slice(at[k][0], at[k][1]).slice(0, 60)}) has no usable value`);
    text = text.slice(0, at[k][0]) + v + text.slice(at[k][1]);
  }
  if (/HUECO|BORRADOR|\bDRAFT\b|<!--/.test(text)) refuse(file, 'still carries a draft marker after the rules');
  return text;
}

/** Rule 6: one "## " section of a published text, its heading as the title. */
export function section(file, text, start) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`## ${start}`));
  if (at < 0) refuse(file, `has no section "## ${start}"`);
  let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(at + 1, end);
  while (body.length && body[body.length - 1].trim() === '') body.pop();
  return `# ${lines[at].slice(3)}\n${body.join('\n')}\n`;
}

/**
 * What a reviewed text can still say that a published page must not, after the
 * rules: it is not an edit this tool makes, so the text itself has to change.
 */
const RESIDUE = [
  [/\b(draft|borrador)\b/i, 'calls itself a draft'],
  [/\*\*(check|comprobar)\*\*/i, 'carries a reviewer\'s "check" mark'],
  [/\b(Part|Parte|parte) C\b/, 'refers to Part C, which is not published'],
];

/**
 * The internal procedure (Part C of the acceptable use policy) is kept apart
 * from the published texts. Its files are read for one thing only: the lines
 * no page may carry. No page is ever generated from them.
 */
export function hiddenLines(internal) {
  const out = [];
  for (const [f, text] of Object.entries(internal)) {
    for (const l of text.split('\n')) if (/[A-Za-zÁÉÍÓÚáéíóúñ]{3}/.test(l) && l.trim().length >= 12) out.push([f, l.trim()]);
  }
  return out;
}

export function pagesFrom(sources, fills, internal = {}) {
  const out = [];
  const residue = [];
  for (const p of PAGES) {
    const src = sources[p.from];
    if (src === undefined) refuse(p.from, 'is missing');
    const full = publishedText(p.from, src, fills.docs?.[p.from]);
    const md = p.section ? section(p.from, full, p.section) : full;
    md.split('\n').forEach((l, i) => {
      for (const [re, what] of RESIDUE) if (re.test(l)) residue.push(`${p.route ?? `/managed/${p.slug}`} line ${i + 1} ${what}: ${l.trim().slice(0, 90)}`);
    });
    out.push({ ...p, md, sourceSha: sha(src) });
  }
  // THE PART THAT IS NOT PUBLISHED NEVER REACHES A PAGE. Every line of it with
  // words in it (its heading included) is looked for in every page, so a rule
  // that let any of it through fails here, not on the site.
  const hidden = hiddenLines(internal);
  for (const [f, src] of Object.entries(sources)) {
    const lines = src.split('\n');
    const at = lines.findIndex((l) => /^## .*\((not published|no se publica)\)\s*$/.test(l));
    if (at < 0) continue;
    let end = lines.findIndex((l, i) => i > at && /^## /.test(l));
    if (end < 0) end = lines.length;
    for (const l of lines.slice(at, end)) if (/[A-Za-zÁÉÍÓÚáéíóúñ]{3}/.test(l) && l.trim().length >= 12) hidden.push([f, l.trim()]);
  }
  for (const p of out) for (const [f, l] of hidden) if (p.md.includes(l)) residue.push(`${p.route ?? `/managed/${p.slug}`} carries a line of the part of ${f} that is not published: ${l.slice(0, 90)}`);
  if (residue.length) refuse('the reviewed texts', `the pages would still say what a published page must not; the texts have to change (a new review and new pins):\n  ${residue.join('\n  ')}`);
  return out;
}

const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

function readInternal(dir) {
  if (!dir || !existsSync(dir)) refuse('--internal', `needs the folder of the internal procedure (${dir ?? 'not given'}), so the pages can be checked not to carry any of it`);
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
  if (!files.length) refuse('--internal', `${dir} has no .md file`);
  return Object.fromEntries(files.map((f) => [`internal/${f}`, readFileSync(join(dir, f), 'utf8')]));
}

function readSources(dir) {
  const out = {};
  for (const [f, pin] of Object.entries(PINS)) {
    const path = join(dir, f);
    if (!existsSync(path)) refuse(f, `is not in ${dir}`);
    const s = readFileSync(path, 'utf8');
    if (!sha(s).startsWith(pin)) refuse(f, `sha256 ${sha(s).slice(0, 12)} is not the reviewed text (${pin})`);
    out[f] = s;
  }
  return out;
}

function check() {
  const problems = [];
  const versioned = [];
  const manifest = existsSync(join(ROOT, MANIFEST)) ? readJson(MANIFEST) : { pages: [] };
  const onDisk = existsSync(join(ROOT, DIR)) ? readdirSync(join(ROOT, DIR)).filter((f) => f.endsWith('.md')) : [];
  for (const e of manifest.pages) {
    const p = join(ROOT, DIR, `${e.slug}.md`);
    if (!existsSync(p)) { problems.push(`${DIR}/${e.slug}.md is in the manifest and not on disk`); continue; }
    if (sha(readFileSync(p, 'utf8')) !== e.pageSha) problems.push(`${DIR}/${e.slug}.md is not the page that was generated (edited by hand?)`);
    if (e.version !== undefined) { versioned.push(e); continue; } // held to that version by tools/legal-versions.mjs
    if (!e.sourceSha.startsWith(PINS[e.from] ?? '?')) problems.push(`${e.slug}: generated from ${e.from} ${e.sourceSha.slice(0, 12)}, not the reviewed text`);
    if (manifest.fillsStatus !== 'approved') problems.push(`${e.slug}: generated with fills that are not approved`);
  }
  for (const f of onDisk) if (!manifest.pages.some((e) => `${e.slug}.md` === f)) problems.push(`${DIR}/${f} is not in the manifest`);
  if (manifest.pages.length > versioned.length) {
    const fills = readJson(FILLS);
    if (sha(JSON.stringify(fills)) !== manifest.fillsSha) problems.push(`${FILLS} changed since the pages were generated`);
  }
  return { problems, count: manifest.pages.length };
}

function selfTest() {
  const src = [
    '<!--', 'BORRADOR (DRAFT). Do not publish. [HUECO] marks gaps.', '-->', '',
    '# Terms', '', '**DRAFT**', '',
    'Write to [HUECO: security contact email] within [HUECO: days] days.', '',
    '> ABOGADO: check this clause,', '> and this one.', '',
    '- [HUECO: decision 2.7. Option A or B with annex [X].]', '',
    '## Part B. Report', '', 'At [HUECO: abuse email].', '',
    '## Part C. Internal procedure (not published)', '', 'Owner: [HUECO: person].', '', 'The register is kept for twelve months.', '', '> ABOGADO: internal.', '',
  ].join('\n');
  const fill = { huecos: ['security@example.test', '14', 'Option A.', 'abuse@example.test'], abogado: ['ok'] };
  const want = '# Terms\n\nWrite to security@example.test within 14 days.\n\n- Option A.\n\n## Part B. Report\n\nAt abuse@example.test.\n';
  const bad = [];
  let got = null;
  try { got = publishedText('t.md', src, fill); } catch (e) { bad.push(`the synthetic text is refused: ${e.message}`); }
  const final = '# Terms\n\nA text with nothing to fill or remove.\n\n';
  if (publishedText('t.md', final, {}) !== final) bad.push('a text with nothing to fill or remove does not come back byte for byte');
  if (got !== null && got !== want) bad.push(`the rules give\n${got}\ninstead of\n${want}`);
  try { if (section('t.md', want, 'Part B.') !== '# Part B. Report\n\nAt abuse@example.test.\n') bad.push('a section page is not its section'); } catch (e) { bad.push(e.message); }
  const cases = [
    ['a gap without a value', src, { ...fill, huecos: fill.huecos.slice(0, 3) }],
    ['an empty value', src, { ...fill, huecos: ['', ...fill.huecos.slice(1)] }],
    ['a value that is itself a gap', src, { ...fill, huecos: ['[HUECO: x]', ...fill.huecos.slice(1)] }],
    ['a note without a resolution', src, { ...fill, abogado: [] }],
    ['a note left in prose', src.replace('Write to', 'ABOGADO: check. Write to'), fill],
    ['two draft lines', src.replace('# Terms', '**DRAFT**\n\n# Terms'), fill],
    ['an unclosed gap', src.replace('[HUECO: days]', '[HUECO: days'), fill],
    ['a part that is not published, renamed', src.replace('(not published)', ''), fill],
  ];
  for (const [what, s, f] of cases) {
    try { publishedText('t.md', s, f); bad.push(`${what} was accepted`); } catch (e) { if (!(e instanceof Refused)) bad.push(`${what}: ${e.message}`); }
  }
  try { section('t.md', want, 'Annex III.'); bad.push('a missing section was accepted'); } catch {}
  {
    const saved = PAGES.splice(0, PAGES.length, { slug: 't', from: 't.md', lang: 'en' });
    const leaky = src.replace('## Part B. Report', 'The register is kept for twelve months.\n\n## Part B. Report');
    try {
      pagesFrom({ 't.md': leaky }, { docs: { 't.md': fill } });
      bad.push('a page carrying a line of the part that is not published was accepted');
    } catch (e) { if (!(e instanceof Refused)) bad.push(`the Part C leak: ${e.message}`); }
    finally { PAGES.splice(0, PAGES.length, ...saved); }
  }
  {
    const saved = PAGES.splice(0, PAGES.length, { slug: 't', from: 't.md', lang: 'en' });
    const internal = { 'internal/c.md': '# Internal\n\n**Owner:** the person on call, by rota.\n' };
    const clean = src.replace(/## Part C[\s\S]*$/, '');
    try {
      pagesFrom({ 't.md': clean }, { docs: { 't.md': { ...fill, huecos: fill.huecos } } }, internal);
    } catch (e) { bad.push(`a page with nothing of the internal procedure was refused: ${e.message}`); }
    try {
      pagesFrom({ 't.md': clean.replace('# Terms', '# Terms\n\n**Owner:** the person on call, by rota.') }, { docs: { 't.md': fill } }, internal);
      bad.push('a page carrying a line of the internal procedure, kept in its own file, was accepted');
    } catch (e) { if (!(e instanceof Refused)) bad.push(`the internal procedure check: ${e.message}`); }
    finally { PAGES.splice(0, PAGES.length, ...saved); }
  }
  for (const [what, line] of [['a version line that says draft', '*Version: draft of 4 December 2026.*'], ['a check mark', 'Framework (**check** on the date)'], ['a reference to Part C', 'We report it (Part C).']]) {
    const saved = PAGES.splice(0, PAGES.length, { slug: 't', from: 't.md', lang: 'en' });
    try { pagesFrom({ 't.md': src.replace('# Terms', `# Terms\n\n${line}`) }, { docs: { 't.md': fill } }); bad.push(`${what} was accepted`); } catch (e) { if (!(e instanceof Refused)) bad.push(`${what}: ${e.message}`); }
    finally { PAGES.splice(0, PAGES.length, ...saved); }
  }
  if (bad.length) { for (const b of bad) console.error(`  self-test FAILED: ${b}`); process.exit(1); }
  console.log(`managed-legal --self-test: the six rules give the expected page from a synthetic text, a section page is its section, and ${cases.length + 6} departures are each refused.`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) return selfTest();
  const srcAt = args.indexOf('--sources');
  try {
    if (srcAt >= 0) {
      const sources = readSources(args[srcAt + 1]);
      const internalAt = args.indexOf('--internal');
      const internal = readInternal(internalAt >= 0 ? args[internalAt + 1] : null);
      const fills = readJson(FILLS);
      const pages = pagesFrom(sources, fills, internal);
      if (args.includes('--write')) {
        if (fills.status !== 'approved' || !fills.approvedBy) refuse(FILLS, `status is ${JSON.stringify(fills.status)}: pages are written only from approved fills, with the decision that approved them in approvedBy`);
        const outAt = args.indexOf('--out');
        if (outAt >= 0) {
          const dir = args[outAt + 1];
          if (!dir) refuse('--out', 'needs a folder');
          mkdirSync(dir, { recursive: true });
          for (const p of pages) writeFileSync(join(dir, `${p.slug}.md`), p.md);
          console.log(`managed-legal: ${pages.length} text(s) written to ${dir}; nothing published.`);
          return;
        }
        if (readJson(MANIFEST).pages.some((e) => e.version !== undefined)) refuse(MANIFEST, 'these texts have published versions: write the next one with --out and record it with tools/legal-versions.mjs');
        mkdirSync(join(ROOT, DIR), { recursive: true });
        for (const p of pages) writeFileSync(join(ROOT, DIR, `${p.slug}.md`), p.md);
        writeFileSync(join(ROOT, MANIFEST), `${JSON.stringify({ about: 'Written by tools/managed-legal.mjs. Do not edit.', fillsStatus: fills.status, fillsSha: sha(JSON.stringify(fills)), approvedBy: fills.approvedBy, pages: pages.map((p) => ({ slug: p.slug, route: p.route ?? `/managed/${p.slug}`, from: p.from, lang: p.lang, section: p.section ?? null, sourceSha: p.sourceSha, pageSha: sha(p.md) })) }, null, 2)}\n`);
        console.log(`managed-legal: ${pages.length} page(s) written to ${DIR}/ from the reviewed texts and approved fills.`);
        return;
      }
      console.log(`managed-legal: the ${Object.keys(PINS).length} reviewed texts in ${args[srcAt + 1]} match their pins, and with ${FILLS} (status ${fills.status}) they give ${pages.length} page(s); nothing written.`);
    }
    const { problems, count } = check();
    if (problems.length) { for (const p of problems) console.error(`managed-legal: ${p}`); process.exit(1); }
    console.log(count ? `managed-legal: clean. ${count} page(s) in ${DIR}/ are exactly what the reviewed texts and approved fills gave.` : `managed-legal: clean. No Managed legal page is published yet; ${FILLS} is ${readJson(FILLS).status}.`);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.error(`managed-legal: refused. ${e.message}`);
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
