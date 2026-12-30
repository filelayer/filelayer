#!/usr/bin/env node
/**
 * ONE LINE OF THE PUBLIC PROOF HISTORY PER RUN (the /trust history, approved 8 Dec).
 *
 *     node tools/proof-record.mjs --runner-log F --history H --source a1 --kind conformance \
 *          --target r2 --ref a1-core --commit SHA --version V --log URL [--unavailable]
 *     node tools/proof-record.mjs --check H      # every line of a history file is a valid record
 *     node tools/proof-record.mjs --self-test    # every refusal and every warning, seen on its own
 *
 * Record mode reads the output of `node --test` (TAP or spec, the tally is read the same way
 * from both) and prints the record of this run as one JSON line, plus, when this run passes
 * and the last record of the same check failed, a second line that amends the failure with
 * `fixed`. The workflow appends what it prints to records.ndjson on the proof-history branch;
 * nothing here edits a line that is already there.
 *
 * A failure is always recorded. A run with no tally (the runner crashed, or ran nothing) is a
 * failure with counts null, never a missing line. `--unavailable` (the store did not answer the
 * probe before the run) is recorded as unavailable, and `--not-run` (the run never reached the
 * battery: a missing secret, a failed install, a cancellation) as error. Neither is a pass or a
 * fail of Filelayer, and neither is the run a later one compares itself with.
 *
 * Only the tally lines of the runner's output leave the job that ran the code: the workflow keeps
 * the lines TALLY_LINE matches and nothing else, so an assertion message that carries a signed URL
 * or a bucket name never reaches the public artifact. The self-test reads proof.yml to hold that.
 *
 * Warnings on the line: fewer tests than the last record of the same check, or more skipped.
 *
 * The self-test holds proof.yml to its rules once per battery job (workflowChecks). It read one
 * job, the text between "  run:" and "  record:", until 30 December 2026, which was right while
 * there was one: a second battery job (the AWS one) would have fallen inside that slice or outside
 * every check. The rules did not change; the count of `ran:` outputs is now held to the number of
 * battery jobs, and each rule is seen to fail on a broken copy of the workflow.
 *
 * Every record is checked against docs/proof-history/record.schema.json before it is printed;
 * one that does not meet it is not printed and the command fails. The validator below reads
 * the schema itself, so the schema is the only statement of the format.
 */
import { readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { selfTest as liveCheckSelfTest } from './proof-live-check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SCHEMA = JSON.parse(readFileSync(join(ROOT, 'docs/proof-history/record.schema.json'), 'utf8'));

/** The problems of `value` against `schema` (the subset of JSON Schema the record schema uses). */
export function problemsOf(value, schema = SCHEMA, path = 'record') {
  const out = [];
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if ('const' in schema && value !== schema.const) return [`${path} must be ${JSON.stringify(schema.const)}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${path} must be one of ${schema.enum.join(', ')}; it is ${JSON.stringify(value)}`];
  if (schema.type) {
    const types = [].concat(schema.type);
    const t = typeOf(value);
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return [`${path} must be ${types.join(' or ')}; it is ${t}`];
    if (t === 'null') return [];
  }
  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(`${path} does not match ${schema.pattern}`);
    if (schema.minLength && value.length < schema.minLength) out.push(`${path} is empty`);
  }
  if (typeof value === 'number') {
    if ('minimum' in schema && value < schema.minimum) out.push(`${path} is below ${schema.minimum}`);
    if ('maximum' in schema && value > schema.maximum) out.push(`${path} is above ${schema.maximum}`);
  }
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => out.push(...problemsOf(v, schema.items, `${path}[${i}]`)));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const k of schema.required ?? []) if (!Object.hasOwn(value, k)) out.push(`${path}.${k} is missing (a field that does not apply is null, never left out)`);
    for (const [k, v] of Object.entries(value)) {
      const sub = schema.properties && Object.hasOwn(schema.properties, k) ? schema.properties[k] : null;
      if (!sub) { if (schema.additionalProperties === false) out.push(`${path}.${k} is not a field of the record`); continue; }
      out.push(...problemsOf(v, sub, `${path}.${k}`));
    }
  }
  return out;
}

/**
 * proof.yml whole, comments and blank lines aside, as reviewed. The run job carries the storage
 * secrets and the record job a write token, so the self-test holds every line: a step after the
 * tally, a shell: or continue-on-error on the battery, a wider permission (N170), a job added
 * after record or a "git add -A" in it (N173), each changes a line here and fails. A change to the
 * workflow is a change to this copy, and that is the review.
 */
