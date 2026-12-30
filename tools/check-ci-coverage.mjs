#!/usr/bin/env node
/**
 * EVERY GATE IN `npm run verify` HAS A STEP IN THE WORKFLOW.
 *
 *   node tools/check-ci-coverage.mjs
 *   node tools/check-ci-coverage.mjs --self-test
 *
 * -----------------------------------------------------------------------------
 * WHY THIS EXISTS
 * -----------------------------------------------------------------------------
 *
 * `.github/workflows/ci.yml` names every gate by hand. It already carries a
 * comment recording what that costs: six gates were written, wired into
 * `npm run verify`, and left out of the workflow, so for weeks they ran only on
 * the machine of whoever remembered to type `npm run verify` -- and the point of
 * a gate is to run on the commits nobody was worried about.
 *
 * On 5 October 2026 it happened again, twice, in the same session that fixed
 * four other instances of the same shape. `check:guides` went out in a commit
 * CI reported green, having never executed it. `check:suite-install` would have
 * gone out the same way an hour later.
 *
 * A comment describing a trap does not stop anybody walking into it. So this
 * reads the verify chain out of `package.json`, reads the workflow, and refuses
 * the build when something in the first has no step in the second.
 *
 * REGISTRATION IS NOT COVERAGE, one level up: every other gate here asks
 * whether a claim in a document is true, and none of them asked whether the
 * gates themselves are wired to anything. This is the gate that watches the
 * list of gates, and it is in the workflow too, so it checks itself.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOT_IN_CI } from './not-in-ci.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const WORKFLOW = '.github/workflows/ci.yml';

/**
 * Scripts the workflow runs some other way. Each needs a reason and the
 * command the workflow actually uses, which is checked for, so this cannot
 * become a place to park things that stopped running.
 */
// Steps of `verify` that must NOT appear in CI, each with its reason, live in
// tools/not-in-ci.mjs, because TRUST.md states how many checks CI runs and
// check-version-claims subtracts the same list rather than a copy of it.

const RUN_DIFFERENTLY = {
  adversarial: {
    runs: 'node benchmark/adversarial/run.mjs filelayer',
    why: 'it is a separate job with its own matrix, not a step in the gates job.',
  },
  typecheck: { runs: 'npm run typecheck', why: 'run under its own step name.' },
  build: { runs: 'npm run build', why: 'run as part of the publish-shape checks.' },
  'test:counted': {
    runs: 'tools/run-suite.mjs',
    why: 'CI runs the suite through the Node version matrix rather than this wrapper.',
  },
};

function gatesInVerify(pkg) {
  return pkg.scripts.verify
    .split('&&')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('npm run '))
    .map((s) => s.slice('npm run '.length).trim());
}

function missing(gates, workflow) {
  const out = [];
  for (const g of gates) {
    const inWorkflow = new RegExp(`npm run ${g.replace(/[:]/g, '[:]')}(\\s|$)`, 'm').test(workflow);
    // A step declared NOT_IN_CI that the workflow runs anyway is a declaration
    // that lies, and TRUST.md's count of the checks CI runs subtracts it: the
    // public figure would be one too low while this gate printed clean.
    if (NOT_IN_CI[g] && inWorkflow) {
      out.push(
        `${g}: declared in tools/not-in-ci.mjs as deliberately absent from CI, but ` +
          `${WORKFLOW} runs it. Remove the declaration, or remove the step.`,
      );
      continue;
    }
    if (inWorkflow) continue;
    // A step that must NOT run in CI is a third case, and it was missing. Both
    // existing outcomes assume the step belongs in the workflow -- either
    // directly or under another name -- so a step whose correctness depends on
    // NOT being there had nowhere honest to go, and the only way to satisfy the
    // gate would have been to add it to CI and make it lie.
    if (NOT_IN_CI[g]) continue;
    const alt = RUN_DIFFERENTLY[g];
    if (alt && workflow.includes(alt.runs)) continue;
    out.push(
      alt
        ? `${g}: declared as run differently (${alt.why}) but the workflow does not contain ` +
          `\`${alt.runs}\`. Either the workflow changed or the declaration is stale.`
        : `${g}: is in \`npm run verify\` and has no step in ${WORKFLOW}. It runs only for ` +
          'whoever types `npm run verify`, which is nobody on the commits that matter.\n' +
          '      Add a step, or declare it in RUN_DIFFERENTLY with the command CI uses and why.',
    );
  }
  return out;
}

