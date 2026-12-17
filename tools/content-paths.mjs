#!/usr/bin/env node
/**
 * WHICH CHANGES MAY MERGE THEMSELVES (D111).
 *
 *     node tools/content-paths.mjs --pr <n> --repo <owner/name> --head <sha>
 *     node tools/content-paths.mjs --self-test
 *
 * Content of filelayer.dev (the guides, the blog, the Climb) is published
 * without a push approved by hand once it is reviewed and CI is green. Code
 * and configuration never are. .github/workflows/content-automerge.yml runs
 * this, from the base branch and never from the pull request, for a content/*
 * pull request. It reads the pull request through the GitHub API as data,
 * never runs any of it, and judges the head it was given:
 *
 *   - every changed path, and every path a rename came from, is in CONTENT;
 *   - the file list is complete: it matches the pull request's changed_files
 *     and stays under MAX_FILES (the API lists at most 3000, so a larger pull
 *     request could hide a path);
 *   - no path holds a control character (a newline would split one name into
 *     two lines that each look allowed);
 *   - every file that is added or changed is a plain file at the head (mode
 *     100644 in the head's git tree), not a symbolic link (120000), a
 *     submodule (160000) or an executable;
 *   - the text agents copy is known: every package an npm, npx, pnpm, yarn or
 *     bun command in code installs or runs is in PACKAGES, and every absolute
 *     link points at a host in HOSTS.
 *
 * It then records the verdict as the commit status "content-paths" on that
 * head, success or failure, and exits 0 only on success. The ruleset of main
 * requires that status, so a later push, which has none yet, cannot merge
 * until this has judged it.
 *
 * Names from the pull request are never printed: the Actions log reads lines
 * that start with "::" as commands. Problems are reported by position in the
 * file list and by reason.
 *
 * Anything that does not pass keeps the pull request waiting for a review by
 * hand. Changing a list here is itself a change outside CONTENT.
 */
import { appendFileSync } from 'node:fs';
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

/** The packages a command in content may install or run. */
export const PACKAGES = [/^filelayer$/, /^@filelayer\/[a-z0-9-]+$/, /^pg$/, /^@types\/pg$/, /^@modelcontextprotocol\/sdk$/, /^zod$/, /^skills$/, /^@electric-sql\/pglite$/];

/** The hosts an absolute link in content may point at. */
export const HOSTS = new Set([
  'filelayer.dev', 'github.com', 'raw.githubusercontent.com', 'docs.github.com', 'registry.npmjs.org', 'www.npmjs.com',
  'www.w3.org', 'schema.org', 'www.sitemaps.org', 'www.apache.org', 'www.rfc-editor.org', 'developer.mozilla.org',
  'docs.aws.amazon.com', 'repost.aws', 'www.postgresql.org', 'supabase.com', 'neon.com', 'vercel.com', 'clickhouse.com',
  'docs.uploadthing.com', 'fourtheorem.com', 'elasticscale.com', 'queryplane.com', 'advancedweb.hu', 'insecurity.blog',
  'dev.to', 'homes.cs.washington.edu', 'www.hpl.hp.com', 'link.springer.com', 'storage.example', 'cdn.example',
]);

/** Above this many files a content pull request waits for a review by hand. */
export const MAX_FILES = 300;

const isContent = (path) => CONTENT.some((re) => re.test(path));
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;
/** The site's favicon, as build-guides writes it into every page head. */
const FAVICON = /<link rel="icon" href="data:image\/svg\+xml,[^"<>]*">/g;
const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(@[\w.^~<>=*|-]+)?$/; // no ':' or '/' after the name

/** The paths that are not content. Empty means every path is content. */
export function outside(paths) {
  return paths.filter((p) => p !== '').filter((p) => !isContent(p));
}

