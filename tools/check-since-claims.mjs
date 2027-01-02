#!/usr/bin/env node
/**
 * Check every "since 0.X.Y" claim on a published surface against the published
 * tarballs, by installing the version cited and the one published before it.
 *
 *   node tools/check-since-claims.mjs
 *   node tools/check-since-claims.mjs --list
 *
 * Why this exists.
 *
 * `check:versions` says in its own output that historical mentions "are fine
 * and are not checked". It rejects a version AHEAD of package.json, which stops
 * us dating something to a release that does not exist, and that is all. So a
 * claim dated to the wrong past release passes every gate. On 8 October 2026
 * two of the five such claims in `llms.txt` -- the file written specifically so
 * that a model will believe it -- were wrong by two releases: `deliveryFetch`
 * was dated 0.20.0 and shipped in 0.18.0, and the typed error code was dated
 * 0.20.0 and shipped in 0.19.1. They were found by accident, while a blind
 * find-and-replace broke them, and not by anything that runs.
 *
 * "Since V" is two claims, and both are checked:
 *
 *   1. the thing is true in V, and
 *   2. the thing is NOT true in the version published immediately before V.
 *
 * The second one is the one that matters. Dating a feature late passes a
 * presence check against the cited version, every time: `deliveryFetch` was
 * present in 0.20.0, which is exactly why "since 0.20.0" looked fine.
 *
 * Each claim must be declared in CLAIMS below with a probe. Discovery is from
 * the files, so a new "since" sentence fails the build until somebody writes
 * down what it asserts -- the alternative is a hand-written list that silently
 * stops covering the page it was written for.
 *
 * What it cannot check yet, said here so that its silence is not read as a
 * pass. PKG is @filelayer/core, and SINCE reads "since 1.0.0-alpha.6" as
 * "since 1.0.0": it knows neither the `filelayer` package nor a pre-release
 * suffix. On 2 January 2027 that made it read two sentences of
 * packages/a1/CHANGELOG.md, "Since 1.0.0-alpha.6:" and "no release has issued
 * one since 1.0.0-alpha.4", as claims about a @filelayer/core 1.0.0 that does
 * not exist. packages/a1/CHANGELOG.md is now declared below for the reason
 * packages/core/CHANGELOG.md always was. A "since 1.0.0-alpha.N" on any other
 * surface of `filelayer` (its README, llms files, guides) would still be read
 * wrongly: probing against the package a sentence names, with the suffix
 * kept, is the change this gate still needs.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = '@filelayer/core';

/** Surfaces a stranger or an agent reads. Discovery runs over exactly these. */
/**
 * DISCOVERED, not listed, and the list it replaces had a hole that shipped.
 *
 * Sixteen paths were enumerated here. `skills/filelayer-integration/evals/
 * MEASUREMENT.md` was not among them, and on 14 October 2026 a bulk version
 * replace turned its "Added in 0.31.0" into "Added in 0.32.0" -- a false
 * statement about our own history, in a file that SHIPS IN THE TARBALL, and
 * this gate could not see it because nothing had pointed it here. It was found
 * the next day by `tools/bump-version.mjs`, which reports every dated line it
 * declines to touch, on its first run.
 *
 * Registration is not coverage, for the fifth time in this repository's tooling
 * and the second time this week. So the surfaces are every tracked `.md` and
 * `.txt`, minus the ones declared below with a reason.
 */
const NOT_A_SURFACE = new Map([
  // History by construction: every heading dates something on purpose.
  ['packages/core/CHANGELOG.md', 'the changelog IS dated claims; checking them here would re-check every release'],
  ['packages/a1/CHANGELOG.md', 'the changelog IS dated claims; checking them here would re-check every release'],
  ['packages/core/MIGRATIONS.md', 'each entry names the versions it moves between, which is its whole job'],
  // Written for us, not for an adopter, and not shipped.
  ['AGENTS.md', 'instructions to whoever is working on this, not a claim to a reader'],
  ['PUBLISH-RUNBOOK.md', 'an operator procedure; its version mentions are examples in commands'],
  ['CONTRIBUTING.md', 'setup instructions'],
  ['CODE_OF_CONDUCT.md', 'no version claims, and never will have'],
]);

