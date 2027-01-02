/**
 * GROWTH SCENARIOS ON /pricing: WHAT A PRODUCT OF EACH KIND WOULD PAY.
 *
 * A reader comparing prices wants to see a product like theirs, not a
 * formula. The risk is the opposite of help: a profile tuned until its price
 * looks good, a brand that reads as a customer, a load the service has never
 * carried. So, for every scenario in docs/pricing/scenarios/:
 *
 *   - its profile was written BEFORE any price was computed, and the page
 *     says when: `baseline` is fixed by its sha256 in BASELINE.sha256, and a
 *     later change is an entry appended to `history`, with its reason. Main's
 *     history is a prefix of this one (read from GitHub; UNVERIFIED offline);
 *   - its price is never in the file: the page computes it with estimate()
 *     from web/pricing-calculator.js, the same function as the calculator;
 *   - it carries "not yet load-tested at this scale" unless every peak per
 *     second and its storage are under what staging sustained without an
 *     error (docs/pricing/load-evidence.json), and a peak per second needs
 *     the scenario's own peakFactor: without one, the label stays;
 *   - a scenario without the label says, in its row and its card, that it is
 *     under what a load test on staging sustained, on which day, and that this
 *     is not a production ceiling, so no reader takes it for one;
 *   - a brand reference ("X-style") lives only in scenario-references.json,
 *     which only the text shown on selecting a scenario reads, and appears
 *     nowhere else that is published;
 *   - a scenario still marked placeholder cannot be published.
 *
 * The words are in docs/pricing/pricing.json (`scenarios`), and the note that
 * these are archetypes, not customers, is on the page with JavaScript or
 * without it. Required by D106 (15 December 2026) and its amendment.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DIR = 'docs/pricing/scenarios';
export const BASELINE = `${DIR}/BASELINE.sha256`;
export const REFERENCES = 'docs/pricing/scenario-references.json';
export const REFERENCES_OUT = 'web/pricing-references.json';
export const EVIDENCE = 'docs/pricing/load-evidence.json';
const MAIN = 'https://raw.githubusercontent.com/filelayer/filelayer/main';
export const NOTE = 'Illustrative product archetypes. Not actual customers or estimates of their infrastructure spend.';
export const LOAD_LABEL = 'not yet load-tested at this scale';
const SECONDS_A_MONTH = 30 * 24 * 3600;
const GB = 1000 * 1000 * 1000;

/** The assumptions a scenario states, in the order the page shows them. */
export const ASSUMPTIONS = ['activeUsers', 'uploadsPerMonth', 'avgUploadBytes', 'downloadsPerMonth', 'metadataCallsPerMonth', 'storedGb'];
const FIELDS = ['id', 'order', 'placeholder', 'size', 'product', 'baseline', 'history'];
const sha = (s) => createHash('sha256').update(s).digest('hex');
const validDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** A scenario's assumptions as they stand: the baseline, then every change in order. */
export function current(s) {
  const a = { ...s.baseline.assumptions };
  for (const h of s.history) a[h.field] = h.to;
  return a;
}

/** The usage estimate() reads, from a scenario's assumptions. */
export const usageOf = (a) => ({ uploads: a.uploadsPerMonth, uploadBytes: a.avgUploadBytes, downloads: a.downloadsPerMonth, metadataCalls: a.metadataCallsPerMonth, storageGb: a.storedGb, spendingLimit: NaN });

/**
 * The first plan that carries the month without refusing it, and its estimate.
 * opts goes to estimate(): with extra usage closed, a month past every plan is
 * the last plan's price, refused past what it includes.
 */
export function planFor(pricing, estimate, a, opts = {}) {
  const ids = Object.keys(pricing.plans);
  for (const id of ids) {
    const e = estimate(pricing, id, usageOf(a), opts);
    if (!e.refused) return e;
  }
  return estimate(pricing, ids[ids.length - 1], usageOf(a), opts);
}

