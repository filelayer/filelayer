# Working in this repository

Read this before changing anything here. It is short on purpose.

**If you are not changing this repository — if you are integrating Filelayer
into an application — this is the wrong file.** Read
[`llms.txt`](llms.txt) instead: it is written for exactly that, it is ordered by
what you need to get right, and it ships inside the npm tarball so you can read
it from `node_modules/@filelayer/core/llms.txt` with no network.

---

## The one command

```bash
npm run bootstrap     # once: npm ci inside packages/core
npm run verify        # everything. ~6 minutes.
```

`npm run verify` is the whole contract: the test suite plus every gate in this
repository — `node tools/verify-stepwise.mjs --list` prints them. CI runs
the same thing, so a green `verify` locally is a green CI, and there is no
second list of things to remember.

If you are iterating, or if your environment will not let one command run for
six minutes, do not hand-pick gates:

```
node tools/verify-stepwise.mjs          # every step of `verify`, one at a time
node tools/verify-stepwise.mjs --list   # which have passed, which have not
```

It discovers the steps by parsing `verify`, so there is no list to keep in
agreement, it remembers results against the working tree's hash so you can
resume across several short runs, and a step that exceeds its time budget is
reported **UNRUN** rather than counted as a pass.

`check:suite-install` is the slowest and has now caught four defects nothing
else did, every one of them an assumption about the development environment
that does not hold in a clean install. It builds the environment a stranger
gets -- the tarball, nothing else installed, `package.json` replaced with a
stub -- and you can keep it:

```
node tools/check-suite-runs-from-install.mjs --keep
```

It prints the path on stderr. Running one test file in there takes forty
seconds instead of five minutes, and it is where a test that quietly depends on
a devDependency, on a `version` field, or on an optional peer being present
will fail. Reach for it the moment you add a test that spawns something or
reads a file.

Both of those matter because both have gone wrong. Running a hand-typed list of
the quick `check:*` gates leaves out the ones not named `check:` anything:
eighteen passed, `typecheck` was not among them, and CI failed on `typecheck`
across three Node versions. And `check:suite-install` takes five minutes, so it
has twice been the only unrun gate on a commit that CI then rejected — once for
a real defect. **A gate you could not run is not a gate that passed**, and
saying which ones you could not run is part of saying you are done.

## Check the credential FIRST, not last -- but only when you are PUBLISHING

```
npm whoami && npm run verify:release        # before a publish
npm run verify                              # before a push, see below
```

The first version of this section put `npm whoami` in front of every `verify`,
and the first time that fired it blocked a `git push` -- which does not need an
npm session at all. A guard that stops work it has no business stopping is a
guard somebody deletes. The credential check belongs in front of the PUBLISH
sequence and nowhere else; the read-only registry gates (`check:published`,
`check:since`, `check:mcp-live`) need no session either.

`npm whoami` costs a second. The npm session expired on two consecutive days in
October 2026, and both times the only step in a release that fails on
authentication is the IRREVERSIBLE one -- `npm publish` -- which arrives after
six minutes of `verify` and two of `verify:release`. The second time it failed
with `404 Not Found` on the PUT rather than a 401, because npm answers 404 to an
unauthenticated publish so as not to reveal whether a package exists, which
reads as "the package is gone" and is not.

Put the cheap check that can fail in front of the expensive work, not behind it.

## A release note is read by strangers, so write its first paragraph for one

A search measurement run on 16 October 2026 looked for this project and got
ten results: the repository, and **nine release pages**. Not the website, which
has eight pages, six rendered guides, a sitemap and JSON-LD and did not appear
at all.

So the release notes are the most-read documents this project has, and they are
written as a changelog — for somebody who already knows what Filelayer is and
wants to know what changed. The people and crawlers reading them do not know.

**The first paragraph of a release note has to make sense cold.** One sentence
on what the thing is, before the first sentence about what moved in it. The rest
can stay exactly as it is: the defect, the reasoning, the measurement. That part
is why anybody trusts the changelog.