const SURFACES = execFileSync('git', ['ls-files', '-z'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean)
  .filter((f) => /\.(md|txt)$/.test(f))
  .filter((f) => !NOT_A_SURFACE.has(f))
  .sort();

// A declared exemption that no longer names a file is a stale exemption, and a
// stale exemption is how a list quietly stops describing the tree.
for (const [rel, why] of NOT_A_SURFACE) {
  if (!existsSync(join(ROOT, rel))) {
    console.error(
      `check-since-claims: NOT_A_SURFACE names ${rel}, which does not exist.\n` +
        `  Declared reason: ${why}\n` +
        '  Remove the entry, or fix the path.',
    );
    process.exit(2);
  }
}

const SINCE = /\b[Ss]ince\s+`?(\d+\.\d+\.\d+)`?/g;

/**
 * `match` is a literal substring that must appear on the claiming line, and it
 * is how a declaration is tied to a sentence rather than to a version number.
 * Two claims dated to the same release in the same file stay distinguishable.
 *
 * Probes:
 *   export  -- the name is a module export of the installed package
 *   method  -- the name appears in the published type declarations as a method
 *   ships   -- the literal text appears in the named file inside the tarball
 */
const CLAIMS = [
  // -------------------------------------------------------------------------
  // 0.36.0, 20 November 2026: put() into an org nobody created is refused.
  // The probe is the line that makes it true: the named org is resolved with
  // `requireOrg`, which throws `unknown_org`, where 0.35.x created it.
  // -------------------------------------------------------------------------
  {
    match: 'Since 0.36.0 `put({ org })` into an org nobody created is',
    probe: { kind: 'ships', file: 'dist/simple.js', text: '{ id: await this.ids.requireOrg(opts.org), created: false }' },
    note: 'put() refuses an unknown org, in llms.txt.',
  },
  // -------------------------------------------------------------------------
  // 0.37.0: a non-member's put is the same 404 as a missing org (D081). The
  // probe is the throw that makes it true; 0.36.1 threw `forbidden` there.
  // -------------------------------------------------------------------------
  {
    match: 'first with `fl.orgs.create(org, { owner })`. Since 0.37.0 the two answers are',
    probe: { kind: 'ships', file: 'dist/simple.js', text: "throw new FilelayerError('not_found', 'no_membership')" },
    note: 'put() answers a non-member like a missing org, in the integration skill.',
  },
  {
    match: 'one that does not (since 0.37.0, `test/org-existence.test.ts`), and a',
    probe: { kind: 'ships', file: 'dist/simple.js', text: "throw new FilelayerError('not_found', 'no_membership')" },
    note: 'LIMITATIONS 18: the same answer for an org that exists and one that does not.',
  },
  // -------------------------------------------------------------------------
  // 0.38.2: createUpload() and completeUpload() refuse a store that copies on
  // an unsigned x-amz-copy-source (N323). The probe is the prefix the check
  // writes under, which no earlier release has.
  // -------------------------------------------------------------------------
  {
    match: '   upload URL could copy any object your storage key can read. Since 0.38.2,',
    probe: { kind: 'ships', file: 'dist/storage.js', text: "COPY_PROBE_PREFIX = 'filelayer-probe/'" },
    note: 'LIMITATIONS 21: direct upload refused on a store that copies on an unsigned header.',
  },
  // -------------------------------------------------------------------------
  // 0.37.1: the input guard and the membership change by external id.
  // -------------------------------------------------------------------------
  {
    match: '   (since 0.37.1), except:',
    probe: { kind: 'ships', file: 'dist/facade-keys.js', text: "Symbol('filelayer.membershipByExternalId')" },
    note: 'LIMITATIONS 18: setRole/removeMember register the target only once authorized.',
  },
  {
    match: 'whether the org exists. Since 0.37.1 it is not an enumerable property and',
    probe: { kind: 'ships', file: 'dist/errors.js', text: 'enumerable: false' },
    note: 'SEMANTICS 2: FilelayerError.reason is not enumerable and not in toJSON().',
  },
  {
    match: 'input.** Since 0.37.1 every public method declared `async` on `Filelayer`',
    probe: { kind: 'ships', file: 'dist/argument-checks.js', text: 'export function guardInputErrors' },
    note: 'LIMITATIONS 19: the input guard around the core and the facade.',
  },
  {
    match: 'The same holds one level up, for org ids, since 0.37.0.',
    probe: { kind: 'ships', file: 'dist/simple.js', text: "throw new FilelayerError('not_found', 'no_membership')" },
    note: 'put() answers a non-member like a missing org, in SEMANTICS.',
  },
  {
    match: 'before it starts: since 0.36.0 the server checks them at startup and exits',
    probe: { kind: 'ships', file: 'dist/mcp-server.js', text: 'FILELAYER_ORG names an organization that does not exist' },
    note: 'filelayer-mcp refuses to start unseeded, in docs/MCP.md.',
  },
  // -------------------------------------------------------------------------
  // THE SIX THAT THE WIDENED SURFACE LIST FOUND, 15 October 2026.
  //
  // All six are dated claims on surfaces this gate was not pointed at, so none
  // of them had ever been checked against a published tarball. They are
  // declared here with the probe each one actually asserts, rather than being
  // exempted -- an exemption would have been the cheap way to make the gate
  // green and would have left six unverified sentences on shipped pages.
  // -------------------------------------------------------------------------
  {
    match: 'Since `0.16.0`, `sealAuditChain()` writes a row recording',
    // A METHOD, not a top-level export, and my first draft of this probe said
    // export and failed -- correctly. The gate refusing a wrong probe is the
    // same service as it refusing a wrong claim.
    probe: { kind: 'method', name: 'sealAuditChain' },
    note: 'Sealing, on LIMITATIONS entry 11.',
  },
  {
    match: 'Since `0.16.0`, `trimAuditChain()` removes old',
    probe: { kind: 'method', name: 'trimAuditChain' },
    note: 'Trimming, on LIMITATIONS entry 12.',
  },
  {
    // A BEHAVIOURAL claim, so the probe is the shipped code that makes it true
    // rather than an export: `verifyAuditChain` existed before 0.14.0 and still
    // does. What changed is that it stopped loading the whole chain -- "one
    // query, no LIMIT, mapped into an array" -- and reads in pages instead.
    //
    // I guessed `DECLARE` first, on the assumption it used a cursor. It does
    // not; it pages with a keyset. Read the changelog entry rather than guess
    // what made a claim true, which is advice this file now embodies twice.
    match: 'verification has been bounded in memory since `0.14.0`',
    probe: { kind: 'ships', file: 'dist/store.js', text: 'PAGE = 2_000' },
    note: 'Bounded-memory chain verification, on LIMITATIONS entry 12.',
  },
  {
    // ASKED OF THE REGISTRY, not of an installed copy: the attestation is in
    // npm's record of the version, and no file in the tarball says so. The page
    // was first written with 0.35.0; 0.34.2 already carried it (20 December 2026).
    match: 'every version since 0.34.2 carries provenance',
    probe: { kind: 'provenance', name: 'dist.attestations' },
    note: 'Signed provenance on npm, on the trust page. Every later version is checked too.',
  },
  {
    match: 'Since 0.27.0 the read is itself',
    probe: {
      kind: 'ships',
      file: 'test/audit-context.test.ts',
      text: 'records the act of reading the trail, and attributes it',
    },
    note: 'Reading the trail is audited; on the MCP example README.',
  },
  {
    match: 'which since `0.15.0` answers the same question properly',
    probe: { kind: 'export', name: 'schemaStatus' },
    note: 'schemaStatus(db); on the starter README.',
  },
  {
    match: 'The audit read takes a TIME WINDOW',
    // `ships` on the compiled store rather than an export: nothing new is
    // exported, the CHANGE is a field on an existing interface, and the
    // compiled clause is the only artifact that proves the field is wired to
    // SQL rather than merely declared in a type.
    probe: { kind: 'ships', file: 'dist/store.js', text: 'occurred_at >= $' },
    note: 'A half-open time window on the audit read.',
  },
  {
    // The same fact on the Agent Skill, worded for the compliance-screen path.
    match: '**The window is a filter argument**, since `0.31.0`',
    probe: { kind: 'ships', file: 'dist/store.js', text: 'occurred_at >= $' },
    note: 'The same claim as above, on the skill.',
  },
  {
    // The 0.16.0 half of the same sentence, which is what makes the point: the
    // API could delete by time long before it could read by time. Probed
    // against the migration that produced 0.16.0.
    match: 'has taken a `before` instant since 0.16.0',
    probe: {
      kind: 'ships',
      file: 'migrations/011-audit-retention.sql',
      text: 'audit_checkpoint',
    },
    note: 'Audit retention, and its `before` instant, arrived in 0.16.0.',
  },
  {
    // The same two facts as further down, worded for the Agent Skill. Three
    // surfaces now carry each of these -- README, llms.txt and the skill -- and
    // they share no substring because each was written for a different reader,
    // which is why this list has an entry per surface rather than per fact.
    match: 'a read of the trail appends an event too',
    probe: {
      kind: 'ships',
      file: 'test/audit-context.test.ts',
      text: 'records the act of reading the trail, and attributes it',
    },
    note: 'Reading the trail is audited; on the skill, in the audit-growth warning.',
  },
  {
    // One LINE, not one sentence: this check matches per line and the sentence
    // wraps. The first attempt spanned the break and was reported as a dead
    // declaration, which is the rule working on its author.
    match: '`auditReader(db)` since `0.30.0` is what it',
    probe: { kind: 'export', name: 'auditReader' },
    note: 'The audit reader needs no storage adapter; on the skill.',
  },
  {
    match: 'reads the trail with NO storage adapter',
    // An EXPORT probe, which is the right shape here: what changed is that a
    // name became importable without a storage adapter, and `export` is exactly
    // "is this name on the package surface". The behavioural half -- that it
    // still authorizes and still records -- is held by the shipped
    // `test/audit-read.test.ts`, which travels in the tarball.
    probe: { kind: 'export', name: 'auditReader' },
    note: 'The audit trail is readable from a connection alone.',
  },
  {
    // The same claim, worded for a human rather than for an agent in llms.txt.
    // Two entries because the sentences share no substring, which is the honest
    // reason: this check matches text, and the two surfaces were written for
    // different readers.
    //
    // It was on the README until 14 October 2026 and is now in QUICKSTART §4,
    // next to the rest of the audit API. The README was thinned to install,
    // quickstart and delivery, and this check is what noticed the sentence had
    // moved -- a declaration pointing at text that no longer exists fails here
    // rather than silently vouching for nothing.
    match: 'Reading the trail needs a database and nothing else',
    probe: { kind: 'export', name: 'auditReader' },
    note: 'The same claim as above, for a human reader.',
  },
  {
    match: 'audited since 0.27.0, which was the previous reason this was off',
    // A BEHAVIOURAL claim, so it is tied to the shipped test that asserts it
    // rather than to an export. `auditLog()` existed before 0.27.0 and still
    // does; what changed is what it writes, and the only honest probe for that
    // is the assertion itself, which travels in the tarball.
    probe: {
      kind: 'ships',
      file: 'test/audit-context.test.ts',
      text: 'records the act of reading the trail, and attributes it',
    },
    note: 'Reading the audit trail appends an event; closed LIMITATIONS entry 16.',
  },
  {
    match: 'it REFUSES a database that already has the schema',
    probe: { kind: 'ships', file: 'schema.sql', text: 'filelayer_schema_version' },
    note: 'schema.sql stamps a version table and refuses a database that has one.',
  },
  {
    match: 'not idempotent, and since `0.15.0` it refuses rather than',
    probe: { kind: 'ships', file: 'schema.sql', text: 'filelayer_schema_version' },
    note: 'The same claim as above, on the quickstart.',
  },
  {
    match: 'authorize first and then hand the browser a presigned `PUT`',
    probe: { kind: 'method', name: 'createUpload' },
    note: 'Pre-authorized direct upload.',
  },
  {
    match: '`deliveryFetch(fl, { principal })` is the same two routes',
    probe: { kind: 'export', name: 'deliveryFetch' },
    note: 'The WHATWG-runtime handler.',
  },
  {
    match: 'deliberately broken applications, each with exactly one property wrong',
    probe: { kind: 'export', name: 'auditIntegration' },
    note: "The harness that audits the adopter's own integration.",
  },
  {
    match: '`e.code` is the safe field.',
    probe: { kind: 'export', name: 'ERROR_CODES' },
    note: 'The typed code union and the generated catalogue.',
  },
  {
    match: 'is an MCP server over an instance',
    probe: { kind: 'ships', file: 'dist/mcp.js', text: 'registerTool' },
    note: 'The MCP server. Probed as a shipped file rather than an export, because it is a subpath entry and not re-exported from the main one -- on purpose, so that the SDK is not a hard import for everyone.',
  },
  {
    match: 'is a second binary that a client can start on its own',
    probe: { kind: 'ships', file: 'dist/mcp-server.js', text: 'FILELAYER_AS' },
    note: 'The launchable stdio MCP server.',
  },
  {
    match: 'is in the npm tarball',
    probe: { kind: 'ships', file: 'skills/filelayer-integration/SKILL.md', text: 'Adding user files' },
    note: 'The Agent Skill shipping inside the package.',
  },
  {
    match: 'reports whether the bucket serves an UNAUTHENTICATED read',
    probe: { kind: 'ships', file: 'dist/cli.js', text: 'anonymous-read-probe' },
    note: 'The bucket probe in `doctor`.',
  },
  {
    match: 'Both are READ-ONLY and neither applies a migration',
    probe: { kind: 'ships', file: 'dist/cli.js', text: 'filelayer schema status' },
    note: "The CLI. Probed as a shipped file because it is a `bin` target, not an export.",
  },
  {
    match: '**`AsOption` now carries `ip` and `userAgent`**',
    probe: { kind: 'ships', file: 'dist/simple.d.ts', text: 'userAgent?: string' },
    note: 'Audit context on the facade tier.',
  },
];

let failures = 0;
const fail = (what, detail) => {
  failures++;
  console.error(`  FAIL  ${what}\n        ${detail}`);
};

// -----------------------------------------------------------------------------
// Discovery.
// -----------------------------------------------------------------------------
const found = [];
for (const rel of SURFACES) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) {
    console.error(
      `check-since-claims: ${rel} is in the surface list and does not exist. A list\n` +
        'that names a missing file is not checking the file that replaced it.',
    );
    process.exit(2);
  }
  const lines = readFileSync(abs, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(SINCE)) {
      found.push({ file: rel, line: i + 1, version: m[1], text: line });
    }
  });
}

