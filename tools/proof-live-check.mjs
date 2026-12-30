#!/usr/bin/env node
/**
 * WHAT A LIVE RUN OF THE A1 BATTERY LEFT, IN TWO LINES AND A WORD ON ITS SKIPS (06, 30 Dec 2342 and 2344).
 *
 *     node tools/proof-live-check.mjs --runner-log F --expected-skips L [--output $GITHUB_OUTPUT]
 *     node tools/proof-live-check.mjs --self-test
 *
 * The AWS job of proof.yml runs the battery with its output in a file, because an assertion
 * message can carry a signed URL or the bucket's name (N125, N143). Three things about that run
 * have to reach the log all the same, or the run is not the one that was asked for:
 *
 *   - "[a1-live] left under this run's prefix: 0 object(s), 0 open upload(s)": it cleaned up;
 *   - "[a1-live] copy header (N323): ...": the store's answer to an unsigned x-amz-copy-source;
 *   - the tests it skipped are, by name, the ones in docs/proof-history/a1-expected-skips.txt.
 *
 * A line is copied to the log only if the WHOLE line matches a fixed pattern, from its first
 * character to its last, in which no URL, host or bucket name can fit: a status, a store error
 * code of letters, and words from a fixed set. A line that carries anything more is not copied,
 * and does not count as present. Skips are logged as "skips ok (N)" or "skips distintos: N", the
 * size of the difference, and never by name.
 *
 * ok=true is written to --output only if the cleanup line says 0 and 0, the N323 line is there and
 * the skips are the list. Otherwise ok=false and the command exits 1: proof.yml then counts the
 * battery as not run as asked (ran: false), which records "error", not "pass".
 */
import { readFileSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HOLDS = '(the canary|the bytes sent|other bytes|null)';
/** The only lines that leave: whole lines, as the TAP reporter prints a test's console.log. */
export const LEFT_LINE = /^# \[a1-live\] left under this run's prefix: (\d{1,9}) object\(s\), (\d{1,9}) open upload\(s\)$/;
export const N323_LINE = new RegExp(`^# \\[a1-live\\] copy header \\(N323\\): \\d{3}(, stored ${HOLDS}| ([A-Za-z]{1,64}|null); the same part without it: \\d{3}, stored ${HOLDS})$`);
/** A test the runner skipped or marked todo, as TAP prints it at any depth. */
const SKIPPED = /^\s*ok \d+ - (.*?) # (SKIP|TODO)\b.*$/;

/** The names of a list file: every line that is not blank or a comment. Each needs its reason above it. */
export function expectedSkips(text) {
  const lines = text.split('\n');
  const names = [];
  const unexplained = [];
  lines.forEach((l, i) => {
    if (!l.trim() || l.startsWith('#')) return;
    names.push(l);
    if (!(lines[i - 1] ?? '').startsWith('# ') || (lines[i - 1] ?? '').trim() === '#') unexplained.push(i + 1);
  });
  return { names, unexplained };
}

/** What the run says, and the lines that may be logged. */
export function liveCheck(runnerLog, expected) {
  const lines = runnerLog.split('\n');
  const logged = lines.filter((l) => LEFT_LINE.test(l) || N323_LINE.test(l)).map((l) => l.slice(2));
  const left = lines.map((l) => LEFT_LINE.exec(l)).filter(Boolean);
  const n323 = lines.filter((l) => N323_LINE.test(l));
  const skipped = lines.map((l) => SKIPPED.exec(l)).filter(Boolean).map((m) => m[1]);
  const want = new Set(expected);
  const got = new Set(skipped);
  const differ = [...got].filter((n) => !want.has(n)).length + [...want].filter((n) => !got.has(n)).length + (skipped.length - got.size);
  const clean = left.length === 1 && left[0][1] === '0' && left[0][2] === '0';
  const ok = clean && n323.length === 1 && differ === 0;
  const report = [...logged];
  if (left.length !== 1) report.push(`cleanup line: ${left.length} found, 1 required`);
  if (n323.length !== 1) report.push(`N323 line: ${n323.length} found, 1 required`);
  report.push(differ === 0 ? `skips ok (${got.size})` : `skips distintos: ${differ}`);
  return { ok, report };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  if (process.argv.includes('--self-test')) {
    const { bad, cases } = selfTest();
    if (bad) process.exit(1);
    console.log(`proof-live-check --self-test: ${cases} cases; the two lines, the skips, and every line that must not leave.`);
    process.exit(0);
  }
  const { names, unexplained } = expectedSkips(readFileSync(arg('--expected-skips'), 'utf8'));
  let runnerLog = '';
  try { runnerLog = readFileSync(arg('--runner-log'), 'utf8'); } catch { /* no output: nothing is there */ }
  const { ok, report } = liveCheck(runnerLog, names);
  const pass = ok && unexplained.length === 0;
  for (const l of report) console.log(l);
  if (unexplained.length) console.log(`the expected-skips list has a name without its reason (line ${unexplained.join(', ')})`);
  if (arg('--output')) appendFileSync(arg('--output'), `ok=${pass}\n`);
  process.exit(pass ? 0 : 1);
}

/** Every case on its own, with no network; proof-record's self-test runs this too. */
export function selfTest() {
  let bad = 0;
  let cases = 0;
  const expect = (name, ok, detail = '') => { cases++; if (!ok) { bad++; console.error(`  self-test FAILED: ${name} ${detail}`); } };
  const names = ['package: one', 'package: two (E1)'];
  const leftOk = "# [a1-live] left under this run's prefix: 0 object(s), 0 open upload(s)";
  const n323Ok = '# [a1-live] copy header (N323): 403 AccessDenied; the same part without it: 200, stored the bytes sent';
  const skips = '    ok 3 - package: one # SKIP\n    ok 4 - package: two (E1) # SKIP\n';
  const good = `TAP version 13\n${leftOk}\n${n323Ok}\n${skips}# pass 10\n`;
  const r = liveCheck(good, names);
  expect('a clean run is ok', r.ok, JSON.stringify(r.report));
  expect('it logs the two lines and the skip count, nothing else', JSON.stringify(r.report) === JSON.stringify([leftOk.slice(2), n323Ok.slice(2), 'skips ok (2)']), JSON.stringify(r.report));
  expect('the stored-it shape of the N323 line is copied', N323_LINE.test('# [a1-live] copy header (N323): 200, stored the bytes sent'));
  // What must not leave. Each made-up line stands in for one of the two lines and carries more
  // than its pattern: it is not logged, nothing from it is, and the run is not ok without the real line.
  const leaks = [
    [leftOk, `${leftOk} https://filelayer-ci.s3.eu-west-1.amazonaws.com/a1-battery/x?X-Amz-Signature=ab`],
    [leftOk, "# [a1-live] left under this run's prefix: 0 object(s), 0 open upload(s) in bucket made-up-bucket"],
    [n323Ok, '# [a1-live] copy header (N323): 403 AccessDenied https://made-up-bucket.s3.amazonaws.com/; the same part without it: 200, stored the bytes sent'],
    [n323Ok, '# [a1-live] copy header (N323): 403 Access.Denied; the same part without it: 200, stored the bytes sent'],
    [n323Ok, '# [a1-live] copy header (N323): 403 AccessDenied; the same part without it: 200, stored made-up-bucket/canary'],
  ];
  for (const [real, leak] of leaks) {
    const run = liveCheck(good.replace(real, leak), names);
    expect(`not logged and not counted: ${leak.slice(14, 70)}`, !run.ok && !run.report.some((l) => /https?:|amazonaws|made-up|Access\.Denied/.test(l)), JSON.stringify(run.report));
  }
  // An assertion message that quotes the line is not the line, and is not logged.
  const quoted = liveCheck(good.replace('# pass 10', `#   actual: '${leftOk.slice(2)} at https://made-up-bucket.example/'\n# pass 10`), names);
  expect('a quoted copy of the line in an assertion is not logged', quoted.ok && !quoted.report.some((l) => /actual|made-up/.test(l)), JSON.stringify(quoted.report));
  expect('objects left is not ok', !liveCheck(good.replace('0 object(s)', '1 object(s)'), names).ok);
  expect('an open upload left is not ok', !liveCheck(good.replace('0 open upload(s)', '2 open upload(s)'), names).ok);
  expect('no cleanup line is not ok', !liveCheck(good.replace(leftOk + '\n', ''), names).ok);
  expect('no N323 line is not ok', !liveCheck(good.replace(n323Ok + '\n', ''), names).ok);
  expect('two cleanup lines are not ok', !liveCheck(good.replace(leftOk, `${leftOk}\n${leftOk}`), names).ok);
  const extra = liveCheck(good.replace('# pass 10', '    ok 9 - store: a new test # TODO\n# pass 10'), names);
  expect('a new todo is "skips distintos: 1" and not ok', !extra.ok && extra.report.at(-1) === 'skips distintos: 1', JSON.stringify(extra.report));
  expect('and its name is not logged', !extra.report.some((l) => l.includes('a new test')));
  const fewer = liveCheck(good.replace('    ok 4 - package: two (E1) # SKIP\n', '    ok 4 - package: two (E1)\n'), names);
  expect('a test that stops skipping is "skips distintos: 1"', !fewer.ok && fewer.report.at(-1) === 'skips distintos: 1', JSON.stringify(fewer.report));
  expect('the same skip twice is a difference', !liveCheck(good.replace(skips, skips + '    ok 5 - package: one # SKIP\n'), names).ok);
  expect('an empty runner output is not ok', !liveCheck('', names).ok);
  expect('a list name without its reason is found', expectedSkips('# reason\nname a\nname b\n').unexplained.join() === '3');
  const list = readFileSync(new URL('../docs/proof-history/a1-expected-skips.txt', import.meta.url), 'utf8');
  const parsed = expectedSkips(list);
  expect('every name of the real list has its reason above it', parsed.names.length > 0 && parsed.unexplained.length === 0, JSON.stringify(parsed.unexplained));
  return { bad, cases };
}
