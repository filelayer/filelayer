#!/usr/bin/env node
/**
 * Fail the build if a documented install command does not work.
 *
 *   node tools/check-install-commands.mjs              # check, exit 1 on a hit
 *   node tools/check-install-commands.mjs --list       # every command found
 *   node tools/check-install-commands.mjs --self-test  # the negative control only
 *
 * -----------------------------------------------------------------------------
 * THE DEFECT THIS EXISTS TO PREVENT
 * -----------------------------------------------------------------------------
 *
 * 0.4.0 declared `@electric-sql/pglite` as an optional peer dependency at
 * `^0.3.11`, and told the reader to install it with a command that carried no
 * version at all. The package's `latest` on npm is a 0.5.x release, outside that
 * range. A developer who typed what we wrote could therefore end up with a
 * version the peer range does not admit, and npm refuses the whole tree:
 *
 *   npm error Could not resolve dependency:
 *   npm error peerOptional @electric-sql/pglite@"^0.3.11" from @filelayer/core@0.4.0
 *
 * That is a hard stop in the first minute, reached by following our own
 * instructions. The class of defect -- a documented command that does not run --
 * is invisible to every other check in this repository, because all of them read
 * the software rather than the sentences that tell a stranger how to start it.
 *
 * -----------------------------------------------------------------------------
 * WHAT IS CHECKED
 * -----------------------------------------------------------------------------
 *
 *   1. UNPINNED.   No tracked file contains an install command that names a
 *                  version-constrained package without a version constraint.
 *                  Every occurrence, in prose, in a fenced block, in a CI step,
 *                  in a string literal in the source.
 *
 *   2. RANGE.      Every constraint that IS written must denote exactly the
 *                  range `packages/core/package.json` declares for that package.
 *                  This is a semver comparison of intervals, not a string
 *                  compare, and it is deliberately two-directional: widening the
 *                  peer range without touching the docs fails here, and pinning
 *                  the docs somewhere the peer range does not admit fails here.
 *                  A single constraint may name one line of the declared union;
 *                  a written union must admit exactly what the declared one
 *                  does, read whole up to its closing quote. A range held in a
 *                  shell variable passes only when an earlier line of the same
 *                  file sets it with `node -p` from that field of
 *                  packages/core/package.json. No network, no registry, no install.
 *
 *   3. VERBATIM.   The files a first user actually reads -- @filelayer/core's
 *                  README (packages/core/README.md), the quickstart, and the
 *                  error message in `src/db.ts` -- each
 *                  contain the canonical command, character for character. If
 *                  they cannot agree with each other they cannot be trusted to
 *                  agree with the manifest.
 *
 *   4. MANIFEST.   `packages/core/package.json` still declares the package as an
 *                  OPTIONAL peer, still declares zero runtime dependencies, and
 *                  its own devDependency range sits inside the peer range.
 *
 * `tools/verify-release.mjs` reads `documentedInstallCommand()` from this file
 * and runs THAT STRING in its empty-directory test, rather than a command of its
 * own. A gate that types its own version of the instructions is not testing the
 * instructions.
 *
 * -----------------------------------------------------------------------------
 * THE NEGATIVE CONTROL
 * -----------------------------------------------------------------------------
 *
 * A checker that has never rejected anything is a green tick of unknown value.
 * `runNegativeControl()` feeds the detector a set of commands whose correct
 * classification is known -- including the exact unpinned command 0.4.0 shipped
 * -- and fails if any of them is classified wrongly. It runs on EVERY
 * invocation, before the real scan, so the scan's result is only reported by a
 * detector that has just demonstrated it can say no.
 *
 * Those fixtures are assembled at run time from `PKG` rather than written out as
 * literals. If the broken command appeared verbatim in this file, this file
 * would be a tracked file containing the very thing it forbids.
 *
 * -----------------------------------------------------------------------------
 * KNOWN LIMIT
 * -----------------------------------------------------------------------------
 *
 * Detection is line-based: an install command split across two lines with a
 * backslash continuation is not seen. That shape does not occur here and adding
 * it would trade a real increase in false positives for a hypothetical catch.
 * The limit is written down rather than left to be discovered.
 */

import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CORE_PKG = 'packages/core/package.json';

/**
 * The packages whose install commands must carry a version.
 *
 * `rangeFrom` names the field in packages/core/package.json that is the single
 * source of truth for the range. Nothing in this file hard-codes a version.
 */
