#!/usr/bin/env node
/**
 * THE "TRY IT" DEMO RUNS THE PUBLISHED filelayer AND SAYS WHAT IT PRINTS.
 *
 *     npm run check:try-demo
 *     node tools/check-try-demo.mjs --self-test
 *
 * examples/try is what the README's "Open in StackBlitz" link opens (D225). StackBlitz installs it
 * from npm with its lockfile, so this check does the same, with npm ci, and holds four things:
 *
 *   1. THE PIN. package.json pins filelayer to one exact version, and it must be the published
 *      version the guides are pinned to (VERSION in tools/a1-published.mjs): main moves that pin once a
 *      version is on npm, and this is what notices a demo left behind. Until 2 January 2027 it
 *      was packages/a1/package.json's version, which was the same number while main only
 *      mirrored; from 1.0.0 main prepares the next release there before npm has it, and a demo
 *      pinned to it could not install (tools/a1-spec.mjs, "THREE STATES"). It imports
 *      tools/a1-published.mjs, not a1-spec.mjs, which needs packages/a1 installed. examples/in-the-browser stayed on @filelayer/core
 *      0.38.2 while the README sold filelayer; that is the defect this file exists for.
 *   2. THE LOCKFILE. package-lock.json must resolve filelayer to that same version, from
 *      registry.npmjs.org, or StackBlitz installs something the pin does not say.
 *   3. THE OUTPUT. The README prints what the demo prints, line by line, with only the file id and
 *      the link secret normalized.
 *   4. THE RESULT. Steps 3, 4 and 7 must be refusals, step 4 must find bob's two answers the same
 *      and the two messages it prints must be equal here, not only by the demo's word (06),
 *      step 6 must open the file, and no line may say "this would be a bug".
 *
 * It installs from the registry, so it needs the network, like check:published. --self-test
 * plants a wrong pin, a lockfile on another version, an edited README line, a step 4 that finds
 * bob's two answers different and a demo that skips the revoke (step 7 then gives 200), and requires each to be refused.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = join(ROOT, 'examples', 'try');
const { VERSION: PUBLISHED } = await import('./a1-published.mjs');

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 300_000, ...opts });
  return { status: r.status, out: `${r.stdout ?? ''}`, err: `${r.stderr ?? ''}` };
};

const normalize = (text) =>
  text
    .replace(/file_[0-9a-z]{26}/g, '<file>')
    .replace(/\/l\/[A-Za-z0-9_-]{20,}/g, '/l/<secret>')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l, i, a) => !(l === '' && (i === 0 || a[i - 1] === '')))
    .join('\n')
    .trim();

export function readmeBlock(readme) {
  const at = readme.indexOf('## What it prints');
  const open = readme.indexOf('```\n', at);
  const close = readme.indexOf('\n```', open + 4);
  if (at < 0 || open < 0 || close < 0) return null;
  return readme.slice(open + 4, close);
}

export function pinProblems(demoPkg, publishedPkg, lock) {
  const out = [];
  const pinned = demoPkg.dependencies?.filelayer;
  if (pinned !== publishedPkg.version) out.push(`examples/try/package.json pins filelayer ${pinned}; the published version the guides are pinned to is ${publishedPkg.version}`);
  const locked = lock.packages?.['node_modules/filelayer'];
  if (locked?.version !== pinned) out.push(`examples/try/package-lock.json resolves filelayer ${locked?.version}; package.json pins ${pinned}`);
  else if (!String(locked.resolved ?? '').startsWith('https://registry.npmjs.org/filelayer/-/')) out.push(`examples/try/package-lock.json resolves filelayer from ${locked.resolved}, not registry.npmjs.org`);
  return out;
}

export function outputProblems(actual, readme) {
  const block = readmeBlock(readme);
  if (block === null) return ['examples/try/README.md has no "## What it prints" code block'];
  const out = [];
  const a = normalize(actual).split('\n');
  const b = normalize(block).split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      out.push(`README and demo differ at line ${i + 1}:\n    demo:   ${a[i] ?? '(nothing)'}\n    README: ${b[i] ?? '(nothing)'}`);
      break;
    }
  }
  for (const n of [3, 4]) if (!new RegExp(`^${n}\\. .*\\n   -> refused: 404 not_found`, 'm').test(actual)) out.push(`step ${n} is not a 404 refusal`);
  if (!/^7\. .*\n   -> 404$/m.test(actual)) out.push('step 7 is not a 404');
  if (!/the same as in step 3/.test(actual)) out.push("step 4 did not find bob's two answers the same");
  // The demo's own verdict is not enough (06, S3): the two messages it printed must be equal here.
  const message = (n) => new RegExp(`^${n}\\. .*\\n   -> refused: 404 not_found\\n   message: (.+)$`, 'm').exec(actual)?.[1];
  const m3 = message(3);
  const m4 = message(4);
  if (!m3 || !m4) out.push('steps 3 and 4 do not both print a message');
  else if (m3 !== m4) out.push(`steps 3 and 4 print different messages:\n    3: ${m3}\n    4: ${m4}`);
  if (!/^6\. .*\n   -> 200, "Q4 board deck"$/m.test(actual)) out.push('step 6 did not open the file');
  if (/this would be a bug/.test(actual)) out.push('the demo printed "this would be a bug"');
  return out;
}

/** Copy the demo, npm ci from its lockfile (as StackBlitz installs it), run it. */
function runDemo(work, mutateDemo) {
  const app = join(work, 'try');
  cpSync(DEMO, app, { recursive: true, filter: (p) => !p.includes('node_modules') });
  const i = run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: app });
  if (i.status !== 0) throw new Error(`npm ci failed:\n${i.out}${i.err}`);
  mutateDemo?.(app);
  const r = run(process.execPath, ['demo.mjs'], { cwd: app });
  if (r.status !== 0) throw new Error(`the demo exited ${r.status}:\n${r.out}${r.err}`);
  return r.out;
}