This is not an instruction to market in a changelog. It is an instruction to
stop assuming context the reader does not have, which is the same rule the rest
of this file applies to everything else.

## How a change reaches `main`

`main` accepts no push. A ruleset on it requires a pull request and the CI
checks, and allows no bypass, no force-push and no deletion. Merging is what
makes a commit public, so it is the step a human takes: only the maintainer
merges, in GitHub. An agent working in this repository proposes a change this
way:

1. Commit on a branch of your own, named `<who>/<topic>` (an agent working in
   a named role uses its role as `<who>`).
2. `npm run verify` is green in a clean clone of that branch's head. Say which
   sha it ran on and its exit code.
3. Push the branch over HTTPS with the token in `.env.github-push` at the
   repository root (the token alone, ignored by git). It goes to git through a
   credential helper that reads the file, so it never appears in a URL, a
   command line, an environment listing or any output:

   ```
   git -c credential.helper= -c credential.helper='!f() { echo username=x-access-token; printf "password=%s\n" "$(tr -d "\r\n" < .env.github-push)"; }; f' push https://github.com/filelayer/filelayer.git "HEAD:refs/heads/<who>/<topic>"
   ```

   Never print, copy, log, commit or move that file or any part of it. Not
   its first characters either: a prefix is part of the secret.
   The visible field of a Filelayer API key is an identifier the API shows by
   design and is not covered by this rule; the key itself is.
4. Open a pull request against `main` with `gh pr create`. If any of its
   commits touches `.github/workflows/`, the description says so on its own
   line: `this PR changes CI: <what>`. CI holds the live-storage secrets, and
   a workflow change is the one way a change could expose them. Without that
   line, the pull request is not ready for review.
5. Stop there. Never push to `main`, never run `gh pr merge`, never turn on
   auto-merge and never add a pull request to the merge queue. Never approve a
   pending deployment of `npm-publish` (in GitHub, with `gh run` or `gh api`):
   only the maintainer approves; an agent's `gh` session is the maintainer's
   account. The maintainer merges, or asks for changes, in GitHub.

Never force-push, and never push to a branch other than your own or to another
repository. A rejected push stops the work and is reported, not retried
another way.

### How a release happens

A release starts with a tag, and publishes only when the maintainer approves
it in GitHub. Show the maintainer the
version, the CHANGELOG headline and the tarball's file count
(`npm pack --dry-run` in `packages/core`), wait for **ok publish** for that
version, then push the tag `vX.Y.Z` with the same credential helper as a
branch:

```
git tag -a vX.Y.Z -m "@filelayer/core X.Y.Z"
git -c credential.helper= -c credential.helper='!f() { echo username=x-access-token; printf "password=%s\n" "$(tr -d "\r\n" < .env.github-push)"; }; f' push https://github.com/filelayer/filelayer.git refs/tags/vX.Y.Z
```

`.github/workflows/publish.yml` refuses a tag that does not name the version in
`packages/core/package.json` or does not point at a commit on `main`, runs both
verification chains, and publishes with npm trusted publishing. Both of its
jobs run in the `npm-publish` environment, which waits, after the gates, for
the maintainer to approve the deployment in GitHub, with no bypass for
administrators: a pushed tag on its own publishes nothing. Never approve a
pending deployment of `npm-publish` (in GitHub, with `gh run` or `gh api`):
only the maintainer approves, and an agent's `gh` session is the maintainer's
account. Its `mcp-registry` job then publishes the MCP registry entry for the same version,
only if the npm publish succeeded. To publish the entry alone for the version
`main` carries (a catch-up), run the workflow by hand on `main`, after an
"ok publish" for that:

```
gh workflow run publish.yml --ref main
```

(or the GitHub UI: Actions, Publish, Run workflow, branch main). Nobody runs
`npm publish` by hand and no npm token exists. Moving the `alpha` dist-tag is
manual and stays with the maintainer.

### And verify BEFORE you push

