#!/usr/bin/env node
/**
 * A PUBLISHED VERSION OF A LEGAL TEXT NEVER CHANGES AND NEVER GOES AWAY.
 *
 *     node tools/legal-versions.mjs                 check (CI)
 *     node tools/legal-versions.mjs --offline       the same, without reading main: says UNVERIFIED
 *     node tools/legal-versions.mjs --self-test     every refusal, each seen on its own
 *     node tools/legal-versions.mjs --freeze <doc> --effective YYYY-MM-DD [--existing-accounts-from YYYY-MM-DD] --approved-by "<who>, YYYY-MM-DD" [--from <dir>]
 *         record the doc's next version from <dir>/<slug>.md (default legal/managed);
 *         a doc's first version is also the one in force
 *     node tools/legal-versions.mjs --approve "<who>, YYYY-MM-DD"
 *         write who approved the texts, and when, in every record that says nobody has yet:
 *         the register, the manifest and the fills. Never over an approval already there
 *     node tools/legal-versions.mjs --in-force <doc>=<n>
 *         make version n the text its page shows
 *
 * A Managed account records WHICH version of each text it accepted. That record
 * is worth something only if the version can still be read, unchanged, years
 * later, and /managed/terms cannot be it: that page shows whatever is in force.
 * So each version has its own address, /managed/terms-v1, and its exact text
 * beside it, /managed/terms-v1.txt, whose sha256 is the one recorded. The HTML
 * page may be restyled; the .txt may not change by one byte.
 *
 * legal/managed/versions.json is the register, and web/managed/versions.json
 * is what the sign-up reads (tools/build-guides.mjs writes it). A version
 * covers the doc's two languages together. What is refused:
 *
 *   - a text in legal/managed/versions/ that is not the bytes recorded, is
 *     missing, or is in no version;
 *   - a version out of sequence, without its two languages, its decision or a
 *     date later than the version before;
 *   - a text that still carries a draft marker or a blank to fill;
 *   - a page that is not the text of the version in force, sections included;
 *   - A VERSION THAT MAIN HAS AND THIS TREE HAS NOT, OR HAS DIFFERENT. A
 *     checkout cannot tell a new register from a rewritten one, so this is read
 *     from main on GitHub. In CI, not being able to read it is a failure;
 *     elsewhere it is reported as UNVERIFIED, never as clean.
 *
 * Correcting a typo is a new version too.
 *
 * A NEW VERSION OF A CONTRACT DOES NOT BIND AN ACCOUNT THAT ACCEPTED THE OLD ONE
 * ON ITS FIRST DAY. Version 1 of the terms promises at least 30 days' notice of a
 * material change, and the DPA and acceptable use are part of the terms. So a
 * version after the first of a contract (terms, dpa, acceptable-use) has two
 * dates: effective, from which every new account and every Pro purchase accepts
 * it, and existingAccountsFrom, at least 30 days later, from which it applies to
 * accounts created before effective; until then they stay on the version before.
 * Both are written on the pages (tools/build-guides.mjs) and in versions.json.
 * The privacy policy may carry the second date; it is not a contract, so it need
 * not. Refused: a contract's later version without existingAccountsFrom, one less
 * than 30 days after effective, and a first version with one (nobody accepted an
 * earlier one).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PAGES, section } from './managed-legal.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'legal/managed';
const REGISTER = `${DIR}/versions.json`;
const TEXTS = `${DIR}/versions`;
const MAIN = `https://raw.githubusercontent.com/filelayer/filelayer/main/${REGISTER}`;
export const sha = (s) => createHash('sha256').update(s).digest('hex');

/** The texts a customer accepts or is given, by language. The section pages (sub-processors, abuse) are parts of these. */
export const DOCS = {
  terms: { en: 'terms', es: 'terminos' },
  dpa: { en: 'dpa', es: 'encargo-de-tratamiento' },
  'acceptable-use': { en: 'acceptable-use', es: 'uso-aceptable' },
  privacy: { en: 'privacy', es: 'privacidad' },
};
const LANGS = ['en', 'es'];
/** The documents a customer accepts as a contract: a later version reaches existing accounts only after the notice. */
export const CONTRACTS = ['terms', 'dpa', 'acceptable-use'];
export const NOTICE_DAYS = 30;
const daysBetween = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
export const fileOf = (slug, n) => `${slug}-v${n}`;

