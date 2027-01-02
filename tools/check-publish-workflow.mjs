#!/usr/bin/env node
/**
 * THE PUBLISH WORKFLOW NEVER PRINTS THE MCP KEY, AND PUBLISHES THE REGISTRY
 * ENTRY ONLY AFTER A SUCCESSFUL npm PUBLISH.
 *
 *     node tools/check-publish-workflow.mjs
 *     node tools/check-publish-workflow.mjs --self-test
 *
 * -----------------------------------------------------------------------------
 * WHY THIS EXISTS
 * -----------------------------------------------------------------------------
 *
 * From 0.35.1 `.github/workflows/publish.yml` holds the private key that proves
 * control of filelayer.dev to the MCP registry (D049), as the environment
 * secret MCP_DNS_PRIVATE_KEY. GitHub masks a secret's exact value in logs, and
 * that is where its protection ends: a `set -x`, an `env` dump, a value piped
 * through `base64`, or a `cat` of a file it was written to all print it in a
 * form the mask does not recognise, and the workflow logs of this repository
 * are public. The key would then let anyone publish a registry entry under our
 * domain that sends MCP clients to whatever package they like.
 *
 * And the order matters for the same reader. An MCP client installs what the
 * registry entry names. An entry published when the npm publish failed names a
 * version that does not exist.
 *
 * -----------------------------------------------------------------------------
 * WHAT IT CHECKS, reading the workflow as text
 * -----------------------------------------------------------------------------
 *
 *   1. `secrets.MCP_DNS_PRIVATE_KEY` appears exactly once, as the value of an
 *      `env:` entry in the `mcp-registry` job, and no other secret is read
 *      anywhere in the file.
 *   2. Every line that names MCP_DNS_PRIVATE_KEY is either that env entry, an
 *      emptiness test, or the `mcp-publisher login dns ... --private-key` line;
 *      nothing echoes, prints, writes, encodes or dumps it, and nothing turns
 *      on shell tracing anywhere in the file.
 *   3. The `mcp-registry` job `needs: publish`, and its `if:` lets a tag push
 *      through only when `needs.publish.result == 'success'`, and a manual run
 *      only when publish was skipped, on main.
 *   4. mcp-publisher is pinned: a version, a sha256, and `sha256sum --check`
 *      before the binary is run.
 *   5. Before the entry is published, the job waits for npm to serve the
 *      version through tools/wait-npm-version.mjs with an explicit
 *      `--timeout-s`: bounded, and not a single ask. A single ask is what failed
 *      on the v0.35.1 release run (npm had not propagated yet); an unbounded
 *      wait would hang a release instead of refusing it.
 *   6. Every action is pinned by commit, not by tag. The publish job holds the
 *      OIDC token npm trusts (id-token: write), and a tag is moved by whoever
 *      controls the action's repository; a commit is not (R6 of the ruleset
 *      review, 17 December 2026). A `uses:` under a `- name:` counts the same.
 *
 *   6. The filelayer package (packages/a1) goes out in two jobs. build-filelayer
 *      has no id-token. publish-filelayer runs in the npm-publish environment,
 *      needs build-filelayer, holds id-token, checks the tag with
 *      tools/check-a1-release-tag.mjs and the tarball's sha256 before it
 *      publishes, installs one exact npm, runs no install, test or build of
 *      its own, and every publish line in it carries --provenance. Every
 *      publish there is `npm stage publish` with npm 11.15.0 or later: a
 *      maintainer approves each version with 2FA before anyone can install
 *      it, and a plain `npm publish` would skip that approval. This rule is
 *      the alarm, not the barrier: the barrier is the trusted publisher on
 *      npm, set to allow staging only. Before it publishes the job checks the
 *      tarball's name is filelayer-<tag version>.tgz and its sha256 and npm
 *      integrity (sha512) are the build job's, and it writes the name, the
 *      sha256 and the integrity to the run summary.
 *   7. Every job that can mint an id-token uses actions pinned by full commit
 *      sha; a moved tag would otherwise run new code with that token.
 *
 * --self-test feeds it a copy of the workflow with each of those broken, one at
 * a time, and requires each to be refused.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(ROOT, '.github', 'workflows', 'publish.yml');
const SECRET = 'MCP_DNS_PRIVATE_KEY';

/** The text of one top-level job, from `  <name>:` to the next job or EOF. */
function jobBlock(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i])) { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}