if (found.length === 0) {
  console.error(
    'check-since-claims: no "since <version>" claim found on any surface. That is\n' +
      'almost certainly a broken pattern rather than a repository with no history.',
  );
  process.exit(2);
}

// Tie each occurrence to exactly one declaration.
const work = [];
for (const f of found) {
  const hits = CLAIMS.filter((c) => f.text.includes(c.match));
  if (hits.length === 0) {
    fail(
      `${f.file}:${f.line} dates something to ${f.version} and is not declared`,
      'Add an entry to CLAIMS in this file with a `match` substring from that line\n' +
        '        and a probe saying what the claim asserts. There is no default: an\n' +
        '        undeclared date is an unchecked date.',
    );
    continue;
  }
  if (hits.length > 1) {
    fail(
      `${f.file}:${f.line} matches ${hits.length} declarations`,
      `Ambiguous: ${hits.map((h) => JSON.stringify(h.match)).join(', ')}. Make the\n` +
        '        `match` substrings specific enough to pick one line each.',
    );
    continue;
  }
  work.push({ ...f, claim: hits[0] });
}

const unused = CLAIMS.filter((c) => !work.some((w) => w.claim === c));
for (const c of unused) {
  fail(
    `the declaration ${JSON.stringify(c.match)} matches no line`,
    'It is a check for a sentence that has been edited or deleted. Update or remove it.',
  );
}