// From 0.35.4 PGlite is not a peer dependency at all (an installed optional
// peer is a constraint npm enforces, and it turned the first install into
// ERESOLVE). The supported line is the range the package develops and tests
// against, `devDependencies`, and src/db.ts refuses any other at runtime.
// `bareOk`: from 0.35.4 the recommended command carries no version, because
// npm's latest is inside the supported range. That is not taken on trust:
// check:pglite-install installs the latest beside the tarball and runs it, and
// the CI job "upstream release outside supported range" fails, under that name, if
// the latest leaves the declared range. A written constraint must still fall
// inside the declared range.
const POLICY = [{ pkg: '@electric-sql/pglite', rangeFrom: 'devDependencies', bareOk: true }];

/** The files that must contain the canonical command exactly. Not the root README since
 *  27 December 2026: it is filelayer's, and it no longer tells anyone to install
 *  @filelayer/core or PGlite for it. Requiring the command there kept an install of the
 *  previous library on the page a newcomer reads first. A PGlite command the root README
 *  does carry is still checked against the declared range like any other. */
const VERBATIM_IN = ['packages/core/README.md', 'docs/QUICKSTART.md', 'packages/core/src/db.ts'];

/** Where the canonical command is read from: @filelayer/core's README, the first thing a stranger
 *  installing it opens (on npm). Not the root README since the two split, 24 December 2026. */
const CANONICAL_SOURCE = 'packages/core/README.md';

// -----------------------------------------------------------------------------
// A very small semver: enough for caret, tilde and exact pins, and loud about
// anything else. An unparseable range is a failure, never a pass -- a checker
// that shrugs at input it does not understand is worse than no checker.
// -----------------------------------------------------------------------------

/** `1.2.3` -> [1, 2, 3]. Pre-release and build metadata are dropped. */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * A range as a half-open interval `[min, max)`.
 *
 * Caret on a 0.x version is the case that matters here and the one people get
 * wrong: `^0.3.11` is `>=0.3.11 <0.4.0`, NOT `<1.0.0`. That is precisely why
 * 0.5.8 is outside the declared range.
 */
export function rangeInterval(range) {
  const r = String(range).trim();
  const bare = r.replace(/^[\^~]/, '');
  const v = parseVersion(bare);
  if (!v) return null;
  const [x, y, z] = v;
  if (r.startsWith('^')) {
    if (x > 0) return { min: v, max: [x + 1, 0, 0] };
    if (y > 0) return { min: v, max: [x, y + 1, 0] };
    return { min: v, max: [x, y, z + 1] };
  }
  if (r.startsWith('~')) return { min: v, max: [x, y + 1, 0] };
  return { min: v, max: [x, y, z + 1] }; // an exact pin
}

/**
 * A range that may be a union, `A || B`, as a list of intervals, or null if any
 * part cannot be parsed. From 0.35.4 the PGlite range is `^0.3.11 || ^0.5.8`.
 */
export function rangeIntervals(range) {
  const parts = String(range).split('||').map((x) => x.trim());
  const out = parts.map(rangeInterval);
  return out.length && out.every(Boolean) ? out : null;
}

/** True when every version `a` admits is also admitted by `b`. */
export function rangeSubset(a, b) {
  const ia = rangeIntervals(a);
  const ib = rangeIntervals(b);
  if (!ia || !ib) return false;
  return ia.every((x) => ib.some((y) => cmp(x.min, y.min) >= 0 && cmp(x.max, y.max) <= 0));
}

/** True when the two ranges admit exactly the same versions. */
export function rangeEquivalent(a, b) {
  return rangeSubset(a, b) && rangeSubset(b, a);
}

/** True when a concrete version falls inside a range. */
export function satisfies(version, range) {
  const v = parseVersion(version);
  const is = rangeIntervals(range);
  if (!v || !is) return false;
  return is.some((i) => cmp(v, i.min) >= 0 && cmp(v, i.max) < 0);
}

// -----------------------------------------------------------------------------
// The detector.
// -----------------------------------------------------------------------------

/** An install verb, in the four package managers a reader might be using. */
const VERB = /\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|i)\b/g;

/**
 * Characters that end one shell command and begin another.
 *
 * A backtick is in the list because a Markdown code span is the documentary
 * form of the same boundary: in "`npm install @filelayer/core` also needs
 * `<package>`" the verb and the package name share a line but not a command,
 * and without this the sentence reads as an unversioned install.
 */