export function judge(text) {
  const out = [];
  const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

  // 1. One read of the secret, in the mcp-registry job, as an env value.
  const reads = [...code.matchAll(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]);
  if (reads.filter((r) => r === SECRET).length !== 1) out.push(`secrets.${SECRET} is read ${reads.filter((r) => r === SECRET).length} times; exactly once is allowed`);
  for (const r of reads) if (r !== SECRET) out.push(`secrets.${r} is read; this workflow may read no other secret`);
  const mcp = jobBlock(code, 'mcp-registry');
  if (mcp === null) out.push('there is no mcp-registry job');
  else if (!new RegExp(`^\\s+${SECRET}:\\s*\\$\\{\\{\\s*secrets\\.${SECRET}\\s*\\}\\}\\s*$`, 'm').test(mcp)) {
    out.push(`secrets.${SECRET} is not an env entry of the mcp-registry job`);
  }

  // 2. Nothing prints it, and nothing traces.
  if (/\bset\s+-[a-wyz]*x|\bbash\s+-[a-z]*x|\bset\s+-o\s+xtrace/.test(code)) out.push('shell tracing is turned on somewhere; it would print the key');
  for (const line of code.split('\n')) {
    if (!line.includes(SECRET)) continue;
    const t = line.trim();
    const allowed =
      new RegExp(`^${SECRET}:\\s*\\$\\{\\{\\s*secrets\\.${SECRET}\\s*\\}\\}$`).test(t) ||
      new RegExp(`^\\[ -n "\\$${SECRET}" \\] \\|\\| \\{ echo "[^"$]*"; exit 1; \\}$`).test(t) ||
      new RegExp(`^"\\$RUNNER_TEMP/mcp-publisher" login dns .*--private-key "\\$${SECRET}"( >/dev/null)?$`).test(t);
    if (!allowed) out.push(`a line uses ${SECRET} in a way that is not allowed: ${t.slice(0, 120)}`);
  }
  if (/\b(printenv|env\s*$|env\s*\||export\s+-p)\b/m.test(code)) out.push('the environment is dumped somewhere');

  // 3. Order: only after a successful npm publish.
  if (mcp !== null) {
    if (!/^\s+needs:\s*publish\s*$/m.test(mcp)) out.push('the mcp-registry job does not need publish');
    const ifExpr = (/^\s+if:\s*>-?\n((?:\s{6,}.*\n?)+)/m.exec(mcp)?.[1] ?? /^\s+if:\s*(.+)$/m.exec(mcp)?.[1] ?? '').replace(/\s+/g, ' ');
    if (!/github\.event_name == 'push' && needs\.publish\.result == 'success'/.test(ifExpr)) {
      out.push("the mcp-registry job's if: does not require needs.publish.result == 'success' on a tag push");
    }
    if (/github\.event_name == 'workflow_dispatch'/.test(ifExpr) &&
        !/github\.event_name == 'workflow_dispatch' && needs\.publish\.result == 'skipped' && github\.ref == 'refs\/heads\/main'/.test(ifExpr)) {
      out.push("a manual run of the mcp-registry job is not limited to publish skipped, on main");
    }
    if (/\|\|\s*always\(\)|\bif:\s*always\(\)\s*$/m.test(mcp)) out.push('the mcp-registry job can run regardless of the npm publish');
    // 4. Pinned.
    if (!/MCP_PUBLISHER_VERSION:\s*'\d+\.\d+\.\d+'/.test(mcp)) out.push('mcp-publisher has no pinned version');
    if (!/MCP_PUBLISHER_SHA256:\s*'[0-9a-f]{64}'/.test(mcp)) out.push('mcp-publisher has no pinned sha256');
    const check = mcp.indexOf('sha256sum --check');
    const firstRun = mcp.indexOf('"$RUNNER_TEMP/mcp-publisher"');
    if (check < 0) out.push('the mcp-publisher archive is not checked with sha256sum --check');
    else if (firstRun >= 0 && firstRun < check) out.push('mcp-publisher is run before its checksum is checked');
    // 5. A bounded wait for npm, before publishing.
    const wait = /node tools\/wait-npm-version\.mjs "@filelayer\/core" "\$v" --timeout-s \d+/.exec(mcp);
    const publishAt = mcp.indexOf('"$RUNNER_TEMP/mcp-publisher" publish');
    if (!wait) out.push('the mcp-registry job does not wait, a bounded time (--timeout-s), for npm to serve the version');
    else if (publishAt >= 0 && publishAt < wait.index) out.push('the entry is published before npm is seen to serve the version');
  }

  // 6. The filelayer package: build without id-token, publish with provenance after the checks.
  const build = jobBlock(code, 'build-filelayer');
  const pub = jobBlock(code, 'publish-filelayer');
  if (build === null) out.push('there is no build-filelayer job');
  else if (/id-token/.test(build)) out.push('the build-filelayer job can mint an id-token; only the publishing job may');
  if (pub === null) out.push('there is no publish-filelayer job');
  else {
    if (!/^\s+environment:\s*npm-publish\s*$/m.test(pub)) out.push('the publish-filelayer job does not run in the npm-publish environment');
    if (!/^\s+needs:\s*build-filelayer\s*$/m.test(pub)) out.push('the publish-filelayer job does not need build-filelayer');
    if (!/^\s+id-token:\s*write\s*$/m.test(pub)) out.push('the publish-filelayer job has no id-token: write (trusted publishing needs it)');
    const lines = pub.split('\n');
    const publishAt = lines.findIndex((l) => /\bnpm (stage )?publish\b/.test(l) && !/^\s*-?\s*name:/.test(l));
    if (publishAt < 0) out.push('the publish-filelayer job has no npm publish step');
    for (const l of lines) if (/\bnpm (stage )?publish\b/.test(l) && !/^\s*-?\s*name:/.test(l) && !/--provenance\b/.test(l)) out.push(`a publish in publish-filelayer has no --provenance: ${l.trim().slice(0, 100)}`);
    const tagAt = lines.findIndex((l) => /node tools\/check-a1-release-tag\.mjs "\$GITHUB_REF_NAME"/.test(l));
    if (tagAt < 0 || (publishAt >= 0 && tagAt > publishAt)) out.push('the publish-filelayer job does not check the tag before it publishes');
    const shaAt = lines.findIndex((l) => /sha256sum --check/.test(l));
    if (shaAt < 0 || (publishAt >= 0 && shaAt > publishAt)) out.push("the publish-filelayer job does not check the tarball's sha256 before it publishes");
    if (!/npm install -g npm@\d+\.\d+\.\d+\s*$/m.test(pub)) out.push('the publish-filelayer job does not install one exact npm version');
    for (const l of lines) {
      if (/^\s*-?\s*name:/.test(l) || /^\s*#/.test(l)) continue;
      if (/(^|[\s;&|(])(npm|npx|pnpm|yarn|bun)(@\S*)?\s[^\n]*\bpublish\b/.test(l) && !/^\s*(run:\s*)?npm stage publish\s/.test(l)) {
        out.push(`a publish in publish-filelayer is not npm stage publish; each version waits for a maintainer's 2FA approval: ${l.trim().slice(0, 100)}`);
      }
    }
    const pinned = /npm install -g npm@(\d+)\.(\d+)\.(\d+)\s*$/m.exec(pub);
    if (pinned && (Number(pinned[1]) < 11 || (Number(pinned[1]) === 11 && Number(pinned[2]) < 15))) {
      out.push(`the publish-filelayer job pins npm ${pinned[1]}.${pinned[2]}.${pinned[3]}; npm stage publish needs 11.15.0 or later`);
    }
    const nameAt = lines.findIndex((l) => l.includes('[ "$TARBALL" = "filelayer-${GITHUB_REF_NAME#filelayer-v}.tgz" ]'));
    if (nameAt < 0 || (publishAt >= 0 && nameAt > publishAt)) out.push('the publish-filelayer job does not check, before it publishes, that the tarball is filelayer-<tag version>.tgz');
    const summary = /\{\n((?:.*\n)*?)\s*\}\s*>>\s*"\$GITHUB_STEP_SUMMARY"/.exec(pub);
    if (!summary || !/\$TARBALL/.test(summary[1]) || !/\$SHA256/.test(summary[1]) || !/\$INTEGRITY/.test(summary[1])) out.push("the publish-filelayer job does not write the checked tarball name, sha256 and integrity to the run summary");
    const intAt = lines.findIndex((l) => /\[ "\$got" = "\$INTEGRITY" \]/.test(l));
    if (intAt < 0 || (publishAt >= 0 && intAt > publishAt)) out.push("the publish-filelayer job does not check the tarball's npm integrity (sha512) before it publishes");
    if (/\bnpm (ci|install(?! -g npm@)|test|run)\b/.test(pub)) out.push('the publish-filelayer job installs, tests or builds; that belongs in build-filelayer, without id-token');
  }

  // 7. Actions pinned by full sha in every job that can mint an id-token.
  const jobNames = [...code.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gm)].map((m) => m[1]);
  for (const name of jobNames) {
    const block = jobBlock(code, name);
    if (!block || !/^\s+id-token:\s*write\s*$/m.test(block)) continue;
    for (const m of block.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/-]+@[0-9a-f]{40}$/.test(m[1])) out.push(`the ${name} job can mint an id-token and uses ${m[1]}, which is not pinned by full commit sha`);
    }
  }

  // 8. Every action pinned by commit, in every job: this workflow holds the publishing credential.
  for (const m of code.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) {
    if (!/^[\w.-]+\/[\w.\/-]+@[0-9a-f]{40}$/.test(m[1])) out.push(`${m[1]} is not pinned by commit; this workflow holds the publishing credential`);
  }
  return out;
}