if (process.argv.includes('--list')) {
  for (const w of work) {
    console.log(`${w.file}:${w.line}  since ${w.version}  ${w.claim.probe.kind}:` +
      `${w.claim.probe.name ?? w.claim.probe.file}`);
  }
  process.exit(failures > 0 ? 1 : 0);
}

// -----------------------------------------------------------------------------
// The published version list, for "the one before V".
// -----------------------------------------------------------------------------
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

let published;
let records;
try {
  const res = await fetch(`https://registry.npmjs.org/${PKG}`, {
    headers: { accept: 'application/json' },
  });
  records = (await res.json()).versions;
  published = Object.keys(records).sort(cmp);
} catch (e) {
  console.error(
    `check-since-claims: could not read the published version list: ${e.message}\n` +
      'This check cannot run without it, and passing anyway would report a\n' +
      'verification that did not happen.',
  );
  process.exit(2);
}

const localVersion = JSON.parse(
  readFileSync(join(ROOT, 'packages/core/package.json'), 'utf8'),
).version;

const hasProvenance = (version) => Boolean(records[version].dist?.attestations?.provenance);

const installs = new Map();
function install(version) {
  if (installs.has(version)) return installs.get(version);
  const dir = mkdtempSync(join(tmpdir(), `fl-since-${version}-`));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true }));
  execFileSync(
    'npm',
    ['install', `${PKG}@${version}`, '--no-audit', '--no-fund', '--prefer-online'],
    { cwd: dir, encoding: 'utf8', stdio: 'pipe' },
  );
  installs.set(version, join(dir, 'node_modules', PKG));
  return installs.get(version);
}