const demoPkg = JSON.parse(readFileSync(join(DEMO, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(DEMO, 'package-lock.json'), 'utf8'));
const publishedPkg = { version: PUBLISHED };
const readme = readFileSync(join(DEMO, 'README.md'), 'utf8');
const works = [];
const work = () => { const w = mkdtempSync(join(tmpdir(), 'filelayer-try-demo-')); works.push(w); return w; };

try {
  if (process.argv.includes('--self-test')) {
    let bad = 0;
    const control = (name, ok) => {
      if (!ok) bad++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}`);
    };
    control('the real pin and lockfile pass', pinProblems(demoPkg, publishedPkg, lock).length === 0);
    control('a pin that is not the mirrored version is refused', pinProblems({ dependencies: { filelayer: '0.0.1' } }, publishedPkg, lock).some((p) => p.includes('pins filelayer 0.0.1')));
    const otherLock = structuredClone(lock);
    otherLock.packages['node_modules/filelayer'].version = '0.0.1';
    control('a lockfile on another version is refused', pinProblems(demoPkg, publishedPkg, otherLock).some((p) => p.includes('resolves filelayer 0.0.1')));
    const real = runDemo(work());
    control('the real demo matches the real README', outputProblems(real, readme).length === 0);
    control('an edited README line is refused', outputProblems(real, readme.replace('2 events', '3 events')).some((p) => p.startsWith('README and demo differ')));
    const different = real.replace('status, code and message the same as in step 3', 'status, code and message DIFFERENT from step 3: this would be a bug');
    control('a step 4 that finds the two answers different is refused', outputProblems(different, readme).includes("step 4 did not find bob's two answers the same"));
    const lying = real.replace(/^(4\. .*\n   -> refused: 404 not_found\n   message: ).+$/m, '$1Not found.');
    control("a step 4 whose message differs is refused, even when the demo says the same", outputProblems(lying, readme).some((p) => p.startsWith('steps 3 and 4 print different messages')));
    const skipped = runDemo(work(), (app) => {
      const p = join(app, 'demo.mjs');
      const s = readFileSync(p, 'utf8');
      if (!s.includes('await files.unshare(share.id);')) throw new Error('self-test: the demo changed shape; update the control');
      writeFileSync(p, s.replace('await files.unshare(share.id);', ''));
    });
    control('a demo that skips the revoke is refused (step 7 gives 200, not 404)', outputProblems(skipped, readme).includes('step 7 is not a 404'));
    console.log(`check-try-demo --self-test: ${8 - bad}/8 controls behaved`);
    process.exit(bad ? 1 : 0);
  }

  const problems = pinProblems(demoPkg, publishedPkg, lock);
  problems.push(...outputProblems(runDemo(work()), readme));
  if (problems.length) {
    console.error(problems.map((p) => `  - ${p}`).join('\n'));
    console.error('\ncheck-try-demo: FAILED.');
    process.exit(1);
  }
  console.log(
    `check-try-demo: clean. examples/try pins filelayer ${publishedPkg.version} with a lockfile from npm, ` +
      'installs it with npm ci, and prints exactly what its README shows (file id and link secret aside).',
  );
} finally {
  for (const w of works) rmSync(w, { recursive: true, force: true });
}