That order, not the other one. `git push && npm run verify` reads as a safe
chain and is not one: it publishes first and objects afterwards, so a failing
gate leaves a red commit on `main` that nothing can take back. It put one
there for twenty-eight minutes on 14 October 2026, and the commands handed over
that day were written the wrong way round three times in a row -- not copied
from anywhere, just typed in the order the work happened in.

Put the irreversible step last, always: this is the same shape as
`npm run verify` ending in a stamp that `prepublishOnly` refuses to publish
without.

---

## Five things that will fail the build if you do not know them

1. **`web/guides/*.html` is generated. Never hand-edit it.** It is rendered from
   `docs/guides/*.md` by `tools/build-guides.mjs`, and `npm run check:guides`
   re-renders in memory and fails on a one-byte difference. Edit the markdown,
   then run `node tools/build-guides.mjs`.

2. **Some files exist twice. Run `npm run sync:copies` — never `cp`.** The npm
   package ships its own copies of the README, the guides, `llms.txt` and 55
   others under `packages/core/`, and `npm run check:copies` compares them.

   **Most are byte-identical and a few must NOT be.** `docs/QUICKSTART.md`
   links to `SEMANTICS.md`, which lives at `packages/core/SEMANTICS.md` here
   and at the package root in the tarball, so the package copy carries a
   declared rewrite. A `cp` destroys it, the two files then compare equal, and
   the link is broken for a reader with an install and no browser.
   `sync:copies` writes every copy from the same declarations in
   `tools/package-copies.mjs` that the gate reads, so it cannot forget a
   rewrite. This paragraph said "change one, copy it to the other" until
   14 October 2026 and was broken four times in a quarter; prose lost to
   muscle memory, so the rule is a command now.

