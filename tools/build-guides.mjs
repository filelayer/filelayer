#!/usr/bin/env node
/**
 * THE GUIDES, SERVED WHERE THEY CAN BE FOUND.
 *
 *   node tools/build-guides.mjs           # write web/guides/ and web/sitemap.xml
 *   node tools/build-guides.mjs --check   # fail if what is committed is stale
 *
 * -----------------------------------------------------------------------------
 * WHY THIS EXISTS
 * -----------------------------------------------------------------------------
 *
 * On 5 October 2026 discovery was measured properly for the first time: the ten
 * questions a developer would actually type were put to a web search, and
 * Filelayer appeared in NONE of them. Not the homepage, not the README, not the
 * npm page, not a guide. The only string this project ranks for is its own
 * name, which means nothing finds it unless the reader already knew it existed.
 *
 * That is a worse finding than the staleness fixed the same morning, and it has
 * a structural cause rather than a content one. `filelayer.dev` was ONE
 * `index.html`, and `sitemap.xml` had one URL. Meanwhile four of those ten
 * questions already had careful, CI-verified answers written -- they were just
 * stored as markdown inside a source repository, where nothing searching for
 * the question can find them. Three of the four guide titles ARE the question,
 * word for word.
 *
 * So this generates nothing new. It serves what exists where it can be reached.
 * The instruction against low-quality SEO content is exactly right, and this is
 * the opposite of it: no page here says anything that was not already written,
 * reviewed, and executed by `npm run check:docs`.
 *
 * -----------------------------------------------------------------------------
 * THE ONE PROPERTY THAT MATTERS
 * -----------------------------------------------------------------------------
 *
 * The markdown in `docs/guides/` is the only source of truth. The HTML is
 * derived and is never edited. `--check` regenerates in memory and fails the
 * build if a single byte differs from what is committed.
 *
 * This is not a general precaution. The defect found hours before this file was
 * written was a hand-maintained copy of a fact on the homepage drifting three
 * releases behind the same fact in the trust table on the same page. A second
 * hand-written copy of a guide would be the same mistake with four times the
 * surface.
 *
 * -----------------------------------------------------------------------------
 * THE RENDERER REFUSES WHAT IT DOES NOT UNDERSTAND
 * -----------------------------------------------------------------------------
 *
 * Markdown renderers degrade gracefully: handed syntax they do not implement,
 * they emit the source text and carry on. That is the wrong failure mode here.
 * A guide whose table silently renders as a row of pipes, or whose link renders
 * as literal brackets, is a published page that misrepresents work we are
 * asking people to trust, and nobody would notice until a stranger did.
 *
 * So every block and every inline construct is explicitly recognised, and
 * anything else throws with a file and line number. `scripts` keeps zero root
 * dependencies, which is a property worth keeping, but the reason this is
 * hand-written rather than `marked` is not dependency count: it is that a
 * dependency would render the unknown construct quietly and this refuses to.
 * The corpus it must handle is bounded and measured -- h1 to h3, paragraphs,
 * fenced code, unordered and ordered lists, rules, tables, blockquotes, and
 * inline code, bold, emphasis and links -- and if a guide ever needs a
 * construct outside that set, the build stops and asks for it to be added.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAll as compareFacts, selfTest as compareFactsSelfTest } from './check-compare-facts.mjs';
import { DOCS, fileOf, openingProblems, publicList, readRegister } from './legal-versions.mjs';
import { docSampleFiles } from './doc-sample-files.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');

// WHAT FILELAYER DOES NOT DO HAS ONE SOURCE: the LIMITATIONS.md the package ships. The package is
// found, not named: the one directory under packages/ that holds filelayer's specification,
// spec/filelayer.yaml (on main its package.json is private, so nothing is
// published from here; it is mirrored from the tag and compared with npm by check:a1-spec). /stability carries the list where
// its markdown has the marker line, from its first "## " section on, one heading level down.
// Until alpha.4 each page kept its own list, and the two said different things.
export function limitsSource(root = ROOT) {
  const found = readdirSync(join(root, 'packages')).filter((d) => existsSync(join(root, 'packages', d, 'spec', 'filelayer.yaml')));
  if (found.length !== 1) throw new Error(`one package under packages/ holds spec/filelayer.yaml and is the source of filelayer's limits; found ${found.length}`);
  if (!existsSync(join(root, 'packages', found[0], 'LIMITATIONS.md'))) throw new Error(`packages/${found[0]} has no LIMITATIONS.md`);
  return `packages/${found[0]}/LIMITATIONS.md`;
}
export const LIMITS_MARKER = '<!-- the list in the package LIMITATIONS.md -->';
// One page since 1 January 2027: /trust and /stability both printed the whole list, some 1,500
// words twice; /trust now links the list on /stability.
export const LIMITS_PAGES = ['docs/a1-guides/stability.md'];
// A CORRECTION, NOT A SECOND LIST. The package on npm cannot change until its next release, and
// Managed can change before that. When a sentence in the published LIMITATIONS.md stops being
// true, the pages print the corrected sentence in its place, and only that sentence: each entry
// must match the package text exactly once, so the build fails the day a release fixes or
// rewords it, and the entry is then deleted. Until 23 December 2026 the list said the app's
// role could never remove audit events; Managed then let it remove expired ones.
// filelayer 1.0.0-alpha.5 says so itself, so that correction is gone.
// 27 December 2026: alpha.5 said every download is sent with nosniff, which was
// not so with delivery "redirect"; filelayer 1.0.0-alpha.6 says so itself, so
// that correction is gone too.
// 31 December 2026: alpha.6 says s3() "has not been tested against AWS S3". The daily run
// in proof.yml has tested it against a real AWS S3 bucket since 30 December 2026 (run
// 52865547621, record s3-aws on proof-history). The fix in the package's own text goes to
// a1-core for the next release, and this entry is deleted then.
export const LIMITS_CORRECTIONS = [
  {
    was: 'It has not been tested against AWS S3 or Backblaze B2 in this\n  package.',
    now: 'Since 30 December 2026 (UTC) it has also been run against a real AWS S3\n  bucket, as a job of the same daily run. It has not been tested against Backblaze B2 in this package.',
  },
];
export function limitsBlock(text = readFileSync(join(ROOT, limitsSource()), 'utf8'), corrections = LIMITS_CORRECTIONS) {
  for (const { was, now } of corrections) {
    const n = text.split(was).length - 1;
    if (n !== 1) throw new Error(`the package LIMITATIONS.md says ${JSON.stringify(was)} ${n} times, not once: a release changed it, so delete its entry in LIMITS_CORRECTIONS`);
    text = text.replace(was, now);
  }
  const from = text.search(/^## /m);
  if (from < 0) throw new Error('the package LIMITATIONS.md has no "## " section');
  return text.slice(from).replace(/^## /gm, '### ').replace(/\n*$/, '\n');
}
function withLimits(md, src, text, corrections) {
  const n = md.split(LIMITS_MARKER).length - 1;
  if (LIMITS_PAGES.includes(src) !== (n === 1)) throw new Error(`${src}: the marker ${LIMITS_MARKER} must be in ${LIMITS_PAGES.join(' and ')}, once each, and nowhere else (found ${n})`);
  return n ? md.replace(LIMITS_MARKER, limitsBlock(text, corrections).trimEnd()) : md;
}
const SRC = join(ROOT, 'docs', 'guides');
const OUT = join(ROOT, 'web', 'guides');
const SITE = 'https://filelayer.dev';
const CHECK = process.argv.includes('--check');

const VERSION = JSON.parse(readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8')).version;

// ---- THE A1 GUIDES (D099) ---------------------------------------------------
//
// Pages for filelayer@1.0.0-alpha.6 live in docs/a1-guides/ and are served
// beside the 0.37 guides, under /guides/ and in the same index. Their code is
// not written in the page: a line `{{example: <ref>}}` is replaced by what the
// specification of that version says, from docs/a1-guides/spec/filelayer.json
// (pinned to the published package by tools/a1-spec.mjs). So a page cannot
// show an example the API does not have, and a reference that names nothing
// fails the build.
//
//     {{example: guides.examples.<task>.<framework>.<auth>}}   code, file by file
//     {{example: operations.<operation>#<example name>}}        request and response
//     {{example: conventions.<name>}}   {{example: settings.<field>}}   {{example: buildTools.<tool>}}
//     {{readme: <section>}}     a section of the package's README, verbatim
//     {{vendor: <file>}}        a document the package ships, verbatim
//     {{init: <framework>.<auth>}}   the self-hosted setup init of that version writes
//     {{rules: <file>}}         the Agent Skill's Rules, as a block to paste into <file>
//
// `node tools/build-guides.mjs --refs` lists every reference the specification
// allows today. A {{ anywhere else on a line is refused: an example is a block,
// so it stands on its own line.
const A1_DIR = join(ROOT, 'docs', 'a1-guides');
const A1_SPEC_FILE = 'docs/a1-guides/spec/filelayer.json';
const A1 = existsSync(join(ROOT, A1_SPEC_FILE)) ? JSON.parse(readFileSync(join(ROOT, A1_SPEC_FILE), 'utf8')) : null;
// Pages of the A1 set that are not guides, and where they are served.
const A1_ROUTES = { 'stability.md': '/stability', 'prove-isolation.md': '/prove-isolation' };

export function a1Refs(spec) {
  const refs = [];
  for (const [task, v] of Object.entries(spec.guides.examples)) {
    for (const [fw, byAuth] of Object.entries(v)) {
      if (fw === 'summary') continue;
      for (const auth of Object.keys(byAuth)) refs.push(`guides.examples.${task}.${fw}.${auth}`);
    }
  }
  for (const [op, o] of Object.entries(spec.operations)) for (const e of o.examples ?? []) refs.push(`operations.${op}#${e.name}`);
  for (const c of Object.keys(spec.conventions)) refs.push(`conventions.${c}`);
  for (const f of Object.keys(spec.settings.fields)) refs.push(`settings.${f}`);
  for (const b of Object.keys(spec.buildTools)) refs.push(`buildTools.${b}`);
  return refs;
}

// {{init: <framework>.<auth>}}: the self-hosted setup as the published init
// wrote it into a fixture app (docs/a1-guides/init/, kept and checked against
// npm by tools/a1-init.mjs): the command, each file it created (whole) or
// changed (the lines it added), the variables and the next steps it printed.
const A1_INIT_DIR = join(A1_DIR, 'init');
export const a1InitRefs = () => (existsSync(A1_INIT_DIR) ? readdirSync(A1_INIT_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort() : []);

function a1Init(key, file, line, capture = null) {
  if (!capture && (!/^[a-z]+\.[a-z]+$/.test(key) || !a1InitRefs().includes(key))) {
    throw new Unsupported(file, line, `{{init: ${key}}} names no capture in docs/a1-guides/init/ (${a1InitRefs().join(', ')})`, key);
  }
  const { command, answer, written } = capture ?? JSON.parse(readFileSync(join(A1_INIT_DIR, `${key}.json`), 'utf8'));
  // Everything init printed is shown as code: its text is init's, not markdown, and it carries
  // things like "Authorization: Bearer <CRON_SECRET>" that prose would read as HTML.
  const block = (lang, code) => {
    if (/^\s*(```|~~~)/m.test(code)) throw new Unsupported(file, line, `{{init: ${key}}}: init printed a code fence, which cannot be shown inside one`, key);
    return fence(lang, code);
  };
  const parts = [block('sh', command)];
  for (const f of answer.files) {
    if (!/^[\w./\[\]-]+$/.test(f.path)) throw new Unsupported(file, line, `{{init: ${key}}}: init named a file this page cannot label safely: ${f.path}`, key);
    parts.push(f.action === 'create' ? `\`${f.path}\`\n\n${block(fenceLang(f.path), written[f.path])}` : `\`${f.path}\`, the lines added:\n\n${block('diff', f.diff)}`);
  }
  parts.push(block('text', answer.env.join('\n')));
  parts.push(block('text', answer.next.map((n) => n.replace(/^\s+/, '')).join('\n')));
  return parts.join('\n\n');
}

const fenceLang = (path) => (/\.(ts|tsx|mts|cts)$/.test(path) ? 'ts' : /\.(js|mjs|cjs|jsx)$/.test(path) ? 'js' : /\.json$/.test(path) ? 'json' : /\.(sh|env)$|^\.env/.test(path) ? 'sh' : 'text');
const fence = (lang, code) => `\`\`\`${lang}\n${code.replace(/\n+$/, '')}\n\`\`\``;

function a1Example(spec, ref, file, line) {
  const no = () => new Unsupported(file, line, `{{example: ${ref}}} names nothing in the specification of filelayer@${A1.version}; node tools/build-guides.mjs --refs lists what does`, ref);
  let m = /^guides\.examples\.([\w-]+)\.([\w-]+)\.([\w*-]+)$/.exec(ref);
  if (m) {
    const files = spec.guides.examples[m[1]]?.[m[2]]?.[m[3]];
    if (!Array.isArray(files) || !files.length) throw no();
    // "(shell)" is commands; another path in parentheses is a fragment, not a
    // file ("(settings)", "(vercel.json)"), shown without a file name.
    return files
      .map((f) => (f.path === '(shell)' ? fence('sh', f.code) : f.path.startsWith('(') ? fence('ts', f.code) : `\`${f.path}\`\n\n${fence(fenceLang(f.path), f.code)}`))
      .join('\n\n');
  }
  m = /^operations\.([\w.]+)#(.+)$/.exec(ref);
  if (m) {
    const op = spec.operations[m[1]];
    const ex = op?.examples?.find((e) => e.name === m[2]);
    if (!op || !ex || !op.http) throw no();
    const req = ex.request ?? {};
    let path = op.http.path.replace(/\{(\w+)\}/g, (_, k) => req.path?.[k] ?? `{${k}}`);
    const q = Object.entries(req.query ?? {});
    if (q.length) path += `?${q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')}`;
    const request = `${op.http.method} ${path}${req.body !== undefined ? `\ncontent-type: application/json\n\n${JSON.stringify(req.body, null, 2)}` : ''}`;
    const res = ex.response ?? {};
    const response = `HTTP ${res.status}${res.body !== undefined ? `\ncontent-type: application/json\n\n${JSON.stringify(res.body, null, 2)}` : ''}`;
    return `${fence('http', request)}\n\n${fence('http', response)}`;
  }
  m = /^conventions\.([\w-]+)$/.exec(ref);
  if (m) {
    const c = spec.conventions[m[1]];
    const text = typeof c === 'string' ? c : c?.rule ?? c?.what;
    if (typeof text !== 'string') throw no();
    return text.trim();
  }
  m = /^settings\.([\w-]+)$/.exec(ref);
  if (m) {
    const s = spec.settings.fields[m[1]];
    if (!s) throw no();
    const type = typeof s.type === 'string' ? s.type : s.enum ? s.enum.join(' | ') : 'see the reference';
    const def = s.default !== undefined ? `, default \`${JSON.stringify(s.default)}\`` : '';
    return `\`${m[1]}\` (${type}${def}): ${s.what ?? ''}`.trim();
  }
  m = /^buildTools\.([\w-]+)$/.exec(ref);
  if (m) {
    const b = spec.buildTools[m[1]];
    if (!b) throw no();
    const parts = [b.summary, b.details].filter((x) => typeof x === 'string').map((x) => x.trim());
    if (b.import?.module && b.import?.export) parts.push(fence('ts', `import { ${b.import.export} } from "${b.import.module}";`));
    return parts.join('\n\n');
  }
  throw no();
}

// {{rules: <file>}} (30 Dec 2026): the "## Rules" list of the Agent Skill the
// package ships, with the skill's description, as one block to paste into a
// coding agent's own rules file: a Cursor project rule, CLAUDE.md or AGENTS.md.
// It is read from packages/a1/skills/filelayer/SKILL.md, which tools/a1-spec.mjs
// holds byte for byte to the SKILL.md in the published tarball (MIRRORED), so
// the page cannot show a rule the package does not, and a new rule in the next
// version reaches the page when the pin moves, with nobody copying it by hand.
// Only the three destinations below are known; any other name is refused,
// because the block's header is written for its file.
const A1_SKILL = 'packages/a1/skills/filelayer/SKILL.md';
export const RULES_FILES = ['.cursor/rules/filelayer.mdc', 'CLAUDE.md', 'AGENTS.md'];
export function a1Rules(dest, file, line, skill = readFileSync(join(ROOT, A1_SKILL), 'utf8')) {
  if (!RULES_FILES.includes(dest)) throw new Unsupported(file, line, `{{rules: ${dest}}} names a file this generator has no header for (${RULES_FILES.join(', ')})`, dest);
  // The front matter's description is a double-quoted scalar; read it as one
  // (for its escapes, YAML's and JSON's agree), so a \" in it is a quote here.
  const quoted = /^---\n[\s\S]*?^description: ("(?:[^"\\]|\\.)*")$[\s\S]*?^---$/m.exec(skill)?.[1];
  let desc = null;
  try { desc = quoted && JSON.parse(quoted); } catch {}
  if (!desc) throw new Unsupported(file, line, `${A1_SKILL} has no description in its front matter`, dest);
  const lines = skill.split('\n');
  const start = lines.indexOf('## Rules');
  if (start < 0) throw new Unsupported(file, line, `${A1_SKILL} has no "## Rules" section`, dest);
  let end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l));
  if (end < 0) end = lines.length;
  const rules = lines.slice(start + 1, end).join('\n').trim();
  if (!rules || rules.split('\n').some((l) => !l.startsWith('- '))) throw new Unsupported(file, line, `${A1_SKILL}: the Rules section is not one list of "- " lines`, dest);
  const stamp = `These are the rules of filelayer@${A1.version}'s Agent Skill. Copy them again when you upgrade.`;
  const body = dest.endsWith('.mdc')
    ? `---\ndescription: ${JSON.stringify(desc)}\nalwaysApply: false\n---\n\n# Filelayer\n\n${stamp}\n\n${rules}`
    : `## Filelayer\n\n${desc} ${stamp}\n\n${rules}`;
  return `\`${dest}\`\n\n${fence('md', body)}`;
}

function a1Readme(section, file, line) {
  const readme = readFileSync(join(A1_DIR, 'vendor', 'README.md'), 'utf8');
  const lines = readme.split('\n');
  const start = lines.findIndex((l) => l === `## ${section}`);
  if (start < 0) throw new Unsupported(file, line, `the package README has no section "## ${section}"`, section);
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

function a1Vendor(name, file, line) {
  const path = join(A1_DIR, 'vendor', name);
  if (!/^[\w.-]+$/.test(name) || !existsSync(path)) throw new Unsupported(file, line, `docs/a1-guides/vendor/${name} does not exist`, name);
  return readFileSync(path, 'utf8').trim();
}

// A 1.0 page names the version it describes as filelayer@<version>, written by
// hand in its prose. Every such mention must be the pinned version, or the
// prose stays behind when the pin moves while the generated blocks move on
// (06, 30 Dec 2026). Other spellings ("1.0.0-alpha.3.1 or later", a tag in a
// source list) are left alone: they name another version on purpose.
export function a1VersionProblem(md, version = A1?.version) {
  for (const m of md.matchAll(/filelayer@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/g)) {
    const v = m[1].replace(/\.$/, '');
    if (v !== version) return `names filelayer@${v}, and the pages describe filelayer@${version}`;
  }
  return null;
}

export function a1Expand(md, file, spec = A1?.spec) {
  const stale = a1VersionProblem(md);
  if (stale) throw new Unsupported(file, 1, stale, 'filelayer@');
  return md
    .split('\n')
    .map((l, i) => {
      const m = /^\{\{(example|readme|vendor|init|rules): ([^}]+)\}\}\s*$/.exec(l);
      if (m) {
        if (!spec) throw new Unsupported(file, i + 1, `${A1_SPEC_FILE} is missing`, l);
        const arg = m[2].trim();
        if (m[1] === 'init') return a1Init(arg, file, i + 1);
        if (m[1] === 'rules') return a1Rules(arg, file, i + 1);
        return m[1] === 'example' ? a1Example(spec, arg, file, i + 1) : m[1] === 'readme' ? a1Readme(arg, file, i + 1) : a1Vendor(arg, file, i + 1);
      }
      if (/\{\{/.test(l)) {
        throw new Unsupported(file, i + 1, 'a {{...}} that is not a whole line {{example: <ref>}}, {{readme: <section>}}, {{vendor: <file>}}, {{init: <framework>.<auth>}} or {{rules: <file>}}; an example is a block, so it stands on its own line', l);
      }
      return l;
    })
    .join('\n');
}

if (process.argv.includes('--refs')) {
  if (!A1) {
    console.error(`build-guides --refs: ${A1_SPEC_FILE} is missing`);
    process.exit(1);
  }
  console.log([...a1Refs(A1.spec), ...a1InitRefs().map((k) => `init: ${k}`)].join('\n'));
  process.exit(0);
}

/** Thrown with a location, because a renderer that refuses must say where. */
class Unsupported extends Error {
  constructor(file, line, what, text) {
    super(
      `${file}:${line} uses markdown this renderer does not implement: ${what}\n` +
        `      > ${text.trim().slice(0, 120)}\n` +
        '      Either rewrite the source in the supported subset, or add the construct to\n' +
        '      tools/build-guides.mjs. It is not rendered as literal text, because a page\n' +
        '      that silently misrepresents a guide is worse than a build that stops.',
    );
    this.name = 'Unsupported';
  }
}