const COMMAND_BREAK = /[;&|`]/;

/**
 * A token that cannot be an argument to a package manager: it is prose that
 * happens to sit between a verb and a package name on the same line.
 */
const NOT_AN_ARGUMENT = /[(),!?:*]|\.\.|\.$/;

const reEscape = (x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * True when one of `lines` sets shell variable `name` to the range
 * packages/core/package.json declares for `pkg` in `field`, read with
 * `node -p`: `NAME="$(node -p "require('<...>/packages/core/package.json')
 * .devDependencies['<pkg>']")"`. The path must end in packages/core/package.json
 * and the field must be the policy's own; reading another field, or another
 * manifest, is not the declared range.
 */
export function assignedFromManifest(lines, name, pkg, field) {
  const re = new RegExp(
    `(?:^|[\\s;])${reEscape(name)}="?\\$\\(node -p ["']require\\(` +
      `[^)]*packages/core/package\\.json['"]?\\)` +
      `\\.${reEscape(field)}\\[['"]${reEscape(pkg)}['"]\\]["']\\)`,
  );
  return lines.some((l) => re.test(l));
}

/**
 * Every install command in `text` that names `pkg`.
 *
 * Returns `{ line, command, range }`, where `range` is null when the command
 * carries no version constraint and `command` is the canonical rendering:
 * the verb, the flags in the order they were written, and the package spec in
 * double quotes. Canonicalising rather than slicing the raw text is what lets
 * the same command be recognised inside a fenced block, inside backticks in a
 * sentence, and inside a JavaScript string literal.
 */