// --- controls ---------------------------------------------------------------
const CONTROLS = [
  {
    name: 'a gate absent from the workflow is reported',
    ok: () => missing(['check:invented'], 'jobs:\n  steps:\n    - run: npm run check:links\n').length === 1,
  },
  {
    name: 'a gate present in the workflow is not reported',
    ok: () => missing(['check:links'], '    - run: npm run check:links\n').length === 0,
  },
  {
    name: 'a prefix is not mistaken for the whole name',
    ok: () => missing(['check:web-samples'], '    - run: npm run check:web\n').length === 1,
  },
  {
    name: 'a NOT_IN_CI step that the workflow runs anyway is reported',
    ok: () => missing(['stamp:verified'], '    - run: npm run stamp:verified\n').length === 1,
  },
  {
    name: 'a NOT_IN_CI step absent from the workflow is not reported',
    ok: () => missing(['stamp:verified'], '    - run: npm run check:links\n').length === 0,
  },
  {
    name: 'a RUN_DIFFERENTLY entry whose command is gone is reported',
    ok: () => missing(['adversarial'], 'nothing like it here').length === 1,
  },
];

const bad = CONTROLS.filter((c) => {
  try {
    return !c.ok();
  } catch {
    return true;
  }
}).map((c) => c.name);

if (process.argv.includes('--self-test')) {
  if (bad.length) {
    console.error(`controls DID NOT behave:\n  - ${bad.join('\n  - ')}`);
    process.exit(1);
  }
  console.log(`check-ci-coverage: ${CONTROLS.length} controls correct.`);
  process.exit(0);
}

// --- the run ----------------------------------------------------------------
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const workflow = readFileSync(join(ROOT, WORKFLOW), 'utf8');
const gates = gatesInVerify(pkg);
const problems = [...bad.map((b) => `this gate's own control failed: ${b}`), ...missing(gates, workflow)];

// A dead exemption is how an allow-list grows back: an entry for a step that is
// no longer in `verify` would silently exempt whatever took that name next.
for (const g of Object.keys(NOT_IN_CI)) {
  if (!gates.includes(g)) {
    problems.push(
      `${g}: declared as deliberately absent from CI, but it is not a step of ` +
        '`npm run verify` any more. Remove the declaration.',
    );
  }
}

// --- NO FLOATING RUNNER LABEL ------------------------------------------------
//
// Every job must name an Ubuntu version. `ubuntu-latest` is a label whose
// meaning GitHub changes on a date it chooses -- 19 October 2026 for Ubuntu 26
// -- and this workflow runs a real PostgreSQL in service containers, an
// embedded PostgreSQL as a process, and a packed-tarball install, all of which
// have opinions about the machine underneath.
//
// Here because eleven pinned literals are a hand-written list, and the twelfth
// job somebody adds will be copied from a tutorial that says `ubuntu-latest`.
// The pin is the decision; this is what stops the decision from quietly
// decaying back.
const runners = [...workflow.matchAll(/^\s*runs-on:\s*(\S+)\s*$/gm)].map((m) => m[1]);
if (runners.length === 0) {
  problems.push(
    'no `runs-on:` found in the workflow at all, which means this check is reading ' +
      'something other than a workflow, or the key has been written in a form it ' +
      'cannot see (a matrix expression, a list). Teach it the new form rather than ' +
      'removing this.',
  );
}
const floating = [...new Set(runners.filter((r) => /-latest$/.test(r)))];
if (floating.length > 0) {
  problems.push(
    `${floating.join(', ')}: a floating runner label. Name the version, as every other ` +
      'job here does and as the `postgres:17` service containers already do. GitHub ' +
      'changes what `-latest` means on a date of its choosing, and a build that moves ' +
      'underneath you is one you debug on the morning it breaks rather than the day ' +
      'you chose.',
  );
}

// --- THE MERGE QUEUE CAN RUN IT ---------------------------------------------
//
// main takes changes only through a pull request and the merge queue (ruleset
// "main", 17 December 2026). The queue tests each pull request on a commit of
// its own and waits for the required checks there, and those checks start only
// if the workflow listens for `merge_group`. Take the trigger out and nothing
// fails: the queue just waits, every pull request in it times out, and the
// cause is a line that is no longer there. So the trigger is checked here, with
// `pull_request` beside it, which is where the same checks run first.
const onBlock = (workflow.match(/^on:\n((?:[ \t]+.*\n|[ \t]*\n)*)/m) ?? [])[1] ?? '';
for (const trigger of ['pull_request', 'merge_group']) {
  if (!new RegExp(`^  ${trigger}:`, 'm').test(onBlock)) {
    problems.push(
      `${WORKFLOW} does not run on \`${trigger}\`. ` +
        (trigger === 'merge_group'
          ? 'The merge queue waits for the required checks on the commit it builds, and without this trigger they never start there: every queued pull request waits until it times out.'
          : 'The required checks run first on the pull request; without this trigger a pull request shows none of them.'),
    );
  }
}