/** The two other files that say who approved the texts (tools/managed-legal.mjs writes the second from the first). */
const RECORDS = [`${DIR}/fills.json`, `${DIR}/manifest.json`];

/** The register and its texts, as they are on disk, and the version the manifest says each page shows. */
export function readRegister(root = ROOT) {
  const at = join(root, REGISTER);
  const register = existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : null;
  const read = (dir) => (existsSync(join(root, dir)) ? Object.fromEntries(readdirSync(join(root, dir)).filter((f) => f.endsWith('.md')).map((f) => [f, readFileSync(join(root, dir, f), 'utf8')])) : {});
  const manifest = join(root, DIR, 'manifest.json');
  const shown = existsSync(manifest) ? Object.fromEntries(JSON.parse(readFileSync(manifest, 'utf8')).pages.map((p) => [p.slug, p.version])) : {};
  const records = Object.fromEntries(RECORDS.map((f) => [f, existsSync(join(root, f)) ? JSON.parse(readFileSync(join(root, f), 'utf8')) : {}]));
  return { register, texts: read(TEXTS), pages: read(DIR), shown, records };
}

/** What a version's text may not carry: it is final. */
const UNFINISHED = [
  [/BORRADOR|\bDRAFT\b|HUECO|ABOGADO|NO PUBLICAR|<!--/, 'a draft marker'],
  [/\[[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ ]{3,}\](?!\()/, 'a blank to fill'],
];
const validDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Who approved a version and when, "<who>, YYYY-MM-DD": why it is not that, or null. It is asked
 * of every version recorded, not only on opening day: a version on main never changes, this field
 * included, so one merged as "not approved yet" could never be put in order.
 */
const today = () => new Date().toISOString().slice(0, 10);
function unapproved(v, day) {
  const [, who, on] = /^(.*\S), (\d{4}-\d{2}-\d{2})$/.exec(v.approvedBy ?? '') ?? [];
  return who && !/\bnot\b|pending/i.test(who) && validDate(on) && on <= day ? null
    : `has no approval ("${v.approvedBy}"); approvedBy must be who approved it and the date, "<who>, YYYY-MM-DD"`;
}

/** Everything wrong with a register. `main` is main's register, or null when it was not read. */
export function problemsOf({ register, texts, pages, shown, records }, main = null) {
  const out = [];
  if (!register || !Array.isArray(register.versions) || typeof register.inForce !== 'object' || register.inForce === null) return [`${REGISTER}: needs "versions", a list, and "inForce"`];
  const last = {};
  const known = new Set();
  const held = new Set();
  for (const [i, v] of register.versions.entries()) {
    const name = `${REGISTER}: version ${v.version} of ${v.doc}`;
    const keys = ['doc', 'version', 'effective', ...(Object.hasOwn(v, 'existingAccountsFrom') ? ['existingAccountsFrom'] : []), 'approvedBy', 'texts'];
    if (!same(Object.keys(v), keys)) { out.push(`${REGISTER}: entry ${i + 1} must have doc, version, effective, existingAccountsFrom (when it has one), approvedBy and texts, in that order, and nothing else`); continue; }
    const slugs = Object.hasOwn(DOCS, v.doc) ? DOCS[v.doc] : null;
    if (!slugs) { out.push(`${REGISTER}: "${v.doc}" is not a document (${Object.keys(DOCS).join(', ')})`); continue; }
    const before = last[v.doc];
    if (v.version !== (before?.version ?? 0) + 1) out.push(`${name}: the next version is ${(before?.version ?? 0) + 1}`);
    if (!validDate(v.effective)) out.push(`${name}: effective must be a date, YYYY-MM-DD`);
    else if (before && v.effective <= before.effective) out.push(`${name}: applies from ${v.effective}, not later than version ${before.version} (${before.effective})`);
    if (Object.hasOwn(v, 'existingAccountsFrom')) {
      if (v.version === 1) out.push(`${name}: a first version has no existingAccountsFrom; no account accepted an earlier one`);
      else if (!validDate(v.existingAccountsFrom)) out.push(`${name}: existingAccountsFrom must be a date, YYYY-MM-DD`);
      else if (validDate(v.effective) && daysBetween(v.effective, v.existingAccountsFrom) < NOTICE_DAYS) out.push(`${name}: applies to existing accounts from ${v.existingAccountsFrom}, less than ${NOTICE_DAYS} days after ${v.effective}; the terms promise at least ${NOTICE_DAYS} days' notice`);
    } else if (v.version > 1 && CONTRACTS.includes(v.doc)) out.push(`${name}: a later version of a contract needs existingAccountsFrom, at least ${NOTICE_DAYS} days after effective, until which accounts created before it stay on version ${v.version - 1}`);
    if (unapproved(v, today())) out.push(`${name} ${unapproved(v, today())}`);
    if (!same(Object.keys(v.texts ?? {}), LANGS)) out.push(`${name}: must have both languages, ${LANGS.join(' and ')}`);
    for (const lang of LANGS) {
      const f = `${fileOf(slugs[lang], v.version)}.md`;
      known.add(f);
      const text = texts[f];
      if (text === undefined) { out.push(`${TEXTS}/${f}: missing; a published version is never removed`); continue; }
      if (sha(text) !== v.texts?.[lang]) out.push(`${TEXTS}/${f}: is not the text recorded for version ${v.version}. A correction is a new version`);
      for (const [re, what] of UNFINISHED) { const m = re.exec(text); if (m) out.push(`${TEXTS}/${f}: carries ${what} (${m[0].slice(0, 40)})`); }
    }
    last[v.doc] = v;
  }
  if (register.versions.length) for (const f of RECORDS) {
    const why = unapproved(records?.[f] ?? {}, today());
    if (why) out.push(`${f}: ${why}`);
  }
  for (const f of Object.keys(texts)) if (!known.has(f)) out.push(`${TEXTS}/${f}: is in no version of ${REGISTER}`);
  for (const doc of Object.keys(register.inForce)) if (!last[doc]) out.push(`${REGISTER}: inForce names ${doc}, which has no version`);
  for (const [doc, v] of Object.entries(last)) {
    const n = register.inForce[doc];
    if (!Number.isInteger(n) || n < 1 || n > v.version) { out.push(`${REGISTER}: inForce.${doc} is ${JSON.stringify(n)}; it must be one of its versions, 1 to ${v.version}`); continue; }
    for (const [slug, want] of pagesOf(doc, n, texts)) {
      held.add(slug);
      if (want !== undefined && pages[`${slug}.md`] !== want) out.push(`${DIR}/${slug}.md: is not the text of version ${n} of ${doc}, the one in force`);
      if (shown[slug] !== n) out.push(`${DIR}/manifest.json: ${slug} shows version ${shown[slug] ?? 'none'}, and version ${n} of ${doc} is in force`);
    }
  }
  // An entry with a version is excused from the pins of tools/managed-legal.mjs, so it must be held here.
  for (const [slug, n] of Object.entries(shown)) if (n !== undefined && !held.has(slug)) out.push(`${DIR}/manifest.json: ${slug} says version ${n}, and its document has no version in force`);
  if (main) {
    main.versions.forEach((v, i) => {
      if (!register.versions[i]) out.push(`${REGISTER}: version ${v.version} of ${v.doc} is on main and is gone here. A published version is never removed`);
      else if (!same(register.versions[i], v)) out.push(`${REGISTER}: entry ${i + 1} is not the one main has (version ${v.version} of ${v.doc}). New versions go at the end, and a published one never changes`);
    });
    for (const [doc, n] of Object.entries(main.inForce)) if (!(register.inForce[doc] >= n)) out.push(`${REGISTER}: version ${n} of ${doc} is in force on main; ${JSON.stringify(register.inForce[doc])} would go back`);
  }
  return out;
}

/**
 * What stops Managed from opening on `today` (YYYY-MM-DD, UTC): every document needs a version
 * in force that already applies, and the role that approved it with the date, "<who>, YYYY-MM-DD".
 * Until 20 December 2026 the site could open with texts marked "not approved yet".
 */
export function openingProblems(register, today) {
  const out = [];
  for (const doc of Object.keys(DOCS)) {
    const v = register?.versions?.find((x) => x.doc === doc && x.version === register.inForce?.[doc]);
    if (!v) { out.push(`${REGISTER}: Managed is open and ${doc} has no published version in force; publish the approved texts first (--freeze)`); continue; }
    const name = `${REGISTER}: Managed is open and version ${v.version} of ${doc}`;
    if (!validDate(v.effective) || v.effective > today) out.push(`${name} applies from ${v.effective}, which has not come yet`);
    if (unapproved(v, today)) out.push(`${name} ${unapproved(v, today)}`);
  }
  return out;
}

/** The pages that show version n of a doc: its own in each language, and those that are one section of it. */
function pagesOf(doc, n, texts) {
  const out = [];
  for (const lang of LANGS) {
    const slug = DOCS[doc][lang];
    const text = texts[`${fileOf(slug, n)}.md`];
    out.push([slug, text]);
    const from = PAGES.find((p) => p.slug === slug).from;
    for (const p of PAGES) if (p.from === from && p.section) out.push([p.slug, text === undefined ? undefined : section(p.slug, text, p.section)]);
  }
  return out;
}

/** What web/managed/versions.json says, for the sign-up: one entry per version and language. */
export function publicList(register, site) {
  return {
    about: 'Every published version of the Filelayer Managed legal texts. A version never changes: sha256 is of the bytes at textUrl. inForce is the version each document\'s own page shows, the one a new account or a Pro purchase accepts. A version with existingAccountsFrom applies to accounts created before its effective date only from that date; until then they stay on the version before it.',
    inForce: register.inForce,
    versions: register.versions.flatMap((v) => LANGS.map((lang) => {
      const url = `${site}/managed/${fileOf(DOCS[v.doc][lang], v.version)}`;
      return { document: v.doc, language: lang, version: v.version, effective: v.effective, ...(v.existingAccountsFrom ? { existingAccountsFrom: v.existingAccountsFrom } : {}), url, textUrl: `${url}.txt`, sha256: v.texts[lang] };
    })),
  };
}

function write(register) {
  writeFileSync(join(ROOT, REGISTER), `${JSON.stringify(register, null, 2)}\n`);
}

function putInForce(register, doc, n) {
  const { texts } = readRegister();
  const manifest = JSON.parse(readFileSync(join(ROOT, DIR, 'manifest.json'), 'utf8'));
  for (const [slug, text] of pagesOf(doc, n, texts)) {
    writeFileSync(join(ROOT, DIR, `${slug}.md`), text);
    const e = manifest.pages.find((p) => p.slug === slug);
    e.version = n;
    e.pageSha = sha(text);
  }
  writeFileSync(join(ROOT, DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  register.inForce[doc] = n;
  write(register);
}

/** One command for the day of the approval, so no record is forgotten. */
function approve(by) {
  if (unapproved({ approvedBy: by }, today())) die(`--approve needs "<who>, YYYY-MM-DD", a date that has come; got ${JSON.stringify(by)}`);
  const { register, records } = readRegister();
  const done = [];
  const put = (file, o) => { if (unapproved(o, today())) { o.approvedBy = by; done.push(file); } };
  for (const v of register.versions) put(`${REGISTER} (version ${v.version} of ${v.doc})`, v);
  const [fills, manifest] = RECORDS;
  put(fills, records[fills]);
  put(manifest, records[manifest]);
  records[manifest].fillsSha = sha(JSON.stringify(records[fills])); // the manifest pins the fills, approval included
  write(register);
  for (const f of RECORDS) writeFileSync(join(ROOT, f), `${JSON.stringify(records[f], null, 2)}\n`);
  console.log(done.length ? `legal-versions: "${by}" written in ${done.join(', ')}.` : 'legal-versions: every record already says who approved it; nothing written.');
}

function die(why) { console.error(`legal-versions: ${why}`); process.exit(1); }

function freeze(args) {
  const value = (flag) => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
  const doc = value('--freeze');
  if (!Object.hasOwn(DOCS, doc ?? '')) die(`--freeze needs one of ${Object.keys(DOCS).join(', ')}`);
  const state = readRegister();
  const from = value('--from') ?? join(ROOT, DIR);
  const version = state.register.versions.filter((v) => v.doc === doc).length + 1;
  const texts = {};
  for (const lang of LANGS) texts[lang] = readFileSync(join(from, `${DOCS[doc][lang]}.md`), 'utf8');
  const existing = value('--existing-accounts-from');
  const entry = { doc, version, effective: value('--effective'), ...(existing ? { existingAccountsFrom: existing } : {}), approvedBy: value('--approved-by'), texts: Object.fromEntries(LANGS.map((l) => [l, sha(texts[l])])) };
  const next = {
    register: { ...state.register, inForce: version === 1 ? { ...state.register.inForce, [doc]: 1 } : state.register.inForce, versions: [...state.register.versions, entry] },
    texts: { ...state.texts, ...Object.fromEntries(LANGS.map((l) => [`${fileOf(DOCS[doc][l], version)}.md`, texts[l]])) },
    pages: state.pages,
    shown: state.shown,
    records: state.records,
  };
  // A first version goes into force with this command, so its pages are about to be it.
  if (version === 1) {
    const to = pagesOf(doc, 1, next.texts);
    next.pages = { ...next.pages, ...Object.fromEntries(to.map(([s, t]) => [`${s}.md`, t])) };
    next.shown = { ...next.shown, ...Object.fromEntries(to.map(([s]) => [s, 1])) };
  }
  const problems = problemsOf(next);
  if (problems.length) die(`nothing written.\n  ${problems.join('\n  ')}`);
  mkdirSync(join(ROOT, TEXTS), { recursive: true });
  for (const l of LANGS) writeFileSync(join(ROOT, TEXTS, `${fileOf(DOCS[doc][l], version)}.md`), texts[l]);
  if (version === 1) putInForce(next.register, doc, 1); else write(next.register);
  console.log(`legal-versions: version ${version} of ${doc} recorded, from ${entry.effective}. Run npm run build:guides.`);
}

/** main's register; null with the reason when it cannot be read. */
async function readMain() {
  try {
    const res = await fetch(MAIN, { signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return { main: null, absent: true };
    if (!res.ok) return { main: null, why: `GitHub answered ${res.status}` };
    return { main: await res.json() };
  } catch (e) { return { main: null, why: e.message }; }
}

async function check(args) {
  const state = readRegister();
  const read = args.includes('--offline') ? { main: null, why: '--offline' } : await readMain();
  const problems = problemsOf(state, read.main);
  const count = state.register?.versions?.length ?? 0;
  // main has no register only until the first one is merged, and that one is empty.
  if (read.absent && count) problems.push(`${REGISTER}: main has no register to compare with, and this one already has versions. The register is merged empty first`);
  if (read.why && process.env.CI && !args.includes('--offline')) problems.push(`main's register could not be read (${read.why}), so nothing shows that the published versions are unchanged`);
  if (problems.length) { for (const p of problems) console.error(`legal-versions: ${p}`); process.exit(1); }
  const what = count ? `${count} version(s), each text the bytes recorded, each page the version in force` : 'no version is published yet';
  console.log(read.why
    ? `legal-versions: ${what}. UNVERIFIED: that main's versions are all here unchanged (${read.why}).`
    : `legal-versions: clean. ${what}${read.main ? `; the ${read.main.versions.length} on main are here unchanged` : '; main has no register yet'}.`);
}

function selfTest() {
  const bad = [];
  const part = (lang) => (lang === 'en' ? '## Annex III. List\n\nA.\n' : '## Anexo III. Lista\n\nA.\n');
  const make = () => {
    const t1 = { en: `# T\n\nOne.\n\n${part('en')}`, es: `# T\n\nUno.\n\n${part('es')}` };
    const t2 = { en: `# T\n\nTwo.\n\n${part('en')}`, es: `# T\n\nDos.\n\n${part('es')}` };
    const e = (version, effective, t, existing) => ({ doc: 'dpa', version, effective, ...(existing ? { existingAccountsFrom: existing } : {}), approvedBy: 'the maintainer, 2020-01-01', texts: { en: sha(t.en), es: sha(t.es) } });
    const texts = { 'dpa-v1.md': t1.en, 'encargo-de-tratamiento-v1.md': t1.es, 'dpa-v2.md': t2.en, 'encargo-de-tratamiento-v2.md': t2.es };
    const pages = Object.fromEntries(pagesOf('dpa', 1, texts).map(([s, t]) => [`${s}.md`, t]));
    return { register: { inForce: { dpa: 1 }, versions: [e(1, '2030-01-01', t1), e(2, '2030-03-01', t2, '2030-03-31')] }, texts, pages, shown: { dpa: 1, 'encargo-de-tratamiento': 1, subprocessors: 1, subencargados: 1, terms: undefined }, records: Object.fromEntries(RECORDS.map((f) => [f, { approvedBy: 'the maintainer, 2020-01-01' }])) };
  };
  const clean = make();
  const mainNow = { inForce: { dpa: 1 }, versions: [clean.register.versions[0]] };
  for (const [what, main] of [['a register', null], ['a version added to main\'s', mainNow], ['main\'s own register', clean.register]]) {
    const p = problemsOf(make(), main);
    if (p.length) bad.push(`${what} was refused: ${p[0]}`);
  }
  if (Object.keys(clean.pages).length !== 4) bad.push(`a data processing agreement is shown on 4 pages, not ${Object.keys(clean.pages).length}`);
  const R = (s) => s.register.versions;
  const cases = [
    ['a text changed by one byte', (s) => { s.texts['dpa-v1.md'] += ' '; }, /not the text recorded/],
    ['a text removed', (s) => { delete s.texts['dpa-v2.md']; }, /missing/],
    ['a text in no version', (s) => { s.texts['terms-v1.md'] = '# T\n'; }, /in no version/],
    ['a version skipped', (s) => { R(s)[1].version = 3; }, /next version is 2/],
    ['a date that is not one', (s) => { R(s)[1].effective = '2030-02-30'; }, /must be a date/],
    ['a version that applies before the last', (s) => { R(s)[1].effective = '2030-01-01'; }, /not later than/],
    ['no approval', (s) => { R(s)[1].approvedBy = ' '; }, /has no approval/],
    ['a version published before anybody approved it', (s) => { R(s)[0].approvedBy = 'not approved yet'; }, /has no approval/],
    ...RECORDS.map((f) => [`${f} still saying nobody approved`, (s) => { s.records[f].approvedBy = 'not approved yet'; }, new RegExp(`${f.replaceAll('.', '\\.')}: has no approval`)]),
    ['one language only', (s) => { delete R(s)[1].texts.es; }, /both languages/],
    ['an unknown document', (s) => { R(s)[1].doc = 'constructor'; }, /not a document/],
    ['an extra field', (s) => { R(s)[1].note = 'x'; }, /nothing else/],
    ['a later version of a contract with one date only', (s) => { delete R(s)[1].existingAccountsFrom; }, /needs existingAccountsFrom/],
    ['existing accounts moved with less than 30 days\' notice', (s) => { R(s)[1].existingAccountsFrom = '2030-03-30'; }, /less than 30 days/],
    ['existing accounts moved on the first day', (s) => { R(s)[1].existingAccountsFrom = '2030-03-01'; }, /less than 30 days/],
    ['a second date that is not one', (s) => { R(s)[1].existingAccountsFrom = '2030-04-31'; }, /existingAccountsFrom must be a date/],
    ['a second date on a first version', (s) => { R(s)[0] = { ...R(s)[0], effective: R(s)[0].effective, existingAccountsFrom: '2030-02-01' }; const v = R(s)[0]; R(s)[0] = { doc: v.doc, version: v.version, effective: v.effective, existingAccountsFrom: v.existingAccountsFrom, approvedBy: v.approvedBy, texts: v.texts }; }, /first version has no existingAccountsFrom/],
    ['the second date out of its place', (s) => { const v = R(s)[1]; R(s)[1] = { doc: v.doc, version: v.version, effective: v.effective, approvedBy: v.approvedBy, texts: v.texts, existingAccountsFrom: v.existingAccountsFrom }; }, /in that order/],
    ['a version in force that does not exist', (s) => { s.register.inForce.dpa = 3; }, /inForce\.dpa/],
    ['no version in force', (s) => { s.register.inForce = {}; }, /inForce\.dpa/],
    ['in force without a version', (s) => { s.register.inForce.terms = 1; }, /has no version/],
    ['a page that is not the version in force', (s) => { s.pages['dpa.md'] = s.texts['dpa-v2.md']; }, /the one in force/],
    ['a section page that is not its section', (s) => { s.pages['subprocessors.md'] += 'B.\n'; }, /subprocessors\.md: is not/],
    ['a page whose entry has no version', (s) => { s.shown.dpa = undefined; }, /dpa shows version none/],
    ['a page excused from its pins by a version nobody published', (s) => { s.shown.terms = 1; }, /has no version in force/],
    ['a blank to fill', (s) => { const t = `${s.texts['dpa-v2.md']}\n*Last updated: [DATE OF PUBLICATION]*\n`; s.texts['dpa-v2.md'] = t; R(s)[1].texts.en = sha(t); }, /a blank to fill/],
    ['a draft marker', (s) => { const t = `<!-- BORRADOR -->\n${s.texts['dpa-v2.md']}`; s.texts['dpa-v2.md'] = t; R(s)[1].texts.en = sha(t); }, /a draft marker/],
    ['a published version rewritten, its text and its record both', (s) => { const t = s.texts['dpa-v1.md'].replace('One', 'Won'); s.texts['dpa-v1.md'] = t; s.pages['dpa.md'] = t; R(s)[0].texts.en = sha(t); }, /not the one main has/, mainNow],
    ['a published version removed, its text and its record both', (s) => { s.register = { inForce: {}, versions: [] }; s.texts = {}; s.shown = {}; }, /is gone here/, mainNow],
    ['a published date moved', (s) => { R(s)[0].effective = '2029-12-01'; }, /not the one main has/, mainNow],
    ['an older version back in force', () => {}, /would go back/, { ...clean.register, inForce: { dpa: 2 } }],
  ];
  for (const [what, change, why, main] of cases) {
    const s = make();
    change(s);
    const p = problemsOf(s, main ?? null);
    if (!p.some((x) => why.test(x))) bad.push(`${what} was accepted, or refused for another reason: ${p[0] ?? 'nothing'}`);
  }
  const ready = () => ({ inForce: Object.fromEntries(Object.keys(DOCS).map((d) => [d, 1])), versions: Object.keys(DOCS).map((doc) => ({ doc, version: 1, effective: '2030-01-02', approvedBy: 'the maintainer, 2030-01-01' })) });
  const opening = openingProblems(ready(), '2030-01-02');
  if (opening.length) bad.push(`approved texts in force do not let Managed open: ${opening[0]}`);
  const shut = [
    ['a text nobody approved', (r) => { r.versions[1].approvedBy = 'not approved yet'; }, /has no approval/],
    ['a text not approved, with a date', (r) => { r.versions[1].approvedBy = 'not approved yet, 2030-01-01'; }, /has no approval/],
    ['an approval without its date', (r) => { r.versions[2].approvedBy = 'the maintainer'; }, /has no approval/],
    ['an approval without who gave it', (r) => { r.versions[2].approvedBy = '2030-01-01'; }, /has no approval/],
    ['an approval with a date to come', (r) => { r.versions[0].approvedBy = 'the maintainer, 2030-01-03'; }, /has no approval/],
    ['a text that does not apply yet', (r) => { r.versions[3].effective = '2030-01-03'; }, /has not come yet/],
    ['a document with no version in force', (r) => { delete r.inForce.privacy; }, /privacy has no published version/],
  ];
  for (const [what, change, why] of shut) {
    const r = ready();
    change(r);
    if (!openingProblems(r, '2030-01-02').some((x) => why.test(x))) bad.push(`Managed could open with ${what}`);
  }
  for (const [doc, slugs] of Object.entries(DOCS)) for (const l of LANGS) if (!PAGES.some((p) => p.slug === slugs[l] && p.lang === l && !p.section)) bad.push(`${doc}: /managed/${slugs[l]} is not a page of tools/managed-legal.mjs`);
  for (const p of PAGES) if (!p.section && !Object.values(DOCS).some((d) => d[p.lang] === p.slug)) bad.push(`/managed/${p.slug} is a legal page and no document here has it, so it would have no versions`);
  if (bad.length) { for (const b of bad) console.error(`  self-test FAILED: ${b}`); process.exit(1); }
  console.log(`legal-versions --self-test: a clean register is accepted alone and against main, and ${cases.length} departures are each refused for their own reason; ${shut.length} ways to open Managed too early are refused.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) selfTest();
  else if (args.includes('--freeze')) freeze(args);
  else if (args.includes('--approve')) approve(args[args.indexOf('--approve') + 1]);
  else if (args.includes('--in-force')) {
    const m = /^([\w-]+)=(\d+)$/.exec(args[args.indexOf('--in-force') + 1] ?? '');
    const { register, texts } = readRegister();
    if (!m || !register.versions.some((v) => v.doc === m[1] && v.version === Number(m[2]))) die('--in-force needs <doc>=<n>, a recorded version');
    if (Number(m[2]) < register.inForce[m[1]]) die(`version ${register.inForce[m[1]]} of ${m[1]} is in force; going back is publishing the older text as a new version`);
    if (pagesOf(m[1], Number(m[2]), texts).some(([, t]) => t === undefined)) die('its texts are not on disk');
    putInForce(register, m[1], Number(m[2]));
    console.log(`legal-versions: version ${m[2]} of ${m[1]} is the one its page shows. Run npm run build:guides.`);
  } else await check(args);
}