/** Packages that commands inside code spans and blocks install or run. */
export function packagesIn(text) {
  const out = [];
  const spans = [...text.matchAll(/```[\s\S]*?```|`[^`\n]+`|<code[^>]*>[\s\S]*?<\/code>/g)]
    .map((m) => m[0].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#64;|&commat;/g, '@'));
  for (const s of spans) {
    for (const line of s.split('\n')) {
      // An environment variable that configures the package manager, set
      // anywhere in code, is reported the same way (N152).
      for (const m of line.matchAll(/\b((?:npm_config|yarn|pnpm|bun)_[a-z0-9_]*)\s*=/gi)) out.push(m[1]);
      for (const m of line.matchAll(/(?:^|[\s;&|`(])(npm\s+(?:install|i|add|exec|x)|npx|pnpx|pnpm\s+(?:add|dlx|install|i)|yarn\s+(?:global\s+)?(?:add|dlx)|bunx|bun\s+add)\b([^;&|`\n]*)/g)) {
        const one = /npx|pnpx|dlx|bunx|exec|npm\s+x/.test(m[1]);
        for (const raw of m[2].trim().split(/\s+/)) {
          // A shell-quoted argument is the same argument: "@scope/name@^1".
          const w = raw.replace(/^(["'])(.*)\1$/, '$2');
          // A flag that points the install at another registry or config is
          // reported as it is, so it fails the list (N152).
          if (/^--(?:registry|userconfig|globalconfig|@[^=\s:]+:registry)(?:=|$)/i.test(w)) { out.push(w); continue; }
          if (!w || w.startsWith('-')) continue;
          if (w.startsWith('#')) break; // a shell comment ends the command
          // Anything that is not a plain registry name, with at most a
          // version or tag, is reported as it is, so it fails the list:
          // github:x/y, an npm: alias, a URL, a path, a tarball (CA-7).
          out.push(NAME.test(w) ? w.replace(/(.)@[^/]*$/, '$1') : w);
          if (one) break;
        }
      }
    }
  }
  return out;
}

/** Hosts of absolute links. */
export function hostsIn(text) {
  text = text.replace(FAVICON, '');
  const abs = [...text.matchAll(/\bhttps?:\/\/([^/\s"'<>)\]`#?]+)/gi)].map((m) => m[1]);
  // Protocol-relative: href="//host", src='//host', or a Markdown link ](//host).
  const rel = [...text.matchAll(/(?:\b(?:href|src|action|formaction|poster|srcset)\s*=\s*["']?|\]\(\s*)\/\/([^/\s"'<>)\]`#?]+)/gi)].map((m) => m[1]);
  return [...abs, ...rel].map((h) => h.toLowerCase().replace(/:\d+$/, ''));
}

/** Decodes the HTML character references a browser would, for the scheme check. */
export function decodeEntities(v) {
  const named = { colon: ':', tab: '\t', newline: '\n', lpar: '(', rpar: ')', sol: '/', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', period: '.', comma: ',' };
  let prev;
  do {
    prev = v;
    v = v
      .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) || 0))
      .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d) || 0))
      .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m);
  } while (v !== prev);
  return v;
}

