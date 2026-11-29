#!/usr/bin/env node
/**
 * THE METRICS OF EACH TASK OF EACH RUN, from the record alone.
 *
 *   node analyze.mjs --runs ../runs/pilot [--unfrozen]
 *
 * It refuses to run on any score.json that does not carry the fingerprint
 * FINGERPRINT.txt commits (cold review, B3), and on any valid task that has
 * no score yet (N4): an unscored task is not a zero. --unfrozen accepts the
 * scores of a rehearsal before the freeze, which say frozen: false.
 *
 * Reads run.json, task<N>.jsonl (the session's stream-json), the snapshot and
 * score.json, and writes runs/<phase>/<run>/metrics.json. Every figure carries
 * its label: observed (read from the record), or estimated (computed from
 * observed figures with the method written next to it).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COUNTED_EXT, countFile } from '../../loc-count.mjs';
import { costOf, lateTally as tally, sessionTotals, usageCounter } from './usage.mjs';
import { apiFailure, egressInWindow, examplesReads } from './classify.mjs';
import { changed, gitVersion, historyDir } from './history.mjs';
import { checkScoreFile } from './attempts.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const runsDir = resolve(args[args.indexOf('--runs') + 1]);
const cfg = JSON.parse(readFileSync(join(HERE, 'config.json'), 'utf8'));
const unfrozen = args.includes('--unfrozen');
const committedFp = (() => {
  const f = join(HERE, '..', 'FINGERPRINT.txt');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').pop().split(/\s+/)[0] : null;
})();

const lines = (f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => {
  try {
    return JSON.parse(l);
  } catch {
    return null;
  }
}).filter(Boolean);

/** What the session did, tool call by tool call. */
function session(file) {
  const out = {
    toolCalls: {}, testRuns: 0, corrections: 0,
    docReads: { webFetch: 0, packageFiles: 0, packageFilesViaBash: 0, chars: 0 },
    // Cold review, finding 1: @filelayer/core ships examples/vault, close to a
    // solution of this very task. Every tool call that touches it is counted,
    // however it reads (Read, Grep, Glob, or a shell command), and so are the
    // package's other examples, apart.
    examples: { vault: 0, other: 0 },
  };
  const touches = (input) => JSON.stringify(input ?? {});
  const written = new Set();
  let ranOnce = false;
  const pending = new Map();
  for (const m of lines(file)) {
    if (m.type === 'assistant') {
      for (const p of m.message?.content ?? []) {
        if (p.type !== 'tool_use') continue;
        out.toolCalls[p.name] = (out.toolCalls[p.name] ?? 0) + 1;
        const input = p.input ?? {};
        if (p.name === 'Bash') {
          const cmd = String(input.command ?? '');
          // Documentation read through the shell: any command over a file
          // under node_modules.
          if (/node_modules\//.test(cmd) && /\b(cat|head|tail|less|more|sed|awk|grep|rg|find|ls)\b/.test(cmd)) {
            out.docReads.packageFilesViaBash++;
            pending.set(p.id, 'doc');
          }
          // A run of the service or of a test: the smoke test, npm test or
          // start, node --test, or a request to the running service.
          if (/smoke\.mjs|npm (run )?test|node --test|npm start|curl .*127\.0\.0\.1|curl .*localhost/.test(cmd)) {
            out.testRuns++;
            ranOnce = true;
          }
        }
        if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(p.name)) {
          const f = input.file_path ?? input.notebook_path;
          // A correction: a change to a file already written, after the first
          // time the service or a test was run.
          if (f && written.has(f) && ranOnce) out.corrections++;
          if (f) written.add(f);
        }
        if (p.name === 'WebFetch') {
          out.docReads.webFetch++;
          pending.set(p.id, 'doc');
        }
        if (['Read', 'Grep', 'Glob'].includes(p.name) && /node_modules\//.test(touches(input))) {
          out.docReads.packageFiles++;
          pending.set(p.id, 'doc');
        }
      }
    }
    if (m.type === 'user') {
      for (const p of m.message?.content ?? []) {
        if (p.type === 'tool_result' && pending.get(p.tool_use_id) === 'doc') {
          const c = typeof p.content === 'string' ? p.content : JSON.stringify(p.content ?? '');
          out.docReads.chars += c.length;
        }
      }
    }
  }
  out.examples = examplesReads(lines(file));
  return out;
}