const AUTHOR = { name: 'Jorge Urios', url: 'https://github.com/jorgeurios' };
// The Climb's byline and declaration (D079, ops/climb/CLIMB-PAGE-SPEC.md).
const CLIMB_BYLINE = 'Jorge • Filelayer';
const CLIMB_BYLINE_AUTHOR = 'Jorge';
const CLIMB_NOTE = "Written by Filelayer's AI agents from the project's records, reviewed and approved by Jorge.";
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// --- links ------------------------------------------------------------------
//
// A guide's cross-references point at GitHub, because they are written to be
// read from a repository and from inside an install, where there is no website.
// On the website the sibling guides are one directory away, so those specific
// links are rewritten and everything else is left exactly as the author wrote
// it. The rewrite is deliberately narrow: a link into the repository that is
// NOT another guide must stay pointing at the repository, because the website
// does not host the repository.
const GH_BLOB = 'https://github.com/filelayer/filelayer/blob/main/';

function rewriteHref(href, file = 'docs/guides/x.md') {
  // WHICH SOURCE THIS LINK WAS WRITTEN IN decides what a relative path means.
  //
  // `docs/guides/*.md` link each other as bare siblings and those become site
  // URLs. Every other page rendered here -- `docs/QUICKSTART.md` is the first
  // -- is a document that lives in a repository and links to OTHER files in
  // that repository, which the website does not serve. Resolving those against
  // the source file's own directory and sending them to GitHub is the only
  // answer that is not a 404; the alternative was rewriting the markdown so it
  // reads worse in the repository, where most of its readers still are.
  const guide = file.startsWith('docs/guides/');

  // A page of this site by its path (/stability). Left as it is; the check of
  // emitted links below refuses one that is not a page this generator builds.
  if (/^\/[a-z0-9-]+(?:\/[a-z0-9-]+)*\/?(?:#[\w-]+)?$/.test(href)) return href;
  // THE CLIMB'S PAGES are written for the website, like the blog, and link
  // site pages by their path (`/climb/prompts-2026-11-19`, `/quickstart`).
  // Those pass through as written; the link audit below still checks each one.
  if (file.startsWith('climb/') && /^\/[a-z0-9/_-]*(#[a-z0-9-]*)?$/.test(href)) return href;
  // ...and so do links to this site written as full URLs, `.html` included,
  // so the audit checks them instead of waving them through as external.
  if (file.startsWith('climb/') && href.startsWith(`${SITE}/`)) {
    return href.slice(SITE.length).replace(/\.html(?=$|#)/, '').replace(/\/index$/, '/')
      .replace(/^\/(climb|blog|guides)(?=$|#)/, '/$1/');
  }

  // Absolute, or a pure fragment: the author meant it, leave it.
  if (/^(https?:|mailto:|#)/.test(href)) {
    return href.startsWith(`${GH_BLOB}docs/guides/README.md`)
      ? '/guides/'
      : href.replace(
          new RegExp(`^${GH_BLOB.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}docs/guides/([a-z0-9-]+)\\.md(#.*)?$`),
          (_, slug, frag) => `/guides/${slug}${frag ?? ''}`,
        );
  }

  // A SIBLING FILE, WRITTEN BARE. `docs/guides/README.md` links the four guides
  // as `expiring-and-revocable-file-links.md`, with no `./` in front, which is
  // the ordinary way to write a sibling link in a repository. The first version
  // of this function handled `./x.md` and the full GitHub URL and not this, so
  // the built index page carried four links to `<slug>.md` paths that the
  // website does not serve: every link on the guides index would have 404ed,
  // on the one page whose entire job is to send readers to the other four.
  const strip = href.replace(/^\.\//, '');
  const [path, frag = ''] = strip.split(/(?=#)/);

  if (!guide) {
    // Resolve against the source file's directory, inside the repository, and
    // refuse anything that climbs out of it rather than emitting a GitHub URL
    // for a path that is not in this repository at all.
    const parts = file.split('/').slice(0, -1).concat(path.split('/'));
    const resolved = [];
    for (const seg of parts) {
      if (seg === '.' || seg === '') continue;
      if (seg === '..') {
        if (resolved.length === 0) return `UNRESOLVED:${href}`;
        resolved.pop();
        continue;
      }
      resolved.push(seg);
    }
    // A blog article is read on the website, so a link from it to a guide or
    // to another article goes to that page here, not to its markdown source on
    // GitHub. Only articles get this: the repository documents keep pointing
    // into the repository, where most of their readers are.
    if (file.startsWith('blog/')) {
      const r = resolved.join('/');
      if (r === 'docs/guides/README.md') return `/guides/${frag}`;
      const g = r.match(/^docs\/guides\/([a-z0-9-]+)\.md$/);
      if (g) return `/guides/${g[1]}${frag}`;
      const b = r.match(/^blog\/([a-z0-9-]+)\.md$/);
      if (b) return `/blog/${b[1]}${frag}`;
    }
    // The two legal notices are one notice in two languages and link each
    // other as siblings; on the website each link goes to the other page.
    if (file.startsWith('legal/')) {
      const r = resolved.join('/');
      if (r === 'legal/LEGAL-NOTICE.md') return `/legal${frag}`;
      if (r === 'legal/AVISO-LEGAL.md') return `/aviso-legal${frag}`;
    }
    if (file.startsWith('climb/')) {
      const r = resolved.join('/');
      const g = r.match(/^docs\/guides\/([a-z0-9-]+)\.md$/);
      if (g) return `/guides/${g[1]}${frag}`;
      const c = r.match(/^climb\/([a-z0-9-]+)\.md$/);
      if (c) return `/climb/${c[1]}${frag}`;
    }
    return `${GH_BLOB}${resolved.join('/')}${frag}`;
  }

  if (/^README\.md$/.test(path)) return `/guides/${frag}`;
  const md = path.match(/^([a-z0-9-]+)\.md$/);
  if (md) return `/guides/${md[1]}${frag}`;

  // The proof scripts are NOT served by the website. They are executable files
  // in a repository and that is where they have to point, or the claim that the
  // samples are verified becomes a dead link.
  if (/^[a-z0-9-]+\.proof\.mjs$/.test(path)) return `${GH_BLOB}docs/guides/${path}`;

  // Anything else relative is a file this generator does not know how to place.
  // Returning it unchanged is what produced the 404s above, so it is returned
  // marked instead, and the link audit below refuses to build.
  return `UNRESOLVED:${href}`;
}

// --- inline -----------------------------------------------------------------

function inline(text, file, line) {
  // Code spans come out first and are never looked inside again, so markdown
  // characters in a sample (`tenant/<org>/<file>`, `<script>`) stay literal.
  const spans = [];
  let work = text.replace(/`([^`]+)`/g, (_, code) => {
    spans.push(`<code>${esc(code)}</code>`);
    return `\u0000${spans.length - 1}\u0000`;
  });

  // REFUSE BEFORE DOING ANYTHING TO THE TEXT. Two bugs, both in the first
  // version of this function, both the same mistake, and both found only
  // because each refusal was tested on its own rather than inferred from a
  // clean run:
  //
  //   1. `![` was checked AFTER the link substitution. `![alt](x.png)` contains
  //      `[alt](x.png)`, the link pattern consumed it, and the page shipped a
  //      stray `!` in front of an anchor. A refusal that runs after a rewrite
  //      cannot refuse what the rewrite swallows.
  //   2. Raw HTML was checked after `esc()`, which had already turned every
  //      `<` into `&lt;`, so the pattern could not match anything ever. A dead
  //      check reads exactly like a live one in a passing build.
  //
  // Raw HTML is refused rather than escaped for a specific reason: GitHub
  // renders these same files and WOULD honour it, so escaping it here would
  // make the two surfaces disagree about what a guide says, quietly, with the
  // repository copy being the one that looks right.
  const forbidden = [
    [/!\[/, 'an image (the guides have none, and a broken one would ship silently)'],
    [/~~/, 'strikethrough'],
    [/^\s*\[\^|\]\[/, 'a footnote or a reference-style link'],
    [/<\/?[a-zA-Z][^>]*>/, 'raw HTML in prose, which GitHub would render and this escapes'],
  ];
  for (const [re, what] of forbidden) {
    if (re.test(work)) throw new Unsupported(file, line, what, text);
  }

  work = esc(work);

  // Links before bold and emphasis, so a label may contain either.
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const h = rewriteHref(href, file);
    const external = /^https?:/.test(h);
    return `<a href="${h}"${external ? ' rel="noopener"' : ''}>${label}</a>`;
  });

  // BOLD MAY CONTAIN EMPHASIS. `**Answer *multiple* ranges in one request**`
  // is ordinary markdown and the first version of this pattern -- `[^*]+`
  // between the fences -- could not match it at all, so the leftover check
  // below reported "unbalanced bold" about a line that was perfectly balanced.
  // A refusal that names the wrong defect costs more than no refusal.
  //
  // Lazy, and the inner class admits a single `*` but never a `**`, so the
  // first closing pair still closes the span and two adjacent bold runs do not
  // merge into one.
  work = work.replace(/\*\*((?:[^*]|\*(?!\*))+?)\*\*/g, '<strong>$1</strong>');
  work = work.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');

  // AND DENY WHAT IS LEFT. These are constructs the rewrites above could not
  // consume, so checking for them afterwards is the only place they show up.
  const leftovers = [
    [/\[[^\]]*\]\(/, 'a link this renderer could not parse (whitespace in the URL?)'],
    [/\*\*/, 'unbalanced bold'],
    [/(^|[^*])\*(?!\*)/, 'unbalanced emphasis'],
    [/`/, 'an unbalanced code span'],
  ];
  for (const [re, what] of leftovers) {
    if (re.test(work)) throw new Unsupported(file, line, what, text);
  }

  return work.replace(/\u0000(\d+)\u0000/g, (_, i) => spans[Number(i)]);
}

// --- blocks -----------------------------------------------------------------

function render(md, file) {
  const lines = md.split('\n');
  const out = [];
  const ids = [];
  let i = 0;
  let title = null;
  let lede = null;

  const flushParagraph = (buf, startLine) => {
    if (!buf.length) return;
    const text = buf.join(' ').trim();
    const html = inline(text, file, startLine);
    if (lede === null) lede = text.replace(/[*`[\]]|\(https?:[^)]*\)/g, '').trim();
    out.push(`<p>${html}</p>`);
  };

  while (i < lines.length) {
    const line = lines[i];
    const no = i + 1;

    if (/^\s*$/.test(line)) { i++; continue; }

    // HTML COMMENTS ARE DROPPED, INCLUDING MULTI-LINE ONES.
    //
    // Not cosmetic. Until 7 October 2026 a comment was treated as ordinary
    // prose, so `esc()` turned it into `&lt;!-- ... --&gt;` and every guide
    // page published the `<!-- doccheck-setup ... -->` block as a visible
    // paragraph: internal tooling vocabulary, printed to readers, on all five
    // pages, from the day the pages went live. Nobody caught it because the
    // boundary gate reads the markdown, where it is correctly a comment, and
    // because reading your own page is the one check nothing automates.
    //
    // A comment is invisible BY DEFINITION. Rendering one at all was the bug;
    // dropping it is not a special case for `doccheck`.
    if (/^\s*<!--/.test(line)) {
      let j = i;
      while (j < lines.length && !lines[j].includes('-->')) j++;
      if (j >= lines.length) throw new Unsupported(file, no, 'an unclosed HTML comment', line);
      i = j + 1;
      continue;
    }

    // fenced code
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      if (i >= lines.length) throw new Unsupported(file, no, 'an unclosed code fence', line);
      i++;
      const cls = lang ? ` class="lang-${lang}"` : '';
      out.push(`<pre><code${cls}>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }

    // heading
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      if (level > 3) throw new Unsupported(file, no, `an h${level} (the subset stops at h3)`, line);
      const text = inline(h[2], file, no);
      if (level === 1) {
        if (title !== null) throw new Unsupported(file, no, 'a second h1 (one page, one title)', line);
        title = h[2].replace(/[*`]/g, '');
        out.push(`<h1>${text}</h1>`);
      } else {
        // ONE SPACE BECOMES ONE DASH, and runs are NOT collapsed, because the
        // tables of contents these pages carry were written against GitHub's
        // slugger and are read on GitHub too. GitHub removes the punctuation
        // first and replaces what is left space-for-space, so `Tier 1 — a
        // public file` is `tier-1--a-public-file` there: two dashes where the
        // em dash was. Collapsing produced `tier-1-a-public-file` here, and a
        // contents list that worked in the repository and silently went
        // nowhere on the website. Fragments are validated in the link audit
        // below, so a future divergence fails the build rather than shipping.
        const id = h[2]
          .toLowerCase()
          .replace(/`[^`]*`/g, (s) => s.replace(/`/g, ''))
          .replace(/[^a-z0-9 -]/g, '')
          .trim()
          .replace(/ /g, '-');
        ids.push(id);
        out.push(`<h${level} id="${id}">${text}</h${level}>`);
      }
      i++;
      continue;
    }

    // horizontal rule
    if (/^---+\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

    // table: a header row, a separator row, then body rows
    if (/^\|/.test(line)) {
      if (!/^\|[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '')) {
        throw new Unsupported(file, no, 'a table without a separator row under its header', line);
      }
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const body = [];
      while (i < lines.length && /^\|/.test(lines[i])) body.push(cells(lines[i++]));
      out.push(
        '<div class="table-scroll"><table>\n<thead><tr>' +
          head.map((c) => `<th>${inline(c, file, no)}</th>`).join('') +
          '</tr></thead>\n<tbody>' +
          body
            .map((r) => `<tr>${r.map((c) => `<td>${inline(c, file, no)}</td>`).join('')}</tr>`)
            .join('\n') +
          '</tbody>\n</table></div>',
      );
      continue;
    }

    // blockquote
    if (/^>\s?/.test(line)) {
      const body = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote><p>${inline(body.join(' ').trim(), file, no)}</p></blockquote>`);
      continue;
    }

    // lists, one level of nesting, with items that may wrap
    const li = line.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      let depth = li[1].length;
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
        if (m && m[1].length === depth) {
          // AN ITEM IS PROSE, AND IT MAY ALSO CARRY AN INDENTED CODE BLOCK.
          //
          // `docs/QUICKSTART.md` does this twice: a numbered point whose whole
          // value is the three lines of TypeScript underneath it. The fenced
          // rule in the main loop only matches a fence in column zero, so an
          // indented one used to fall through to the paragraph rule, where
          // `inline()` met three backticks and refused -- correctly, and with
          // a message about an unbalanced code span, which is not what was
          // wrong. Supported here instead, which is what the header of this
          // file says to do when the corpus needs a construct.
          const parts = [];
          let buf = [m[3]];
          i++;
          const flush = () => {
            const text = buf.join(' ').trim();
            if (text) parts.push(parts.length === 0 ? inline(text, file, no) : `<p>${inline(text, file, no)}</p>`);
            buf = [];
          };
          for (;;) {
            // continuation lines of the same item: indented, and not a new bullet
            while (
              i < lines.length &&
              /^\s+\S/.test(lines[i]) &&
              !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i]) &&
              !/^```/.test(lines[i].trim())
            ) {
              buf.push(lines[i++].trim());
            }
            // A BLANK LINE DOES NOT END THE ITEM, and this is where the
            // content gets lost if you assume it does. Markdown lets an item
            // carry several blocks separated by blank lines, as long as they
            // stay indented; QUICKSTART's listing note is prose, a blank line,
            // a code block, a blank line and more prose. Look PAST the blanks,
            // and only consume them once something indented is actually there.
            let k = i;
            while (k < lines.length && /^\s*$/.test(lines[k])) k++;
            // A LIST INSIDE THE ITEM, after a blank line and indented under it
            // (the Managed terms list deletion periods this way, inside one
            // point, with more prose of the point after it). Rendered inside
            // the item, then the item goes on.
            const inner = k > i && k < lines.length ? lines[k].match(/^(\s+)([-*]|\d+\.)\s+(.*)$/) : null;
            if (inner && inner[1].length > m[1].length) {
              flush();
              i = k;
              const sub = inner[1].length;
              const innerTag = /\d/.test(inner[2]) ? 'ol' : 'ul';
              const nested = [];
              while (i < lines.length) {
                const n = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
                if (!n || n[1].length !== sub) break;
                nested.push(`<li>${inline(n[3], file, i + 1)}</li>`);
                i++;
              }
              parts.push(`<${innerTag}>${nested.join('')}</${innerTag}>`);
              continue;
            }
            const more =
              k < lines.length &&
              /^\s+\S/.test(lines[k]) &&
              !/^(\s*)([-*]|\d+\.)\s+/.test(lines[k]);
            if (!more) break;
            if (!/^\s+```/.test(lines[k])) {
              // Indented prose after a blank line: another paragraph of this
              // same item.
              i = k;
              flush();
              continue;
            }
            i = k;
            flush();
            const fence = lines[i];
            const indent = fence.match(/^(\s*)/)[1].length;
            const lang = fence.trim().slice(3).trim();
            i++;
            const code = [];
            while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++].slice(indent));
            if (i >= lines.length) {
              throw new Unsupported(file, no, 'an unclosed code fence inside a list item', fence);
            }
            i++;
            parts.push(`<pre><code${lang ? ` class="lang-${lang}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
          }
          flush();
          items.push(`<li>${parts.join('')}</li>`);
          continue;
        }
        if (m && m[1].length > depth) {
          // A nested list is rendered inside the item that precedes it.
          const nested = [];
          const sub = m[1].length;
          while (i < lines.length) {
            const n = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
            if (!n || n[1].length !== sub) break;
            nested.push(`<li>${inline(n[3], file, i + 1)}</li>`);
            i++;
          }
          const last = items.pop() ?? '<li>';
          items.push(last.replace(/<\/li>$/, `<ul>${nested.join('')}</ul></li>`));
          continue;
        }
        break;
      }
      void depth;
      out.push(`<${tag}>${items.join('\n')}</${tag}>`);
      continue;
    }

    // paragraph: consume until a blank line or a line that starts a block
    const buf = [];
    const start = no;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !/^(#{1,6}\s|```|>|\||---+\s*$)/.test(lines[i]) &&
      !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i])
    ) {
      buf.push(lines[i++]);
    }
    flushParagraph(buf, start);
  }

  if (title === null) throw new Unsupported(file, 1, 'no h1, so the page has no title', '');
  return { html: out.join('\n'), title, lede, ids };
}

// --- the page ---------------------------------------------------------------

// THE PAGES THAT TEACH @filelayer/core 0.37 SAY SO AT THE TOP (option (b) of
// 17 December 2026). The site's Quickstart is filelayer 1.0's,
// and a reader who lands on a 0.37 page from a search engine gets an API that
// is not the one the rest of the site teaches. Each such page opens with one
// line naming the library and its version, and linking the page about the
// same thing for 1.0 where there is one, the 1.0 quickstart where there is not.
// Which pages teach 0.37 is read from where they come from, so a new 0.37
// guide or post carries the line without anyone adding it to a list. Which
// 1.0 page is the counterpart is read from the 1.0 page: its front matter's
// `replaces:` names the 0.37 sources it covers, and nothing here lists them.
const A1_QUICKSTART = { href: '/guides/add-file-uploads', title: 'Add file uploads to a Next.js app' };
const EARLIER_COUNTERPART = {}; // filled from the 1.0 pages' `replaces:`, below
// TRUST.md is not in the list: it opens with filelayer 1.0 and gives the earlier
// library its own section, so the line would contradict the page (20 December 2026).
// web/skill.html is written by hand and teaches the earlier library's skill; it
// is named here so a 1.0 page can say it `replaces:` it (30 Dec 2026), and its
// line then links that page. No source is built to that name.
// A blog post says which library it is about, in its front matter:
// `library: filelayer` or `library: core` (see THE BLOG below). Until 30 Dec
// 2026 every post was taken to be about the earlier library, so the first posts
// written against filelayer 1.0 would have opened with "This page is about
// @filelayer/core"; guessing from the text instead was one rewording away from
// the same false line, silently. The blog index carries the line only while
// every post is about the earlier library.
// Read once: the files whose `ts` blocks check:docs executes.
const SAMPLE_FILES = new Set(docSampleFiles(ROOT).files);
export const samplesRun = (source) => SAMPLE_FILES.has(source);
const postLibrary = (src) => frontMatter(readFileSync(join(ROOT, src), 'utf8'), src).fields.library;
const teachesEarlier = (src, isIndex = false) =>
  ['docs/QUICKSTART.md', 'docs/USAGE-REPORT.md', 'web/skill.html'].includes(src) ||
  (src === 'blog/' && postFiles.every((f) => postLibrary(`blog/${f}`) === 'core')) ||
  (src.startsWith('blog/') && src.endsWith('.md') && postLibrary(src) === 'core') ||
  (src.startsWith('docs/guides/') && !isIndex);
// The line itself. /skill is written by hand and carries the same line, which
// the check below holds it to.
const earlierNote = (src) => {
  const to = EARLIER_COUNTERPART[src];
  return (
    `<aside class="earlier"><p>This page is about <code>@filelayer/core</code> ${VERSION}, the earlier library, with a different API. ` +
    (to
      ? `For filelayer 1.0, read <a href="${to.href}">${esc(to.title)}</a>.`
      : `There is no page on this for filelayer 1.0 yet; its quickstart is <a href="${A1_QUICKSTART.href}">${esc(A1_QUICKSTART.title)}</a>.`) +
    `</p>${src === 'docs/QUICKSTART.md' ? `<p><a class="earlier-go" href="${A1_QUICKSTART.href}">Start with filelayer 1.0</a></p>` : ''}</aside>\n`
  );
};

// THE SITE FOOTER IS THE HOME PAGE'S COLUMNS (18 December 2026): read from
// web/index.html, so there is one copy to edit, and the check below holds the
// pages it does not build to the same bytes.
const FOOTER_GRID_RE = /(    <div class="fgrid">[\s\S]*?\n    <\/div>)\n\n    <div class="colophon">/;
const homeFooterGrid = () => {
  const m = FOOTER_GRID_RE.exec(readFileSync(join(ROOT, 'web/index.html'), 'utf8'));
  if (!m) throw new Error('build-guides: web/index.html has no footer grid (<div class="fgrid"> before <div class="colophon">)');
  return m[1];
};
// Its column titles are h2 here, not the home page's h3: on a page whose only
// heading is its h1, an h3 would skip a level (check-web).
const siteFooter = () => `<footer class="site-foot">\n  <div class="wrap">\n${homeFooterGrid().replace(/<(\/?)h3>/g, '<$1h2>')}\n  </div>\n</footer>\n`;

const clip = (s, n) => {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  return `${cut.slice(0, cut.lastIndexOf(' '))}…`;
};

// A PAGE IN ANOTHER LANGUAGE (the Spanish legal notice, 4 Dec 2026) says so in
// <html lang> and in the JSON-LD; the header and footer stay in English and
// carry lang="en" themselves, so a screen reader switches voice correctly.
function page({ url, source, title, tabTitle = null, lede, body, post = null, blogIndex = false, climb = null, lang = 'en', software = null, earlier = false, noindex = false }) {
  const chromeLang = lang === 'en' ? '' : ' lang="en"';
  // Every page's Quickstart is filelayer 1.0's, as the header's is (17 December
  // 2026). A page about the 1.0 package links its stability policy; the others
  // link the trust page, which covers both packages.
  const quickstart = A1_QUICKSTART.href;
  // With the Quickstart links on 1.0, a page that is not about 1.0 links the
  // 0.37 quickstart from the name of its library, so /quickstart stays
  // reachable from the site (check:web asks every page to be).
  const core037 = `<a href="/quickstart">@filelayer/core ${VERSION}</a>`;
  const trust = software ? '/stability' : '/trust';
  const desc = clip(lede ?? '', 185);

  // THE FOOTER CLAIM IS DERIVED FROM THE PAGE, NOT ASSERTED ABOUT IT.
  //
  // It read "the code samples in the guides are executed by CI" while the only
  // pages were guides. Generalising it to "on this page" made it more precise
  // and, for the first page with no samples, false -- and that page was
  // `/trust`, whose entire job is to be accurate about what is and is not
  // verified. A false claim about verification, on the verification page, is
  // the worst place this project could have put one.
  //
  // `lang-ts` is exactly what `check:docs` extracts, and the page's source must
  // be one of the files it runs (./doc-sample-files.mjs, read by both), so this
  // is the same question the gate asks rather than a second opinion about it.
  // A blog post is not among them (30 Dec 2026: the first post with a `ts`
  // block would have said its code was executed while nothing ran it), so a
  // post with code says nothing about it.
  // An A1 page says what is true of its code: it comes from the specification
  // of the version it names, not from a sample this repository runs.
  const samples = software
    ? software.examples
      ? ` The code on this page is generated from the specification of ${software.name}@${software.version} and is not edited by hand.` +
        (software.code ? ` Every file is type-checked against that version from npm on every commit.` : '') +
        (software.http ? ` Every HTTP request is sent to that version from npm, self-hosted, on every commit, and must get the answer shown.` : '') +
        (software.redirect ? ` A redirect to a signed URL is checked as the bytes the handler streams instead, because the store in that run does not sign.` : '')
      : ''
    : /<code class="lang-ts">/.test(body) && samplesRun(source)
      ? ' The TypeScript on this page is executed by CI on every commit; a sample that' +
        ' stops working fails the build.'
      : '';

  // THE BRAND SUFFIX IS THE PART THAT GIVES WAY. Search results truncate a
  // title around 70 characters, and these titles are questions: the question is
  // the whole value of the page and " · Filelayer" is a nicety. Two of the four
  // guides were at 74 and 78 characters with the suffix and under 70 without,
  // so the rule is to add it only when it fits.
  //
  // Found by `check:web` on 6 October 2026, the day it was taught to read these
  // pages at all. They had been live, and in Google's indexing queue, with
  // titles that would have been cut mid-sentence.
  const withBrand = `${title} · Filelayer`;
  const pageTitle = tabTitle ?? (withBrand.length <= 70 ? withBrand : title);
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: title,
    description: desc,
    url,
    inLanguage: lang,
    isPartOf: { '@type': 'WebSite', name: 'Filelayer', url: `${SITE}/` },
    about: {
      '@type': 'SoftwareSourceCode',
      name: 'Filelayer',
      alternateName: software ? software.name : '@filelayer/core',
      codeRepository: 'https://github.com/filelayer/filelayer',
      softwareVersion: software ? software.version : VERSION,
    },
    author: { '@type': 'Organization', name: 'Technology Pro Bono S.L.' },
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
  };
  // A BLOG ARTICLE IS THE AUTHOR'S, NOT THE COMPANY'S (D070): a BlogPosting
  // with a person as its author and its own date, and the page's own URL as
  // its canonical, so a copy elsewhere points back here.
  if (post) {
    ld['@type'] = 'BlogPosting';
    ld.author = { '@type': 'Person', name: AUTHOR.name, url: AUTHOR.url };
    ld.datePublished = post.date;
    delete ld.license;
  }
  if (blogIndex) {
    ld['@type'] = 'Blog';
    ld.author = { '@type': 'Person', name: AUTHOR.name, url: AUTHOR.url };
    delete ld.license;
  }
  // THE CLIMB (D079) is written by Filelayer's agents and reviewed by Jorge,
  // and says so on every page: an Article whose author is "Jorge" and whose
  // publisher is Filelayer, under the byline "Jorge • Filelayer". The index is
  // a CollectionPage. No ratings, reviews or prices in its JSON-LD.
  if (climb) {
    delete ld.license;
    delete ld.about;
    if (climb.kind === 'index') {
      ld['@type'] = 'CollectionPage';
      ld.author = { '@type': 'Organization', name: 'Filelayer' };
    } else {
      ld['@type'] = 'Article';
      ld.author = { '@type': 'Person', name: CLIMB_BYLINE_AUTHOR };
      ld.publisher = { '@type': 'Organization', name: 'Filelayer', url: `${SITE}/` };
      if (climb.date) ld.datePublished = climb.date;
    }
  }
  const byline = post
    ? `<p class="byline">By ${esc(AUTHOR.name)} · <time datetime="${post.date}">${longDate(post.date)}</time></p>\n`
    : climb && climb.kind === 'page'
      ? `<p class="byline">${esc(CLIMB_BYLINE)}${climb.date ? ` · <time datetime="${climb.date}">${longDate(climb.date)}</time>` : ''}</p>\n<p class="climb-note">${esc(CLIMB_NOTE)}</p>\n`
      : '';
  const authorNote = post ? `\n<aside class="author-note">\n<p>${post.authorNote}</p>\n</aside>` : '';

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">

<!--
  GENERATED FILE. DO NOT EDIT.
  Source: ${source}
  Built by tools/build-guides.mjs, and \`npm run check:guides\` fails the build
  if this file differs by one byte from what that source renders to. Edit the
  markdown.
-->

<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(desc)}">

<link rel="canonical" href="${url}">${noindex ? '\n<meta name="robots" content="noindex">' : ''}
<link rel="preload" href="/fonts/archivo.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/styles.css">
<meta name="theme-color" content="#0a0f0c">
<meta name="color-scheme" content="light dark">

<meta property="og:type" content="article">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${SITE}/og.png">
<meta property="og:image:alt" content="Filelayer: the file layer for SaaS applications">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${SITE}/og.png">

<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%231fd37c'/%3E%3Cpath d='M5 6.5h22v5H5zM5 13.5h9.8l-2.2 5H5zM18.6 13.5H27v5H16.4zM5 20.5h22v5H5z' fill='%230a0f0c'/%3E%3C/svg%3E">

<script type="application/ld+json">
${JSON.stringify(ld, null, 2)}
</script>
</head>
<body class="doc">

<a class="skip" href="#main"${chromeLang}>Skip to content</a>

<div class="wrap"${chromeLang}>
  <header class="masthead">
    <a class="brand" href="/" aria-label="Filelayer home">
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true"><path fill="#0a0f0c" d="M2 4h28v6.5H2zM2 12.75h12.6l-3 6.5H2zM19 12.75h11v6.5H16zM2 21.5h28V28H2z"/></svg>
      Filelayer
    </a>
    <nav class="nav" aria-label="Primary">
      <a href="/guides/">Guides</a>
      <a href="/guides/add-file-uploads">Quickstart</a>
      <a href="/managed/">Managed</a>
      <a href="/pricing">Pricing</a>
      <a class="nav-gh" href="https://github.com/filelayer/filelayer">GitHub</a>
    </nav>
  </header>
</div>

<main id="main" class="wrap">
${earlier ? earlierNote(source) : ''}<article class="guide">
${byline ? body.replace(/(<\/h1>\n)/, `$1${byline}`) : body}${authorNote}
</article>

<footer class="guide-foot"${chromeLang}>
  <p>
    This page is generated from
    <a href="${GH_BLOB}${source}" rel="noopener"><code>${source}</code></a>
    in a public repository.${samples}
  </p>
  <p>
    <a href="${quickstart}">Quickstart</a> ·
    <a href="${climb ? '/climb/' : post || blogIndex ? '/blog/' : url.includes('/compare/') ? '/compare' : '/guides/'}">${climb ? 'Dispatches' : post || blogIndex ? 'All articles' : url.includes('/compare/') ? 'All comparisons' : 'All guides'}</a> ·
    <a href="/">Filelayer</a> ·
    <a href="${trust}">What is tested</a>
  </p>
  <p class="fine">
    ${A1 ? `${A1.spec.info.package} ${A1.version}${software ? '' : ` · ${core037}`}` : core037}. Apache-2.0, with a patent grant.
    Copyright 2026 Technology Pro Bono S.L. ·
    <a href="/legal">Legal notice</a> ·
    <a href="/privacy">Privacy</a> ·
    <a href="/terms">Terms</a>${MANAGED_LEGAL.length ? ' ·\n    <a href="/managed/">Filelayer Managed legal</a>' : ''}
  </p>
</footer>
</main>

${siteFooter()}
</body>
</html>
`;
}

// --- build ------------------------------------------------------------------

// THE PAGES THIS GENERATOR SERVES, discovered where discovery is possible and
// declared where it is not.
//
// The guides are a directory and are discovered from it. `docs/QUICKSTART.md`
// is one named file in a directory of files that are NOT website pages, so it
// is declared -- and it is declared here, once, rather than special-cased
// downstream.
//
// WHY THE QUICKSTART IS ON THIS DOMAIN AT ALL. Until 17 October 2026 the site's
// "Docs" link went to GitHub, so `filelayer.dev` had no install page. An agent
// answering "how do I install and authenticate this?" -- the highest-intent
// question in the whole funnel, and the one a coding agent asks with a `site:`
// operator in nine searches out of ten -- found nothing on our own domain.
//
// The markdown stays the single source: this renders it, `npm run check:guides`
// re-renders in memory and fails on a one-byte difference, and there is no
// second copy to drift.
// THE LINE UNDER THE TITLE OF EVERY MANAGED LEGAL TEXT, not part of it: the texts are approved
// as they are and pinned, so when they apply is said by the page, not by them.
// Every Managed legal page and its index must carry it (checked below) while MANAGED_OPEN is
// false, and none may once it is true. It is not a switch of its own: it is whether /pricing
// opens the Free plan (docs/pricing/pricing.json, managed.plans.free.open), because with two
// switches /pricing could say "Create an account" while the terms said "not open yet", and
// every check passed. Open only when sign-up works in production, and then each text needs a
// version in force that somebody approved (openingProblems): nobody accepts a text that can
// still change.
const MANAGED_OPEN = Boolean(JSON.parse(readFileSync(join(ROOT, 'docs/pricing/pricing.json'), 'utf8')).managed.plans.free.open);
const MANAGED_NOT_OPEN = {
  en: 'Filelayer Managed is not open yet.',
  es: 'Filelayer Managed todavía no está abierto.',
};
// Under the title, where every other page has its note: above it, the line sat
// squeezed between the header's band and the title's.
const underTitle = (html, note, file) => {
  const at = html.indexOf('</h1>\n');
  if (at < 0) throw new Error(`build-guides: ${file}: no title to put the Managed notice under`);
  return html.slice(0, at + 6) + note + html.slice(at + 6);
};
const managedNotice = (lang, version = '') => MANAGED_OPEN ? '' : `<p class="alpha-line" role="note"><strong>${esc(MANAGED_NOT_OPEN[lang] ?? MANAGED_NOT_OPEN.en)}${version && ` ${version}`}</strong></p>`;
// The Filelayer Managed legal pages (tools/managed-legal.mjs), from their manifest.
const MANAGED_LEGAL = existsSync(join(ROOT, 'legal/managed/manifest.json'))
  ? JSON.parse(readFileSync(join(ROOT, 'legal/managed/manifest.json'), 'utf8')).pages.map((p) => ({ ...p, route: p.route ?? `/managed/${p.slug}` }))
  : [];

// THEIR PUBLISHED VERSIONS (tools/legal-versions.mjs). Each has a page at an
// address that never changes and, beside it, its exact text: the bytes whose
// sha256 a sign-up records. The document's own page says which version it
// shows, links the others, and announces one that does not apply yet.
const LEGAL = readRegister(ROOT);
const LEGAL_VERSIONS = (LEGAL.register?.versions ?? []).flatMap((v) => Object.entries(DOCS[v.doc]).map(([lang, slug]) => {
  const file = fileOf(slug, v.version);
  return { ...v, lang, slug, file, route: `/managed/${file}`, textRoute: `/managed/${file}.txt`, text: LEGAL.texts[`${file}.md`], sha: v.texts[lang] };
}));
const legalDate = (iso, lang) => `<time datetime="${iso}">${new Date(`${iso}T00:00:00Z`).toLocaleDateString(lang === 'es' ? 'es-ES' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</time>`;
const LEGAL_WORDS = {
  en: {
    shown: (v) => `This is version ${v.version}, which applies from ${legalDate(v.effective, 'en')}.`,
    shows: (v) => `The permanent address of version ${v.version}: <a href="${v.route}">${SITE}${v.route}</a>.`,
    next: (v) => `<a href="${v.route}">Version ${v.version}</a> applies from ${legalDate(v.effective, 'en')}.`,
    earlier: (l) => `Earlier versions: ${l}.`,
    fixed: (v, after) => `Version ${v.version}, at its permanent address. It applies from ${legalDate(v.effective, 'en')}${after ? ` until <a href="${after.route}">version ${after.version}</a> does, on ${legalDate(after.effective, 'en')}` : ''}.`,
    exact: (v) => `<a href="${v.textRoute}">Exact text</a>, SHA-256 <code>${v.sha}</code>. <a href="/managed/${v.slug}">The version shown today</a>.`,
    title: (t, n) => `${t}, version ${n}`,
  },
  es: {
    shown: (v) => `Esta es la versión ${v.version}, que se aplica desde el ${legalDate(v.effective, 'es')}.`,
    shows: (v) => `La dirección permanente de la versión ${v.version}: <a href="${v.route}">${SITE}${v.route}</a>.`,
    next: (v) => `La <a href="${v.route}">versión ${v.version}</a> se aplica desde el ${legalDate(v.effective, 'es')}.`,
    earlier: (l) => `Versiones anteriores: ${l}.`,
    fixed: (v, after) => `Versión ${v.version}, en su dirección permanente. Se aplica desde el ${legalDate(v.effective, 'es')}${after ? ` hasta que se aplique la <a href="${after.route}">versión ${after.version}</a>, el ${legalDate(after.effective, 'es')}` : ''}.`,
    exact: (v) => `<a href="${v.textRoute}">Texto exacto</a>, SHA-256 <code>${v.sha}</code>. <a href="/managed/${v.slug}">La versión que se muestra hoy</a>.`,
    title: (t, n) => `${t}, versión ${n}`,
  },
};
/** The lines under a legal text's title about its versions: none for a text that has none. */
/** The version a document's own page shows, or undefined. */
function legalShown(s) {
  const all = s.legalVersion ? [] : LEGAL_VERSIONS.filter((v) => v.slug === s.src.replace(/^legal\/managed\//, '').replace(/\.md$/, ''));
  return all.find((v) => v.version === LEGAL.register.inForce[v.doc]);
}
/** The line under a legal page's title: that Managed is not open, and which version the page shows. */
function legalLine(s) {
  const v = legalShown(s);
  if (MANAGED_OPEN) return v ? `<p class="fine">${LEGAL_WORDS[v.lang].shown(v)}</p>` : '';
  return managedNotice(s.lang ?? 'en', v && LEGAL_WORDS[v.lang].shown(v));
}
function legalVersionNote(s) {
  const p = (x) => `<p class="fine">${x}</p>\n`;
  const of = (slug) => LEGAL_VERSIONS.filter((v) => v.slug === slug);
  if (s.legalVersion) {
    const v = s.legalVersion;
    return p(LEGAL_WORDS[v.lang].fixed(v, of(v.slug).find((x) => x.version === v.version + 1))) + p(LEGAL_WORDS[v.lang].exact(v));
  }
  const all = of(s.src.replace(/^legal\/managed\//, '').replace(/\.md$/, ''));
  if (!all.length) return '';
  const W = LEGAL_WORDS[all[0].lang];
  const n = LEGAL.register.inForce[all[0].doc];
  const before = all.filter((v) => v.version < n).map((v) => `<a href="${v.route}">${v.version}</a>`).join(', ');
  return p(W.shows(all[n - 1])) + all.filter((v) => v.version > n).map((v) => p(W.next(v))).join('') + (before ? p(W.earlier(before)) : '');
}

const sources = [
  ...readdirSync(SRC)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => {
      const slug = f.replace(/\.md$/, '');
      const isIndex = slug === 'README';
      return {
        src: `docs/guides/${f}`,
        out: isIndex ? 'guides/index.html' : `guides/${slug}.html`,
        url: isIndex ? `${SITE}/guides/` : `${SITE}/guides/${slug}`,
        slug: isIndex ? '' : slug,
        isGuide: true,
        isIndex,
      };
    }),
  {
    src: 'docs/QUICKSTART.md',
    out: 'quickstart.html',
    url: `${SITE}/quickstart`,
    slug: null,
    isGuide: false,
    isIndex: false,
    // The address people and assistants try first for "Filelayer quickstart" is this page, about the
    // earlier library. Its title on the site says so before anything else (1 January 2027); the markdown
    // keeps its own, which the npm package of that library ships.
    retitle: `@filelayer/core ${VERSION} (previous) quickstart: Node and Postgres`,
  },
  // THE USAGE REPORT, because an adopter deciding whether to share one reads
  // what it contains first, and that page should not need GitHub.
  {
    src: 'docs/USAGE-REPORT.md',
    out: 'usage-report.html',
    url: `${SITE}/usage-report`,
    slug: null,
    isGuide: false,
    isIndex: false,
  },
  // /one-feature-five-ways was retired on 5 Dec 2026 (D091): its figures
  // measure the 0.37 library. web/_redirects sends the old URL to /guides/;
  // benchmark/PAGE.md stays in the repository with the run that produced it.
  // THE TERMS OF THE PAID PLANS, linked from the pricing page, which cannot be
  // published without them.
  {
    src: 'legal/TERMS.md',
    out: 'terms.html',
    url: `${SITE}/terms`,
    slug: null,
    isGuide: false,
    isIndex: false,
  },
  // THE PRIVACY POLICY, linked from the pricing page and the terms. Once Managed is open it is
  // the one in force there, which also covers people who buy a plan or write to us.
  {
    src: MANAGED_OPEN ? 'legal/managed/privacy.md' : 'legal/PRIVACY.md',
    out: 'privacy.html',
    url: `${SITE}/privacy`,
    slug: null,
    isGuide: false,
    isIndex: false,
  },
  // THE LEGAL NOTICE (article 10 LSSI-CE), in English and in Spanish, linked
  // from every page's footer. The Spanish text prevails.
  {
    src: 'legal/LEGAL-NOTICE.md',
    out: 'legal.html',
    url: `${SITE}/legal`,
    slug: null,
    isGuide: false,
    isIndex: false,
  },
  {
    src: 'legal/AVISO-LEGAL.md',
    out: 'aviso-legal.html',
    url: `${SITE}/aviso-legal`,
    slug: null,
    isGuide: false,
    isIndex: false,
    lang: 'es',
  },
  {
    src: 'TRUST.md',
    out: 'trust.html',
    url: `${SITE}/trust`,
    slug: null,
    isGuide: false,
    isIndex: false,
  },
  // Where an EU project's data is stored and where it is not, from the
  // data processing agreement (clauses 6 and 10, Annex III).
  {
    src: 'docs/managed/data-in-the-eu.md',
    out: 'managed/data-in-the-eu.html',
    url: `${SITE}/managed/data-in-the-eu`,
    slug: null,
    isGuide: false,
    isIndex: false,
  },
  {
    src: 'docs/managed/datos-en-la-ue.md',
    out: 'managed/datos-en-la-ue.html',
    url: `${SITE}/managed/datos-en-la-ue`,
    slug: null,
    isGuide: false,
    isIndex: false,
    lang: 'es',
  },
  // THE FILELAYER MANAGED LEGAL PAGES, written by tools/managed-legal.mjs from
  // the reviewed texts (legal/managed/manifest.json lists them). None until
  // their fills are approved.
  ...(existsSync(join(ROOT, 'legal/managed/manifest.json'))
    ? JSON.parse(readFileSync(join(ROOT, 'legal/managed/manifest.json'), 'utf8')).pages.map((p) => ({
        src: `legal/managed/${p.slug}.md`,
        out: `${(p.route ?? `/managed/${p.slug}`).slice(1)}.html`,
        url: `${SITE}${p.route ?? `/managed/${p.slug}`}`,
        slug: null,
        isGuide: false,
        isIndex: false,
        ...(p.lang === 'en' ? {} : { lang: p.lang }),
      }))
    : []),
  ...LEGAL_VERSIONS.map((v) => ({
    src: `legal/managed/versions/${v.file}.md`,
    out: `managed/${v.file}.html`,
    url: `${SITE}${v.route}`,
    slug: null,
    isGuide: false,
    isIndex: false,
    legalVersion: v,
    ...(v.lang === 'en' ? {} : { lang: v.lang }),
  })),
];

// THE BLOG (D070, 21 Nov 2026): filelayer.dev/blog is the original home of the
// articles Jorge Urios writes; copies elsewhere carry this URL as canonical.
// The text is his (D062). This only gives it a page: a date, the author, an
// authorship note he writes, and its own canonical URL.
//
// A post is blog/<slug>.md, opening with front matter:
//
//     ---
//     date: 2026-11-30
//     authorNote: One or two sentences, written by the author, in markdown.
//     library: filelayer
//     ---
//     # The title
//
// `library:` is `filelayer` for a post about filelayer 1.0 and `core` for one
// about the earlier library, @filelayer/core 0.38, which then opens with the
// line saying so. A `filelayer` post names the version its claims were run
// against, as filelayer@1.x, and the build fails if it does not: a post about
// 1.0 that never says which 1.0 is one nobody can re-check. Any 1.x version
// passes, not only the one packages/a1 carries today, because a post says what
// it was run against on the day it was written and is not rewritten at each
// release.
//
// Optional: `pageTitle:`, a shorter title for the browser tab and search
// results only, when the article's own title is over the 70 characters check:web
// allows there (26 Dec 2026: an 85-character title). The h1, the Open Graph and
// JSON-LD titles and the blog index keep the article's title as written, so the
// text the author approved is not cut; the short one is reviewed like any text.
//
// date, authorNote and library are required; nothing is defaulted, so no page goes out with an
// invented date or a note nobody wrote. The index exists only when there is at
// least one post: an empty blog is not a page worth publishing.
const BLOG = join(ROOT, 'blog');
const postFiles = existsSync(BLOG)
  ? readdirSync(BLOG).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()
  : [];
export function postLibraryProblem(fields, md) {
  if (!['filelayer', 'core'].includes(fields.library)) return 'library is required: `library: filelayer` for a post about filelayer 1.0, `library: core` for one about @filelayer/core 0.38';
  if (fields.library === 'filelayer' && !/filelayer@1\.\d+\.\d+/.test(md)) return 'a post with library: filelayer names the filelayer@1.x.y version its claims were run against';
  return null;
}
function frontMatter(md, file) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(md);
  if (!m) throw new Unsupported(file, 1, 'a post needs front matter with date and authorNote', md.split('\n')[0]);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Unsupported(file, 1, 'front matter lines are `key: value`', line);
    // A value may be written in double quotes, as YAML allows; the quotes are
    // not part of it. Only that one form: no escapes, no single quotes.
    const v = kv[2].trim();
    fields[kv[1]] = /^".*"$/.test(v) ? v.slice(1, -1) : v;
  }
  for (const k of Object.keys(fields)) {
    if (!['title', 'date', 'authorNote', 'pageTitle', 'library'].includes(k)) throw new Unsupported(file, 1, `front matter field ${k} is not one this generator reads (title, date, authorNote, pageTitle, library)`, k);
  }
  const libraryProblem = postLibraryProblem(fields, md);
  if (libraryProblem) throw new Unsupported(file, 1, libraryProblem, fields.library ?? '(missing)');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.date ?? '') || Number.isNaN(Date.parse(fields.date))) {
    throw new Unsupported(file, 1, 'date must be YYYY-MM-DD', fields.date ?? '(missing)');
  }
  if (!fields.authorNote) throw new Unsupported(file, 1, 'authorNote is required; it is written by the author', '(missing)');
  if (fields.pageTitle !== undefined && !fields.pageTitle.trim()) throw new Unsupported(file, 1, 'pageTitle, when given, is the text of the browser tab and cannot be empty', '(empty)');
  let body = md.slice(m[0].length);
  // The title may be given in the front matter instead of as an h1, never both.
  const hasH1 = /^# /m.test(body);
  if (fields.title && hasH1) throw new Unsupported(file, 1, 'the title is given twice: as `title:` and as an h1', fields.title);
  if (fields.title) body = `# ${fields.title}\n\n${body.replace(/^\n+/, '')}`;
  return { fields, body };
}

// THE /compare FACTS (18 December 2026): every fact about another product on a
// /compare page has an https source and a date, or says it is not stated
// (tools/check-compare-facts.mjs, whose header says why). Checked on every
// build and every --check, so check:guides fails with it.
{
  const cfp = compareFacts();
  if (cfp.length) {
    console.error(`build-guides: ${cfp.length} /compare fact(s) without a source or a date:`);
    for (const x of cfp) console.error(`  ${x}`);
    process.exit(1);
  }
}

// --a1-self-test: every kind of reference expands, and every way of naming
// nothing is refused, each case on its own.
if (process.argv.includes('--a1-self-test')) {
  if (!A1) {
    console.error(`build-guides --a1-self-test: ${A1_SPEC_FILE} is missing`);
    process.exit(1);
  }
  const ok = [
    'guides.examples.setup.next.clerk',
    `operations.files.list#${A1.spec.operations['files.list'].examples[0].name}`,
    'conventions.audit',
    'settings.allowPublic',
    'buildTools.prove_isolation',
  ].map((r) => [`{{example: ${r}}}`, true]);
  ok.push(['{{init: next.clerk}}', true], ['{{init: express.custom}}', true]);
  for (const f of RULES_FILES) ok.push([`{{rules: ${f}}}`, true]);
  const bad = [
    ['{{example: guides.examples.setup.hono.clerk}}', false],
    ['{{example: guides.examples.nosuchtask.next.clerk}}', false],
    ['{{example: operations.files.list#no such example}}', false],
    ['{{example: operations.files.nosuch#first page}}', false],
    ['{{example: conventions.nosuch}}', false],
    ['{{example: settings.audit}}', false],
    ['{{example: buildTools.nosuch}}', false],
    ['{{example: guides.resolveActor.clerk}}', false],
    ['With Auth.js, use {{example: guides.examples.setup.next.authjs}}.', false],
    ['{{example guides.examples.setup.next.clerk}}', false],
    ['{{readme: No Such Section}}', false],
    ['{{vendor: ../README.md}}', false],
    ['{{vendor: NOPE.md}}', false],
    ['{{init: hono.clerk}}', false],
    ['{{init: next.clerk --apply}}', false],
    ['{{init: ../spec/filelayer}}', false],
    ['{{rules: .cursorrules}}', false],
    ['{{rules: ../CLAUDE.md}}', false],
    ['This page is written against `filelayer@1.0.0-alpha.0`, an old one.', false],
  ];
  let failed = 0;
  for (const [line, good] of [...ok, ...bad]) {
    let out = null;
    try {
      out = a1Expand(`# T\n\n${line}\n`, 'self-test.md');
    } catch {
      out = null;
    }
    const expanded = out !== null && !/\{\{/.test(out) && out.length > `# T\n\n`.length + 10;
    if (expanded !== good) {
      failed++;
      console.error(`  a1 self-test FAILED: ${line} was ${expanded ? 'expanded' : 'refused'}`);
    }
  }
  // {{rules: <file>}} shows the skill's Rules exactly, every line, and refuses
  // a SKILL.md it cannot read as a description and one list.
  {
    const skill = readFileSync(join(ROOT, A1_SKILL), 'utf8');
    const want = skill.split('\n').filter((l, i, a) => i > a.indexOf('## Rules') && l.startsWith('- ') && i < a.findIndex((x, j) => j > a.indexOf('## Rules') && /^#{1,2} /.test(x)));
    for (const f of RULES_FILES) {
      const got = a1Rules(f, 'self-test.md', 1).split('\n').filter((l) => l.startsWith('- '));
      if (!want.length || got.join('\n') !== want.join('\n')) {
        failed++;
        console.error(`  a1 self-test FAILED: {{rules: ${f}}} does not show the ${want.length} rules of ${A1_SKILL} as they are`);
      }
    }
    // The Cursor block's front matter is YAML, and the description is written
    // as a JSON string, which YAML reads as a double-quoted scalar: a colon in
    // the description broke the first version unquoted (30 Dec 2026).
    {
      const fm = /```md\n---\n([\s\S]*?)\n---\n/.exec(a1Rules('.cursor/rules/filelayer.mdc', 'self-test.md', 1))?.[1] ?? '';
      const line = /^description: (.*)$/m.exec(fm)?.[1] ?? '';
      let read = null;
      try { read = JSON.parse(line); } catch {}
      const desc = /^description: "(.*)"$/m.exec(skill)?.[1];
      if (!line.startsWith('"') || read !== desc || !/^alwaysApply: false$/m.test(fm)) { failed++; console.error('  a1 self-test FAILED: the Cursor rule\'s front matter does not give the skill\'s description as a quoted string and alwaysApply: false'); }
    }
    // N1: the stamp names the pinned version, whatever it is.
    for (const f of RULES_FILES) {
      if (!a1Rules(f, 'self-test.md', 1).includes(`These are the rules of filelayer@${A1.version}'s Agent Skill.`)) { failed++; console.error(`  a1 self-test FAILED: {{rules: ${f}}} does not name filelayer@${A1.version} in its stamp`); }
    }
    // N2: an escaped quote in the description is a quote in every block.
    {
      const d = /^description: (".*")$/m.exec(skill)[1];
      const odd = skill.replace(d, JSON.stringify('Say "hi" to C:\\files'));
      const cursor = a1Rules('.cursor/rules/filelayer.mdc', 'self-test.md', 1, odd);
      const agents = a1Rules('AGENTS.md', 'self-test.md', 1, odd);
      const line = /^description: (.*)$/m.exec(cursor)?.[1] ?? '';
      let back = null;
      try { back = JSON.parse(line); } catch {}
      if (back !== 'Say "hi" to C:\\files' || !agents.includes('Say "hi" to C:\\files')) { failed++; console.error('  a1 self-test FAILED: a description with an escaped quote or backslash is not shown as the skill says it'); }
    }
    // The prose version check: the pinned version passes, any other is refused.
    if (a1VersionProblem(`Written against filelayer@${A1.version}.`)) { failed++; console.error('  a1 self-test FAILED: a page naming the pinned version is refused'); }
    if (!a1VersionProblem('Written against `filelayer@1.0.0-alpha.0`.')) { failed++; console.error('  a1 self-test FAILED: a page naming another filelayer version is accepted'); }
    if (a1VersionProblem('Use 1.0.0-alpha.3.1 or later; tag filelayer-v1.0.0-alpha.3.1.')) { failed++; console.error('  a1 self-test FAILED: a version named on purpose in another spelling is refused'); }
    const broken = [
      ['no description', skill.replace(/^description: .*$/m, 'summary: x')],
      ['no Rules section', skill.replace('## Rules', '## Rulez')],
      ['a line in Rules that is not a rule', skill.replace('## Rules\n\n', '## Rules\n\nSome prose.\n\n')],
    ];
    for (const [why, text] of broken) {
      let refused = false;
      try { a1Rules('AGENTS.md', 'self-test.md', 1, text); } catch { refused = true; }
      if (!refused) { failed++; console.error(`  a1 self-test FAILED: {{rules: AGENTS.md}} accepted a SKILL.md with ${why}`); }
    }
  }
  // The footer may say a page's TypeScript is executed only for a file check:docs runs.
  if (!samplesRun('docs/QUICKSTART.md') || !samplesRun('docs/guides/private-file-uploads.md') || samplesRun('blog/404-not-403-when-someone-loses-access.md') || samplesRun('docs/guides/README.md')) {
    failed++;
    console.error('  a1 self-test FAILED: the footer claim about executed TypeScript is not limited to the files check:docs runs');
  }
  // And through the page a post really gets: a filelayer post with a ts block
  // opens without the earlier library's line and says nothing about CI running
  // its code; a core post opens with the line.
  {
    const post = (library) => postPage('blog/self-test-post.md', `---\ntitle: "A self-test post"\ndate: 2027-01-01\nauthorNote: "A note."\nlibrary: ${library}\n---\n\nRun against filelayer@1.0.0-alpha.6.\n\n\`\`\`ts\nconst a = 1;\n\`\`\`\n`).text;
    const fl = post('filelayer');
    const core = post('core');
    if (/class="earlier"/.test(fl) || /TypeScript on this page is executed/.test(fl) || !/lang-ts/.test(fl) || !/class="earlier"/.test(core)) {
      failed++;
      console.error('  a1 self-test FAILED: a rendered post carries the wrong library line or a footer claim about CI');
    }
  }
  // A blog post declares its library; a missing or unknown one is refused, and
  // a filelayer post must name the version it was run against.
  for (const [fields, md, ok, what] of [
    [{ library: 'core' }, 'S3 presigned URLs cannot be revoked one by one.', true, 'a core post'],
    [{ library: 'core' }, 'This arrives in filelayer@1.0.0.', true, 'a core post naming 1.0'],
    [{ library: 'filelayer' }, 'Run against filelayer@1.0.0-alpha.6 from npm.', true, 'a filelayer post naming its version'],
    [{ library: 'filelayer' }, 'Run against filelayer@1.9.0.', true, 'a filelayer post naming another 1.x version'],
    [{}, 'Run against filelayer@1.0.0-alpha.6 from npm.', false, 'a post with no library'],
    [{ library: 'Filelayer' }, 'Run against filelayer@1.0.0-alpha.6 from npm.', false, 'a post with an unknown library'],
    [{ library: 'filelayer' }, 'Run against filelayer at 1.0 from npm.', false, 'a filelayer post naming no version'],
    [{ library: 'filelayer' }, 'Run against filelayer@1. from npm.', false, 'a filelayer post naming half a version'],
  ]) {
    if ((postLibraryProblem(fields, md) === null) !== ok) {
      failed++;
      console.error(`  a1 self-test FAILED: ${what} was ${ok ? 'refused' : 'accepted'}`);
    }
  }
  // A list inside a list item, after a blank line, stays inside that item,
  // and the prose after it and the next item stay where they are (the Managed
  // terms list deletion periods this way).
  {
    const md = '# T\n\n- **Export.** Thirty days.\n\n  The periods:\n\n  - **Storage:** deleted.\n  - **Database:** deleted.\n\n  Backups are not used.\n- Fees are not refunded.\n';
    const want = '<ul><li><strong>Export.</strong> Thirty days.<p>The periods:</p><ul><li><strong>Storage:</strong> deleted.</li><li><strong>Database:</strong> deleted.</li></ul><p>Backups are not used.</p></li>\n<li>Fees are not refunded.</li></ul>';
    const got = render(md, 'self-test.md').html.split('\n').slice(1).join('\n');
    if (got !== want) {
      console.error(`  a1 self-test FAILED: a nested list inside a list item renders as\n${got}\n  not\n${want}`);
      failed++;
    }
  }
  // init's own text is never read as markup: a capture whose env and next steps
  // carry <...>, *, [..](..) and backticks renders, and shows them as text.
  {
    const hostile = {
      command: 'npx filelayer init --mode selfHosted --apply',
      answer: {
        files: [{ path: 'lib/x.ts', action: 'create' }],
        env: ['CRON_SECRET: answers only to Authorization: Bearer <CRON_SECRET>.', '<script>alert(1)</script> *em* [a](/b) `c`'],
        next: ['Call it with <b>Authorization</b>: Bearer <CRON_SECRET>.'],
      },
      written: { 'lib/x.ts': 'export const x = 1;\n' },
    };
    let html = null;
    try {
      html = render(`# T\n\n${a1Init('hostile', 'self-test.md', 1, hostile)}\n`, 'self-test.md').html;
    } catch (e) {
      console.error(`  a1 self-test FAILED: an init capture with <...> in its text broke the build: ${e.message}`);
      failed++;
    }
    if (html !== null) {
      const s = typeof html === 'string' ? html : JSON.stringify(html);
      if (/<CRON_SECRET>|<script>|<b>/.test(s) || !s.includes('&lt;CRON_SECRET&gt;')) {
        console.error('  a1 self-test FAILED: init text with <...> was not shown as text');
        failed++;
      }
    }
  }
  // The limits list: one source, on the two pages and nowhere else (N343).
  {
    const src = '## Know these first\n\n**A.** a.\n\n## Files\n\n- b.\n';
    const page = `# T\n\nList:\n\n${LIMITS_MARKER}\n\nEnd.\n`;
    const out = withLimits(page, 'docs/a1-guides/stability.md', src, []);
    if (!out.includes('### Know these first') || !out.includes('### Files') || out.includes(LIMITS_MARKER)) { console.error('  a1 self-test FAILED: the limits list was not put in /stability one level down'); failed++; }
    const refused = [
      ['/stability without the list', () => withLimits('# S\n', 'docs/a1-guides/stability.md', src, [])],
      ['the list on a third page', () => withLimits(page, 'docs/a1-guides/compare.md', src, [])],
      ['the list twice on one page', () => withLimits(page + LIMITS_MARKER, 'docs/a1-guides/stability.md', src, [])],
      ['the list on /trust again', () => withLimits(page, 'TRUST.md', src, [])],
      ['a LIMITATIONS.md with no section', () => limitsBlock('# Only a title\n', [])],
      ['a correction whose sentence the package no longer has', () => limitsBlock(src, [{ was: 'gone.', now: 'x.' }])],
      ['a correction whose sentence the package has twice', () => limitsBlock(src + '\n- b.\n', [{ was: '- b.', now: 'x.' }])],
    ];
    if (!limitsBlock(src, [{ was: '- b.', now: '- c.' }]).includes('- c.')) { console.error('  a1 self-test FAILED: a correction was not applied'); failed++; }
    for (const [what, f] of refused) { try { f(); console.error(`  a1 self-test FAILED: ${what} was accepted`); failed++; } catch {} }
    const fake = mkdtempSync(join(tmpdir(), 'limits-'));
    for (const d of ['a', 'b']) { mkdirSync(join(fake, 'packages', d, 'spec'), { recursive: true }); writeFileSync(join(fake, 'packages', d, 'spec', 'filelayer.yaml'), ''); writeFileSync(join(fake, 'packages', d, 'LIMITATIONS.md'), src); }
    try { limitsSource(fake); console.error('  a1 self-test FAILED: two packages with the filelayer specification were accepted as the source'); failed++; } catch {}
    rmSync(join(fake, 'packages', 'b'), { recursive: true }); rmSync(join(fake, 'packages', 'a', 'LIMITATIONS.md'));
    try { limitsSource(fake); console.error('  a1 self-test FAILED: a package with no LIMITATIONS.md was accepted as the source'); failed++; } catch {}
    rmSync(fake, { recursive: true, force: true });
    if (limitsSource() !== 'packages/a1/LIMITATIONS.md') { console.error(`  a1 self-test FAILED: the source of the limits is ${limitsSource()}`); failed++; }
  }
  // The /compare facts gate (tools/check-compare-facts.mjs), sabotaged here
  // too, so check:guides proves it still catches each case.
  const cf = compareFactsSelfTest();
  for (const f of cf.failed) { console.error(`  a1 self-test FAILED: check-compare-facts: ${f}`); failed++; }
  if (failed) process.exit(1);
  console.log(`build-guides --a1-self-test: the filelayer limits list comes from one package and is refused in 6 wrong places; ${cf.count} sabotaged /compare facts are refused; init's text with <...> renders as text; a nested list stays inside its item; ${ok.length} kinds of reference expand; ${bad.length} ways of naming nothing are refused, each on its own.`);
  process.exit(0);
}

// AN A1 PAGE MAY OPEN WITH FRONT MATTER: path, title and description, all
// three, nothing else. path is where it is served (/guides/<slug>,
// /integrations/<slug> or /compare/<slug>), title must be the page's h1, and description is its
// meta description. Without front matter a page is /guides/<file name>, or its
// route in A1_ROUTES.
export function a1Body(raw, file) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  if (!m) return { body: raw, fm: null };
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = /^(\w+):\s*(.+)$/.exec(line);
    if (!kv) throw new Unsupported(file, 1, 'a front matter line is not `key: value`', line);
    if (!['path', 'title', 'description', 'replaces'].includes(kv[1])) throw new Unsupported(file, 1, `front matter field ${kv[1]} is not one this generator reads (path, title, description, replaces)`, kv[1]);
    fm[kv[1]] = kv[2].trim();
  }
  // `replaces:` -- the 0.37 sources this page is the filelayer 1.0 counterpart
  // of, comma-separated. A page with a fixed route (/stability) may carry it
  // alone.
  if (A1_ROUTES[file.split('/').pop()]) {
    if (Object.keys(fm).some((k) => k !== 'replaces')) throw new Unsupported(file, 1, 'a page with a fixed route takes only `replaces:` in its front matter', '---');
    return { body: raw.slice(m[0].length).replace(/^\n+/, ''), fm: null, replaces: fm.replaces };
  }
  for (const k of ['path', 'title', 'description']) if (!fm[k]) throw new Unsupported(file, 1, `front matter needs ${k}`, '---');
  if (!/^\/(?:(?:guides|integrations|compare)\/[a-z0-9-]+|compare)$/.test(fm.path)) throw new Unsupported(file, 1, 'path must be /guides/<slug>, /integrations/<slug>, /compare/<slug> or /compare', fm.path);
  const body = raw.slice(m[0].length).replace(/^\n+/, '');
  const h1 = /^# (.*)$/m.exec(body)?.[1];
  if (h1 !== fm.title) throw new Unsupported(file, 1, `title is not the page's h1 (${h1 ?? 'none'})`, fm.title);
  return { body, fm, replaces: fm.replaces };
}

const compareRank = (url) => (url.includes('/compare/') ? 2 : url.endsWith('/compare') ? 1 : 0);
const a1Sources = A1 && existsSync(A1_DIR)
  ? readdirSync(A1_DIR)
      .filter((f) => f.endsWith('.md') && f !== 'README.md')
      .sort()
      .map((f) => {
        const src = `docs/a1-guides/${f}`;
        const { fm, body, replaces } = a1Body(readFileSync(join(ROOT, src), 'utf8'), src);
        const route = fm?.path ?? A1_ROUTES[f];
        const guide = fm ? fm.path.startsWith('/guides/') : !route;
        const slug = fm ? fm.path.split('/').pop() : f.replace(/\.md$/, '');
        return {
          src,
          out: route ? `${route.slice(1)}.html` : `guides/${slug}.html`,
          url: `${SITE}${route ?? `/guides/${slug}`}`,
          slug: guide ? slug : null,
          isGuide: guide,
          isIndex: false,
          a1: true,
          description: fm?.description ?? null,
          a1Title: fm?.title ?? /^# (.*)$/m.exec(body)?.[1],
          replaces: replaces ? replaces.split(',').map((x) => x.trim()) : [],
        };
      })
      // The comparisons come after the guides and integrations, in every list
      // that names them (the guides index, llms.txt), and /compare opens them.
      .sort((a, b) => compareRank(a.url) - compareRank(b.url))
  : [];
for (const s of a1Sources) {
  const clash = sources.find((x) => x.out === s.out);
  if (clash) throw new Unsupported(s.src, 1, `would be served at the same address as ${clash.src}`, s.out);
}
// Each 0.37 source a 1.0 page replaces links that page from its line about
// the earlier library. A source that is not a 0.37 page, that does not exist,
// or that two 1.0 pages claim, stops the build.
for (const s of a1Sources) {
  for (const r of s.replaces) {
    if (!existsSync(join(ROOT, r))) throw new Unsupported(s.src, 1, `replaces ${r}, which does not exist`, r);
    if (!teachesEarlier(r)) throw new Unsupported(s.src, 1, `replaces ${r}, which is not a page about @filelayer/core`, r);
    if (EARLIER_COUNTERPART[r]) throw new Unsupported(s.src, 1, `replaces ${r}, which ${EARLIER_COUNTERPART[r].href} already replaces`, r);
    EARLIER_COUNTERPART[r] = { href: new URL(s.url).pathname, title: s.a1Title };
  }
}

// THE GUIDES INDEX LISTS BOTH SETS. Its source, docs/guides/README.md, ships in
// @filelayer/core and stays about 0.37; the site's index adds a generated
// section for the 1.0.0-alpha pages, from their own titles.
function a1IndexSection() {
  if (!a1Sources.length) return '';
  // The title of the page as served: a page whose body is a {{vendor: ...}} line
  // (/prove-isolation) has its H1 only once expanded. Reading the raw body put
  // the source's file name in the guides index, and nothing failed.
  const titleOf = (s) => {
    const t = s.a1Title ?? /^# (.*)$/m.exec(a1Expand(a1Body(readFileSync(join(ROOT, s.src), 'utf8'), s.src).body, s.src))?.[1];
    if (!t) throw new Unsupported(s.src, 1, 'has no title: no title in its front matter and no # heading once expanded', s.src);
    return t;
  };
  const guides = a1Sources.filter((s) => s.isGuide).map((s) => `- [${titleOf(s)}](${s.slug}.md)`);
  const others = a1Sources.filter((s) => !s.isGuide).map((s) => `- [${titleOf(s)}](${new URL(s.url).pathname})`);
  return [
    '',
    `## The ${A1.version} API`,
    '',
    `These pages are for \`${A1.spec.info.package}@${A1.version}\`, installed with \`npm i ${A1.spec.info.package}@next\`, with Filelayer Managed or on your own Postgres and bucket.`,
    '',
    ...guides,
    ...others,
    '',
  ].join('\n');
}
const indexMd = (raw, s) => (s.isIndex ? raw.replace(/\n*$/, '\n') + a1IndexSection() : raw);


// THE GUIDES INDEX IN CARDS (18 December 2026): each guide on the index, its
// h3 and what follows it up to the next heading or rule, is one card, and the
// cards of a section sit in one grid. Markup only; not a word changes.
function cardify(html) {
  const out = [];
  let inCard = false;
  let inGrid = false;
  for (const line of html.split('\n')) {
    const isCard = line.startsWith('<h3');
    const ends = isCard || line.startsWith('<h2') || line.startsWith('<hr');
    if (ends && inCard) { out.push('</div>'); inCard = false; }
    if (!isCard && ends && inGrid) { out.push('</div>'); inGrid = false; }
    if (isCard) {
      if (!inGrid) { out.push('<div class="gcards">'); inGrid = true; }
      out.push('<div class="gcard">');
      inCard = true;
    }
    out.push(line);
  }
  if (inCard) out.push('</div>');
  if (inGrid) out.push('</div>');
  // A list whose every item is one link (the 1.0 pages) is a grid of cards too.
  return out.join('\n').replace(/<ul>((?:\n?<li><a href="[^"]+">[^<]*<\/a><\/li>)+)<\/ul>/g, '<ul class="glinks">$1</ul>');
}

const built = [];
for (const s of [...sources, ...a1Sources]) {
  const raw = readFileSync(join(ROOT, s.src), 'utf8');
  const md = withLimits(s.a1 ? a1Expand(a1Body(raw, s.src).body, s.src) : indexMd(raw, s), s.src);
  const rendered = render(md, s.src);
  const { ids } = rendered;
  // A list with no paragraph before or after it (the sub-processors) has no first sentence to describe it.
  const lede = rendered.lede ?? (/\/(subprocessors|subencargados)\.md$/.test(s.src) ? (s.lang === 'es'
    ? 'Los subencargados de Filelayer Managed: qué hace cada uno, dónde están los datos y en qué se basa la transferencia.'
    : 'The sub-processors of Filelayer Managed: what each one does, where the data is and the basis for any transfer.') : null);
  if (s.retitle) {
    const h1 = `<h1>${esc(rendered.title)}</h1>`;
    if (!rendered.html.includes(h1)) throw new Error(`build-guides: ${s.src} has no <h1> to retitle`);
    rendered.html = rendered.html.replace(h1, `<h1>${esc(s.retitle)}</h1>`);
    rendered.title = s.retitle;
  }
  const title = s.legalVersion ? LEGAL_WORDS[s.legalVersion.lang].title(rendered.title, s.legalVersion.version) : rendered.title;
  const html = s.src.startsWith('legal/managed/') ? underTitle(rendered.html, `${legalLine(s)}\n${legalVersionNote(s)}`, s.src) : s.isIndex ? cardify(rendered.html) : rendered.html;
  built.push({
    ...s,
    title,
    lede,
    ids,
    text: page({
      url: s.url,
      source: s.src,
      title,
      lede: s.description ?? lede,
      body: html,
      lang: s.lang,
      earlier: !s.a1 && teachesEarlier(s.src, s.isIndex),
      // A fixed version would compete in a search with the text in force.
      noindex: Boolean(s.legalVersion),
      // Only a page that puts in examples from the specification says its code comes from there.
      software: s.a1
        ? {
            name: A1.spec.info.package,
            version: A1.version,
            examples: /^\{\{(example|init): /m.test(raw),
            code: /^\{\{(example: guides\.examples\.|init: )/m.test(raw),
            http: /^\{\{example: operations\./m.test(raw),
            // An example answered with a redirect to a signed URL: the run's disk store does not sign.
            redirect: [...raw.matchAll(/^\{\{example: operations\.([\w.]+)#(.+?)\}\}\s*$/gm)].some(([, op, name]) => {
              const st = A1.spec.operations[op]?.examples?.find((e) => e.name === name)?.response?.status;
              return st >= 300 && st < 400;
            }),
          }
        : null,
    }),
  });
}

// One post's page, from its source. The self-test renders a post through this
// same function, so what it checks is what the blog gets.
function postPage(src, md) {
  const slug = src.replace(/^blog\//, '').replace(/\.md$/, '');
  const { fields, body } = frontMatter(md, src);
  const { html, title, lede, ids } = render(body, src);
  const url = `${SITE}/blog/${slug}`;
  return {
    src, out: `blog/${slug}.html`, url, slug: null, isGuide: false, isIndex: false, isPost: true,
    date: fields.date, title, lede, ids,
    text: page({
      url, source: src, title, tabTitle: fields.pageTitle ?? null, lede, body: html, earlier: fields.library === 'core',
      post: { date: fields.date, authorNote: inline(fields.authorNote, src, 1) },
    }),
  };
}
for (const f of postFiles) built.push(postPage(`blog/${f}`, readFileSync(join(ROOT, `blog/${f}`), 'utf8')));
const posts = built.filter((b) => b.isPost).sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
if (posts.length) {
  const list = posts
    .map((p) => `<li><a href="${p.url.replace(SITE, '')}">${esc(p.title)}</a> · <time datetime="${p.date}">${longDate(p.date)}</time></li>`)
    .join('\n');
  const lede = `Articles by ${AUTHOR.name}, who maintains Filelayer, an open-source Node library for the files users upload to SaaS applications.`;
  const body = `<h1 id="blog">Blog</h1>\n<p>${esc(lede)}</p>\n<ul>\n${list}\n</ul>`;
  built.push({
    src: 'blog/', out: 'blog/index.html', url: `${SITE}/blog/`, slug: null, isGuide: false, isIndex: false,
    isBlogIndex: true, title: 'Blog', lede, ids: ['blog'],
    text: page({ url: `${SITE}/blog/`, source: 'blog/', title: 'Blog', lede, body, blogIndex: true, earlier: teachesEarlier('blog/') }),
  });
}

// THE FILELAYER MANAGED PAGE, /managed/: what Managed is, in a few lines, and
// then every Managed legal page, by language, with each page's own title. The
// header links here (1 January 2027), so a reader who asks "what is Managed"
// gets the service before its contracts. Generated from the manifest; it adds
// no legal text of its own.
if (MANAGED_LEGAL.length) {
  const item = (m) => {
    const b = built.find((x) => x.url === `${SITE}${m.route}`);
    return `<li><a href="${m.route}"${m.lang === 'en' ? '' : ` hreflang="${m.lang}" lang="${m.lang}"`}>${esc(b.title)}</a></li>`;
  };
  const lede = 'The terms, privacy policy, data processing agreement, sub-processors and acceptable use policy of Filelayer Managed, sold by Technology Pro Bono S.L. The Spanish text prevails.';
  const body = [
    '<h1 id="filelayer-managed">Filelayer Managed</h1>',
    // Not part of any approved text: a line about when the texts apply.
    ...(MANAGED_OPEN ? [] : [managedNotice('en')]),
    '<p>The same filelayer API, run for you. Your app holds one API key; Filelayer runs the database and the storage, and you choose the EU or the US for your files. There is nothing to deploy. The plans and their prices are on <a href="/pricing">the pricing page</a>.</p>',
    '<p><a class="earlier-go" href="https://app.filelayer.dev/signup">Create an account in your browser</a>. You enter your email and the code it sends you and, the first time, you accept the terms, the data processing agreement and the acceptable use policy; your business details are asked for too, and can be added later: until then the account has test projects and keys only, and up to 1 GB of storage. Then your account\'s panel opens, where you create a test project and an API key.</p>',
    '<p>Or from your terminal, in your app\'s folder (<a href="/guides/add-file-uploads#on-filelayer-managed">the guide</a> has every step). The command prints a page to open in your browser. There you enter your email and the code it sends you and, the first time, you accept the terms, the data processing agreement and the acceptable use policy below; your business details are asked for too, and can be added later: until then the account has test projects and keys only, and up to 1 GB of storage. Then it creates a test project:</p>',
    // The commands are pricing.json's managed.signup, which build-pricing holds to the guide's shell block.
    `<pre tabindex="0"><code>${JSON.parse(readFileSync(join(ROOT, 'docs/pricing/pricing.json'), 'utf8')).managed.signup.map(esc).join('\n')}</code></pre>`,
    '<p>Where the data is kept, and what is not: <a href="/managed/data-in-the-eu">Data in the EU</a>.</p>',
    '<h2 id="filelayer-managed-legal">Legal texts</h2>',
    `<p>${esc(lede)}</p>`,
    '<h3 id="english">English</h3>',
    '<ul>', ...MANAGED_LEGAL.filter((m) => m.lang === 'en').map(item), '</ul>',
    '<h3 id="espanol" lang="es">Español</h3>',
    '<ul>', ...MANAGED_LEGAL.filter((m) => m.lang === 'es').map(item), '</ul>',
  ].join('\n');
  const intro = 'Filelayer Managed runs the filelayer API for you: one API key, your files stored in the EU or the US, a Free plan and Pro. Its terms, privacy policy and data processing agreement.';
  built.push({
    src: 'legal/managed/', out: 'managed/index.html', url: `${SITE}/managed/`, slug: null, isGuide: false, isIndex: false,
    isGeneratedIndex: true, title: 'Filelayer Managed', lede: intro, ids: ['filelayer-managed', 'filelayer-managed-legal', 'english', 'espanol'],
    text: page({ url: `${SITE}/managed/`, source: 'legal/managed/', title: 'Filelayer Managed', lede: intro, body }),
  });
}

// THE CLIMB (D079): filelayer.dev/climb, the Dispatches and the records behind
// them. Its pages are climb/<slug>.md with a `date:`; climb/climb.json has the
// date the feed falls back to. Until 20 December 2026 the index also drew a map
// of six camps with a reading each; that scoreboard is no longer published.
//
// A `{{...}}` placeholder is a hole the Director fills before publication. The
// build refuses one unless CLIMB_DRAFT=1, so a page with a hole can be read on
// a branch and can never pass CI.
const CLIMB = join(ROOT, 'climb');
const CLIMB_DRAFT = process.env.CLIMB_DRAFT === '1';
const CLIMB_AS_OF = existsSync(join(CLIMB, 'climb.json')) ? JSON.parse(readFileSync(join(CLIMB, 'climb.json'), 'utf8')).asOf : undefined;
const climbFiles = existsSync(CLIMB) ? readdirSync(CLIMB).filter((f) => f.endsWith('.md')).sort() : [];
// The Dispatch format is 07's (ops/climb/DISPATCH-TEMPLATE.md): title, date,
// camp, readings_as_of and byline in the front matter, the title again as the
// h1, and the byline line written into the body. The template writes the
// byline, so that body line is dropped here; the byline field must be the
// Climb's; a page with a `camp` is a Dispatch, listed on /climb and in the feed.
//
// In draft (CLIMB_DRAFT=1) a {{hole}} or a `[src: ...]` marker may remain, the
// latter being the Director's source check. Outside draft both fail the build.
const CLIMB_CAMPS = ['base', '1', '2', '3', '4', 'summit'];
function climbFront(md, file) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(md);
  if (!m) throw new Unsupported(file, 1, 'a Climb page needs front matter with date', md.split('\n')[0]);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z_]+):\s*(.*?)\s*(#.*)?$/.exec(line);
    if (!kv) throw new Unsupported(file, 1, 'front matter lines are `key: value`', line);
    if (!['date', 'title', 'camp', 'readings_as_of', 'byline', 'summary'].includes(kv[1])) {
      throw new Unsupported(file, 1, `front matter field ${kv[1]} is not one this generator reads for the Climb (date, title, camp, readings_as_of, byline, summary)`, kv[1]);
    }
    fields[kv[1]] = /^".*"$/.test(kv[2]) ? kv[2].slice(1, -1) : kv[2];
  }
  const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '') && !Number.isNaN(Date.parse(v));
  let body = md.slice(m[0].length);
  const holes = /\{\{/.test(body) || /\{\{/.test(m[1]);
  const markers = /\[src:/.test(body);
  if (!CLIMB_DRAFT && (holes || markers)) {
    const lines = md.split('\n');
    const n = lines.findIndex((l) => l.includes('{{') || l.includes('[src:')) + 1;
    throw new Unsupported(file, n, 'a {{placeholder}} or a [src: ...] marker is still in this page; fill it, or build with CLIMB_DRAFT=1 to read it on a branch', lines[n - 1]);
  }
  // In draft, a date that is still a hole renders as the readings date, and a
  // readings date that is still a hole as the map's asOf, so the page can be
  // read on a branch; outside draft a hole has already failed above.
  if (CLIMB_DRAFT && /\{\{/.test(fields.readings_as_of ?? '')) fields.readings_as_of = CLIMB_AS_OF;
  if (CLIMB_DRAFT && /\{\{/.test(fields.date ?? '')) fields.date = fields.readings_as_of;
  // A Dispatch has a date. A fixed page (the public questions) may have none:
  // its title says which reading it records.
  if (fields.camp !== undefined || fields.date !== undefined) {
    if (!isDate(fields.date)) throw new Unsupported(file, 1, 'date must be YYYY-MM-DD', fields.date ?? '(missing)');
  }
  if (fields.readings_as_of !== undefined && !isDate(fields.readings_as_of)) throw new Unsupported(file, 1, 'readings_as_of must be YYYY-MM-DD', fields.readings_as_of);
  if (fields.camp !== undefined && !CLIMB_CAMPS.includes(fields.camp)) throw new Unsupported(file, 1, `camp must be one of ${CLIMB_CAMPS.join(', ')}`, fields.camp);
  if (fields.byline !== undefined && fields.byline !== CLIMB_BYLINE) throw new Unsupported(file, 1, `the Climb's byline is "${CLIMB_BYLINE}"`, fields.byline);
  // In draft, each hole is shown as what it is, so a reviewer sees it, and its
  // own angle brackets (`<commit>`) are not taken for HTML.
  if (CLIMB_DRAFT) body = body.replace(/\{\{([\s\S]*?)\}\}/g, (_, t) => `**[hole: ${t.replace(/</g, '‹').replace(/>/g, '›').replace(/\*/g, '')}]**`);
  // The byline line the template writes, dropped: the page template writes it.
  body = body.replace(/^Jorge • Filelayer · [^\n]*Written by Filelayer's AI agents[^\n]*\n\n?/m, '');
  const h1 = /^# (.*)$/m.exec(body);
  if (fields.title) {
    if (h1 && h1[1].trim() !== fields.title) throw new Unsupported(file, 1, 'the front matter title and the h1 differ', fields.title);
    if (!h1) body = `# ${fields.title}\n\n${body.replace(/^\n+/, '')}`;
  }
  return { fields, body };
}
for (const f of climbFiles) {
  const slug = f.replace(/\.md$/, '');
  const src = `climb/${f}`;
  const { fields, body } = climbFront(readFileSync(join(ROOT, src), 'utf8'), src);
  const { html, title, lede, ids } = render(body, src);
  const url = `${SITE}/climb/${slug}`;
  built.push({
    src, out: `climb/${slug}.html`, url, slug: null, isGuide: false, isIndex: false, isClimbPage: true, climbSlug: slug,
    isDispatch: fields.camp !== undefined, date: fields.date, summary: fields.summary, title, lede, ids,
    // A search result shows the article's summary when it has one: it is written to say what the piece is in one
    // sentence, where the first paragraph opens the story and is cut at 185 characters. Without a summary, the
    // first paragraph. (Until 25 December 2026 the summary was used only when the first paragraph was a correction.)
    text: page({ url, source: src, title, lede: fields.summary ?? lede, body: html, climb: { kind: 'page', date: fields.date } }),
  });
}

function climbData() {
  const file = 'climb/climb.json';
  if (!existsSync(join(ROOT, file))) return null;
  const d = JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.asOf ?? '')) throw new Error(`build-guides: ${file}: asOf must be YYYY-MM-DD`);
  return d;
}
const climbJson = climbData();

const climbPages = built.filter((b) => b.isClimbPage);
if (climbJson) {
  const d = climbJson;
  const title = 'Dispatches';
  const lede = 'Notes from building Filelayer: releases, security fixes, measurements and corrections.';
  const dispatchPages = climbPages.filter((b) => b.isDispatch).sort((a, b) => b.date.localeCompare(a.date) || b.climbSlug.localeCompare(a.climbSlug));
  const dispatches = dispatchPages.length
    ? `<ul>\n${dispatchPages.map((x) => `<li><a href="${x.url.replace(SITE, '')}">${esc(x.title)}</a> · <time datetime="${x.date}">${longDate(x.date)}</time>${x.summary ? `<br>${esc(x.summary)}` : ''}</li>`).join('\n')}\n</ul>`
    : '<p>The first Dispatch has not been published yet.</p>';
  const body = [
    `<h1 id="dispatches">${esc(title)}</h1>`,
    `<p>${esc(lede)}</p>`,
    `<p class="climb-note">${esc(CLIMB_NOTE)}</p>`,
    dispatches,
    `<p><a href="/climb/feed.xml">Follow the Dispatches with a feed reader</a>; no account needed. Release notes are in the <a href="https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md">changelog</a>.</p>`,
  ].join('\n');
  built.push({
    src: 'climb/climb.json', out: 'climb/index.html', url: `${SITE}/climb/`, slug: null, isGuide: false, isIndex: false,
    isClimbIndex: true, title, lede, ids: ['dispatches'],
    text: page({ url: `${SITE}/climb/`, source: 'climb/climb.json', title, lede, body, climb: { kind: 'index' } }),
  });
  // The feed: Atom, one entry per Dispatch, newest first. A valid feed with no
  // entries until the first Dispatch.
  const feedEntries = dispatchPages.map((x) => `  <entry>
    <title>${esc(x.title)}</title>
    <link href="${x.url}"/>
    <id>${x.url}</id>
    <updated>${x.date}T00:00:00Z</updated>
    <summary>${esc(x.summary ?? x.lede ?? '')}</summary>
  </entry>`).join('\n');
  const updated = dispatchPages.map((x) => x.date).sort().pop() ?? d.asOf;
  built.push({
    src: 'climb/climb.json', out: 'climb/feed.xml', url: `${SITE}/climb/feed.xml`, slug: null, isGuide: false, isIndex: false,
    isClimbFeed: true, title: 'feed', lede: '', ids: [],
    text: `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Filelayer Dispatches</title>
  <subtitle>${esc(lede)}</subtitle>
  <link href="${SITE}/climb/"/>
  <link rel="self" href="${SITE}/climb/feed.xml"/>
  <id>${SITE}/climb/</id>
  <updated>${updated}T00:00:00Z</updated>
  <author><name>${esc(CLIMB_BYLINE)}</name></author>
${feedEntries ? feedEntries + '\n' : ''}</feed>
`,
  });
}

// --- fidelity: nothing was dropped on the way through -----------------------
//
// The renderer refuses what it does not understand, which stops it from
// MISRENDERING. It does not by itself stop it from DROPPING: a block rule whose
// loop advances one line too many swallows content and throws nothing, and the
// page still looks plausible because what is missing is not visible. The
// nine-item list that silently became eight is the kind of thing a reader finds
// and a clean build does not.
//
// So every structure in the source is counted and must appear in the output.
// These are counts rather than a text comparison because inline markdown is
// rewritten by design, and a diff of the prose would be noise. A count is
// coarse and it catches the failure that matters: content that is simply gone.
{
  const problems = [];
  // Open means somebody can accept these texts today, so each has a version in force that cannot change.
  if (MANAGED_OPEN) problems.push(...openingProblems(LEGAL.register, new Date().toISOString().slice(0, 10)));
  for (const b of built) {
    // Every Managed legal page, and their index, says Managed is not open yet (MANAGED_NOT_OPEN) until it is, and then none does.
    if (b.src.startsWith('legal/managed/') && b.text.includes(`role="note"><strong>${esc(MANAGED_NOT_OPEN[b.lang ?? 'en'])}`) === MANAGED_OPEN) {
      problems.push(`web/${b.out}: a Filelayer Managed legal page ${MANAGED_OPEN ? 'that still has' : 'without'} the line that says Managed is not open yet ("${MANAGED_NOT_OPEN[b.lang ?? 'en']}")`);
    }
    // A page about filelayer 1.0 never sends its reader to a page about
    // @filelayer/core 0.37 as if it were the next step: the template sent
    // every 1.0 page's Quickstart and trust links to /quickstart and /trust
    // until 17 December 2026, and no check noticed (N176).
    //
    // /trust is no longer such a page. It is TRUST.md, which since 31 December
    // 2026 opens with filelayer, the current package, and then the earlier
    // library; so a 1.0 page may link it, and the site footer does (1 January
    // 2027). /quickstart still teaches only the earlier library.
    if (b.a1) {
      // Relative or absolute: https://filelayer.dev/quickstart is the same page.
      for (const m of b.text.matchAll(/href="(?:https?:\/\/(?:www\.)?filelayer\.dev)?(\/quickstart)\/?(?:[#?][^"]*)?"/gi)) {
        problems.push(`web/${b.out}: a page about ${A1.spec.info.package} ${A1.version} links to ${m[1]}, a page about @filelayer/core ${VERSION}`);
      }
    }
    if (b.isBlogIndex || b.isGeneratedIndex) continue; // generated from the posts, or the manifest, which are checked themselves
    if (b.isClimbFeed) continue; // XML, not a page; its links are absolute
    const f = b.src;
    const raw = readFileSync(join(ROOT, f), 'utf8');
    // An A1 page is checked against its markdown with the examples put in.
    const md = withLimits(b.isPost ? frontMatter(raw, f).body : b.isClimbPage ? climbFront(raw, f).body : b.a1 ? a1Expand(a1Body(raw, f).body, f) : indexMd(raw, b), f);
    const body = b.text.slice(b.text.indexOf('<article'), b.text.indexOf('</article>'));

    // Fenced blocks come in pairs, so the opening count is half the fences.
    const fences = (md.match(/^\s*```/gm) ?? []).length;
    const lines = md.split('\n');
    const inFence = lines.map(((open) => (l) => (/^\s*```/.test(l) ? ((open = !open), true) : open))(false));
    const outside = lines.filter((_, i) => !inFence[i]);

    const expect = {
      '<pre>': fences / 2,
      '<h1>': outside.filter((l) => /^# /.test(l)).length,
      '<h2 ': outside.filter((l) => /^## /.test(l)).length,
      '<h3 ': outside.filter((l) => /^### /.test(l)).length,
      '<li>': outside.filter((l) => /^\s*([-*]|\d+\.)\s+/.test(l)).length,
      '<hr>': outside.filter((l) => /^---+\s*$/.test(l)).length,
      '<blockquote>': 0, // counted below: consecutive `>` lines collapse into one
    };
    let quotes = 0;
    for (let i = 0; i < outside.length; i++) {
      if (/^>\s?/.test(outside[i]) && !/^>\s?/.test(outside[i - 1] ?? '')) quotes++;
    }
    expect['<blockquote>'] = quotes;

    // The Climb's index is generated from climb.json, not from markdown, so
    // there is nothing to count; its links are still audited below.
    for (const [tag, want] of b.isClimbIndex ? [] : Object.entries(expect)) {
      const got = (body.match(new RegExp(tag.replace(/[[\]().*+?^${}|\\]/g, '\\$&'), 'g')) ?? []).length;
      if (got !== want) {
        problems.push(
          `${f}: the source has ${want} ${tag.trim()} block(s); the rendered page has ${got}. ` +
            'Content was dropped or duplicated by a block rule in this file.',
        );
      }
    }

    // EVERY href, not the ones that happen to start with a slash. The first
    // version of this audit matched `href="/..."` only, so the four bare
    // relative links on the index page were not merely unrewritten, they were
    // also unexamined: a check that inspects a subset reports clean on exactly
    // the hrefs it does not read. Deny by default, and classify every one.
    for (const m of body.matchAll(/href="([^"]*)"/g)) {
      const href = m[1];
      if (href.startsWith('UNRESOLVED:')) {
        problems.push(
          `${f}: rewriteHref() does not know where to put ` +
            `\`${href.slice('UNRESOLVED:'.length)}\`. Teach it, or make the link absolute in ` +
            'the markdown so it points at the repository.',
        );
        continue;
      }
      // A FRAGMENT IS A LINK LIKE ANY OTHER, and it is the one kind that fails
      // silently: a browser handed an id that does not exist scrolls nowhere
      // and reports nothing. `docs/QUICKSTART.md` opens with an eleven-item
      // contents list, so an unvalidated slugger would have shipped eleven
      // dead links on the page this site most needs to work.
      if (href.startsWith('#')) {
        if (!b.ids.includes(href.slice(1))) {
          problems.push(
            `${f}: links to \`${href}\`, and no heading on the rendered page has that id. ` +
              'Either the heading was renamed or the slugger disagrees with the one the ' +
              'contents list was written against.',
          );
        }
        continue;
      }
      if (/^(https?:|mailto:)/.test(href)) continue;
      if (['/', '/styles.css', '/quickstart', '/trust', '/pricing'].includes(href)) continue;
      // A page this generator builds is served at its url (the legal notices
      // link each other this way).
      if (built.some((x) => new URL(x.url).pathname === href.split('#')[0])) continue;
      if (LEGAL_VERSIONS.some((v) => v.textRoute === href)) continue;
      if (href === '/blog/' && posts.length) continue;
      if ((href === '/climb/' || href === '/climb/feed.xml') && climbJson) continue;
      if (href.startsWith('/climb/') && built.some((x) => x.isClimbPage && href.split('#')[0] === `/climb/${x.climbSlug}`)) continue;
      if (href.startsWith('/guides')) {
        const slug = href.replace(/^\/guides\/?/, '').split('#')[0];
        const ok = slug === '' ? built.some((b) => b.isIndex) : built.some((b) => b.slug === slug);
        if (!ok) {
          problems.push(
            `${f}: the link rewrite produced ${href}, which is not a page this ` +
              'generator builds. Fix rewriteHref() rather than the markdown.',
          );
        }
        continue;
      }
      problems.push(
        `${f}: emitted the link \`${href}\`, which is neither absolute, nor a ` +
          'fragment, nor a page or asset this site serves. The website is not the repository, ' +
          'so a relative path that works in a checkout 404s here.',
      );
    }
  }

  // Every class the template and the renderer emit must exist in the stylesheet,
  // because an unstyled table on a published page looks like a broken page.
  const css = readFileSync(join(ROOT, 'web', 'styles.css'), 'utf8');
  for (const cls of ['guide', 'table-scroll', 'guide-foot', 'fine', 'wrap', 'masthead', 'brand', 'nav', 'skip', ...(posts.length ? ['byline', 'author-note'] : []), ...(climbJson || climbPages.length ? ['byline', 'climb-note'] : [])]) {
    if (!new RegExp(`\\.${cls}\\b`).test(css)) {
      problems.push(`web/styles.css has no rule for .${cls}, which these pages use.`);
    }
  }

  if (problems.length) {
    console.error(`\nbuild-guides: FAILED\n\n${problems.map((p) => `  - ${p}`).join('\n\n')}\n`);
    process.exit(1);
  }
}

// THE SITEMAP IS A LIST OF THE SITE'S PAGES, SO IT IS DERIVED FROM THEM.
//
// It used to be derived from `built` -- the guides THIS tool renders -- plus a
// hard-coded root URL. That is a different set, and it agreed with the site
// only for as long as the site was the landing page plus the guides. A page
// added anywhere else under web/ would have been silently absent from the
// sitemap, and worse: this tool rewrites sitemap.xml on every build, so it
// would have been REMOVED again by the next `npm run build:guides` if anyone
// had added it by hand.
//
// Discovered over what git tracks, for the usual reason -- an untracked page
// does not deploy, and listing it would point crawlers at a 404.
const pageUrl = (rel) => {
  const path = rel.replace(/^web\//, '').replace(/\.html$/, '');
  if (path === 'index') return { url: `${SITE}/`, priority: '1.0', changefreq: 'weekly' };
  if (path.endsWith('/index')) {
    return { url: `${SITE}/${path.slice(0, -'/index'.length)}/`, priority: '0.8', changefreq: 'monthly' };
  }
  return { url: `${SITE}/${path}`, priority: '0.9', changefreq: 'monthly' };
};

// NOTHING OF THE DRAFT REACHES A PUBLISHED CLIMB PAGE. In draft the pages
// show each [src: ...] marker and each [hole: ...] for review; a build for
// publishing fails if one is left, or if any path into ops/ (the working
// folder, which is not published) appears in a Climb page.
if (!CLIMB_DRAFT) {
  for (const b of built.filter((x) => x.out.startsWith('climb/'))) {
    const leak = /\[src:|\[hole:|\bops\//.exec(b.text);
    if (leak) {
      const line = b.text.slice(0, leak.index).split('\n').length;
      throw new Error(`build-guides: web/${b.out}:${line}: "${leak[0]}" is review material, not for a published page. Fill or remove it in its source, or build with CLIMB_DRAFT=1 to read it on a branch.`);
    }
  }
}

// ONE HEADER ON EVERY PAGE. Until 17 December 2026 the site had five: the
// home page's, two in this generator's template, the pricing generator's and
// the one copied into the hand-written pages, and readers moving from the
// home page to a guide lost Pricing and The Climb and found Quickstart
// somewhere else. Every tracked page now carries the home page's header byte
// for byte; a page this run builds is read as it renders, any other from disk.
{
  const headerOf = (t) => (t.match(/<header class="masthead">[\s\S]*?<\/header>/) || [null])[0];
  const home = headerOf(readFileSync(join(ROOT, 'web/index.html'), 'utf8'));
  const rendered = new Map(built.map((b) => [`web/${b.out}`, b.text]));
  const differ = [];
  for (const f of execFileSync('git', ['ls-files', '-z', '--', 'web'], { cwd: ROOT, encoding: 'utf8' }).split('\0')) {
    if (!f.endsWith('.html') || f === 'web/index.html') continue;
    const h = headerOf(rendered.get(f) ?? readFileSync(join(ROOT, f), 'utf8'));
    if (!(rendered.get(f) ?? readFileSync(join(ROOT, f), 'utf8')).includes(siteFooter())) differ.push(`${f}: its footer is not the site footer, the home page's columns from web/index.html`);
    if (!h) differ.push(`${f}: no <header class="masthead">`);
    else if (h !== home) differ.push(`${f}: its header is not the one web/index.html has`);
  }
  if (!home) differ.unshift('web/index.html: no <header class="masthead">, so there is no header to hold the other pages to');

  // EVERY PAGE THAT NAMES @filelayer/core IN ITS MAIN TEXT OPENS WITH THE LINE
  // THAT SAYS IT IS THE EARLIER LIBRARY, or is listed here with the reason it
  // names the package without teaching it. An entry that no longer matches a
  // page naming the package is reported, so the list cannot outlive its pages.
  const NAMES_WITHOUT_TEACHING = [
    [/^web\/stability\.html$/, "filelayer 1.0's stability policy, which names the earlier library as such"],
    [/^web\/trust\.html$/, 'the trust page, which covers both packages and gives the earlier one its own section'],
    [/^web\/(terms|privacy|legal|aviso-legal|subprocessors|subencargados)\.html$/, 'a legal notice, which names what it covers'],
    [/^web\/climb\//, 'the Dispatches, a record of the project, not a guide to an API'],
  ];
  const used = new Set();
  const QS = /<a\b[^>]*\bhref="([^"]*)"[^>]*>\s*Quickstart\s*<\/a>/g;
  for (const f of execFileSync('git', ['ls-files', '-z', '--', 'web'], { cwd: ROOT, encoding: 'utf8' }).split('\0')) {
    if (!f.endsWith('.html')) continue;
    const text = rendered.get(f) ?? readFileSync(join(ROOT, f), 'utf8');
    // Every link that reads Quickstart is filelayer 1.0's.
    for (const m of text.matchAll(QS)) if (m[1] !== A1_QUICKSTART.href) differ.push(`${f}: a link that reads Quickstart goes to ${m[1]}, not ${A1_QUICKSTART.href}`);
    const main = (text.match(/<main[\s\S]*?<\/main>/) || [''])[0];
    const note = (main.match(/<aside class="earlier">[\s\S]*?<\/aside>\n/) || [null])[0];
    if (note && main.indexOf(note) !== main.indexOf('>') + 2) differ.push(`${f}: the line about the earlier library is not the first thing on the page`);
    if (f === 'web/skill.html' && note !== earlierNote('web/skill.html')) differ.push(`${f}: its line about the earlier library is not the one every other page carries`);
    if (!main.replace(/<footer[\s\S]*?<\/footer>/, '').includes('@filelayer/core') || note) continue;
    const why = NAMES_WITHOUT_TEACHING.findIndex(([re]) => re.test(f));
    if (why < 0) differ.push(`${f}: names @filelayer/core and does not open with the line that says it is the earlier library`);
    else used.add(why);
  }
  // And every page built from a 0.37 source carries it, whether or not its
  // text names the package: most 0.37 guides only name it in their footer.
  for (const b of built) {
    if (!b.a1 && teachesEarlier(b.src, b.isIndex) && !b.text.includes(earlierNote(b.src))) differ.push(`web/${b.out}: built from ${b.src}, which teaches @filelayer/core ${VERSION}, and does not open with the line that says so`);
  }
  NAMES_WITHOUT_TEACHING.forEach(([re], i) => { if (!used.has(i)) differ.push(`build-guides: ${re} excuses no page that names @filelayer/core; remove it`); });
  // The page each line links to has the title the line gives it.
  for (const to of new Set(Object.values(EARLIER_COUNTERPART))) {
    const b = built.find((x) => new URL(x.url).pathname === to.href);
    if (!b) differ.push(`build-guides: the line about the earlier library links ${to.href}, which this generator does not build`);
    else if (b.title !== to.title) differ.push(`build-guides: the line about the earlier library calls ${to.href} "${to.title}", and its title is "${b.title}"`);
  }
  if (differ.length) {
    console.error(`build-guides: ${differ.length} problem(s) with the header, the Quickstart links or the line about the earlier library:\n${differ.map((d) => `  - ${d}`).join('\n')}`);
    process.exit(1);
  }
}

// THE START PAGES, /start/<channel>: one per place a post links to, so the
// site can tell which post brought a reader without a tracking parameter or a
// script. Each is the Managed start guide byte for byte, with the guide's own
// canonical URL and one line more, which asks not to be indexed; none is in
// the sitemap. A channel with no page, a page that differs from the guide by
// anything else, or a tracked page under web/start/ for a channel not listed
// here fails --check.
export const START_CHANNELS = ['linkedin', 'dev', 'x', 'reddit', 'review', 'hello'];
const START_GUIDE = `${SITE}${A1_QUICKSTART.href}`;
const startGuide = built.find((b) => b.url === START_GUIDE);
if (!startGuide) {
  console.error(`build-guides: the start pages copy ${START_GUIDE}, which this generator does not build.`);
  process.exit(1);
}
const START_CANONICAL = `<link rel="canonical" href="${START_GUIDE}">\n`;
if (startGuide.text.split(START_CANONICAL).length !== 2 || startGuide.text.includes('name="robots"')) {
  console.error(`build-guides: ${START_GUIDE} does not have exactly one canonical line and no robots line, so its start pages cannot be built from it.`);
  process.exit(1);
}
const startPages = START_CHANNELS.map((c) => ({
  path: join('web', 'start', `${c}.html`),
  text: startGuide.text.replace(START_CANONICAL, `${START_CANONICAL}<meta name="robots" content="noindex">\n`),
}));

const sitemapEntries = execFileSync('git', ['ls-files', '-z', '--', 'web'], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\0')
  .filter((f) => f.endsWith('.html'))
  // The not-found page is not content and asks not to be indexed.
  .filter((f) => f !== 'web/404.html')
  // A fixed version of a legal text asks not to be indexed either: the page in force is the one to find.
  .filter((f) => !LEGAL_VERSIONS.some((v) => f === `web/managed/${v.file}.html`))
  // A start page is the start guide again, under another address: the guide is the one to find.
  .filter((f) => !f.startsWith('web/start/'))
  .map(pageUrl)
  // Root first, then alphabetically, which is what the previous ordering
  // produced and what keeps the diff on this file readable.
  .sort((a, b) => (a.priority === '1.0' ? -1 : b.priority === '1.0' ? 1 : a.url.localeCompare(b.url)));

if (!sitemapEntries.some((e) => e.url === `${SITE}/`)) {
  console.error(
    'build-guides: web/index.html is not tracked, so the sitemap would have no root URL.',
  );
  process.exit(2);
}

const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapEntries
  .map(
    (e) => `  <url>
    <loc>${e.url}</loc>
    <changefreq>${e.changefreq}</changefreq>
    <priority>${e.priority}</priority>
  </url>`,
  )
  .join('\n')}
</urlset>
`;

// FILES THE SITE SERVES BYTE FOR BYTE, NOT RENDERED. The usage report's schema
// names itself `https://filelayer.dev/usage-report.schema.json` in its `$id`,
// so the site has to answer that URL with the same bytes the package ships. It
// is copied here, from the one source in packages/core, and --check fails on a
// one-byte difference like every page above. check:usage-report separately
// fails if the `$id` names a path that is not in web/. The null-to-note rules
// the schema's $comment points at are served beside it, for the same reason.
const verbatim = [
  { from: join('packages', 'core', 'usage-report.schema.json'), path: join('web', 'usage-report.schema.json') },
  { from: join('packages', 'core', 'usage-report.null-notes.json'), path: join('web', 'usage-report.null-notes.json') },
];

// THE A1 PAGES IN llms.txt, between <!-- a1-pages:start --> and
// <!-- a1-pages:end -->, generated from the pages themselves: the site serves
// llms.txt at its root, and an agent reading it finds the 1.0.0-alpha pages
// there, told apart from the 0.37 library the rest of the file describes.
// packages/core/llms.txt is the same file (check:copies).
function a1LlmsSection() {
  if (!a1Sources.length) return '';
  const items = built
    .filter((b) => b.a1 && b.description)
    .map((b) => `- [${b.title}](${b.url}): ${b.description}`);
  const others = built.filter((b) => b.a1 && !b.description).map((b) => `- [${b.title}](${b.url})`);
  return [
    `## Pages for ${A1.spec.info.package} ${A1.version}`,
    '',
    `These pages are for the package \`${A1.spec.info.package}\` (\`npm i ${A1.spec.info.package}@next\`), version ${A1.version}: a new API, not \`@filelayer/core\` ${VERSION.split('.').slice(0, 2).join('.')}, which the rest of this file describes. It runs on Filelayer Managed, with one API key, or on your own Postgres and bucket. The code on them is generated from that version's specification and checked against the package on npm on every commit.`,
    '',
    ...items,
    ...others,
    '',
  ].join('\n');
}
const withA1Section = (path) => {
  const text = readFileSync(join(ROOT, path), 'utf8');
  const m = /<!-- a1-pages:start -->\n[\s\S]*?<!-- a1-pages:end -->/.exec(text);
  if (!m) throw new Unsupported(path, 1, 'has no <!-- a1-pages:start --> ... <!-- a1-pages:end --> markers for the generated A1 section', '');
  const section = a1LlmsSection();
  return text.replace(m[0], `<!-- a1-pages:start -->\n${section}<!-- a1-pages:end -->`);
};

const artifacts = [
  ...built.map((b) => ({ path: join('web', b.out), text: b.text })),
  ...(A1 ? ['llms.txt', 'packages/core/llms.txt'].map((p) => ({ path: p, text: withA1Section(p) })) : []),
  { path: join('web', 'sitemap.xml'), text: sitemap },
  ...LEGAL_VERSIONS.map((v) => ({ path: join('web', 'managed', `${v.file}.txt`), text: v.text })),
  ...(LEGAL.register ? [{ path: join('web', 'managed', 'versions.json'), text: `${JSON.stringify(publicList(LEGAL.register, SITE), null, 2)}\n` }] : []),
  ...verbatim.map((v) => ({ path: v.path, text: readFileSync(join(ROOT, v.from), 'utf8') })),
  ...startPages,
];

if (CHECK) {
  const stale = [];
  const builtPaths = new Set(artifacts.map((a) => a.path.split('\\').join('/')));
  for (const f of execFileSync('git', ['ls-files', '-z', '--', 'web/blog'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (!builtPaths.has(f)) stale.push(`${f}: tracked, but no post under blog/ renders to it. Remove it with the post.`);
  }
  for (const f of execFileSync('git', ['ls-files', '-z', '--', 'web/managed'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (!builtPaths.has(f)) stale.push(`${f}: tracked, and nothing under legal/managed/ renders to it.`);
  }
  for (const f of execFileSync('git', ['ls-files', '-z', '--', 'web/start'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)) {
    if (!builtPaths.has(f)) stale.push(`${f}: tracked, and its channel is not in START_CHANNELS. Remove it, or add the channel.`);
  }
  for (const a of artifacts) {
    const full = join(ROOT, a.path);
    if (!existsSync(full)) {
      stale.push(`${a.path}: not committed. Run \`npm run build:guides\`.`);
      continue;
    }
    if (readFileSync(full, 'utf8') !== a.text) {
      stale.push(
        `${a.path}: does not match what its markdown source renders to. ` +
          'Either the HTML was edited by hand, which it must never be, or the markdown ' +
          'changed without rebuilding.\n      Run `npm run build:guides` and commit the result.',
      );
    }
  }
  if (stale.length) {
    console.error(`\nbuild-guides: FAILED\n\n${stale.map((s) => `  - ${s}`).join('\n\n')}\n`);
    process.exit(1);
  }
  console.log(
    `build-guides: clean. ${built.length} page(s) under web/ are byte-identical to ` +
      `what their markdown sources render to, and web/sitemap.xml lists the ` +
      `${sitemapEntries.length} tracked page(s) under web/.`,
  );
} else {
  mkdirSync(OUT, { recursive: true });
  if (posts.length) mkdirSync(join(ROOT, 'web', 'blog'), { recursive: true });
  for (const a of artifacts) {
    mkdirSync(dirname(join(ROOT, a.path)), { recursive: true });
    writeFileSync(join(ROOT, a.path), a.text);
  }
  console.log(
    // `built.length + 1` until the sitemap stopped being "the guides plus the
    // root". It now lists every tracked page under web/, so the only honest
    // source for this number is the thing that was written.
    `build-guides: wrote ${built.length} page(s) under web/ and ${sitemapEntries.length} ` +
      'URL(s) to web/sitemap.xml.',
  );
  for (const b of built) console.log(`  ${b.url.replace(SITE, '')}  ${b.title}`);
}