/** Markup that runs code or leaves the page in a way the lists cannot judge. */
export function activeIn(text, { generated = false } = {}) {
  const out = [];
  // A generated page (web/**.html, which check:guides proves is exactly what
  // build-guides makes of the sources) carries the site's own markup: its
  // JSON-LD block and inline SVG (the logo, the Climb map). The sources, where
  // a person writes, may carry neither.
  if (generated) text = text.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '');
  // The one data: URL the generator writes: the inline SVG favicon. Its
  // xmlns is not a link either, so hostsIn() skips it the same way.
  text = text.replace(FAVICON, '');
  // Every link target, as the browser reads it: entities decoded, then the
  // whitespace and control characters a scheme may carry removed (N130).
  const targets = [
    ...[...text.matchAll(/\b(?:href|src|action|formaction|poster|xlink:href|data|srcset|background)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)].map((m) => m[1].replace(/^["']|["']$/g, '')),
    ...[...text.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?\s*$/gm)].map((m) => m[1]),
    ...[...text.matchAll(/<((?:[a-z]|&)[^>\s]*:[^>\s]*)>/gi)].map((m) => m[1]),
  ];
  const bad = targets.map((t) => decodeEntities(t).replace(/[\s\u0000-\u001f\u007f]/g, '').toLowerCase())
    .filter((t) => /^(?:javascript|data|vbscript):/.test(t));
  if (bad.length) out.push('a javascript:, data: or vbscript: link');
  const tags = [...text.matchAll(/<\s*(iframe|object|embed|form|frame|frameset|base|applet|portal|svg|math|script|style)\b/gi)]
    .map((m) => m[1].toLowerCase())
    .filter((t) => !(generated && t === 'svg'));
  if (tags.length) out.push(`<${[...new Set(tags)].join('>, <')}>`);
  if (/<\s*meta\b[^>]*http-equiv/i.test(text)) out.push('a <meta http-equiv>');
  // An event handler on any tag: <img onerror=...>, <a onclick=...> (N130).
  if (/<[a-z][^>]*[\s/"']on[a-z]+\s*=/i.test(text)) out.push('an on* event handler attribute');
  return out;
}

/**
 * The verdict on one head. `files` are the API's entries, each with filename,
 * status, previous_filename, and, for a file that is not removed, `mode`
 * (its entry in the head's git tree) and `text` from the head.
 * Returns the list of problems; empty means it may merge itself.
 */
export function judge({ changedFiles, files }) {
  const problems = [];
  if (files.length === 0) problems.push('the pull request changes no file');
  if (files.length !== changedFiles) problems.push(`the API listed ${files.length} file(s) but the pull request changes ${changedFiles}`);
  if (changedFiles > MAX_FILES) problems.push(`${changedFiles} files is more than ${MAX_FILES}`);
  files.forEach((f, i) => {
    const at = `file ${i + 1}`;
    const names = [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])];
    if (names.some((n) => typeof n !== 'string' || CONTROL.test(n))) return problems.push(`${at}: a control character in its name`);
    if (outside(names).length) return problems.push(`${at}: not a content path`);
    if (f.status === 'removed') return;
    if (f.mode !== '100644') return problems.push(`${at}: mode ${f.mode ?? 'missing'} at the head, not a plain file`);
    if (typeof f.text !== 'string') return problems.push(`${at}: its text could not be read`);
    const pk = packagesIn(f.text).filter((p) => !PACKAGES.some((re) => re.test(p)));
    if (pk.length) problems.push(`${at}: a command installs or runs ${pk.length} package(s) not on the list`);
    const act = activeIn(f.text, { generated: /^web\/.*\.html$/.test(f.filename) });
    if (act.length) problems.push(`${at}: ${act.join('; ')}`);
    const hs = hostsIn(f.text).filter((h) => !HOSTS.has(h));
    if (hs.length) problems.push(`${at}: ${hs.length} link(s) to a host not on the list`);
  });
  return problems;
}

// -----------------------------------------------------------------------------
// The pull request, through the API.
// -----------------------------------------------------------------------------
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`https://api.github.com/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`GitHub API ${method} answered ${res.status}`);
  return res.json();
}

async function readPullRequest(repo, pr, head) {
  const meta = await api(`repos/${repo}/pulls/${pr}`);
  if (meta.head.sha !== head) return { stale: true };
  const files = [];
  for (let page = 1; page <= Math.ceil(Math.min(meta.changed_files, MAX_FILES + 1) / 100) + 1; page++) {
    const batch = await api(`repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }
  if (files.length <= MAX_FILES && files.length === meta.changed_files) {
    // The mode comes from the head's git tree: the contents API answers a
    // symbolic link to a file in the repository with that file's text and
    // type "file", so it cannot tell the two apart.
    const tree = await api(`repos/${repo}/git/trees/${head}?recursive=1`);
    const modes = tree.truncated ? new Map() : new Map(tree.tree.map((e) => [e.path, e.mode]));
    for (const f of files) {
      if (f.status === 'removed' || CONTROL.test(f.filename) || !isContent(f.filename)) continue;
      f.mode = modes.get(f.filename);
      if (f.mode !== '100644') continue;
      const path = f.filename.split('/').map(encodeURIComponent).join('/');
      try {
        const c = await api(`repos/${repo}/contents/${path}?ref=${head}`);
        if (c.type === 'file' && c.encoding === 'base64') f.text = Buffer.from(c.content, 'base64').toString('utf8');
      } catch {
        // no text: judged as unreadable
      }
    }
  }
  return { changedFiles: meta.changed_files, files };
}

