#!/usr/bin/env node
/**
 * NO PAGE SAYS THE BYTES SKIP THE APP'S SERVER WITHOUT SAYING WHEN.
 *
 *     node tools/check-upload-path.mjs
 *     node tools/check-upload-path.mjs --self-test
 *
 * WHY. Until 29 December 2026 the README, llms.txt, llms-full.txt, the
 * reference, the skill, the OpenAPI file and the shadcn registry item of
 * filelayer (packages/a1) said "the browser uploads straight to storage" and
 * "the app's server never receives the bytes", and 1.0.0-alpha.5 shipped it.
 * It is true only with a store that signs URLs: s3(), which Filelayer Managed
 * uses for R2. With the r2() binding, disk() or memory() the browser PUTs to
 * the app's mounted handler (core.ts #signedPut, the /_put/ route) and
 * receive() writes the bytes to the store. A reader on disk() was told
 * something false about where the bytes go. 08 found it in 11 places by
 * reading; the next page written would have been the twelfth.
 *
 * WHAT IT DOES. Reads every tracked text file (git ls-files: discovery, not a
 * list), finds each sentence that says the bytes go straight to storage or
 * the bucket, or that the server never handles, touches or receives them, and
 * fails unless the same sentence names URL signing ("signs URLs", "signed
 * requests", "a signing store", s3()); "signed-in" does not count. A sentence is cut at . ! ? or a blank line, with line breaks inside a
 * paragraph joined, so a claim wrapped over two lines is still one sentence.
 *
 * WHAT IT LEAVES OUT, and why each one:
 *   - docs/a1-guides/spec/ and docs/a1-guides/vendor/: byte-for-byte copies of
 *     what filelayer@1.0.0-alpha.1 published, pinned by tools/a1-spec.mjs. They
 *     say what that version said; editing them would break the pin.
 *   - @filelayer/core (packages/core/, and the root files that are copies of
 *     its documents and skill): another package, whose createUpload() needs a
 *     store with presignPut (packages/core/src/storage.ts). This check is about
 *     filelayer and does not check core's sentences.
 *   - CHANGELOG files: what was true of a past version.
 *   - packages/a1/ on main only, where it holds no source: the published
 *     package as at its tag (tools/a1-spec.mjs). It is checked where it holds
 *     the source, and its corrected text reaches main with the next release.
 *   - this file, whose patterns and self-test name the claim on purpose.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const TEXT = /\.(md|txt|ya?ml|json|html|ts|tsx|mts|mjs|js|d\.ts)$/;
// On main, packages/a1 holds no source: it is the published package's specification and what it
// generates, as at its tag (tools/a1-spec.mjs), so it changes only when a release is moved in. There it
// is a pinned copy like docs/a1-guides/vendor/. Where it holds the source (src/core.ts), it is checked.
const A1_PINNED = !existsSync(join(ROOT, 'packages/a1/src/core.ts'));
const LEFT_OUT = [
  ...(A1_PINNED ? [[/^packages\/a1\//, 'published filelayer, pinned by tools/a1-spec.mjs; corrected by the next release moved in']] : []),
  [/^docs\/a1-guides\/(spec|vendor)\//, 'pinned copy of filelayer@1.0.0-alpha.1 (tools/a1-spec.mjs)'],
  [/^packages\/core\//, '@filelayer/core, another package'],
  [/^(docs\/DIRECT-UPLOAD\.md|skills\/filelayer-integration\/|claude-plugin\/skills\/filelayer-integration\/|examples\/nextjs\/)/, 'copy of an @filelayer/core document, skill or example'],
  [/(^|\/)CHANGELOG\.md$/, 'history'],
  [/^tools\/check-upload-path\.mjs$/, 'this check'],
];

/** The claim: the bytes skip the app's server. */
export const CLAIM = /straight to (the |your )?(storage|bucket|store)\b|directly to (the |your )?(storage|bucket|store)\b|never (handles|touches|receives|sees) the bytes|bytes never (pass|go) through/i;
/**
 * What makes it true: the sentence says it is the signing store's case. Named as URL signing, not as
 * any word starting "sign": the registry item said "as the signed-in user" and passed a looser rule.
 */