export const REVIEWED_PROOF_YML = [
  "name: proof",
  "on:",
  "  schedule:",
  "    - cron: '41 3 * * *'",
  "  workflow_dispatch:",
  "permissions:",
  "  contents: read",
  "concurrency:",
  "  group: proof-history",
  "  cancel-in-progress: false",
  "defaults:",
  "  run:",
  "    shell: bash",
  "jobs:",
  "  run:",
  "    name: A1 battery against live R2",
  "    environment: live-storage",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 30",
  "    outputs:",
  "      commit: ${{ steps.what.outputs.commit }}",
  "      version: ${{ steps.what.outputs.version }}",
  "      unavailable: ${{ steps.probe.outputs.unavailable }}",
  "      ran: ${{ steps.battery.outcome == 'success' || steps.battery.outcome == 'failure' }}",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          ref: a1-core",
  "          persist-credentials: false",
  "      - name: What is under test",
  "        id: what",
  "        run: |",
  "          echo \"commit=$(git rev-parse HEAD)\" >> \"$GITHUB_OUTPUT\"",
  "          echo \"version=$(node -p \"require('./packages/a1/package.json').version\")\" >> \"$GITHUB_OUTPUT\"",
  "      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0",
  "        with:",
  "          node-version: '24.x'",
  "          cache: npm",
  "          cache-dependency-path: packages/a1/package-lock.json",
  "      - name: Install packages/a1",
  "        working-directory: packages/a1",
  "        run: npm ci",
  "      - name: Does the store answer",
  "        id: probe",
  "        env:",
  "          FILELAYER_TEST_S3_ENDPOINT: ${{ secrets.FILELAYER_TEST_S3_ENDPOINT }}",
  "        run: |",
  "          if [ -z \"$FILELAYER_TEST_S3_ENDPOINT\" ]; then",
  "            echo \"::error title=No store configured::FILELAYER_TEST_S3_ENDPOINT is not set; see docs/LIVE-S3-TESTS.md.\"",
  "            exit 1",
  "          fi",
  "          if curl -s -o /dev/null --max-time 20 \"$FILELAYER_TEST_S3_ENDPOINT\" 2>/dev/null; then",
  "            echo \"unavailable=false\" >> \"$GITHUB_OUTPUT\"",
  "          else",
  "            echo \"unavailable=true\" >> \"$GITHUB_OUTPUT\"",
  "          fi",
  "      - name: Conformance battery",
  "        id: battery",
  "        if: steps.probe.outputs.unavailable == 'false'",
  "        working-directory: packages/a1",
  "        env:",
  "          FILELAYER_A1_STORAGE: live",
  "          FILELAYER_TEST_S3_ENDPOINT: ${{ secrets.FILELAYER_TEST_S3_ENDPOINT }}",
  "          FILELAYER_TEST_S3_BUCKET: ${{ secrets.FILELAYER_TEST_S3_BUCKET }}",
  "          FILELAYER_TEST_S3_REGION: ${{ secrets.FILELAYER_TEST_S3_REGION }}",
  "          FILELAYER_TEST_S3_ACCESS_KEY_ID: ${{ secrets.FILELAYER_TEST_S3_ACCESS_KEY_ID }}",
  "          FILELAYER_TEST_S3_SECRET_ACCESS_KEY: ${{ secrets.FILELAYER_TEST_S3_SECRET_ACCESS_KEY }}",
  "          FILELAYER_TEST_S3_SESSION_TOKEN: ${{ secrets.FILELAYER_TEST_S3_SESSION_TOKEN }}",
  "          FILELAYER_TEST_S3_PATH_STYLE: ${{ vars.FILELAYER_TEST_S3_PATH_STYLE }}",
  "          FILELAYER_TEST_S3_PREFIX: ${{ vars.FILELAYER_TEST_S3_PREFIX }}",
  "        run: |",
  "          status=0",
  "          node --test --test-reporter=tap \"test/*.test.ts\" > \"$RUNNER_TEMP/runner.tap\" 2>&1 || status=$?",
  "          grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [0-9.]+$' \"$RUNNER_TEMP/runner.tap\" || true",
  "          exit $status",
  "      - name: Hand the tally on",
  "        if: always()",
  "        run: |",
  "          touch \"$RUNNER_TEMP/runner.tap\"",
  "          grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [0-9.]+$' \"$RUNNER_TEMP/runner.tap\" > tally.txt || true",
  "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
  "        if: always()",
  "        with:",
  "          name: tally",
  "          path: tally.txt",
  "          retention-days: 7",
  "  run-aws:",
  "    name: A1 battery against live AWS S3",
  "    environment: live-storage",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 30",
  "    outputs:",
  "      commit: ${{ steps.what.outputs.commit }}",
  "      version: ${{ steps.what.outputs.version }}",
  "      unavailable: ${{ steps.probe.outputs.unavailable }}",
  "      ran: ${{ (steps.battery.outcome == 'success' || steps.battery.outcome == 'failure') && steps.live.outputs.ok == 'true' }}",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          ref: a1-core",
  "          persist-credentials: false",
  "      - name: What is under test",
  "        id: what",
  "        run: |",
  "          echo \"a1-core under test: $(git rev-parse HEAD)\"",
  "          echo \"commit=$(git rev-parse HEAD)\" >> \"$GITHUB_OUTPUT\"",
  "          echo \"version=$(node -p \"require('./packages/a1/package.json').version\")\" >> \"$GITHUB_OUTPUT\"",
  "      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0",
  "        with:",
  "          node-version: '24.x'",
  "          cache: npm",
  "          cache-dependency-path: packages/a1/package-lock.json",
  "      - name: Install packages/a1",
  "        working-directory: packages/a1",
  "        run: npm ci",
  "      - name: Does the store answer",
  "        id: probe",
  "        env:",
  "          FILELAYER_TEST_S3_ENDPOINT: ${{ secrets.FILELAYER_TEST_AWS_S3_ENDPOINT }}",
  "        run: |",
  "          if [ -z \"$FILELAYER_TEST_S3_ENDPOINT\" ]; then",
  "            echo \"::error title=No store configured::FILELAYER_TEST_AWS_S3_ENDPOINT is not set; see docs/LIVE-S3-TESTS.md.\"",
  "            exit 1",
  "          fi",
  "          if curl -s -o /dev/null --max-time 20 \"$FILELAYER_TEST_S3_ENDPOINT\" 2>/dev/null; then",
  "            echo \"unavailable=false\" >> \"$GITHUB_OUTPUT\"",
  "          else",
  "            echo \"unavailable=true\" >> \"$GITHUB_OUTPUT\"",
  "          fi",
  "      - name: Conformance battery",
  "        id: battery",
  "        if: steps.probe.outputs.unavailable == 'false'",
  "        working-directory: packages/a1",
  "        env:",
  "          FILELAYER_A1_STORAGE: live",
  "          FILELAYER_A1_LIVE_SWEEP: '0'",
  "          FILELAYER_TEST_S3_ENDPOINT: ${{ secrets.FILELAYER_TEST_AWS_S3_ENDPOINT }}",
  "          FILELAYER_TEST_S3_BUCKET: ${{ secrets.FILELAYER_TEST_AWS_S3_BUCKET }}",
  "          FILELAYER_TEST_S3_REGION: ${{ secrets.FILELAYER_TEST_AWS_S3_REGION }}",
  "          FILELAYER_TEST_S3_ACCESS_KEY_ID: ${{ secrets.FILELAYER_TEST_AWS_S3_ACCESS_KEY_ID }}",
  "          FILELAYER_TEST_S3_SECRET_ACCESS_KEY: ${{ secrets.FILELAYER_TEST_AWS_S3_SECRET_ACCESS_KEY }}",
  "          FILELAYER_TEST_S3_SESSION_TOKEN: ${{ secrets.FILELAYER_TEST_AWS_S3_SESSION_TOKEN }}",
  "          FILELAYER_TEST_S3_PATH_STYLE: ${{ vars.FILELAYER_TEST_AWS_S3_PATH_STYLE }}",
  "          FILELAYER_TEST_S3_PREFIX: ${{ vars.FILELAYER_TEST_AWS_S3_PREFIX }}",
  "        run: |",
  "          status=0",
  "          node --test --test-reporter=tap \"test/*.test.ts\" > \"$RUNNER_TEMP/runner.tap\" 2>&1 || status=$?",
  "          grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [0-9.]+$' \"$RUNNER_TEMP/runner.tap\" || true",
  "          exit $status",
  "      - name: main, for the after-run check",
  "        if: steps.battery.outcome == 'success' || steps.battery.outcome == 'failure'",
  "        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          ref: main",
  "          path: main",
  "          persist-credentials: false",
  "      - name: What the run left",
  "        id: live",
  "        if: steps.battery.outcome == 'success' || steps.battery.outcome == 'failure'",
  "        run: node main/tools/proof-live-check.mjs --runner-log \"$RUNNER_TEMP/runner.tap\" --expected-skips main/docs/proof-history/a1-expected-skips.txt --output \"$GITHUB_OUTPUT\"",
  "      - name: Hand the tally on",
  "        if: always()",
  "        run: |",
  "          touch \"$RUNNER_TEMP/runner.tap\"",
  "          grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [0-9.]+$' \"$RUNNER_TEMP/runner.tap\" > tally.txt || true",
  "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
  "        if: always()",
  "        with:",
  "          name: tally-aws",
  "          path: tally.txt",
  "          retention-days: 7",
  "  record:",
  "    name: Append the record",
  "    needs: run",
  "    if: always()",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 10",
  "    permissions:",
  "      contents: write",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          ref: main",
  "          path: main",
  "          persist-credentials: false",
  "      - uses: actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131 # v7.0.0",
  "        continue-on-error: true",
  "        with:",
  "          name: tally",
  "          path: tally",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          path: history",
  "          fetch-depth: 0",
  "          persist-credentials: false",
  "      - name: The proof-history branch",
  "        working-directory: history",
  "        run: |",
  "          if git ls-remote --exit-code --heads origin proof-history >/dev/null; then",
  "            git fetch -q origin proof-history:proof-history",
  "            git checkout -q proof-history",
  "          else",
  "            git checkout -q --orphan proof-history",
  "            git rm -rq --cached . && git clean -fdq",
  "          fi",
  "          touch records.ndjson",
  "      - name: Write the record",
  "        id: write",
  "        env:",
  "          COMMIT: ${{ needs.run.outputs.commit }}",
  "          VERSION: ${{ needs.run.outputs.version }}",
  "          UNAVAILABLE: ${{ needs.run.outputs.unavailable }}",
  "          RAN: ${{ needs.run.outputs.ran }}",
  "          LOG: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
  "        run: |",
  "          set -o pipefail",
  "          flags=()",
  "          if [ \"$UNAVAILABLE\" = \"true\" ]; then flags+=(--unavailable); elif [ \"$RAN\" != \"true\" ]; then flags+=(--not-run); fi",
  "          [ -n \"$COMMIT\" ] && flags+=(--commit \"$COMMIT\")",
  "          [ -n \"$VERSION\" ] && flags+=(--version \"$VERSION\")",
  "          node main/tools/proof-record.mjs --runner-log tally/tally.txt --history history/records.ndjson \\",
  "            --source a1 --kind conformance --target r2 --ref a1-core --log \"$LOG\" \"${flags[@]}\" > \"$RUNNER_TEMP/new.ndjson\"",
  "          cat \"$RUNNER_TEMP/new.ndjson\" >> history/records.ndjson",
  "          node main/tools/proof-record.mjs --check history/records.ndjson",
  "          cp main/docs/proof-history/record.schema.json history/record.schema.json",
  "          status=$(head -1 \"$RUNNER_TEMP/new.ndjson\" | node -e \"process.stdin.on('data', d => console.log(JSON.parse(d).status))\")",
  "          echo \"status=$status\" >> \"$GITHUB_OUTPUT\"",
  "          echo \"A1 conformance on R2: **$status**\" >> \"$GITHUB_STEP_SUMMARY\"",
  "      - name: Append to proof-history",
  "        working-directory: history",
  "        env:",
  "          STATUS: ${{ steps.write.outputs.status }}",
  "          TOKEN: ${{ github.token }}",
  "          REPO: ${{ github.repository }}",
  "        run: |",
  "          git config user.name \"filelayer proof\"",
  "          git config user.email \"proof@filelayer.dev\"",
  "          git add records.ndjson record.schema.json",
  "          git commit -q -m \"proof: a1 conformance r2 $STATUS\"",
  "          auth=$(printf 'x-access-token:%s' \"$TOKEN\" | base64 -w0)",
  "          git -c \"http.https://github.com/.extraheader=AUTHORIZATION: basic $auth\" push -q \"https://github.com/$REPO.git\" HEAD:refs/heads/proof-history",
  "      - name: A failed battery fails the job",
  "        if: steps.write.outputs.status == 'fail'",
  "        run: |",
  "          echo \"::error title=A1 conformance failed on R2::recorded on proof-history; see the run's 'run' job.\"",
  "          exit 1",
  "  record-aws:",
  "    name: Append the AWS record",
  "    needs: [run-aws, record]",
  "    if: always()",
  "    runs-on: ubuntu-24.04",
  "    timeout-minutes: 10",
  "    permissions:",
  "      contents: write",
  "    steps:",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          ref: main",
  "          path: main",
  "          persist-credentials: false",
  "      - uses: actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131 # v7.0.0",
  "        continue-on-error: true",
  "        with:",
  "          name: tally-aws",
  "          path: tally",
  "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  "        with:",
  "          path: history",
  "          fetch-depth: 0",
  "          persist-credentials: false",
  "      - name: The proof-history branch",
  "        working-directory: history",
  "        run: |",
  "          if git ls-remote --exit-code --heads origin proof-history >/dev/null; then",
  "            git fetch -q origin proof-history:proof-history",
  "            git checkout -q proof-history",
  "          else",
  "            git checkout -q --orphan proof-history",
  "            git rm -rq --cached . && git clean -fdq",
  "          fi",
  "          touch records.ndjson",
  "      - name: Write the record",
  "        id: write",
  "        env:",
  "          COMMIT: ${{ needs.run-aws.outputs.commit }}",
  "          VERSION: ${{ needs.run-aws.outputs.version }}",
  "          UNAVAILABLE: ${{ needs.run-aws.outputs.unavailable }}",
  "          RAN: ${{ needs.run-aws.outputs.ran }}",
  "          LOG: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
  "        run: |",
  "          set -o pipefail",
  "          flags=()",
  "          if [ \"$UNAVAILABLE\" = \"true\" ]; then flags+=(--unavailable); elif [ \"$RAN\" != \"true\" ]; then flags+=(--not-run); fi",
  "          [ -n \"$COMMIT\" ] && flags+=(--commit \"$COMMIT\")",
  "          [ -n \"$VERSION\" ] && flags+=(--version \"$VERSION\")",
  "          node main/tools/proof-record.mjs --runner-log tally/tally.txt --history history/records.ndjson \\",
  "            --source a1 --kind conformance --target s3-aws --ref a1-core --log \"$LOG\" \"${flags[@]}\" > \"$RUNNER_TEMP/new.ndjson\"",
  "          cat \"$RUNNER_TEMP/new.ndjson\" >> history/records.ndjson",
  "          node main/tools/proof-record.mjs --check history/records.ndjson",
  "          cp main/docs/proof-history/record.schema.json history/record.schema.json",
  "          status=$(head -1 \"$RUNNER_TEMP/new.ndjson\" | node -e \"process.stdin.on('data', d => console.log(JSON.parse(d).status))\")",
  "          echo \"status=$status\" >> \"$GITHUB_OUTPUT\"",
  "          echo \"A1 conformance on AWS S3: **$status**\" >> \"$GITHUB_STEP_SUMMARY\"",
  "      - name: Append to proof-history",
  "        working-directory: history",
  "        env:",
  "          STATUS: ${{ steps.write.outputs.status }}",
  "          TOKEN: ${{ github.token }}",
  "          REPO: ${{ github.repository }}",
  "        run: |",
  "          git config user.name \"filelayer proof\"",
  "          git config user.email \"proof@filelayer.dev\"",
  "          git add records.ndjson record.schema.json",
  "          git commit -q -m \"proof: a1 conformance s3-aws $STATUS\"",
  "          auth=$(printf 'x-access-token:%s' \"$TOKEN\" | base64 -w0)",
  "          git -c \"http.https://github.com/.extraheader=AUTHORIZATION: basic $auth\" push -q \"https://github.com/$REPO.git\" HEAD:refs/heads/proof-history",
  "      - name: A failed battery fails the job",
  "        if: steps.write.outputs.status == 'fail'",
  "        run: |",
  "          echo \"::error title=A1 conformance failed on AWS S3::recorded on proof-history; see the run's 'run-aws' job.\"",
  "          exit 1",
];