export async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const pr = arg('--pr'); const repo = arg('--repo'); const head = arg('--head');
  if (!/^\d+$/.test(pr ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !/^[0-9a-f]{40}$/.test(head ?? '')) {
    console.error('content-paths: --pr, --repo and --head are required.');
    process.exit(2);
  }
  const read = await readPullRequest(repo, pr, head);
  if (read.stale) {
    // Not a failure: the run for the new head judges it, and turning
    // auto-merge off from here could undo that run's verdict.
    console.log('content-paths: the pull request has moved past this head; the run for the new head judges it.');
    return;
  }
  const problems = judge(read);
  const ok = problems.length === 0;
  await api(`repos/${repo}/statuses/${head}`, {
    method: 'POST',
    body: {
      state: ok ? 'success' : 'failure',
      context: 'content-paths',
      description: ok ? 'Every changed path is content; it may merge itself.' : `${problems.length} problem(s); waits for a review by hand.`,
    },
  });
  if (!ok) {
    console.error(`content-paths: ${problems.length} problem(s), so this pull request waits for a review by hand:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`content-paths: all ${read.files.length} changed file(s) are content.`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'judged=content\n');
}

// -----------------------------------------------------------------------------
function selfTest() {
  const f = (filename, extra = {}) => ({ filename, status: 'modified', mode: '100644', text: 'ok', ...extra });
  const pass = (files, changedFiles = files.length) => ({ changedFiles, files });
  const cases = [
    ['a new guide and its page', pass([f('docs/a1-guides/upload-limits.md', { status: 'added' }), f('web/guides/upload-limits.html'), f('web/sitemap.xml'), f('web/guides/index.html'), f('llms.txt'), f('packages/core/llms.txt')]), true],
    ['a Climb update', pass([f('climb/update-2026-12-18.md'), f('climb/climb.json'), f('web/climb/update-2026-12-18.html'), f('web/climb/index.html'), f('web/climb/feed.xml'), f('web/sitemap.xml')]), true],
    ['a blog post with known commands and links', pass([f('blog/a-post.md', { text: '```sh\nnpm install filelayer pg @types/pg\nnpx filelayer@next init\n```\nSee https://filelayer.dev/guides and https://github.com/filelayer/filelayer.' })]), true],
    ['a removed guide', pass([f('docs/a1-guides/old.md', { status: 'removed', mode: undefined, text: undefined })]), true],
    ['a script', pass([f('docs/a1-guides/x.md'), f('web/pricing-calculator.js')]), false],
    ['a workflow', pass([f('climb/climb.json'), f('.github/workflows/ci.yml')]), false],
    ['a tool', pass([f('tools/build-guides.mjs')]), false],
    ['the specification of the A1 guides', pass([f('docs/a1-guides/spec/filelayer.json')]), false],
    ['an init capture', pass([f('docs/a1-guides/init/next.clerk.json')]), false],
    ['a vendored file', pass([f('docs/a1-guides/vendor/README.md')]), false],
    ['the home page', pass([f('web/index.html')]), false],
    ['the stylesheet', pass([f('web/styles.css')]), false],
    ['the pricing file', pass([f('web/pricing.json')]), false],
    ['a legal text', pass([f('legal/managed/terms.md')]), false],
    ['a package manifest', pass([f('package.json')]), false],
    ['the redirects', pass([f('web/_redirects')]), false],
    ['a path that only starts like content', pass([f('web/guides/../index.html')]), false],
    ['a nested guide path', pass([f('web/guides/a/b.html')]), false],
    ['this file', pass([f('tools/content-paths.mjs')]), false],
    ['a rename from outside the list', pass([f('blog/x.md', { status: 'renamed', previous_filename: 'tools/x.mjs' })]), false],
    ['CA-1: a list shorter than the pull request', pass([f('blog/x.md')], 2), false],
    ['CA-1: more files than the limit', pass(Array.from({ length: MAX_FILES + 1 }, (_, i) => f(`blog/p${i}.md`))), false],
    // A literal count, so raising MAX_FILES cannot also move the test (R3-2).
    ['CA-1: 301 files', pass(Array.from({ length: 301 }, (_, i) => f(`blog/p${i}.md`))), false],
    ['CA-1: no file at all', pass([]), false],
    ['CA-4: a newline in a name', pass([f('blog/x.md\n.github/workflows/ci.yml')]), false],
    ['CA-4: a control character in a name', pass([f('blog/x\u0007.md')]), false],
    // Each with readable text, so only the mode can refuse it (N117).
    ['CA-5: a symbolic link', pass([f('blog/x.md', { mode: '120000' })]), false],
    ['CA-5: a submodule', pass([f('blog/x.md', { mode: '160000' })]), false],
    ['CA-5: an executable', pass([f('blog/x.md', { mode: '100755' })]), false],
    ['CA-5: a file the head does not have', pass([f('blog/x.md', { mode: undefined })]), false],
    ['a plain file whose text could not be read', pass([f('blog/x.md', { text: undefined })]), false],
    ['CA-3: an unknown package in npm install', pass([f('blog/x.md', { text: '`npm install filelayr`' })]), false],
    ['CA-3: an unknown package in npx', pass([f('docs/a1-guides/x.md', { text: '```\nnpx file-layer init\n```' })]), false],
    ['CA-3: an unknown package in an HTML code block', pass([f('web/guides/x.html', { text: '<pre><code>pnpm add evil-pkg</code></pre>' })]), false],
    ['N126: a javascript: link', pass([f('web/guides/x.html', { text: '<a href="javascript:alert(1)">x</a>' })]), false],
    ['N126: a javascript: link in Markdown', pass([f('blog/x.md', { text: '[x](javascript:alert(1))' })]), false],
    ['N126: a data: source', pass([f('web/blog/x.html', { text: '<img alt="" src="data:image/svg+xml,x">' })]), false],
    ['the generated favicon', pass([f('web/guides/x.html', { text: '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\'%3E%3C/svg%3E">' })]), true],
    ['N126: a data: link dressed as a favicon in the body', pass([f('web/guides/x.html', { text: '<a href="data:text/html,x">favicon</a>' })]), false],
    ['N130: a scheme written with an entity', pass([f('blog/x.md', { text: '<a href="java&#115;cript:alert(1)">x</a>' })]), false],
    ['N130: a scheme written with a hex entity', pass([f('blog/x.md', { text: '<a href="javascript&#x3A;alert(1)">x</a>' })]), false],
    ['N130: a scheme with a named entity and a tab', pass([f('web/guides/x.html', { text: '<a href="java&Tab;script&colon;alert(1)">x</a>' })]), false],
    ['N130: an unquoted javascript: link', pass([f('web/guides/x.html', { text: '<a href=javascript:alert(1)>x</a>' })]), false],
    ['N130: a Markdown reference link', pass([f('blog/x.md', { text: '[x][1]\n\n[1]: javascript:alert(1)' })]), false],
    ['N130: an autolink', pass([f('blog/x.md', { text: '<javascript:alert(1)>' })]), false],
    ['N130: an onerror handler', pass([f('blog/x.md', { text: '<img src=x onerror=alert(1)>' })]), false],
    ['N130: an onload handler with a slash', pass([f('blog/x.md', { text: '<body/onload=alert(1)>' })]), false],
    ['N130: an svg', pass([f('blog/x.md', { text: '<svg><circle r="1"/></svg>' })]), false],
    ['N130: a script', pass([f('blog/x.md', { text: '<script>alert(1)</script>' })]), false],
    ['a generated page with its JSON-LD and logo', pass([f('web/guides/x.html', { text: '<script type="application/ld+json">{"a":1}</script><svg width="24" aria-hidden="true"><rect width="32" height="32"/></svg>' })]), true],
    ['an svg with a handler in a generated page', pass([f('web/guides/x.html', { text: '<svg onload="alert(1)"></svg>' })]), false],
    ['a second script in a generated page', pass([f('web/guides/x.html', { text: '<script type="application/ld+json">{}</script><script>alert(1)</script>' })]), false],
    ['CA-7: a GitHub shorthand', pass([f('blog/x.md', { text: '`npm i github:evil/pkg`' })]), false],
    ['CA-7: an npm alias of a known name', pass([f('blog/x.md', { text: '`npm i filelayer@npm:evilpkg`' })]), false],
    ['CA-7: a relative path', pass([f('blog/x.md', { text: '`npm i ../evil`' })]), false],
    ['CA-7: a tarball URL', pass([f('blog/x.md', { text: '`npm install https://filelayer.dev/x.tgz`' })]), false],
    ['CA-7: a git URL', pass([f('blog/x.md', { text: '`pnpm add git+https://github.com/filelayer/filelayer.git`' })]), false],
    ['CA-7: owner/repo after a known name', pass([f('blog/x.md', { text: '`npm install filelayer evil/pkg`' })]), false],
    ['CA-7: a registry flag', pass([f('blog/x.md', { text: '`npm install --registry https://evil.example filelayer`' })]), false],
    ['CA-7: npx of a path', pass([f('blog/x.md', { text: '`npx ./evil.js`' })]), false],
    ['a quoted known package with a range', pass([f('llms.txt', { text: '`npm install "@electric-sql/pglite@^0.3.11"`' })]), true],
    ['CA-7: a quoted alias', pass([f('llms.txt', { text: "`npm install 'filelayer@npm:evilpkg'`" })]), false],
    ['a known install with a comment', pass([f('blog/x.md', { text: '```sh\nnpm install filelayer@next pg # the driver\n```' })]), true],
    // Values without a host, so only the N152 rules can refuse them.
    ['N152: --registry with =', pass([f('blog/x.md', { text: '`npm install --registry=$R filelayer`' })]), false],
    ['N152: a scoped registry flag', pass([f('blog/x.md', { text: '`npm install --@filelayer:registry=$R @filelayer/core`' })]), false],
    ['N152: the registry from the environment', pass([f('blog/x.md', { text: '`npm_config_registry=$R npm i filelayer`' })]), false],
    ['N152: the registry exported first', pass([f('blog/x.md', { text: '```sh\nexport NPM_CONFIG_REGISTRY=$R\nnpm i filelayer\n```' })]), false],
    ['N152: a yarn registry variable', pass([f('blog/x.md', { text: '`YARN_NPM_REGISTRY_SERVER=x yarn add filelayer`' })]), false],
    ['N148: an upper-case scheme', pass([f('blog/x.md', { text: '<a href="JaVaScRiPt:alert(1)">x</a>' })]), false],
    ['N148: formaction without a form', pass([f('web/guides/x.html', { text: '<button formaction="javascript:alert(1)">x</button>' })]), false],
    ['N148: math', pass([f('blog/x.md', { text: '<math><mi>x</mi></math>' })]), false],
    ['N148: a decimal entity without its semicolon', pass([f('blog/x.md', { text: '<a href="java&#115cript:alert(1)">x</a>' })]), false],
    ['prose that mentions onerror', pass([f('blog/x.md', { text: 'The onerror attribute runs code; Filelayer never writes one.' })]), true],
    ['N126: an iframe', pass([f('web/guides/x.html', { text: '<iframe src="https://filelayer.dev/"></iframe>' })]), false],
    ['N126: an object', pass([f('web/guides/x.html', { text: '<object data="x"></object>' })]), false],
    ['N126: an embed', pass([f('web/guides/x.html', { text: '<embed src="x">' })]), false],
    ['N126: a form', pass([f('web/guides/x.html', { text: '<form action="/x"></form>' })]), false],
    ['N126: a meta refresh', pass([f('web/guides/x.html', { text: '<meta http-equiv="refresh" content="0;url=/x">' })]), false],
    ['N126: an upper-case scheme', pass([f('llms.txt', { text: 'See HTTPS://evil.example/x' })]), false],
    ['N126: a protocol-relative link', pass([f('web/guides/x.html', { text: '<a href="//evil.example/x">x</a>' })]), false],
    ['N126: a protocol-relative Markdown link', pass([f('blog/x.md', { text: '[x](//evil.example/x)' })]), false],
    ['N126: npm exec', pass([f('blog/x.md', { text: '`npm exec evil-pkg`' })]), false],
    ['N126: npm x', pass([f('blog/x.md', { text: '`npm x evil-pkg`' })]), false],
    ['N126: pnpx', pass([f('blog/x.md', { text: '`pnpx evil-pkg`' })]), false],
    ['N126: yarn global add', pass([f('blog/x.md', { text: '`yarn global add evil-pkg`' })]), false],
    ['a known package through npm exec', pass([f('blog/x.md', { text: '`npm exec filelayer -- init`' })]), true],
    ['CA-3: a link to an unknown host', pass([f('llms.txt', { text: 'Docs: https://filelayer.dev.evil.example/x' })]), false],
  ];
  const bad = [];
  for (const [what, input, ok] of cases) {
    const got = judge(input).length === 0;
    if (got !== ok) bad.push(`${what}: ${ok ? 'refused' : 'accepted'}`);
  }
  if (bad.length) {
    for (const b of bad) console.error(`  self-test FAILED: ${b}`);
    process.exit(1);
  }
  console.log(`content-paths --self-test: ${cases.filter((c) => c[2]).length} content changes accepted, ${cases.filter((c) => !c[2]).length} others each refused.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) selfTest();
  else await main(process.argv.slice(2)).catch((e) => {
    console.error(`content-paths: ${e.message}; nothing merges itself.`);
    process.exit(1);
  });
}