// --- NO SECRET ON A PULL REQUEST --------------------------------------------
//
// A pull request's CI runs the branch's code, before anyone has reviewed it.
// The jobs that read the live-storage secrets ran there too, so a change that
// printed them, or sent them somewhere, would have done it on being opened
// (N180, 17 December 2026). Every job of ci.yml that reads a secret therefore
// carries exactly `if: github.event_name != 'pull_request'`; skipped by it the
// job reports success, and it runs on main instead.
//
// That condition is in the branch's own copy of the workflow, so a pull request
// can take it out (N183). What it cannot change is an environment's branch
// policy, so the job also names an `environment:`, and every job of ANY workflow
// that reads a FILELAYER_TEST_ secret names `live-storage`. This cannot see the
// policy itself, or whether a copy of the secrets is left at repository level:
// both are GitHub settings.
//
// The condition is compared whole, because a pattern found inside it also
// matches its negation, and any use of the `secrets` context counts as a read,
// because `secrets: inherit`, `toJSON(secrets)` and `secrets['X']` name no
// secret at all (N184).
//
// In any other workflow a job, or the workflow's own env outside any job, that
// can reach the live-storage secrets names `live-storage` too. It can reach them
// by naming one, or by reading the context without naming which secret:
// `toJSON(secrets)`, `secrets: inherit`, an index that is not a quoted name.
// Expressions are case-insensitive, so `SECRETS` is `secrets`. This rule once
// saw only a FILELAYER_TEST_ name, and those four forms passed (N217, 06,
// 19 December 2026).
const ONLY_IF = "github.event_name != 'pull_request'";
function secretProblems(file, text, isCi) {
  const found = [];
  const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const reads = (t) =>
    /\$\{\{(?:(?!\}\})[\s\S])*\bsecrets\b/i.test(t) || /^\s*["']?secrets["']?\s*:/im.test(t) || /^\s*if:.*\bsecrets\b/im.test(t);
  // Whether a text can reach the live-storage secrets: it names one, or it reads the context without
  // naming which secret (`toJSON(secrets)`, `secrets: inherit`, an index that is not a quoted name), which
  // reaches every secret, those included (N217). Expressions are case-insensitive, so SECRETS is secrets.
  const readsLive = (t) => {
    if (/FILELAYER_TEST_/i.test(t) || /^\s*["']?secrets["']?\s*:\s*inherit\b/im.test(t)) return true;
    const expressions = [...t.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1]).concat([...t.matchAll(/^\s*if:(.*)$/gm)].map((m) => m[1]));
    return expressions.some((e) => /\bsecrets\b(?!\s*(?:\.\s*[A-Za-z_]|\[\s*['"]))/i.test(e));
  };
  const jobsAt = code.search(/^jobs:\s*$/m);
  if (jobsAt < 0) return [`${file}: no \`jobs:\` key found, so no job could be checked for the secrets it reads.`];
  const top = code.slice(0, jobsAt);
  if (isCi && reads(top)) {
    found.push(`${file} reads a secret outside any job, which reaches every job, pull requests included.`);
  } else if (!isCi && reads(top) && readsLive(top)) {
    found.push(`${file} can read the live-storage secrets outside any job, where no \`environment:\` can be named.`);
  }
  const jobsText = code.slice(jobsAt);
  // A job written any other way would be read as part of the job above it.
  for (const l of jobsText.split('\n').slice(1)) {
    if (/^(?: {2})?\S/.test(l) && !/^ {2}[A-Za-z0-9_-]+:\s*$/.test(l)) {
      found.push(`${file}: \`${l.trim()}\` is not a job written as \`name:\` on its own line, so its secrets cannot be checked.`);
    }
  }
  const heads = [...jobsText.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)];
  heads.forEach((h, i) => {
    const body = jobsText.slice(h.index, i + 1 < heads.length ? heads[i + 1].index : undefined);
    if (!reads(body)) return;
    const environment = (body.match(/^ {4}environment:\s*([A-Za-z0-9_-]+)\s*$/m) ?? [])[1];
    const live = readsLive(body);
    if (live && environment !== 'live-storage') {
      found.push(`${file}, job \`${h[1]}\` reads the live-storage secrets without \`environment: live-storage\`, the one place they are kept.`);
    } else if (isCi && !environment) {
      found.push(`${file}, job \`${h[1]}\` reads a secret and names no \`environment:\`, so a pull request that takes its \`if:\` out receives it.`);
    }
    if (!isCi) return;
    const conds = [...body.matchAll(/^ {4}if:\s*(.+?)\s*$/gm)].map((m) => m[1]);
    if (conds.length !== 1 || conds[0] !== ONLY_IF) {
      found.push(
        `${file}, job \`${h[1]}\` reads a secret and can run on a pull request. Give it exactly ` +
          `\`if: ${ONLY_IF}\` at job level: a pull request's CI runs code nobody has reviewed yet.`,
      );
    }
  });
  return found;
}

// Controls: each is a way past an earlier form of this rule, or the shape it exists for.
{
  const job = (over = {}) => {
    const o = { cond: `    if: ${ONLY_IF}\n`, env: '    environment: live-storage\n', read: '          K: ${{ secrets.FILELAYER_TEST_S3_BUCKET }}\n', ...over };
    return `on:\n  push:\n${o.top ?? ''}jobs:\n  a:\n    runs-on: x\n  live:\n${o.cond}${o.env}    steps:\n      - env:\n${o.read}${o.after ?? ''}`;
  };
  const cases = [
    ['as it should be', job(), true, 0],
    ['no condition', job({ cond: '' }), true, 1],
    ['condition negated', job({ cond: `    if: \${{ !(${ONLY_IF}) }}\n` }), true, 1],
    ['condition widened', job({ cond: `    if: ${ONLY_IF} || always()\n` }), true, 1],
    ['condition commented out', job({ cond: `    # if: ${ONLY_IF}\n` }), true, 1],
    ['no environment', job({ env: '' }), true, 1],
    ['another environment', job({ env: '    environment: other\n' }), true, 1],
    ['environment commented out', job({ env: '    # environment: live-storage\n' }), true, 1],
    ['another secret, no environment', job({ env: '', read: '          K: ${{ secrets.OTHER }}\n' }), true, 1],
    ['secrets: inherit', job({ cond: '', env: '', read: '', after: '  call:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit\n' }), true, 2],
    ['the whole context', job({ env: '', read: '          K: ${{ toJSON(secrets) }}\n' }), true, 1],
    ['by index', job({ env: '', read: "          K: ${{ secrets['OTHER'] }}\n" }), true, 1],
    ['outside any job', job({ top: 'env:\n  K: ${{ secrets.OTHER }}\n' }), true, 1],
    ['a quoted job name', job({ after: '  "b":\n    runs-on: x\n' }), true, 1],
    ['another workflow, no environment', job({ cond: '', env: '' }), false, 1],
    ['another workflow, with it', job({ cond: '' }), false, 0],
    // N217: four ways another workflow read the live-storage secrets without the gate seeing them.
    ['another workflow, outside any job', job({ cond: '', top: 'env:\n  K: ${{ secrets.FILELAYER_TEST_S3_BUCKET }}\n' }), false, 1],
    ['another workflow, the whole context', job({ cond: '', env: '', read: '          K: ${{ toJSON(secrets) }}\n' }), false, 1],
    ['another workflow, secrets: inherit', job({ cond: '', env: '', read: '', after: '  call:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit\n' }), false, 1],
    ['another workflow, SECRETS in capitals', job({ cond: '', env: '', read: '          K: ${{ SECRETS.FILELAYER_TEST_S3_BUCKET }}\n' }), false, 1],
    ['SECRETS in capitals', job({ env: '', read: '          K: ${{ SECRETS.OTHER }}\n' }), true, 1],
    ['another workflow, another secret by name', job({ cond: '', env: '', read: '          K: ${{ secrets.OTHER }}\n' }), false, 0],
  ];
  for (const [name, text, isCi, want] of cases) {
    const got = secretProblems('control', text, isCi).length;
    if (got !== want) problems.push(`control "${name}": ${got} problem(s) found, ${want} expected. The rule on secrets no longer does what it says.`);
  }
}

const WORKFLOWS = '.github/workflows';
for (const f of readdirSync(join(ROOT, WORKFLOWS)).filter((n) => /\.ya?ml$/.test(n)).sort()) {
  const file = `${WORKFLOWS}/${f}`;
  problems.push(...secretProblems(file, readFileSync(join(ROOT, file), 'utf8'), file === WORKFLOW));
}

if (problems.length) {
  console.error(`\ncheck-ci-coverage: FAILED\n\n${problems.map((p) => `  - ${p}`).join('\n\n')}\n`);
  process.exit(1);
}

console.log(
  `check-ci-coverage: clean. All ${gates.length} gate(s) in \`npm run verify\` have a step in ` +
    `${WORKFLOW} (${Object.keys(RUN_DIFFERENTLY).length} declared as run differently); ` +
    `${Object.keys(NOT_IN_CI).length} deliberately absent with a reason; ` +
    `${runners.length} job(s) on pinned runner image(s) (${[...new Set(runners)].join(', ')}); ` +
    `${CONTROLS.length} controls correct.`,
);