3. **Code blocks in the documentation are executed.** Every ` ```ts ` block in
   `README.md`, `docs/QUICKSTART.md` and `docs/guides/*.md` is run by
   `npm run check:docs` against the real library. A sample that stops working
   fails the build rather than quietly becoming untrue. To exempt one, put
   `<!-- doccheck: skip reason="..." -->` above it; the reason appears in the
   summary, so the cost of skipping stays visible.

4. **A number stated in a public file is checked against the thing it counts.**
   Test totals, suite counts, the version, how many checks the starter runs:
   `npm run check:versions` reads the measured value and compares. Do not update
   a published figure by hand to make a gate pass — re-measure, or the figure
   was wrong.

5. **The repository root is deny-by-default.** `.gitignore` starts with `/*` and
   names every public file. Adding a file at the root means adding one `!` line
   there, in the same commit. That friction is deliberate: this repository is
   the product, and anything not named is treated as working material that does
   not ship.

---

## What this project is unusually strict about

Six rules account for most review comments here, and they are worth
internalising rather than rediscovering.

**A document that is wrong is worse than no document.** The reader trusted it
enough to paste it. If you change behaviour, the pages that describe it change
in the same commit, and a stale sentence is a defect with the same standing as
a failing test.

**Registration is not coverage.** A checker pointed at a hand-written list of
files does not check the file somebody added yesterday, and it reports success
while doing so. Prefer discovering what exists over enumerating it; where a list
really is better, make the list prove it is complete. The checker that enforces
the register in this very file was itself the example: its list of scanned files
was hand-written, so `skills/` and this page were both public and both unscanned,
and it printed `clean` the whole time.

The same rule applies to measurements, where it is easier to miss because the
output is a number rather than the word `clean`. **A test set written from a
document cannot discover what that document omits.** The skill's `description`
was measured over 26 requests and scored 26/26, and that result was then used
for three days to justify leaving an undescribed capability undescribed — but
every request in the set had been derived from the cases the description already
claimed, so no possible outcome of that run could have spoken to the omission.
A score of 26/26 and a score of 0/26 would have been equally silent about it.
When a measurement is used to defend a decision, check that the decision was one
the measurement could have gone against.

**Verify against the published artifact, not the checkout.** A tarball packed
locally proves the working tree is coherent and proves nothing about what a
stranger receives. `npm install @filelayer/core` served a release four versions
behind for two days while every gate was green, because all of them packed this
checkout and none had ever run the command the README prints. The same mistake
at the feature level: the README, llms.txt and a changelog entry all said
"eight tools by default" over a list of seven, and the number could only be read
honestly by installing the published package and asking the server.

**A gate asks one of two questions, and only one of them has an answer before a
publish.** "Is the published state coherent?" is always answerable. "Does this
checkout match what is published?" has no answer while the release is being
prepared, and a gate that conflates them makes every release commit unable to
pass — which is how a suite stops being believed. This went wrong three times in
one day: `check:published` first compared the served README against the working
tree, turning every README edit red until a publish; `check:since` tried to
install the version being prepared; and `check:published` again, comparing the
installed version against this checkout's. Verifying against the registry is
right. Making unreleased work look like a defect is not. When a check cannot be
answered yet, say UNVERIFIED in the output and never print a summary claiming
you checked something you skipped.

**`git add -A` BEFORE `npm run verify`, not after.** Several gates here read
the TRACKED set rather than the filesystem, on purpose: an untracked file is
invisible to a clean checkout and to every reader, so a document that only
exists on your disk is a dead reference for everybody else. The consequence is
easy to meet and confusing when you do. A file you have just created is
invisible to those gates until it is staged, so a green `verify` followed by
`git add -A && git commit` can produce a commit that fails the same gates on the
next run. That happened on 12 October 2026: a `cp` with no guard left a stray
copy of ARCHITECTURE-PROGRESSIVE.md under packages/core, the battery ran before
staging
and reported clean, and `check:language`'s coverage assertion caught it only
once the commit had made it tracked -- during a release preflight.

**Say what it does not do.** [`LIMITATIONS.md`](LIMITATIONS.md) is a real
document and it is not marketing copy with the edges filed off. If you ship a
capability with a hole in it, the hole goes in that file in the same commit. If
you remove an entry, it is because the limitation is gone, not because the list
got long.

---

## Where things are

| | |
|---|---|
| the library | `packages/core/src/` |
| the schema | `packages/core/schema.sql`, migrations in `packages/core/migrations/` |
| the suite | `packages/core/test/` — TypeScript, run directly by `node --test` |
| the gates | `tools/check-*.mjs` — each one's header says what defect it exists for |
| the guides | `docs/guides/*.md` with a `*.proof.mjs` beside most of them |
| the site | `web/` — served exactly as committed; nothing builds it |
| runnable examples | `examples/`, driven by `npm run example:*` from the root |

Every gate in `tools/` opens with a comment explaining the specific thing that
went wrong and made it necessary. If you are about to argue with a gate, read
its header first — the answer is usually there, and it is usually a defect this
project already shipped once.

---

## Things that need a human

Do not do these on your own initiative: ask.

- pushing a release tag without an "ok publish" for that version
- `npm publish` by hand, `npm deprecate`, or moving a dist-tag
- anything that changes the published version number
- rewriting git history, or force-pushing
- merging into `main`: only the maintainer merges, in GitHub (no
  `gh pr merge`, no auto-merge, no merge queue)
- pushing to `main`, or to any branch that is not your own
- approving a pending deployment of `npm-publish`, in GitHub, with `gh run`
  or with `gh api`: only the maintainer approves, and an agent's `gh` session
  is the maintainer's account
- a pull request touching `.github/workflows/` without a `this PR changes CI:`
  line
- creating or rotating a credential of any kind
- posting anywhere public under the project's name

---

## If a gate fails and you believe it is wrong

That happens, and it is worth saying out loud rather than working around. Fix
the gate, in its own commit, with its header updated to say why the old rule was
wrong. What is not acceptable is loosening a gate so that the change you were
already making passes: that converts a failing check into a silent one, and the
next person has no way to tell the difference.
