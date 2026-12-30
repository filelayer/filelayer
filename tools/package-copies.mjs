/**
 * THE DECLARED LIST of files that exist twice: at the repository root and
 * inside the npm package.
 *
 * A LIBRARY. Nothing happens at import, and that is the point of the split:
 * `check-package-copies.mjs` is an executable script, so importing the list
 * from it would RUN it -- the same defect `verified-stamp.mjs` was carved out
 * of `stamp-verified.mjs` to fix.
 *
 * The list was inside the checker until 14 October 2026. It moved so that
 * `tools/sync-package-copies.mjs` can WRITE the copies from the same
 * declarations the checker READS -- including the `rewrite` rules, which are
 * the part a human doing it by hand gets wrong. I copied over QUICKSTART's
 * package copy with `cp` that morning and silently destroyed its declared
 * rewrite; the gates caught it, which is the fourth time this quarter they have
 * caught me doing this by hand. A rule in prose that is broken four times is
 * not a rule, it is a note.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const PKG_DIR = 'packages/core';

/**
 * The files that exist at the repository root AND inside the package.
 *
 * `versionStamp` names a regular expression with one capture group that must
 * yield the published version. `null` means the file carries no version and is
 * not expected to. Nothing here hard-codes a version number.
 */
export const COPIES = [
  // README.md IS NOT A COPY SINCE 24 DECEMBER 2026. It was, from the first
  // release: the repository's front page and @filelayer/core's README on npm
  // were one text, with three path rewrites. When the front page moved to the
  // `filelayer` package (1.0), keeping them one would have put another
  // package's install line on @filelayer/core's npm page at its next release.
  // So packages/core/README.md is now its own file, the README of 0.38, and the
  // root README.md is the repository's. Every gate that read README.md for a
  // claim about @filelayer/core now reads packages/core/README.md; the PR that
  // made this change lists them one by one.
  {
    file: 'LICENSE',
    why: 'the licence the package advertises must be the licence it ships',
    versionStamp: null,
  },
  {
    file: 'NOTICE',
    why: 'Apache-2.0 §4(d): the NOTICE travels with the distribution',
    versionStamp: null,
  },
  // skills/filelayer-integration/ (SKILL.md, references/, evals/) WAS HERE until
  // 30 December 2026, ten entries copied from the root into the package. D217
  // moved its one copy to packages/core/skills/filelayer-integration/: the root
  // skills/ is what `npx skills add filelayer/filelayer` installs, and it has to
  // install the skill of the package people install now (`filelayer`), not
  // 0.38's. The package's copy is the only one left, so there is nothing to
  // compare here; it still ships, through "files" in packages/core/package.json.
  {
    file: 'llms.txt',
    why: 'the orientation file for an agent that has only node_modules',
    versionStamp: /\bversion (\d+\.\d+\.\d+)\b/,
  },
  {
    file: 'openapi.json',
    why: 'the machine-readable shape of the API, for the same reader',
    versionStamp: /"version":\s*"(\d+\.\d+\.\d+)"/,
  },
  {
    // AT docs/ ON BOTH SIDES, so the link in llms.txt and the file on disk are
    // the same path as well as the same bytes.
    file: 'docs/QUICKSTART.md',
    why:
      'the install-to-first-file document. An agent integrating this package was ' +
      'told by llms.txt to start here, found it was the one Start-here file not ' +
      'in the tarball, and had to fetch it over the network. Measured 3 October 2026.',
    versionStamp: null,
    // SEMANTICS.md ships at the PACKAGE ROOT and lives at `packages/core/` in
    // the checkout, so the relative link to it cannot be the same string in
    // both copies. Rewritten rather than turned into a URL because this is a
    // document that ships, and the reader this file was written for has an
    // install and no browser. See the note on the example files below.
    rewrite: [['](../packages/core/SEMANTICS.md)', '](../SEMANTICS.md)']],
  },
  {
    file: 'LIMITATIONS.md',
    why:
      'the complete list of what this does not do. It was 117 of the README\'s ' +
      '528 lines until 5 October 2026, when a reader pointed out that reads as ' +
      'fragility rather than candour; moving it must not make it harder to ' +
      'reach, so it ships.',
    versionStamp: /as of\s+`(\d+\.\d+\.\d+)`/,
  },
  {
    file: 'TRUST.md',
    why:
      'the evidence table, and the document the README puts first. It was cited ' +
      'by absolute URL only, so the one reader this project claims to design for ' +
      '-- an install, no browser -- could not reach the numbers that decide ' +
      'whether to depend on this. Found 4 October 2026 by an analyst given only ' +
      'the tarball.',
    versionStamp: /is about it, at\s+version (\d+\.\d+\.\d+)\./,
  },
  {
    file: 'SECURITY.md',
    why: 'how to report a vulnerability, and which versions are supported. A reviewer needs it offline.',
    versionStamp: /pre-1\.0 \(`(\d+\.\d+\.\d+)`\)/,
  },
  {
    file: 'docs/LIVE-S3-TESTS.md',
    why:
      'the CHANGELOG names it three times and `docs/` ships, so a reader who ' +
      'found `docs/` in their install went looking for it and came up empty.',
    versionStamp: null,
  },
  {
    file: 'docs/VERIFY-WHAT-YOU-INSTALLED.md',
    why:
      'the procedure for running the shipped suite against the copy you installed. It has to ' +
      'travel WITH that copy: a reader holding the tarball is exactly the reader who needs it, ' +
      'and until 5 October 2026 the only published remedy was "clone the repository", which ' +
      'verifies something other than what they were sent.',
    versionStamp: null,
  },
  // THE FOUR PAGES THE README SHED on 14 October 2026. Each one is prose a
  // reader used to find in the README, so the tarball has to keep carrying it:
  // an install whose README now says "see docs/MCP.md" and whose `docs/` has no
  // such file is a worse state than the long README it replaced.
  {
    file: 'docs/CLI.md',
    why:
      '`filelayer doctor` is the thing you run when a deployment is wrong, which is exactly ' +
      'the moment you have the install and not the repository.',
    versionStamp: null,
  },
  {
    file: 'docs/AGENT-SKILL.md',
    why:
      'it tells you to copy the skill out of your own node_modules, so it has to be readable ' +
      'from that same node_modules.',
    versionStamp: null,
  },
  {
    file: 'docs/DIRECT-UPLOAD.md',
    why:
      'direct upload is off until the configuration carries a verbatim acknowledgement string, ' +
      'and the page that explains why must ship with the code that refuses.',
    versionStamp: null,
  },
  {
    file: 'docs/MCP.md',
    why:
      'the MCP server ships in the package and its one load-bearing property -- the subject is ' +
      'fixed at construction -- is argued here and nowhere else in the tarball.',
    versionStamp: null,
  },
  {
    file: 'docs/USAGE-REPORT.md',
    why:
      'the usage report is run from an install, by the adopter, and what each field means and ' +
      'that nothing is sent must be readable before the file is shared, without a network.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/deleting-files-and-orphaned-objects.md',
    why: 'the fourth guide: the sweeper deletes on an absence, and a partial answer is an absence.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/deleting-files-and-orphaned-objects.proof.mjs',
    why: 'the script that demonstrates it, both directions.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/README.md',
    why: 'the index. With three guides this is a destination rather than loose files.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/revoking-delegated-access.md',
    why:
      'the sixth guide: whether onward access CAN be revoked is decided by the ' +
      'schema that stores the share, so a reader who meets this after shipping ' +
      'has already lost. It ships for the agent with an install and no browser.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/revoking-delegated-access.proof.mjs',
    why:
      'the script that produced it, including the budget measurement that needs ' +
      'fifty backends and therefore a real PostgreSQL.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/tamper-evident-file-audit.md',
    why:
      'the seventh guide, and the one whose headline claim is a LIMITATION -- ' +
      'replay cannot detect truncation of the most recent events. That belongs ' +
      'in the tarball for the same reason LIMITATIONS.md does.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/tamper-evident-file-audit.proof.mjs',
    why: 'the script that demonstrates the fork, which one backend cannot stage.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/erasing-a-user-with-an-append-only-audit-log.md',
    why:
      'the ninth guide, and the one a reader reaches under time pressure: a ' +
      'regulator has asked and the log will not let the tenant go. That is the ' +
      'worst moment to need a network connection in order to read it.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/erasing-a-user-with-an-append-only-audit-log.proof.mjs',
    why:
      'the script that reproduces the undeletable tenant, the HINT Postgres ' +
      'prints, and the one-word change that turns the refusal into silent ' +
      'orphans.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/background-jobs-for-user-files.md',
    why:
      'the eighth guide: the operational half of a file feature, where every ' +
      'job reports its success as an absence. The reader who needs it is the ' +
      'one with an install and a cron, which is exactly the offline reader.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/background-jobs-for-user-files.proof.mjs',
    why: 'the script, including the data-loss race that needs two backends to stage.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/serving-private-files.md',
    why:
      'the fifth guide: a presigned redirect cannot be revoked before its TTL, ' +
      'and the moment you proxy instead, Range is yours -- including which ranges ' +
      'RFC 9110 lets you ignore with a 200 and which one gets a 416.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/serving-private-files.proof.mjs',
    why: 'the script that produces both tables, with no PostgreSQL server to start.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/multi-tenant-file-access.md',
    why: 'the third guide: RLS filters reads and does not stop a cross-tenant write.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/multi-tenant-file-access.proof.mjs',
    why: 'the script that demonstrates it, against a real PostgreSQL.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/private-file-uploads.md',
    why:
      'the second guide. It is the one where this library is NOT the answer to ' +
      'the main question, which is the point: a guide that only ever concludes ' +
      '"use us" is an advertisement, and nothing cites an advertisement.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/expiring-and-revocable-file-links.proof.mjs',
    why:
      'the script that produced the numbers in the guide beside it. It ships for ' +
      'the same reason the tests do: a measurement nobody can re-run is an ' +
      'assertion with a confident voice.',
    versionStamp: null,
  },
  {
    file: 'docs/guides/expiring-and-revocable-file-links.md',
    why:
      'the first of the guides: the answer to a question whose usual answer is ' +
      'wrong. It ships because the reader we most want is an agent with an ' +
      'install and no browser, and because llms.txt names it.',
    versionStamp: null,
  },
  ...[
    'examples/tier1-avatar/package.json',
    'examples/tier2-user-files/package.json',
    'examples/tier3-org-roles/package.json',
    'examples/vault/package.json',
    'examples/starter/server.ts',
    'examples/starter/verify.mjs',
    'examples/starter/README.md',
    'examples/starter/package.json',
    'examples/starter/.env.example',
    // The Next.js example. Byte-identical with no rewrite, unlike the tier
    // examples below, because it imports `@filelayer/core` by name -- which is
    // what you paste into your own project, and is also why `verify:nextjs`
    // has to install the tarball to run it.
    // The MCP example. Same reasoning as the Next.js one: it imports
    // `@filelayer/core` and `@filelayer/core/mcp` by name, so it is what you
    // paste into your own project.
    // The in-browser demo, what the "Open in StackBlitz" button opens. Same
    // reasoning again: it imports `@filelayer/core` by name and pins the
    // version this package is, so the copy in the tarball is the same file.
    'examples/in-the-browser/README.md',
    'examples/in-the-browser/package.json',
    'examples/in-the-browser/demo.mjs',
    'examples/in-the-browser/.stackblitzrc',
    'examples/mcp/README.md',
    'examples/mcp/package.json',
    'examples/mcp/server.ts',
    'examples/mcp/verify.mjs',
    'examples/nextjs/README.md',
    'examples/nextjs/package.json',
    'examples/nextjs/verify.mjs',
    'examples/nextjs/lib/filelayer.ts',
    'examples/nextjs/app/[...filelayer]/route.ts',
    'examples/nextjs/app/api/files/route.ts',
    'examples/nextjs/app/api/files/[id]/share/route.ts',
  ].map((file) => ({
    file,
    why: 'a runnable example the documentation points at; shipping it is what makes it readable offline',
    versionStamp: null,
  })),

  // THE FOUR FILES THAT CANNOT BE BYTE-IDENTICAL, AND THE ONE LINE THAT DIFFERS.
  //
  // These four import the library by a RELATIVE path, and the two copies sit at
  // different depths, so one path cannot be correct in both places:
  //
  //   examples/tier1-avatar/app.ts                -> ../../packages/core/src/index.ts
  //   packages/core/examples/tier1-avatar/app.ts  -> ../src/index.ts
  //
  // Before 4 October the copies held the root's path verbatim, so from the copy
  // it resolved to `packages/core/packages/core/src/index.ts` and the copies
  // could not be imported at all. Nothing noticed, because the only thing that
  // imported these examples was `test/tiers.test.ts` and
  // `test/vault-example.test.ts` reaching THREE levels up to the root copies --
  // a path that itself escapes the package root in an install, so those 28
  // tests did not run for anyone using the shipped suite either. Two wrong
  // paths that cancelled out in the repository and failed together everywhere
  // else. Found by an outside analyst holding only the published tarball.
  //
  // The tests now import `../examples/`, the copies carry `../src/`, and both
  // resolve in the repository and in an install. The rewrite below is what
  // keeps the rest of these four files verified: it is applied to the root file
  // and the result must match the copy EXACTLY, and the check fails if the
  // pattern is absent from the root -- a rewrite rule that stops applying would
  // otherwise quietly collapse back into byte-identity and pass.
  ...[
    'examples/tier1-avatar/app.ts',
    'examples/tier2-user-files/app.ts',
    'examples/tier3-org-roles/app.ts',
    'examples/vault/server.ts',
  ].map((file) => ({
    file,
    why:
      'a runnable example the documentation points at, and one the shipped test suite ' +
      'imports, so the package copy must resolve the library from the package root',
    versionStamp: null,
    rewrite: [["'../../packages/core/src/index.ts'", "'../../src/index.ts'"]],
  })),
];