export function findInstallCommands(text, pkg, { rangeFrom = 'devDependencies' } = {}) {
  const out = [];
  const lines = String(text).split('\n');
  lines.forEach((line, i) => {
    let at = -1;
    while ((at = line.indexOf(pkg, at + 1)) !== -1) {
      const after = line.slice(at + pkg.length);
      // A subpath import (`.../contrib/pgcrypto`) is not an install target.
      if (after.startsWith('/')) continue;

      // The nearest install verb to the left, with no command break between it
      // and the package name.
      VERB.lastIndex = 0;
      let verb = null;
      for (let m; (m = VERB.exec(line)); ) {
        if (m.index + m[0].length > at) break;
        verb = m;
      }
      if (!verb) continue;
      const between = line.slice(verb.index + verb[0].length, at);
      if (COMMAND_BREAK.test(between)) continue;

      const flags = between
        .split(/\s+/)
        .map((t) => t.replace(/["'`]/g, ''))
        .filter(Boolean);
      if (flags.some((t) => NOT_AN_ARGUMENT.test(t))) continue;

      // The range runs to the closing quote when the spec is quoted, because a
      // union (`"pkg@^0.3.11 || ^0.5.8"`) has spaces in it; reading it up to
      // the first space would check its first part only. Unquoted, a space ends it.
      const quote = line[at - 1] === '"' || line[at - 1] === "'" ? line[at - 1] : null;
      let range = null;
      if (after.startsWith('@')) {
        const end = quote ? after.indexOf(quote) : -1;
        range = end > 0 ? after.slice(1, end).trim() : (/^@([^\s"'`]+)/.exec(after)?.[1] ?? null);
      }
      const spec = range ? `"${pkg}@${range}"` : pkg;

      // A range that is a shell variable (`"pkg@$RANGE"`) is only as good as
      // what was put in it. It counts as the declared range when, and only
      // when, an earlier line of the same file assigns that variable from the
      // manifest's own field with `node -p`. Anything else stays unevaluable.
      const variable = range ? /^\$\{?([A-Za-z_]\w*)\}?$/.exec(range)?.[1] : null;
      const fromManifest = variable ? assignedFromManifest(lines.slice(0, i), variable, pkg, rangeFrom) : false;

      out.push({
        line: i + 1,
        range,
        ...(variable ? { variable, fromManifest } : {}),
        command: [verb[0].replace(/\s+/g, ' '), ...flags, spec].join(' '),
      });
    }
  });
  return out;
}

// -----------------------------------------------------------------------------
// The negative control.
// -----------------------------------------------------------------------------

/**
 * Classify one command the way the checker would, given the declared range.
 * `unpinned` | `wrong-range` | `unparseable-range` | `ok`.
 */
export function classify(found, declaredRange, { bareOk = false } = {}) {
  if (found.range === null) return bareOk ? 'ok' : 'unpinned';
  if (found.variable) return found.fromManifest ? 'ok' : 'unparseable-range';
  if (!rangeIntervals(found.range)) return 'unparseable-range';
  // A written union claims to be the declared range, so it must be exactly
  // that: a part too many, a part in a gap and a part missing all fail.
  if (found.range.includes('||')) return rangeEquivalent(found.range, declaredRange) ? 'ok' : 'wrong-range';
  // A single constraint must admit only versions the declared range admits.
  // The declared range is a union, so a command may pin one of its lines
  // (`^0.3.11`) and still be right.
  return rangeSubset(found.range, declaredRange) ? 'ok' : 'wrong-range';
}

/**
 * Prove the detector rejects what it claims to reject.
 *
 * Every fixture is built from `PKG` at run time, so that this file never itself
 * contains an unpinned install command. Returns a list of failures; empty means
 * the detector behaved.
 */
export function runNegativeControl(pkg, declaredRange, { bareOk = false } = {}) {
  const P = pkg;
  const BARE = bareOk ? 'ok' : 'unpinned';
  const intervals = rangeIntervals(declaredRange);
  if (!intervals) {
    return { failures: [`the declared range "${declaredRange}" is not one this check can parse`], checked: 0 };
  }
  const interval = { min: intervals[0].min, max: intervals[intervals.length - 1].max };
  const parts = String(declaredRange).split('||').map((x) => x.trim());
  // The first version the declared range does NOT admit above it, as a caret
  // range: for `^0.3.11 || ^0.5.8` that is `^0.6.0`.
  const above = '^' + interval.max.join('.');
  // A version in the gap between two lines of a union, when there is one: for
  // `^0.3.11 || ^0.5.8` that is `^0.4.0`, the line nobody tested.
  const gap = intervals.length > 1 ? '^' + intervals[0].max.join('.') : null;
  // An exact pin one version below the floor, when there is one.
  const [x, y, z] = interval.min;
  const below = z > 0 ? `${x}.${y}.${z - 1}` : y > 0 ? `${x}.${y - 1}.0` : x > 0 ? `${x - 1}.0.0` : null;

  const cases = [
    // The exact command 0.4.0 shipped, in the four shapes it was written in.
    // Bare commands are 'ok' only under a policy that allows them, because
    // another gate proves npm's latest is inside the range (bareOk).
    { name: 'the 0.4.0 command, bare', text: `npm install --save-dev ${P}`, expect: BARE },
    { name: 'bare, short flags', text: `npm i -D ${P}`, expect: BARE },
    { name: 'bare, pnpm', text: `pnpm add -D ${P}`, expect: BARE },
    { name: 'bare, yarn', text: `yarn add --dev ${P}`, expect: BARE },
    { name: 'bare, bun', text: `bun add --dev ${P}`, expect: BARE },
    {
      name: 'bare, inside a fenced block',
      text: '```bash\nnpm install --save-dev ' + P + '\n```',
      expect: BARE,
    },
    {
      name: 'bare, inside a sentence in backticks',
      text: 'Then run `npm install --save-dev ' + P + '` and you are done.',
      expect: BARE,
    },
    {
      name: 'bare, inside a JavaScript string literal',
      text: `const cmd = 'npm install --save-dev ${P}';`,
      expect: BARE,
    },
    { name: 'bare, inside a YAML run: step', text: `        run: npm install -D ${P}`, expect: BARE },
    // Pinned, but not where the manifest says. These two ranges are DERIVED
    // from the declared one rather than written down: a control with a
    // hard-coded "wrong" version stops being a control the day that version
    // becomes the right one, and it does so silently.
    { name: 'pinned above the declared range', text: `npm install -D "${P}@${above}"`, expect: 'wrong-range' },
    ...(below ? [{ name: 'pinned below the declared range', text: `npm install -D "${P}@${below}"`, expect: 'wrong-range' }] : []),
    ...(gap ? [{ name: 'pinned to the untested line between the two', text: `npm install -D "${P}@${gap}"`, expect: 'wrong-range' }] : []),
    { name: 'pinned to a dist-tag, not a version', text: `npm install -D "${P}@latest"`, expect: 'unparseable-range' },
    // The declared union written out, wrong in each of the three ways it can
    // be. Before 0.36.1 the detector read a quoted union up to its first space,
    // so all three passed as their first part.
    { name: 'a union with a part too many', text: `npm install -D "${P}@${declaredRange} || ${above}"`, expect: 'wrong-range' },
    ...(gap ? [{ name: 'a union with a part in the gap', text: `npm install -D "${P}@${declaredRange} || ${gap}"`, expect: 'wrong-range' }] : []),
    ...(parts.length >= 3
      ? [{ name: 'a union with a part missing', text: `npm install -D "${P}@${parts.slice(0, -1).join(' || ')}"`, expect: 'wrong-range' }]
      : []),
    { name: 'a union in single quotes, a part too many', text: `npm install -D '${P}@${declaredRange} || ${above}'`, expect: 'wrong-range' },
    // A range held in a shell variable: right only when the variable was read
    // from the manifest's own field.
    {
      name: 'a variable read from the manifest',
      text: `RANGE="$(node -p "require('./packages/core/package.json').devDependencies['${P}']")"\nnpm install -D "${P}@$RANGE"`,
      expect: 'ok',
    },
    { name: 'a variable nobody set', text: `npm install -D "${P}@$RANGE"`, expect: 'unparseable-range' },
    {
      name: 'a variable read from another field',
      text: `RANGE="$(node -p "require('./packages/core/package.json').peerDependencies['${P}']")"\nnpm install -D "${P}@$RANGE"`,
      expect: 'unparseable-range',
    },
    {
      name: 'a variable read from another manifest',
      text: `RANGE="$(node -p "require('./package.json').devDependencies['${P}']")"\nnpm install -D "${P}@$RANGE"`,
      expect: 'unparseable-range',
    },
    {
      name: 'a variable set only after the command',
      text: `npm install -D "${P}@$RANGE"\nRANGE="$(node -p "require('./packages/core/package.json').devDependencies['${P}']")"`,
      expect: 'unparseable-range',
    },
    // The correct command, in the shapes it is written in.
    { name: 'the corrected command', text: `npm install --save-dev "${P}@${declaredRange}"`, expect: 'ok' },
    { name: 'the corrected command, unquoted', text: `npm install --save-dev ${P}@${declaredRange.split(' ')[0]}`, expect: 'ok' },
  ];

  const failures = [];
  for (const c of cases) {
    const found = findInstallCommands(c.text, P);
    if (found.length !== 1) {
      failures.push(`${c.name}: expected 1 command, detector found ${found.length}`);
      continue;
    }
    const got = classify(found[0], declaredRange, { bareOk });
    if (got !== c.expect) failures.push(`${c.name}: expected "${c.expect}", detector said "${got}"`);
  }

  // The other half of a control: text that must NOT be read as an install
  // command. A detector that flags everything is as useless as one that flags
  // nothing, and it is the shape that gets a check deleted.
  const quiet = [
    { name: 'a manifest dependency line', text: `    "${P}": "^0.5.8",` },
    { name: 'an import statement', text: `import { PGlite } from '${P}';`},
    { name: 'a subpath import', text: `import { pgcrypto } from '${P}/contrib/pgcrypto';` },
    { name: 'prose naming the package', text: `The helper needs ${P} and says so.` },
    { name: 'a different command after a break', text: `npm install pg; node -e "require('${P}')"` },
    {
      // The shape that made this control worth writing: one line of prose, an
      // install command for a DIFFERENT package inside a code span, and the
      // package named again later as prose. Read naively it looks unversioned.
      name: 'an unrelated install command earlier in the same line of prose',
      text:
        '- **`npm install @filelayer/core` installs no runtime dependencies.** ' +
        'quickstart() additionally needs `' + P + '`, an optional peer dependency.',
    },
    {
      name: 'prose with the package name in a sentence after a verb',
      text: `To install it you need ${P} present, so npm install will report it.`,
    },
  ];
  for (const c of quiet) {
    const found = findInstallCommands(c.text, P);
    if (found.length !== 0) {
      failures.push(`${c.name}: must not be read as an install command, detector found ${found.length}`);
    }
  }

  return { failures, checked: cases.length + quiet.length };
}

// -----------------------------------------------------------------------------
// Repository state.
// -----------------------------------------------------------------------------

const corePkg = JSON.parse(readFileSync(join(ROOT, CORE_PKG), 'utf8'));

/** The declared range for one policy entry. Throws rather than defaulting. */
function declaredRangeFor(entry) {
  const range = corePkg[entry.rangeFrom]?.[entry.pkg];
  if (!range) {
    throw new Error(
      `${CORE_PKG} declares no "${entry.pkg}" in "${entry.rangeFrom}". ` +
        `That field is the source of truth for the documented install command.`,
    );
  }
  return range;
}

/** Tracked files worth reading: text, not enormous, not vendored. */
function trackedTextFiles() {
  const files = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean)
    .filter((f) => !f.includes('node_modules/'));

  return files.filter((rel) => {
    let st;
    try {
      st = statSync(join(ROOT, rel));
    } catch {
      return false; // deleted in the working tree
    }
    if (!st.isFile() || st.size > 4 * 1024 * 1024) return false;
    return !readFileSync(join(ROOT, rel)).subarray(0, 4096).includes(0);
  });
}

/**
 * The canonical command, read out of the README.
 *
 * Exported because `tools/verify-release.mjs` installs THIS STRING in its
 * empty-directory test. If the README and the gate can drift, the gate is not
 * testing the README.
 */
export function documentedInstallCommand(pkg = POLICY[0].pkg) {
  const text = readFileSync(join(ROOT, CANONICAL_SOURCE), 'utf8');
  const all = findInstallCommands(text, pkg);
  // Under a policy that allows the bare command (see POLICY), it is the
  // canonical one; otherwise only a pinned command counts.
  const bareOk = POLICY.find((e) => e.pkg === pkg)?.bareOk === true;
  const found = all.filter((f) => bareOk || f.range !== null);
  if (found.length === 0) {
    const bare = all.filter((f) => f.range === null);
    throw new Error(
      `${CANONICAL_SOURCE} contains no version-pinned install command for ${pkg}.` +
        (bare.length
          ? `\nIt gives an install command with no version constraint, at ` +
            bare.map((f) => `${CANONICAL_SOURCE}:${f.line}`).join(', ') +
            `:\n  ${bare[0].command}\n` +
            `That is the 0.4.0 defect. Run \`npm run check:install\` for the detail.`
          : ` The release gate reads the command from there; there is nothing to read.`),
    );
  }
  const distinct = [...new Set(found.map((f) => f.command))];
  if (distinct.length > 1) {
    throw new Error(
      `${CANONICAL_SOURCE} gives ${distinct.length} different install commands for ${pkg}:\n` +
        distinct.map((c) => '  ' + c).join('\n'),
    );
  }
  return distinct[0];
}

/** Split a command into argv, honouring one level of quoting. */
export function shellWords(command) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m; (m = re.exec(command)); ) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

// -----------------------------------------------------------------------------
// CLI
// -----------------------------------------------------------------------------

function main(argv) {
  const listOnly = argv.includes('--list');
  const selfTestOnly = argv.includes('--self-test');
  const problems = [];
  const all = [];

  // --- the negative control, first, always ----------------------------------
  let controlled = 0;
  for (const entry of POLICY) {
    const declared = declaredRangeFor(entry);
    const { failures, checked } = runNegativeControl(entry.pkg, declared, { bareOk: entry.bareOk });
    // And the control with bare commands NOT allowed, so the 'unpinned' path
    // is exercised whatever the policy says.
    const strict = runNegativeControl(entry.pkg, declared, { bareOk: false });
    failures.push(...strict.failures);
    controlled += checked;
    if (failures.length) {
      console.error('\ncheck-install-commands: THE DETECTOR IS BROKEN\n');
      console.error(
        'The negative control failed, so nothing this check says about the repository\n' +
          'means anything. Fix findInstallCommands()/classify() before reading further.\n',
      );
      for (const f of failures) console.error('  ' + f);
      console.error('');
      process.exit(2);
    }
  }
  console.log(`check-install-commands: negative control passed (${controlled} cases).`);
  if (selfTestOnly) process.exit(0);

  // --- 1 + 2: every install command in every tracked file -------------------
  const files = trackedTextFiles();
  for (const entry of POLICY) {
    const declared = declaredRangeFor(entry);
    for (const rel of files) {
      const text = readFileSync(join(ROOT, rel), 'utf8');
      if (!text.includes(entry.pkg)) continue;
      for (const found of findInstallCommands(text, entry.pkg)) {
        const verdict = classify(found, declared, { bareOk: entry.bareOk });
        all.push({ rel, ...found, verdict, declared, pkg: entry.pkg });
        if (verdict === 'ok') continue;
        problems.push({
          where: `${rel}:${found.line}`,
          what: found.command,
          why:
            verdict === 'unpinned'
              ? `no version constraint. ${CORE_PKG} declares "${entry.pkg}" at ` +
                `"${declared}" (${entry.rangeFrom}), and the package's "latest" on npm is ` +
                `outside it, so this command can install a version the peer range does not ` +
                `admit and npm then refuses the tree with ERESOLVE.`
              : verdict === 'unparseable-range'
                ? `"${found.range}" is not a version range this check can evaluate. A ` +
                  `dist-tag moves; a documented install command must not.`
                : `pinned at "${found.range}", but ${CORE_PKG} declares "${declared}" ` +
                  `(${entry.rangeFrom}). The two must denote the same versions: if the ` +
                  `supported range moved, this command has to move with it, and if it did ` +
                  `not move, this command is wrong.`,
        });
      }
    }
  }

  if (listOnly) {
    for (const f of all) {
      console.log(`  ${f.verdict.padEnd(18)} ${f.rel}:${f.line}\n${' '.repeat(21)}${f.command}`);
    }
    console.log(`\n${all.length} install command(s) across ${files.length} tracked file(s).`);
    process.exit(problems.length ? 1 : 0);
  }

  // --- 3: the files a first user reads say the same thing --------------------
  let canonical = null;
  try {
    canonical = documentedInstallCommand();
  } catch (e) {
    problems.push({ where: CANONICAL_SOURCE, what: '(no command found)', why: e.message });
  }
  if (canonical) {
    for (const rel of VERBATIM_IN) {
      const text = readFileSync(join(ROOT, rel), 'utf8');
      if (!text.includes(canonical)) {
        problems.push({
          where: rel,
          what: canonical,
          why:
            `does not appear here, character for character. ${CANONICAL_SOURCE}, the ` +
            `quickstart and the error a caller actually sees have to be one instruction; ` +
            `the release gate runs the one in ${CANONICAL_SOURCE}.`,
        });
      }
    }
  }

  // --- 4: the manifest still says what the command assumes -------------------
  const runtimeDeps = Object.keys(corePkg.dependencies ?? {});
  if (runtimeDeps.length) {
    problems.push({
      where: CORE_PKG,
      what: runtimeDeps.join(', '),
      why: 'the package declares runtime dependencies; it is supposed to declare none.',
    });
  }
  for (const entry of POLICY) {
    const declared = declaredRangeFor(entry);
    // It must NOT come back as a peer: an installed optional peer is a range
    // npm enforces, and it made the plain install of both packages ERESOLVE.
    if (corePkg.peerDependencies?.[entry.pkg] || corePkg.peerDependenciesMeta?.[entry.pkg]) {
      problems.push({
        where: CORE_PKG,
        what: entry.pkg,
        why: 'is declared as a peer dependency again. An installed optional peer is a constraint npm enforces: `npm install` of the package with PGlite\'s latest stops with ERESOLVE. The supported line is checked at runtime in src/db.ts instead.',
      });
    }
    const dev = corePkg.devDependencies?.[entry.pkg];
    if (dev && !rangeSubset(dev, declared)) {
      problems.push({
        where: CORE_PKG,
        what: `devDependencies.${entry.pkg} = "${dev}"`,
        why: `is outside the declared ${entry.rangeFrom} range "${declared}", so the suite runs against a version the package does not claim to support.`,
      });
    }
  }

  if (problems.length === 0) {
    const pinned = all.filter((f) => f.verdict === 'ok').length;
    console.log(
      `check-install-commands: clean. ${pinned} install command(s) in ${files.length} ` +
        `tracked file(s), every one bare where the policy allows it or constrained within the declared range.`,
    );
    for (const entry of POLICY) {
      console.log(`  ${entry.pkg}  ${entry.rangeFrom} ${declaredRangeFor(entry)}`);
    }
    if (canonical) console.log(`  documented command: ${canonical}`);
    process.exit(0);
  }

  console.error('\ncheck-install-commands: FAILED\n');
  console.error(
    'A command this repository tells a developer to run does not do what the\n' +
      'manifest says it does. Fix the command, or fix the manifest -- but not\n' +
      'neither, because the first person to follow the instructions finds out.\n',
  );
  for (const p of problems) {
    console.error(`  ${p.where}`);
    console.error(`    ${p.what}`);
    console.error(`      ${p.why}`);
    console.error('');
  }
  console.error(`${problems.length} problem(s).\n`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