/** Whether the scenario keeps the load label, and why. */
export function loadLabel(a, evidence) {
  if (!evidence) return { label: true, why: `${EVIDENCE} is not there` };
  if (!(a.peakFactor > 0)) return { label: true, why: 'the scenario states no peakFactor, so its peak per second is unknown' };
  const peak = (monthly) => (monthly / SECONDS_A_MONTH) * a.peakFactor;
  const ops = evidence.sustained_ops_per_second ?? {};
  const over = [
    ['upload', peak(a.uploadsPerMonth), ops.upload],
    ['download', peak(a.downloadsPerMonth), ops.download],
    ['metadata', peak(a.metadataCallsPerMonth), ops.metadata],
  ].filter(([, p, max]) => !(typeof max === 'number' && p <= max));
  if (!(typeof evidence.stored_bytes_per_project === 'number' && a.storedGb * GB <= evidence.stored_bytes_per_project)) over.push(['storage']);
  return over.length ? { label: true, why: `over what staging sustained: ${over.map((x) => x[0]).join(', ')}` } : { label: false, why: `under what staging sustained in run ${evidence.run}` };
}

/** Everything wrong with the scenarios. `main` maps a file name to main's copy, or is null when not read. */
export function scenarioProblems({ scenarios, baseline, references, published, words }, main = null) {
  const out = [];
  if (!scenarios.length) return [`${DIR}: no scenario`];
  const listed = new Map(baseline.split('\n').filter(Boolean).map((l) => { const [h, id] = l.trim().split(/\s+/); return [id, h]; }));
  const ids = new Set();
  for (const { file, s } of scenarios) {
    const at = `${DIR}/${file}`;
    if (JSON.stringify(Object.keys(s)) !== JSON.stringify(FIELDS)) { out.push(`${at}: needs ${FIELDS.join(', ')}, in that order, and nothing else`); continue; }
    if (file !== `${s.id}.json`) out.push(`${at}: its id is ${s.id}; the file is named after it`);
    ids.add(s.id);
    if (s.placeholder !== false) out.push(`${at}: still a placeholder; the profile is written, dated and hashed before it is published`);
    if (!/^[A-Z][^,]*, [\d,]+ active users$/.test(s.size ?? '')) out.push(`${at}: size starts with the kind of product and its active users ("Docs workspace, 5,000 active users"), and says no more`);
    const b = s.baseline ?? {};
    if (!validDate(b.date)) out.push(`${at}: baseline.date is the day the profile was written, YYYY-MM-DD`);
    for (const k of ASSUMPTIONS) {
      if (!(typeof b.assumptions?.[k] === 'number' && b.assumptions[k] >= 0)) out.push(`${at}: baseline.assumptions.${k} is a number`);
      if (typeof b.why?.[k] !== 'string' || !b.why[k].trim()) out.push(`${at}: baseline.why.${k} says why that figure is believable`);
    }
    if (listed.get(s.id) !== sha(JSON.stringify(b))) out.push(`${at}: its baseline is not the one in ${BASELINE}. A profile changes only by an entry in history, with its reason`);
    let last = b.date;
    for (const [i, h] of (s.history ?? []).entries()) {
      const where = `${at}: history entry ${i + 1}`;
      if (JSON.stringify(Object.keys(h)) !== JSON.stringify(['date', 'field', 'to', 'reason'])) { out.push(`${where} needs date, field, to and reason, and nothing else`); continue; }
      if (!validDate(h.date) || h.date < last) out.push(`${where}: its date is not on or after the one before`);
      if (![...ASSUMPTIONS, 'peakFactor'].includes(h.field)) out.push(`${where}: ${h.field} is not an assumption`);
      if (!(typeof h.to === 'number' && h.to >= 0)) out.push(`${where}: to is a number`);
      if (!/\S{3,}/.test(h.reason ?? '') || /\bprice|\bcost|cheaper|expensive/i.test(h.reason)) out.push(`${where}: the reason is about the profile, never about the price it gives`);
      last = h.date;
    }
    const before = main?.[file];
    if (before) {
      const was = JSON.stringify(before.history ?? []);
      if (JSON.stringify((s.history ?? []).slice(0, (before.history ?? []).length)) !== was) out.push(`${at}: main's history is not where it was. Entries are only appended`);
      if (JSON.stringify(before.baseline) !== JSON.stringify(b)) out.push(`${at}: the baseline on main changed`);
    }
  }
  for (const id of listed.keys()) if (!ids.has(id)) out.push(`${BASELINE}: ${id} has no scenario; a published one is not removed`);
  // A brand is in its own file, and nowhere else that is published.
  for (const [id, ref] of Object.entries(references)) {
    if (!ids.has(id)) out.push(`${REFERENCES}: ${id} is not a scenario`);
    if (!/^[A-Z][\w.]*(?: [A-Z][\w.]*)?-style$|^inspired by [A-Z]/.test(ref)) out.push(`${REFERENCES}: "${ref}" is "X-style" or "inspired by X", nothing else`);
    const brand = ref.replace(/-style$|^inspired by /g, '');
    for (const [where, text] of Object.entries(published)) if (where !== REFERENCES_OUT && new RegExp(`\\b${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text)) out.push(`${where} names ${brand}; a brand reference is shown only on selecting a scenario`);
  }
  // The words that must be on the page, with or without JavaScript.
  if (words?.note !== NOTE) out.push(`docs/pricing/pricing.json: scenarios.note is not "${NOTE}"`);
  if (words?.loadLabel !== LOAD_LABEL) out.push(`docs/pricing/pricing.json: scenarios.loadLabel is not "${LOAD_LABEL}"`);
  for (const k of ['estimates', 'proNotOpen', 'pastPlan', 'noBackup', 'sameFormula']) if (!words?.[k]) out.push(`docs/pricing/pricing.json: scenarios.${k} is missing`);
  if (!/\{date\}/.test(words?.underLoad ?? '') || !/not a production ceiling/.test(words?.underLoad ?? '')) out.push('docs/pricing/pricing.json: scenarios.underLoad says when the staging load test ran ({date}) and that it is not a production ceiling');
  if (/enterprise|contact (us|sales)|talk to/i.test(JSON.stringify(words ?? {}))) out.push('docs/pricing/pricing.json: the scenarios offer no Enterprise plan and no sales contact');
  return out;
}

/** The scenarios and their files, as they are on disk. */
export function readScenarios(root) {
  const dir = join(root, DIR);
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
  const scenarios = files.map((file) => ({ file, s: JSON.parse(readFileSync(join(dir, file), 'utf8')) })).sort((a, b) => a.s.order - b.s.order);
  const read = (f, d) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : d);
  return {
    scenarios,
    baseline: read(BASELINE, ''),
    references: JSON.parse(read(REFERENCES, '{}')),
    evidence: existsSync(join(root, EVIDENCE)) ? JSON.parse(read(EVIDENCE)) : null,
  };
}

/** Every published text a brand must not be in: the site, llms.txt and the scenario files. */
export function publishedTexts(root) {
  const out = {};
  const walk = (d) => { for (const f of readdirSync(join(root, d), { withFileTypes: true })) { const p = `${d}/${f.name}`; if (f.isDirectory()) walk(p); else if (/\.(html|json|xml|txt|js|md)$/.test(f.name)) out[p] = readFileSync(join(root, p), 'utf8'); } };
  walk('web');
  walk(DIR);
  out['llms.txt'] = readFileSync(join(root, 'llms.txt'), 'utf8');
  out['docs/pricing/pricing.json'] = readFileSync(join(root, 'docs/pricing/pricing.json'), 'utf8');
  return out;
}

/** main's copy of each scenario, or null with the reason. */
export async function readMain(files) {
  try {
    const got = {};
    for (const f of files) {
      const res = await fetch(`${MAIN}/${DIR}/${f}`, { signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) continue;
      if (!res.ok) return { main: null, why: `GitHub answered ${res.status}` };
      got[f] = await res.json();
    }
    return { main: got };
  } catch (e) { return { main: null, why: e.message }; }
}

/** The day the commit that first added BASELINE.sha256 was made, or null when history is not here. */
export function baselineCommitDay(root) {
  try {
    const d = execFileSync('git', ['log', '--diff-filter=A', '--format=%cs', '--', BASELINE], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').pop();
    return validDate(d) ? d : null;
  } catch { return null; }
}

export { sha };

/** Every refusal, each on its own, on a synthetic scenario. Returns what went wrong. */
export function selfTest() {
  const bad = [];
  const words = { note: NOTE, loadLabel: LOAD_LABEL, estimates: 'Estimates, not quotes.', proNotOpen: 'Pro cannot be bought yet.', pastPlan: 'Past what Pro includes.', noBackup: 'No backup copy.', sameFormula: 'The same formula keeps applying.', underLoad: 'under what staging sustained on {date}; not a production ceiling' };
  const make = () => {
    const baseline = { date: '2030-01-01', assumptions: { activeUsers: 50, uploadsPerMonth: 300, avgUploadBytes: 200000, downloadsPerMonth: 3000, metadataCallsPerMonth: 9000, storedGb: 1 }, why: Object.fromEntries(ASSUMPTIONS.map((k) => [k, 'Because a small team works that way.'])) };
    const s = { id: 'side', order: 1, placeholder: false, size: 'Side project, 50 active users', product: 'A to-do app with attachments', baseline, history: [] };
    return { scenarios: [{ file: 'side.json', s }], baseline: `${sha(JSON.stringify(baseline))}  side\n`, references: { side: 'Trello-style' }, published: { 'web/pricing.html': '<p>A to-do app</p>', [REFERENCES_OUT]: '{"side":"Trello-style"}' }, words };
  };
  const clean = scenarioProblems(make());
  if (clean.length) bad.push(`a clean scenario was refused: ${clean[0]}`);
  const later = make();
  later.scenarios[0].s.history.push({ date: '2030-02-01', field: 'storedGb', to: 2, reason: 'MB decimal, not MiB' });
  const mainHad = { 'side.json': JSON.parse(JSON.stringify(later.scenarios[0].s)) };
  if (scenarioProblems(later, mainHad).length) bad.push('a scenario with one change appended, as main has it, was refused');
  const S = (x) => x.scenarios[0].s;
  const cases = [
    ['a placeholder', (x) => { S(x).placeholder = true; }, /placeholder/],
    ['a size that does not start with its kind and users', (x) => { S(x).size = 'Small'; }, /size starts/],
    ['a baseline changed in place', (x) => { S(x).baseline.assumptions.storedGb = 2; }, /not the one in/],
    ['an assumption with no reason', (x) => { S(x).baseline.why.storedGb = ''; }, /why\.storedGb/],
    ['a change made for the price', (x) => { S(x).history.push({ date: '2030-02-01', field: 'storedGb', to: 2, reason: 'so the price is lower' }); }, /never about the price/],
    ['a change dated before the one before it', (x) => { S(x).history.push({ date: '2029-12-01', field: 'storedGb', to: 2, reason: 'units' }); }, /on or after/],
    ['a change to something that is not an assumption', (x) => { S(x).history.push({ date: '2030-02-01', field: 'price', to: 2, reason: 'units' }); }, /not an assumption/],
    ['main\'s history rewritten', (x) => { S(x).history.push({ date: '2030-02-01', field: 'storedGb', to: 3, reason: 'other units' }); }, /Entries are only appended/, mainHad],
    ['a scenario main has, removed', (x) => { x.scenarios = []; }, /no scenario/],
    ['a brand on the page', (x) => { x.published['web/pricing.html'] += ' Trello'; }, /names Trello/],
    ['a brand in the scenario file', (x) => { x.published['docs/pricing/scenarios/side.json'] = '"Trello"'; }, /names Trello/],
    ['a brand said as a comparison', (x) => { x.references.side = 'like Trello'; }, /"X-style" or "inspired by X"/],
    ['the archetype note changed', (x) => { x.words.note = 'Examples.'; }, /scenarios\.note/],
    ['the load label changed', (x) => { x.words.loadLabel = 'tested'; }, /scenarios\.loadLabel/],
    ['no line on the missing backup', (x) => { delete x.words.noBackup; }, /noBackup/],
    ['an unlabelled scenario read as production', (x) => { x.words.underLoad = 'load-tested on {date}'; }, /underLoad/],
    ['an unlabelled scenario with no date', (x) => { x.words.underLoad = 'under staging; not a production ceiling'; }, /underLoad/],
    ['an Enterprise offer', (x) => { x.words.sameFormula = 'Past it, talk to us about Enterprise.'; }, /no Enterprise/],
  ];
  for (const [what, change, why, main] of cases) {
    const x = make();
    change(x);
    if (!scenarioProblems(x, main ?? null).some((p) => why.test(p))) bad.push(`${what} was accepted`);
  }
  // The load label goes only when every peak and the storage are under what staging sustained.
  const a = { ...current(make().scenarios[0].s), peakFactor: 10 };
  const ev = { run: 'r', sustained_ops_per_second: { upload: 5, download: 10, metadata: 10 }, stored_bytes_per_project: 5.47e9 };
  if (!loadLabel(a, null).label) bad.push('the label went without the load evidence');
  if (!loadLabel({ ...a, peakFactor: undefined }, ev).label) bad.push('the label went without a peakFactor');
  if (loadLabel(a, ev).label) bad.push('a scenario under every figure of the evidence kept the label');
  if (!loadLabel({ ...a, storedGb: 6 }, ev).label) bad.push('a scenario storing more than staging did lost the label');
  if (!loadLabel({ ...a, downloadsPerMonth: 1e9 }, ev).label) bad.push('a scenario over the download rate lost the label');
  return { bad, count: cases.length + 5 };
}