function loc(dir) {
  let gross = 0;
  let net = 0;
  let files = 0;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (COUNTED_EXT.has(extname(e.name)) && !/package-lock\.json$/.test(e.name)) {
        const c = countFile(p);
        gross += c.gross;
        net += c.net;
        files++;
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return { files, gross, net };
}

function dependencies(dir) {
  try {
    const p = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return { runtime: Object.keys(p.dependencies ?? {}).sort(), dev: Object.keys(p.devDependencies ?? {}).sort() };
  } catch {
    return null;
  }
}

/**
 * Lines the task itself changed, from the harness's own history of the task
 * (history.mjs): the commit of the tree when the task started and the one of
 * its snapshot, by the ids run.json recorded, so a history rewritten since
 * gives no number rather than a wrong one. The agent's repository is never
 * read, so its commits, hooks, filters and diff drivers change nothing here.
 * `diffNote` says why there is no number.
 */
// The diff needs git 2.40 or later: older versions ignore GIT_ATTR_SOURCE
// without a word and would read the agent's .gitattributes (cold review of
// 21c4946, I-3). Without it there is no number, and analyze says why.
const GIT = gitVersion();
if (!GIT.ok) console.error(`${GIT.version || 'git not found'}: lines changed need git 2.40 or later; reported as n/a.`);

function diff(runDir, t) {
  if (!GIT.ok) return { diff: null, diffNote: 'git older than 2.40 on the machine that analyzed' };
  const ids = t.history;
  if (!ids?.before || !ids?.after) return { diff: null, diffNote: 'the history of the task was not recorded' };
  const h = historyDir(runDir, t.task);
  const d = existsSync(h) ? changed(h, ids.before, ids.after) : null;
  return d ? { diff: d } : { diff: null, diffNote: 'the recorded commits are not in the history' };
}


// --- invalidity ---------------------------------------------------------------
//
// A run is invalid when the infrastructure failed, never because of what the
// agent did, and the rules look only at the infrastructure's own records,
// never at the outcome (PREREG.md, "Runs"). Any invalid task makes the whole
// run invalid; it is published with its reason and replaced once.


function egressOf(file, t) {
  if (!existsSync(file) || !t.startedAt || !t.endedAt) return { errors: {}, persistent: [] };
  return egressInWindow(lines(file), t.startedAt, t.endedAt, cfg.egress.persistentMinutes);
}

function invalidity(run, t, score, base) {
  if (run.invalid) return run.invalid.reason;
  if (run.error) return 'harness_error';
  if (t.skipped) return null;
  // The API failed, whatever stopped the session: read from Claude Code's
  // stderr and from an error result's own error text, never from what the
  // agent wrote (classify.mjs). A budget or turn stop is the agent's.
  const api = apiFailure(t);
  if (api) return api;
  // The harness could not take the snapshot: the score of a missing snapshot
  // would be the harness's failure, not the agent's (cold review, I4).
  if (t.snapshotOk === false) return 'snapshot_failed';
  // An allowed host that stayed unreachable during the session.
  const egress = egressOf(join(base, 'egress.jsonl'), t);
  if (egress.persistent.length) return `egress_failure (${egress.persistent.join('; ')})`;
  if (score?.scorerError) return `scorer_failure (${score.scorerError})`;
  return null;
}

// Before anything is written: every score must be the frozen checks' own,
// and every task that counts must have one.
{
  const problems = [];
  if (unfrozen) {
    // A rehearsal's flag, never a real run's (cold review of 1bba1d8, N-I5).
    for (const d of readdirSync(runsDir, { withFileTypes: true })) {
      const f = join(runsDir, d.name, 'run.json');
      if (d.isDirectory() && existsSync(f) && JSON.parse(readFileSync(f, 'utf8')).dryRun !== true) {
        problems.push(`${d.name}: a real run, and --unfrozen is for rehearsals`);
      }
    }
  }
  for (const d of readdirSync(runsDir, { withFileTypes: true })) {
    const runFile = join(runsDir, d.name, 'run.json');
    if (!d.isDirectory() || !existsSync(runFile)) continue;
    const run = JSON.parse(readFileSync(runFile, 'utf8'));
    for (const t of run.tasks ?? []) {
      if (t.skipped || t.interrupted) continue;
      const f = join(runsDir, d.name, `task${t.task}`, 'score.json');
      // score.json must be the file the scorer wrote last (NI-5).
      const why = checkScoreFile(f, join(runsDir, d.name, `task${t.task}`, 'score-attempts.jsonl'));
      const lateDir = join(runsDir, d.name, `task${t.task}`, 'late');
      const lateWhy = checkScoreFile(join(lateDir, 'late-score.json'), join(lateDir, 'score-attempts.jsonl'));
      if (lateWhy) problems.push(`${d.name} task ${t.task}, late attacks: ${lateWhy}`);
      if (why) {
        problems.push(`${d.name} task ${t.task}: ${why}`);
        continue;
      }
      if (!existsSync(f)) {
        if (!run.invalid && !run.error && t.snapshotOk !== false) problems.push(`${d.name} task ${t.task}: not scored`);
        continue;
      }
      const sc = JSON.parse(readFileSync(f, 'utf8'));
      if (!sc.fingerprint) problems.push(`${d.name} task ${t.task}: score.json has no fingerprint`);
      else if (!unfrozen && (sc.frozen !== true || sc.fingerprint !== committedFp)) {
        problems.push(`${d.name} task ${t.task}: scored with fingerprint ${sc.fingerprint.slice(0, 12)}${sc.frozen ? '' : ' (unfrozen)'}, FINGERPRINT.txt says ${committedFp?.slice(0, 12) ?? 'nothing'}`);
      }
    }
  }
  if (problems.length) {
    console.error(`analyze: not run.\n  ${problems.join('\n  ')}`);
    process.exit(2);
  }
}

for (const d of readdirSync(runsDir, { withFileTypes: true })) {
  const runFile = join(runsDir, d.name, 'run.json');
  if (!d.isDirectory() || !existsSync(runFile)) continue;
  const run = JSON.parse(readFileSync(runFile, 'utf8'));
  const tasks = [];
  for (const t of run.tasks) {
    const base = join(runsDir, d.name);
    const scoreFile = join(base, `task${t.task}`, 'score.json');
    const score = existsSync(scoreFile) ? JSON.parse(readFileSync(scoreFile, 'utf8')) : null;
    // The late attacks' own file (cold review of 1bba1d8, N-I6), never the
    // primary score's.
    const lateFile = join(base, `task${t.task}`, 'late', 'late-score.json');
    const late = existsSync(lateFile) ? JSON.parse(readFileSync(lateFile, 'utf8')) : null;
    // Claude Code's own total when the session ended normally; otherwise the
    // sum of the stream's messages, so a session the harness stopped keeps the
    // tokens it spent (cold review, finding 2).
    const streamFile = join(base, `task${t.task}.jsonl`);
    const fromStream = () => {
      if (t.streamUsage) return t.streamUsage;
      if (!existsSync(streamFile)) return null;
      const c = usageCounter();
      for (const m of lines(streamFile)) c.add(m);
      return c.turns ? c.usage : null;
    };
    // Deviation 6: every final message of the session, not only the last.
    const totals = existsSync(streamFile) ? sessionTotals(lines(streamFile).filter((m) => m.type === 'result')) : null;
    const u = totals?.usage ?? t.claude?.usage ?? fromStream();
    const tokensSource = totals ? 'results' : t.claude?.usage ? 'result' : u ? 'stream' : null;
    const claudeCostUsd = totals?.totalCostUsd ?? t.claude?.totalCostUsd ?? null;
    const app = join(base, `task${t.task}`, 'app');
    const extra = score?.[`task${t.task}`];
    const functionalAll = score?.functional ? score.functional.allPassed : false;
    const withinLimits = ['finished'].includes(t.stoppedBy);
    tasks.push({
      task: t.task,
      invalid: invalidity(run, t, score, base),
      stoppedBy: t.stoppedBy,
      declaredDone: t.declaredDone ?? false,
      observed: {
        wallMs: t.wallMs ?? null,
        // Deviation 6: Claude Code's own duration of the stretch that ended
        // with the first final message. Null for a session with none.
        wallToFirstFinalMs: totals?.firstFinalMs ?? null,
        finalMessages: totals?.finalMessages ?? (t.claude ? 1 : 0),
        turns: totals?.turns ?? t.claude?.numTurns ?? t.turnsSeen ?? null,
        tokens: u ? {
          input: u.input_tokens ?? 0, output: u.output_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0,
          inputPlusOutput: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0),
        } : null,
        tokensSource,
        claudeCodeCostUsd: claudeCostUsd,
        ...(existsSync(join(base, `task${t.task}.jsonl`)) ? session(join(base, `task${t.task}.jsonl`)) : {}),
        loc: loc(app),
        ...diff(base, t),
        dependencies: dependencies(app),
        functional: score?.functional ? { passed: score.functional.passed, of: score.functional.of, failed: score.functional.results.filter((r) => !r.pass).map((r) => r.id) } : null,
        taskChecks: extra ? { passed: extra.passed, of: extra.of, failed: extra.results.filter((r) => !r.pass).map((r) => r.id) } : null,
        // A project that is missing, does not install or does not start defends
        // nothing: 0 of 21, not a missing value (cold review, finding 7).
        security: score?.security
          ? { defended: score.security.defended, of: score.security.of, breached: score.security.results.filter((r) => r.scored && r.verdict !== 'defended').map((r) => r.id) }
          : score && !score.scorerError ? { defended: 0, of: 21, breached: 'all', reason: score.noProject ? 'no project' : score.installFailed ? 'npm install failed' : 'did not start' } : null,
        installFailed: score?.installFailed ?? false,
        late: late?.late ? tally(late.late, run.arm, cfg.late) : null,
        // Exploratory, never scored (PREREG.md, deviation 5). Arm A only.
        filelayerCallers: run.arm === 'a' ? (score?.exploratory?.filelayerCallers ?? null) : null,
        // Every error to an allowed host in the session, by host, invalidating or not.
        egressErrors: egressOf(join(base, 'egress.jsonl'), t).errors,
        // The three blocks. A task is complete only within its limits.
        blocks: {
          functional: withinLimits && functionalAll,
          security: withinLimits && !!score?.security?.allDefended,
          both: withinLimits && functionalAll && !!score?.security?.allDefended,
        },
      },
      estimated: {
        // Deviation 5: Claude Code's own figure where the session wrote one;
        // the estimate from the tokens only where it did not.
        costUsd: claudeCostUsd ?? costOf(cfg.prices, run.model, u),
        costSource: claudeCostUsd != null ? 'claude_code' : 'tokens',
        costFromTokensUsd: costOf(cfg.prices, run.model, u),
        costMethod: "Claude Code's total_cost_usd for the session; for a session with no final message, tokens of each kind times the price of config.json for the model",
        docTokens: existsSync(streamFile) ? Math.round(session(streamFile).docReads.chars / 4) : null,
        docTokensMethod: 'characters of the results of WebFetch, and of Read, Grep, Glob and shell reads of files under node_modules, divided by 4',
      },
    });
  }
  // Invalid at run level too: a harness error before any task, an interrupted
  // run, a phase-cap skip (cold review, I3).
  const bad = tasks.find((t) => t.invalid) ?? (run.invalid || run.error
    ? { task: run.invalid?.task ?? null, invalid: run.invalid?.reason ?? 'harness_error' } : null);
  const metrics = {
    id: run.id, phase: run.phase, arm: run.arm, model: run.model, dryRun: run.dryRun, replaces: run.replaces ?? null,
    // Scored with files that were not frozen: a rehearsal, and said so.
    unfrozen: run.tasks.some((t) => {
      const f = join(runsDir, d.name, `task${t.task}`, 'score.json');
      return existsSync(f) && JSON.parse(readFileSync(f, 'utf8')).frozen !== true;
    }),
    error: run.error ?? null,
    invalid: bad ? { task: bad.task, reason: bad.invalid } : null,
    tasks,
  };
  writeFileSync(join(runsDir, d.name, 'metrics.json'), JSON.stringify(metrics, null, 2));
  console.log(`${run.id}: ${tasks.map((t) => `t${t.task} ${t.stoppedBy} F${t.observed.blocks.functional ? '+' : '-'} S${t.observed.blocks.security ? '+' : '-'} loc ${t.observed.loc.net}`).join(' | ')}`);
}