/** Does the probe hold in this installed copy? */
async function holds(probe, root) {
  if (probe.kind === 'ships') {
    try {
      return readFileSync(join(root, probe.file), 'utf8').includes(probe.text);
    } catch {
      return false;
    }
  }
  if (probe.kind === 'method') {
    const dist = join(root, 'dist');
    if (!existsSync(dist)) return false;
    return readdirSync(dist)
      .filter((f) => f.endsWith('.d.ts'))
      .some((f) => new RegExp(`\\b${probe.name}\\s*\\(`).test(readFileSync(join(dist, f), 'utf8')));
  }
  const mod = await import(join(root, 'dist/index.js'));
  return probe.name in mod;
}

// -----------------------------------------------------------------------------
// Check. One probe per distinct (claim, version) pair; the same sentence on two
// surfaces is one question.
// -----------------------------------------------------------------------------
const seen = new Set();
for (const w of work) {
  const key = `${w.claim.match}@${w.version}`;
  if (seen.has(key)) continue;
  seen.add(key);

  const { probe } = w.claim;
  // "Every version since V" is also a claim about each version after V.
  if (probe.kind === 'provenance') {
    const at = published.indexOf(w.version);
    const without = published.slice(at).filter((v) => !hasProvenance(v));
    if (at < 0 || without.length || (at > 0 && hasProvenance(published[at - 1]))) {
      const first = published.slice(published.findLastIndex((v) => !hasProvenance(v)) + 1)[0];
      fail(
        `${w.file}:${w.line} says every version since ${w.version} carries provenance`,
        `Every version carries it since ${first ?? 'none'}, by npm's own record (dist.attestations).`,
      );
    } else {
      console.log(`  provenance: ${published.length - at} versions from ${w.version} carry it, ${published[at - 1]} does not. Claim holds.`);
    }
    continue;
  }
  const label = `${probe.kind}:${probe.name ?? `${probe.file}/${probe.text}`}`;

  if (!published.includes(w.version)) {
    // The release being prepared is not a wrong claim. `check:versions` already
    // refuses a version ahead of package.json, so a claim dated to the local
    // version and not yet on the registry is a pending publish, and failing
    // here would mean no release could ever document its own new feature. Said
    // out loud rather than skipped silently, because what it means is that this
    // particular claim is unverified until the publish happens -- and then
    // `check:published` is the gate that notices.
    //
    // This is the second time today the same mistake went into a gate: the
    // first version of `check:published` compared the served README against the
    // working tree, which turned every README edit red until a publish.
    // Verifying against the registry is right; punishing unreleased work is
    // not, and the two are easy to conflate.
    if (w.version === localVersion) {
      // UNVERIFIED IS NOT THE SAME AS UNCHECKABLE, and treating them as one
      // let a corrupted date through on 14 October 2026. Preparing 0.32.0 I
      // replaced `0.31.0` with `0.32.0` across every tracked document to move
      // the version stamps -- and swept up two HISTORICAL "since 0.31.0"
      // sentences with them. One was caught, by its declaration no longer
      // matching the text. The other arrived here as a claim dated to the
      // pending version and this branch printed UNVERIFIED and moved on. It had
      // been VERIFIED the run before.
      //
      // The missing question costs one install: if what the claim asserts is
      // ALREADY in the newest published tarball, then the feature did not
      // arrive in the release being prepared, whatever the sentence says. That
      // is decidable now, and it is exactly the shape of a date dragged forward
      // by a bulk edit.
      const newest = published[published.length - 1];
      let already = false;
      if (newest) {
        try {
          already = await holds(probe, install(newest));
        } catch {
          // An install that fails here is not evidence either way, and this
          // check is an extra rather than the gate's purpose.
          already = false;
        }
      }
      if (already) {
        fail(
          `${w.file}:${w.line} dates ${label} to ${w.version}, the release being prepared, ` +
            `but it is ALREADY in ${newest}`,
          'So it did not arrive in this release. Either the date was dragged forward by a\n' +
            '        bulk edit -- which is how this check came to exist -- or the sentence\n' +
            `        describes something older. The honest date is ${newest} or earlier.`,
        );
        continue;
      }
      console.log(
        `  ${label}: dated ${w.version}, which is this checkout's version and is not ` +
          `published yet. UNVERIFIED until it is -- and absent from ${newest ?? 'any release'}, ` +
          'so the date is at least possible.',
      );
      continue;
    }
    fail(
      `${w.file}:${w.line} dates ${label} to ${w.version}, which was never published`,
      `Published: ${published.join(', ')}`,
    );
    continue;
  }

  const idx = published.indexOf(w.version);
  const before = idx > 0 ? published[idx - 1] : null;

  let inCited;
  try {
    inCited = await holds(probe, install(w.version));
  } catch (e) {
    fail(`${w.version} could not be installed or inspected`, String(e.message).slice(0, 200));
    continue;
  }

  if (!inCited) {
    fail(
      `${w.file}:${w.line} says ${label} dates from ${w.version}, and ${w.version} does not have it`,
      'The claim is wrong in the direction a reader notices: they install the\n' +
        '        version you named and the thing is not there.',
    );
    continue;
  }

  if (before === null) {
    console.log(`  ${w.version} is the earliest published version; "since" has nothing before it.`);
    continue;
  }

  let inPrevious;
  try {
    inPrevious = await holds(probe, install(before));
  } catch (e) {
    fail(`${before} could not be installed or inspected`, String(e.message).slice(0, 200));
    continue;
  }

  if (inPrevious) {
    fail(
      `${w.file}:${w.line} says ${label} dates from ${w.version}; ${before} already had it`,
      'This is the failure mode a presence check cannot see: a feature dated LATE\n' +
        '        is present in the version named, so everything looks right. Find the\n' +
        `        first release that has it and date the sentence to that one.`,
    );
  } else {
    console.log(`  ${label}: present in ${w.version}, absent in ${before}. Claim holds.`);
  }
}

for (const dir of installs.values()) {
  rmSync(join(dir, '..', '..'), { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`\ncheck-since-claims: ${failures} failure(s).`);
  process.exit(1);
}
console.log(
  `check-since-claims: clean. ${found.length} dated claim(s) across ${SURFACES.length} ` +
    `surface(s); ${seen.size} checked against the published tarballs.`,
);