/** The lines of a `node --test` run's output that leave the job; proof.yml greps with this exact pattern. */
export const TALLY_LINE = '^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) [0-9.]+$';

/** The tally of a `node --test` run, from TAP ("# pass 3") or spec ("ℹ pass 3") output; null if none. */
export function tallyOf(text) {
  const last = {};
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 2 && /^\d+$/.test(f[f.length - 1])) last[f[f.length - 2]] = Number(f[f.length - 1]);
  }
  if (!('pass' in last)) return null;
  return { pass: last.pass, fail: (last.fail ?? 0) + (last.cancelled ?? 0), skip: (last.skipped ?? 0) + (last.todo ?? 0) };
}

const sameCheck = (a, b) => a.source === b.source && a.ref === b.ref && a.target === b.target && a.kind === b.kind;

/** The records this run adds: its own, and an amendment of the last failure it fixes. */
export function recordsFor({ runnerLog, history, unavailable = false, notRun = false, at, ...run }) {
  const base = { v: 1, id: randomUUID(), amends: null, at, ...run, counts: null, isolation: null, template: null, uptime: null, warnings: [], fixed: null, incident: null, disclosed: null };
  const previous = history.filter((r) => sameCheck(r, base) && r.amends === null && (r.status === 'pass' || r.status === 'fail')).at(-1) ?? null;
  if (unavailable) return [{ ...base, status: 'unavailable' }];
  if (notRun) return [{ ...base, status: 'error', warnings: ['the run did not reach the battery'] }];
  const counts = tallyOf(runnerLog);
  const own = { ...base, counts, status: counts && counts.pass > 0 && counts.fail === 0 ? 'pass' : 'fail' };
  if (!counts) own.warnings.push('the runner printed no tally: it crashed or ran nothing');
  else if (counts.pass === 0) own.warnings.push('the runner passed no test');
  if (counts && previous?.counts) {
    const total = (c) => c.pass + c.fail + c.skip;
    if (total(counts) < total(previous.counts)) own.warnings.push(`fewer tests than the previous run (${total(previous.counts)} -> ${total(counts)})`);
    if (counts.skip > previous.counts.skip) own.warnings.push(`more tests skipped than the previous run (${previous.counts.skip} -> ${counts.skip})`);
  }
  const out = [own];
  const amended = new Set(history.filter((r) => r.amends).map((r) => r.amends));
  if (own.status === 'pass' && previous?.status === 'fail' && !amended.has(previous.id)) {
    out.push({ ...previous, id: randomUUID(), amends: previous.id, fixed: { at, commit: run.commit, version: run.version } });
  }
  return out;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const readHistory = (file) => (file && existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/**
 * What the self-test holds proof.yml to, as [name, true | what was found] pairs, one set per
 * battery job (a job with a step `id: battery`). Until 30 December 2026 these read the one job
 * between "  run:" and "  record:", and so a second battery job (the AWS one, 06's 2342) would
 * have been read as part of the first, or not at all: the rules are the same, now applied to
 * every battery job, and the number of `ran:` outputs is held to the number of battery jobs.
 */
export const workflowChecks = (wf) => {
  const out = [];
  const body = wf.slice(wf.indexOf('\njobs:\n') + '\njobs:\n'.length);
  const heads = [...body.matchAll(/^  ([\w-]+):\n/gm)];
  const jobs = heads.map((m, i) => [m[1], body.slice(m.index, i + 1 < heads.length ? heads[i + 1].index : body.length)]);
  const batteries = jobs.filter(([, t]) => /\n\s+id: battery\n/.test(t));
  out.push(['proof.yml has a battery job', batteries.length > 0 || 'none']);
  // Only a battery that ran to a result counts as run (N136): a cancelled or skipped one is an error.
  // A job with a step `id: live` (the checks after an AWS run) counts as run only if that passed too.
  const ranOf = (t) => /\n\s+id: live\n/.test(t)
    ? "ran: ${{ (steps.battery.outcome == 'success' || steps.battery.outcome == 'failure') && steps.live.outputs.ok == 'true' }}"
    : "ran: ${{ steps.battery.outcome == 'success' || steps.battery.outcome == 'failure' }}";
  const allRan = (wf.match(/^\s+ran: /gm) ?? []).length;
  out.push(['proof.yml has one ran: output per battery job', allRan === batteries.length || `${allRan} ran: for ${batteries.length} battery jobs`]);
  for (const [job, t] of batteries) {
    // Only the tally leaves the job that ran the code (N125).
    out.push([`${job}: uploads the tally, not the runner output`, (/\n {10}path: tally\.txt\n/.test(t) && !/path: runner\.tap/.test(t)) || 'path']);
    const writes = t.split('\n').filter((l) => /tally\.txt/.test(l) && !/^\s*(path:|#)/.test(l));
    out.push([`${job}: writes tally.txt only with the TALLY_LINE filter`, (writes.length === 1 && writes[0].trim() === `grep -E '${TALLY_LINE}' "$RUNNER_TEMP/runner.tap" > tally.txt || true`) || JSON.stringify(writes)]);
    const ran = t.split('\n').filter((l) => /^\s+ran: /.test(l)).map((l) => l.trim());
    out.push([`${job}: counts the battery as run only on a result`, (ran.length === 1 && ran[0] === ranOf(t)) || JSON.stringify(ran)]);
    // The runner's output never reaches the public log (N143). The script is held line for line,
    // not searched for what it must not do: a `cat` of runner.tap would put the whole output back
    // in the log (N153), and an `exit 0` would turn a failing battery into a success (N154), and a
    // list of forbidden commands misses the next one.
    const battery = t.slice(t.indexOf('- name: Conformance battery'), t.indexOf('- name: ', t.indexOf('- name: Conformance battery') + 1));
    const script = battery.slice(battery.indexOf('run: |\n') + 'run: |\n'.length).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    out.push([`${job}: the battery writes its output to a file, logs only the tally and exits with its status`, JSON.stringify(script) === JSON.stringify([
      'status=0',
      'node --test --test-reporter=tap "test/*.test.ts" > "$RUNNER_TEMP/runner.tap" 2>&1 || status=$?',
      `grep -E '${TALLY_LINE}' "$RUNNER_TEMP/runner.tap" || true`,
      'exit $status',
    ]) || JSON.stringify(script)]);
  }
  // A `uses:` under a `- name:` has no dash of its own and counts the same (N156); every action is pinned by commit (N138).
  const uses = [...wf.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].map((m) => m[1]);
  out.push(['every action in proof.yml is pinned by commit', (uses.length > 0 && uses.every((u) => /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/.test(u))) || uses.join(' ')]);
  // The probe's curl prints nothing: its error message names the endpoint's host, which the
  // log does not mask because the secret is the whole URL (N157). One per battery job.
  const curls = wf.split('\n').filter((l) => /\bcurl\b/.test(l) && !/^\s*#/.test(l)).map((l) => l.trim());
  out.push(['the only curl in proof.yml is the silent probe, once per battery job', (curls.length === batteries.length && curls.every((c) => c === 'if curl -s -o /dev/null --max-time 20 "$FILELAYER_TEST_S3_ENDPOINT" 2>/dev/null; then')) || JSON.stringify(curls)]);
  return out;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    const run = { source: 'a1', ref: 'a1-core', commit: 'a'.repeat(40), version: '1.0.0-alpha.2', target: 'r2', kind: 'conformance', log: 'https://github.com/filelayer/filelayer/actions/runs/1', at: '2026-12-17T03:41:00Z' };
    const tap = (p, f, s) => `TAP version 13\n# tests ${p + f + s}\n# pass ${p}\n# fail ${f}\n# skipped ${s}\n`;
    const spec = (p, f, s) => `\u2139 tests ${p + f + s}\n\u2139 pass ${p}\n\u2139 fail ${f}\n\u2139 skipped ${s}\n`;
    let bad = 0;
    let cases = 0;
    const expect = (name, ok, detail = '') => { cases++; if (!ok) { bad++; console.error(`  self-test FAILED: ${name} ${detail}`); } };
    const [p1] = recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [] });
    expect('a clean TAP run is a pass', p1.status === 'pass' && p1.counts.pass === 10 && p1.counts.skip === 1);
    expect('the record meets the schema', problemsOf(p1).length === 0, problemsOf(p1).join('; '));
    expect('spec output is read the same way', recordsFor({ ...run, runnerLog: spec(10, 0, 1), history: [] })[0].counts.pass === 10);
    const [f1] = recordsFor({ ...run, runnerLog: tap(9, 1, 1), history: [p1] });
    expect('a failing test makes a fail', f1.status === 'fail');
    const [c1] = recordsFor({ ...run, runnerLog: 'Error: cannot find module\n', history: [] });
    expect('no tally is a fail, never a missing line', c1.status === 'fail' && c1.counts === null && c1.warnings.length === 1);
    const [z1] = recordsFor({ ...run, runnerLog: tap(0, 0, 3), history: [] });
    expect('a run that passed nothing is a fail', z1.status === 'fail');
    const [u1] = recordsFor({ ...run, runnerLog: '', unavailable: true, history: [] });
    expect('an unanswered store is unavailable', u1.status === 'unavailable' && problemsOf(u1).length === 0);
    const [w1] = recordsFor({ ...run, runnerLog: tap(8, 0, 2), history: [p1] });
    expect('fewer tests and more skips are warned', w1.warnings.length === 2, JSON.stringify(w1.warnings));
    const fixedRun = recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [p1, f1] });
    expect('a pass after a fail amends the fail', fixedRun.length === 2 && fixedRun[1].amends === f1.id && fixedRun[1].fixed.commit === run.commit && problemsOf(fixedRun[1]).length === 0);
    expect('an amended fail is not amended twice', recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [p1, f1, fixedRun[1], fixedRun[0]] }).length === 1);
    // The guard itself (N112): the last own record is still the amended fail, as when the
    // amendment was written and the pass that wrote it is not the last line.
    expect('the guard holds when the fail is still the last own record', recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [p1, f1, fixedRun[1]] }).length === 1);
    expect('a fail after a fail amends nothing', recordsFor({ ...run, runnerLog: tap(9, 1, 1), history: [p1, f1] }).length === 1);
    expect('unavailable after a fail amends nothing', recordsFor({ ...run, runnerLog: '', unavailable: true, history: [p1, f1] }).length === 1);
    expect('a pass after a fail and then an unavailable still amends the fail', recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [p1, f1, u1] }).length === 2);
    const [e1] = recordsFor({ ...run, runnerLog: '', notRun: true, history: [p1] });
    expect('a run that never reached the battery is an error, not a fail', e1.status === 'error' && problemsOf(e1).length === 0);
    expect('a pass after an error amends nothing', recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [p1, e1] }).length === 1);
    expect('a cancelled test makes a fail', recordsFor({ ...run, runnerLog: tap(10, 0, 0) + '# cancelled 1\n', history: [] })[0].status === 'fail');
    expect('as many skips as before is not warned', recordsFor({ ...run, runnerLog: tap(10, 0, 1), history: [p1] })[0].warnings.length === 0);
    const wf = readFileSync(join(ROOT, '.github/workflows/proof.yml'), 'utf8');
    for (const [name, ok] of workflowChecks(wf)) expect(name, ok === true, ok === true ? '' : ok);
    // The checks are seen to fail on their own, each on a copy of the workflow that breaks it.
    const broken = (name, wrong) => expect(`${name} is refused`, workflowChecks(wrong).some(([, ok]) => ok !== true));
    const firstBattery = wf.indexOf("node --test --test-reporter=tap");
    broken('a third ran: output', wf.replace('    outputs:\n', "    outputs:\n      ran: ${{ true }}\n"));
    broken('a battery script of five lines', wf.slice(0, firstBattery) + 'echo more\n          ' + wf.slice(firstBattery));
    broken('a cat of runner.tap after the battery', wf.replace('          exit $status\n', '          cat "$RUNNER_TEMP/runner.tap"\n          exit $status\n'));
    broken('a tally written without the filter', wf.replace(`> tally.txt || true`, '> tally.txt; cat "$RUNNER_TEMP/runner.tap" >> tally.txt'));
    broken('a battery job with no ran: output', wf.replace(/\n\s+ran: [^\n]*/, ''));
    // A second battery job is read on its own: a copy of the first is clean, and the same break in
    // the copy alone is refused.
    // From the job under jobs:, not the run: under defaults: above it.
    const runJob = wf.slice(wf.indexOf('\njobs:\n  run:\n') + '\njobs:\n'.length, wf.indexOf('\n  run-aws:\n') + 1);
    // A function, not a string: the job holds "$'", which a replacement string would expand.
    const two = wf.replace('\n  record:\n', () => '\n' + runJob.replace('  run:\n', '  run-copy:\n') + '  record:\n');
    expect('a second battery job like the first passes', workflowChecks(two).every(([, ok]) => ok === true), JSON.stringify(workflowChecks(two).filter(([, ok]) => ok !== true)));
    const second = two.lastIndexOf('node --test --test-reporter=tap');
    broken('a five-line script in the second battery job only', two.slice(0, second) + 'echo more\n          ' + two.slice(second));
    // The whole workflow is held against the reviewed copy (N170, N173).
    const held = wf.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l && !/^\s*#/.test(l));
    const drift = held.length !== REVIEWED_PROOF_YML.length ? `${REVIEWED_PROOF_YML.length} lines reviewed, ${held.length} found` : (held.find((l, i) => l !== REVIEWED_PROOF_YML[i]) ?? '');
    expect('proof.yml is the reviewed copy', held.length === REVIEWED_PROOF_YML.length && held.every((l, i) => l === REVIEWED_PROOF_YML[i]), drift);
    expect('TALLY_LINE keeps a tally line and drops an assertion', new RegExp(TALLY_LINE).test('# pass 205') && !new RegExp(TALLY_LINE).test('#   actual: https://b.r2.cloudflarestorage.com/x?X-Amz-Credential=AKIA'));
    expect('another target does not count as the previous run', recordsFor({ ...run, target: 's3-aws', runnerLog: tap(10, 0, 1), history: [p1, f1] }).length === 1);
    // The schema refuses, each on its own.
    const refuse = (name, mutate) => { const r = structuredClone(p1); mutate(r); expect(`refuses ${name}`, problemsOf(r).length > 0); };
    refuse('a missing field', (r) => delete r.template);
    refuse('an extra field', (r) => { r.note = 'x'; });
    refuse('an unknown status', (r) => { r.status = 'flaky'; });
    refuse('a short commit', (r) => { r.commit = 'abc1234'; });
    refuse('a local time', (r) => { r.at = '2026-12-17 04:41'; });
    refuse('a negative count', (r) => { r.counts.fail = -1; });
    refuse('a log outside GitHub', (r) => { r.log = 'https://example.com/run'; });
    refuse('a wrong version of the format', (r) => { r.v = 2; });
    // The AWS job's after-run check is held here too, so check:proof-record covers it (06, 2344).
    const live = liveCheckSelfTest();
    cases += live.cases;
    bad += live.bad;
    expect('run-aws runs the after-run check from main on the runner output', wf.includes('run: node main/tools/proof-live-check.mjs --runner-log "$RUNNER_TEMP/runner.tap" --expected-skips main/docs/proof-history/a1-expected-skips.txt --output "$GITHUB_OUTPUT"'));
    if (bad) process.exit(1);
    console.log(`proof-record --self-test: ${cases} cases; the tally, the statuses, the warnings, the amendment and every refusal of the schema.`);
    process.exit(0);
  }

  if (arg('check') !== undefined) {
    const lines = readFileSync(arg('check'), 'utf8').split('\n').filter(Boolean);
    const problems = [];
    const ids = new Set();
    lines.forEach((l, i) => {
      let r;
      try { r = JSON.parse(l); } catch { problems.push(`line ${i + 1} is not JSON`); return; }
      problems.push(...problemsOf(r).map((p) => `line ${i + 1}: ${p}`));
      if (ids.has(r.id)) problems.push(`line ${i + 1}: id ${r.id} is used twice`);
      ids.add(r.id);
      if (r.amends && !ids.has(r.amends)) problems.push(`line ${i + 1}: amends ${r.amends}, which no earlier line is`);
    });
    if (problems.length) { console.error(`proof-record: FAILED\n${problems.map((p) => `  - ${p}`).join('\n')}`); process.exit(1); }
    console.log(`proof-record: ${lines.length} record(s), all valid.`);
    process.exit(0);
  }

  const run = { source: arg('source'), ref: arg('ref'), commit: arg('commit') ?? null, version: arg('version') ?? null, target: arg('target'), kind: arg('kind'), log: arg('log') ?? null, at: arg('at') ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z') };
  const runnerLog = arg('runner-log') && existsSync(arg('runner-log')) ? readFileSync(arg('runner-log'), 'utf8') : '';
  const records = recordsFor({ ...run, runnerLog, history: readHistory(arg('history')), unavailable: process.argv.includes('--unavailable'), notRun: process.argv.includes('--not-run') });
  for (const r of records) {
    const p = problemsOf(r);
    if (p.length) { console.error(`proof-record: refusing to write a record that does not meet the schema:\n${p.map((x) => `  - ${x}`).join('\n')}`); process.exit(1); }
  }
  for (const r of records) console.log(JSON.stringify(r));
}