export const QUALIFIED = /\bsigns? (its own )?(urls?|requests?)\b|\bsigned (urls?|requests?|puts?)\b|\bs3\(\)|\bsigning stores?\b|\bstores? that signs?\b/i;

/** The sentences of a text that make the claim and do not qualify it, with the line each starts on. */
export function unqualified(text) {
  const out = [];
  // Paragraphs: a blank line ends one. Inside one, lines are joined with a space.
  const lines = text.split('\n');
  let start = 0;
  let para = [];
  const flush = () => {
    if (!para.length) return;
    const joined = para.join(' ');
    // Offsets of each line's start in the joined paragraph, to give a line number back.
    const offsets = [];
    let at = 0;
    for (const l of para) { offsets.push(at); at += l.length + 1; }
    const re = /[^.!?]*(?:[.!?](?=\s|$|["')\]])|$)/g;
    let m;
    while ((m = re.exec(joined)) && m[0].length) {
      const s = m[0];
      if (CLAIM.test(s) && !QUALIFIED.test(s)) {
        const idx = m.index + s.search(CLAIM);
        let line = 0;
        while (line + 1 < offsets.length && offsets[line + 1] <= idx) line++;
        out.push({ line: start + line + 1, sentence: s.trim().replace(/\s+/g, ' ').slice(0, 200) });
      }
      if (re.lastIndex >= joined.length) break;
    }
    para = [];
  };
  lines.forEach((l, i) => {
    if (l.trim() === '') { flush(); start = i + 1; return; }
    if (!para.length) start = i;
    para.push(l);
  });
  flush();
  return out;
}

export function check(files) {
  const problems = [];
  for (const [rel, text] of files) for (const u of unqualified(text)) problems.push(`${rel}:${u.line}: "${u.sentence}"`);
  return problems;
}

function selfTest() {
  const cases = [
    ['The browser uploads straight to storage; your server lists files.', 1],
    ['The browser uploads straight to\nstorage, and that is all.', 1],
    ["The app's server never receives the bytes.", 1],
    ['The browser uploads straight to the bucket when the store signs URLs, and through the handler otherwise.', 0],
    ['With s3() the bytes go straight to the bucket.', 0],
    ['They are signed requests to the bucket, and the server never receives the bytes.', 0],
    ['Straight to storage.\n\nThe store signs URLs.', 1],
    ['Uploads go to the handler. Nothing more.', 0],
    ['A file input that uploads straight to storage through the handler, as the signed-in user.', 1],
    ['Clerk signs people in, and the browser uploads straight to your bucket.', 1],
  ];
  let bad = 0;
  for (const [text, want] of cases) {
    const got = unqualified(text).length;
    if (got !== want) { bad++; console.error(`self-test: ${JSON.stringify(text)} gave ${got} unqualified, want ${want}`); }
  }
  // The leave-out list really leaves out, and only what it names.
  const left = (rel) => LEFT_OUT.some(([re]) => re.test(rel));
  for (const [rel, want] of [['docs/a1-guides/spec/filelayer.yaml', true], ['packages/core/README.md', true], ['packages/a1/README.md', A1_PINNED], ['registry/registry.json', false], ['packages/a1/CHANGELOG.md', true]]) {
    if (left(rel) !== want) { bad++; console.error(`self-test: ${rel} left out: ${left(rel)}, want ${want}`); }
  }
  if (bad) { console.error(`check-upload-path self-test: ${bad} case(s) wrong`); process.exit(1); }
  console.log(`check-upload-path self-test: ${cases.length + 5} cases right`);
}

if (process.argv.includes('--self-test')) selfTest();
else {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  const files = [];
  let skipped = 0;
  for (const rel of tracked) {
    if (!TEXT.test(rel) || /(^|\/)(node_modules|dist)\//.test(rel)) continue;
    if (LEFT_OUT.some(([re]) => re.test(rel))) { skipped++; continue; }
    let text;
    try { text = readFileSync(join(ROOT, rel), 'utf8'); } catch { continue; }
    files.push([rel, text]);
  }
  const problems = check(files);
  if (problems.length) {
    console.error(`check-upload-path: ${problems.length} sentence(s) say the bytes skip the app's server without saying it is the signing store's case:`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`check-upload-path: ${files.length} tracked text files read (${skipped} left out, see the header), every such sentence names URL signing`);
}