/**
 * The other direction: files whose SOURCE is inside a package and whose COPY is
 * at the repository root. `npm run sync:copies` writes the root copy from the
 * package; `npm run check:copies` fails on a one-byte difference, and on either
 * side missing or untracked. Kept apart from COPIES because nothing about the
 * core package (its "files", its version stamps, its prepack) applies to them.
 *
 * Why the package is the source: packages/a1/skills/filelayer/SKILL.md is
 * GENERATED from packages/a1/spec/filelayer.yaml (`npm run generate` there,
 * held by its check:generated). A root source would be overwritten by the next
 * regeneration, or, worse, written back over it.
 */
export const ROOT_COPIES = [
  {
    file: 'skills/filelayer/SKILL.md',
    from: 'packages/a1',
    why:
      'the root skills/ is what `npx skills add filelayer/filelayer` lists and installs (D217): ' +
      'it holds the skill of the package people install now, as that package ships it',
  },
];

/**
 * Files that exist ONLY inside the package and still carry its version stamp.
 * 0.38's skill moved here from the root (D217); while it was a root copy, COPIES
 * held its stamp check, and leaving it out would have stopped checking that the
 * skill names the version it ships in on the day it moved.
 */
export const PACKAGE_STAMPS = [
  { file: 'skills/filelayer-integration/SKILL.md', versionStamp: /describes `@filelayer\/core` version (\d+\.\d+\.\d+)/ },
];