if (process.argv.includes('--self-test')) {
  const real = readFileSync(FILE, 'utf8');
  const login = `"$RUNNER_TEMP/mcp-publisher" login dns --algorithm ecdsap384 --domain filelayer.dev --private-key "$${SECRET}" >/dev/null`;
  const cases = [
    ['an echo of the key', real.replace(login, `echo "$${SECRET}"\n          ${login}`)],
    ['the key piped through base64', real.replace(login, `printf %s "$${SECRET}" | base64\n          ${login}`)],
    ['shell tracing', real.replace(login, `set -x\n          ${login}`)],
    ['the secret read a second time', real.replace('      - name: Publish the entry', `      - name: Publish the entry\n        env:\n          K: \${{ secrets.${SECRET} }}`)],
    ['another secret read', real.replace('NODE_AUTH_TOKEN:-}', 'NODE_AUTH_TOKEN:-}${{ secrets.NPM_TOKEN }}')],
    ['needs: publish removed', real.replace('    needs: publish\n', '')],
    ['success no longer required', real.replace("needs.publish.result == 'success'", "needs.publish.result != 'cancelled'")],
    ['a manual run allowed off main', real.replace(" && github.ref == 'refs/heads/main'", '')],
    ['the checksum check removed', real.replace(/\n.*sha256sum --check --strict/, '')],
    ['the npm wait replaced by a single ask', real.replace(/node tools\/wait-npm-version\.mjs "@filelayer\/core" "\$v"[^\n]*/, 'npm view "@filelayer/core@$v" version | grep -qx "$v"')],
    ['the npm wait with no bound', real.replace(/ --timeout-s \d+/, '')],
    ['an action back on its tag', real.replace(/actions\/checkout@[0-9a-f]{40}/, 'actions/checkout@v7')],
    ['an action by tag under a name', real.replace('      - name: Publish the entry', '      - name: Extra\n        uses: actions/cache@v4\n      - name: Publish the entry')],
    ['filelayer published without --provenance', real.replace(/(npm stage publish "\$RUNNER_TEMP\/pkg\/\$TARBALL") --provenance/, '$1')],
    ['filelayer published outside the npm-publish environment', real.replace(/(  publish-filelayer:[\s\S]*?)\n    environment: npm-publish/, '$1')],
    ['an id-token in the filelayer build job', real.replace(/(  build-filelayer:[\s\S]*?    permissions:\n      contents: read\n)/, '$1      id-token: write\n')],
    ['the filelayer tag not checked before publishing', real.replace(/(  publish-filelayer:[\s\S]*?)\n *node tools\/check-a1-release-tag\.mjs "\$GITHUB_REF_NAME"[^\n]*/, '$1')],
    ['the filelayer tarball not checked', real.replace(/\n *echo "\$SHA256  \$RUNNER_TEMP\/pkg\/\$TARBALL" \| sha256sum --check --strict/, '')],
    ['npm not pinned in the filelayer publish job', real.replace('npm install -g npm@11.18.0', 'npm install -g npm@^11.15.0')],
    ['filelayer published with npm publish instead of npm stage publish', real.replace('npm stage publish "$RUNNER_TEMP/pkg/$TARBALL"', 'npm publish "$RUNNER_TEMP/pkg/$TARBALL"')],
    ['filelayer published through npx', real.replace('npm stage publish "$RUNNER_TEMP/pkg/$TARBALL"', 'npx npm@11 publish "$RUNNER_TEMP/pkg/$TARBALL"')],
    ['npm pinned below 11.15.0 in the filelayer publish job', real.replace('npm install -g npm@11.18.0', 'npm install -g npm@11.14.1')],
    ['a mutable tag in the filelayer publish job', real.replace(/(  publish-filelayer:[\s\S]*?)actions\/checkout@[0-9a-f]{40}/, '$1actions/checkout@v7')],
    ['a mutable tag in the core publish job', real.replace(/(  publish:[\s\S]*?)actions\/setup-node@[0-9a-f]{40}/, '$1actions/setup-node@v7')],
    ['a short sha in the filelayer publish job', real.replace(/(  publish-filelayer:[\s\S]*?actions\/download-artifact@)([0-9a-f]{12})[0-9a-f]{28}/, '$1$2')],
    ['the filelayer tarball name not checked', real.replace(/\n *\[ "\$TARBALL" = "filelayer-\$\{GITHUB_REF_NAME#filelayer-v\}\.tgz" \][^\n]*/, '')],
    ['the checked tarball and sha256 not in the run summary', real.replace(/\} >> "\$GITHUB_STEP_SUMMARY"/, '} > /dev/null')],
    ['the integrity not in the run summary', real.replace(/\n *echo "- integrity: [^\n]*/, '')],
    ['the integrity not checked', real.replace(/\n *\[ "\$got" = "\$INTEGRITY" \][^\n]*/, '')],
    ['an install in the filelayer publish job', real.replace(/(      - name: npm 11\.18\.0 exactly, and no npm token\n        run: \|\n)/, '$1          npm ci\n')],
  ];
  let bad = 0;
  for (const [name, text] of cases) {
    const refused = text !== real && judge(text).length > 0;
    if (!refused) bad++;
    console.log(`  ${refused ? 'ok  ' : 'FAIL'} ${name} is refused`);
  }
  const clean = judge(real).length === 0;
  if (!clean) bad++;
  console.log(`  ${clean ? 'ok  ' : 'FAIL'} the real workflow passes`);
  console.log(`check-publish-workflow --self-test: ${cases.length + 1 - bad}/${cases.length + 1} controls behaved`);
  process.exit(bad === 0 ? 0 : 1);
}

const problems = judge(readFileSync(FILE, 'utf8'));
if (problems.length) {
  console.error('check-publish-workflow: FAILED\n');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`check-publish-workflow: clean. ${SECRET} is read once, never printed, and the MCP entry is published only after a successful npm publish, by a pinned and checksummed mcp-publisher, once npm is seen serving the version (a bounded wait); filelayer is built without id-token and staged with provenance after its tag and tarball checks.`);
