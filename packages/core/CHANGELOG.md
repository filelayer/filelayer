# Changelog

All notable changes to `@filelayer/core`.

Format loosely follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning is pre-1.0 and is explained in [`MIGRATIONS.md`](MIGRATIONS.md) §1.

## A note on honesty, before the entries

Most of the entries below are security defects we found in our own code, and
they are described the way we found them, including the ones that were
embarrassing. A changelog that only records features is a marketing document.

`0.3.0` was the first version published to npm, under the `alpha` dist-tag.
`0.1.0` and `0.2.0` predate the registry: they are real, dated development
milestones in this repository rather than releases anyone could install. They
are written up anyway, because a consumer deciding whether to depend on a `0.x`
library is entitled to know what has already moved underneath it.

---

## Unreleased

Filelayer is a TypeScript library that stores your app's user files in your own bucket and decides, on your own Postgres, who may open each one. Nothing in this package's code changes here: the repository stopped keeping a second copy of this package's Agent Skill at its root, so the `skills` CLI installs the skill of `filelayer`, the package that replaces this one.

- **The skill is where it always shipped.** In the tarball it is still `skills/filelayer-integration/`, and copying it out of `node_modules` works as before. In the repository it lives in `packages/core/skills/filelayer-integration/` only.
- **`npx skills add filelayer/filelayer` no longer installs it.** The skill carries `metadata.internal: true`, which that CLI reads as "do not list". To install it from the repository: `npx skills add filelayer/filelayer --skill filelayer-integration`.
- **If you installed it with `npx skills add` before**, `npx skills check` and `npx skills update` now warn that the skills from `filelayer/filelayer` "appear to have been deleted upstream" and offer the `filelayer` skill. They delete nothing in non-interactive mode and leave your installed copy as it was. Run the command above to keep this skill.
- **Two links in 0.38.2's `llms.txt` stop resolving** when this reaches the default branch: `https://github.com/filelayer/filelayer/blob/main/skills/filelayer-integration/SKILL.md` and `https://github.com/filelayer/filelayer/blob/main/skills/filelayer-integration/evals/MEASUREMENT.md`. The same files are at [`https://github.com/filelayer/filelayer/blob/main/packages/core/skills/filelayer-integration/SKILL.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/skills/filelayer-integration/SKILL.md) and [`https://github.com/filelayer/filelayer/blob/main/packages/core/skills/filelayer-integration/evals/MEASUREMENT.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/skills/filelayer-integration/evals/MEASUREMENT.md), and a later 0.38.x, if one is released, ships them.

## [0.38.2] - 2026-12-21

Filelayer is a TypeScript library that stores your app's user files in your own bucket and decides, on your own Postgres, who may open each one. This release fixes a security problem for apps that use direct upload (`createUpload()`) with a self-hosted S3-compatible server that has the flaw known as PickBucket, such as the last open-source MinIO release. There, a user who could upload a file could get a copy of any object your storage key can read, if they knew its name and exact size. Apps that only use `upload()` are not affected. There is no schema change.

### Security: a direct upload could copy another object on some S3-compatible servers

- `createUpload()` gives the browser a signed URL for one object. Some S3-compatible servers act on an `x-amz-copy-source` header added to that request, although it is not signed, and store a copy of another object instead: another organization's file, an object Filelayer did not store, or one in another bucket. Every version from 0.10.0 to 0.38.1 has the problem.
- Before the first `createUpload()` in each process, Filelayer now tests the storage, with two small objects under `filelayer-probe/` that it removes. If the storage copies, the call is refused with the new error `storage_unsafe`. If the test gets no clear answer, that call fails and the next one tests again. `completeUpload()` checks too, so an upload opened before you upgraded is covered.
- `upload()` is unchanged, and works on an affected server.
- The storage key needs permission to write, read and delete under `filelayer-probe/`. `npx filelayer doctor` runs the same test and reports it as "unsigned copy headers".
- Only `x-amz-copy-source` is tested. Fix the server as well: upgrade it, or put a proxy in front, as the advisory explains.
- Upgrading does not find or remove copies already made: they look like any other upload. The [security advisory](https://github.com/filelayer/filelayer/security/advisories/GHSA-42rm-gr8p-fwh8) says what to look for in your storage logs.
- The same release of `filelayer`, 1.0.0-alpha.3.1, fixes this there, where it affects every upload with `s3()`.

## [0.38.1] - 2026-12-20

Filelayer is a TypeScript library that stores your app's user files in your own bucket and decides, on your own Postgres, who may open each one. This release fixes a security bug with a narrow condition: if your app passes Filelayer user ids that contain malformed text, two different users could be treated as one, and one could read, share and delete the other's private files. Ids from an auth provider, UUIDs and ordinary names, emoji included, are not affected. There is no schema change.

### Security: two malformed user ids could be read as the same user

- A user id with half of an emoji in it (an unpaired UTF-16 surrogate, which
  JavaScript's `slice()` can leave when it cuts a name) was stored with the
  character U+FFFD in its place. Two ids that differed only there became one
  user. Such an id is now refused with `invalid_argument`. Every version from
  0.3.0 to 0.38.0 has it.
- Organizations were not exposed in the same way: creating a second one whose
  id was stored the same was refused with `org_exists`. Those ids are now
  refused too.
- Upgrading does not separate ids that were already stored as one. To find
  them:

  ```sql
  SELECT id, external_id FROM actor WHERE position(chr(65533) in external_id) > 0;
  SELECT id, external_id FROM org   WHERE position(chr(65533) in external_id) > 0;
  ```

  No rows means nothing to do. A row means an id with that character was
  stored: check which of your users used it, and whose files they are.

- The audit log cuts a long user or organization id at 128 characters. If
  the cut fell in the middle of an emoji, a call that should have been refused
  with `not_found` failed with `invalid_argument` and was not recorded. This
  happened when the call named a user or an organization that does not exist,
  or stored a file for a user who is not a member of the organization. Those
  calls now answer `not_found` and are recorded.

## [0.38.0] - 2026-12-19

Filelayer is a TypeScript library that stores your app's user files in your own bucket and decides, on your own Postgres, who may open each one. This release fixes a security bug: if your app deleted a user's row from the `actor` table with SQL, the share links and permissions that user had given kept working, and the ones you had already stopped by soft-deleting the user worked again. Upgrading the package is not enough: every existing database needs migration 017, or the bug is still there. If your app has ever deleted such a row, also run the query below to find the access that came back.

`npm update` does not move a `^0.37` range to 0.38: install it with `npm install @filelayer/core@0.38.0`.

### Security: deleting an actor's row left the access they had given alive, or brought it back

- `file_grant.created_by` was `ON DELETE SET NULL`. A grant with no issuer is
  read as one your server issued, so `DELETE FROM actor` left every grant that
  person had issued live -- share links, public links, grants to people, orgs
  and roles, and what was delegated below them -- including the ones
  `softDeleteActor()` had suspended. A grant carrying `delete` let its holder
  delete the file, for good. Every version from 0.3.0 to 0.37.3 has it.
- The key is now `ON DELETE CASCADE`: deleting the row deletes the grants that
  actor issued, and the delegated grants below them. The fix is in the schema
  (version 17), not in the code: on an existing database it starts when you
  apply `migrations/017-grant-issuer-cascade.sql` (`MIGRATIONS.md` entry 17).
- **The migration does not repair a database where an actor row was already
  deleted.** Those grants stay live. If your application ever ran
  `DELETE FROM actor`, list the live grants with no issuer:

  ```sql
  SELECT g.id, g.org_id, g.file_id, g.subject_type, g.created_at, g.expires_at,
         EXISTS (SELECT 1 FROM audit_event e
                  WHERE e.grant_id = g.id AND e.action = 'grant.create'
                    AND e.decision = 'allow' AND e.actor_id IS NOT NULL) AS made_by_a_person
    FROM file_grant g
   WHERE g.created_by IS NULL AND grant_is_live(g.id)
   ORDER BY made_by_a_person DESC, g.created_at;
  ```

  Rows with `made_by_a_person` true were issued by a user whose row is gone. To
  stop one:

  ```sql
  UPDATE file_grant SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL;
  ```

  That also stops whatever was delegated below it. Rows with `made_by_a_person`
  false are normally grants your own server issued. If you also removed that
  user's audit events, for example with `eraseActorFromAuditChain()`, their
  grants show as false too, so read those by hand.

### Documentation: how to remove a person

- The guide on erasing a user now gives the sequence for removing a person:
  `softDeleteActor()`, which stops their access and everything they shared,
  then replace the row's `external_id`, keeping the `actor` row, because their
  grants and links refer to it. It used to say to delete the rows. If you
  followed that, see Security above.
  `LIMITATIONS.md` (entry 11), `SEMANTICS.md` and `llms.txt` say the same.

## [0.37.3] - 2026-12-15

The README only, plus what the documentation on `main` already said since
0.37.2. No code, behaviour or schema change (still version 16); nothing to do
when upgrading.

### Changed

- **A notice at the top of the README.** New projects: `npm install filelayer`.
  [`filelayer`](https://www.npmjs.com/package/filelayer) is the next version of
  Filelayer, with a new API, documented at [filelayer.dev](https://filelayer.dev).
  `@filelayer/core` 0.37 receives security fixes only.
- **The figures of the five-ways comparison are gone from the README.** That
  section compared this library with hand-written alternatives by lines of code.
  We retired those figures, and the README the npm page shows still carried
  them; it no longer does.

### Also in this package since 0.37.2

- `llms.txt` lists the pages for the next version, `filelayer`, in a section of
  its own.
- The guide on SOC 2 evidence for file access is no longer shipped in `docs/`.
  Its address on filelayer.dev redirects to
  [Who accessed this file?](https://filelayer.dev/guides/who-accessed-this-file).

## [0.37.2] — 2026-11-27

Documentation and seven tests. No behaviour change and no schema change (still
version 16); nothing to do when upgrading.

### Documented: who may share a file in an org, and how to let members share any of them

A member can share only the files they uploaded. On a colleague's file, even
one with `visibility: 'org'`, a member has `read` and `shares.create()` is
`404 not_found` (reason `insufficient_role`). That was written in one table in
`docs/QUICKSTART.md` and nowhere an agent reads first. A pilot of 26 November
2026 had coding agents build the same service with this library: both
runs of one model read the README, `llms.txt`, the integration skill and the
source, did not open the quickstart, and shipped an app where a member could
not share a colleague's document.

The README, `llms.txt`, the integration skill and the quickstart now carry the
role table and the way to allow it, one grant from the uploader to the file's
own org at upload:
`shares.create(id, { as, withOrg, minRole: 'member', capabilities: ['read', 'share'] })`.
They also say what not to do instead: call the library as an owner or a service
identity on the member's behalf, which makes the audit trail name the wrong
person.

For files uploaded earlier, an admin or owner of the org can issue the same
grant, and the documents say that too.

### Documented: what that grant hands every member

With it every member can create links with no expiry and no download limit
unless the call sets them, give `read` and `share` to any user of the project,
in the org or not, who can share on, and what a member issued keeps working
after the member leaves the org. `expiresIn` on the org grant bounds everything
issued under it; `maxDownloads` there is one budget shared by all of it;
revoking the org grant stops all of it. The four documents say so next to the
recipe.

### Documented: a share is delegated from one grant

The grant used is the first the caller holds that carries `share`: the caller's
own grants before grants to an org, oldest first. A link carries `read`, so if
that grant has `share` and not `read` the answer is `403 forbidden`, reason
`grant_capability_amplification`, even with a correct org grant in place. This
is current behaviour, fails closed, and is described as such, not as a
contract. The same four documents say so, and `ERRORS.md` (and `errors.json`, and `err.fix`) now
explains that reason under `forbidden`. The catalogue text of `forbidden` is
the only line of `src/` this release changes.

`test/member-shares.test.ts` holds the cases: refused by default; allowed by
the grant, with viewers still refused and the trail naming the member who
shared; the member's link is a child of the org grant; the split grant refused;
a grant with `share` alone to the member, or an older one to the org, refused
with the org grant in place; an admin issuing the grant on an existing file;
and what the grant hands out and how `expiresIn`, `maxDownloads` and revocation
on it bound that.

---

## [0.37.1] — 2026-11-26

A patch release. No schema change (still version 16). Upgrading:
`MIGRATIONS.md`, "`0.37.0` → `0.37.1`".

### Fixed: malformed arguments leave as `invalid_argument`

A NUL byte in a name, an id or a metadata value, an object where a string
goes, or a value Postgres cannot read as its column type (SQLSTATE class 22)
came back as a raw Postgres error carrying the SQL text and internal ids in
`query` and `params`. One guard, around every public method declared `async` on
`Filelayer` and on `fl.files`, `fl.orgs`, `fl.shares` and `fl.ids`, now turns
such a database error into `invalid_argument` with a reason that names the kind
of value and nothing else; the original is kept as `err.cause`, not enumerable
and not in `toJSON()`, for the server log. An `expiresIn` too large to be a
date (`RangeError`) and a link secret or password that is not a string
(`TypeError`) are checked where they arise instead: any other `RangeError` or
`TypeError`, such as one from a custom `StorageAdapter`, is not the caller's
argument and is left alone. A `projectId` that is not a uuid, which made every
call fail with 22P02, is refused by the constructor. `test/input-guard.test.ts`
has one row per public entry point that takes text, the core class's methods
included, each asserting the code it must refuse with. The lower layers the
package exports are not wrapped: `LIMITATIONS.md` entry 19 names them.

The ids a call takes are checked before the org is looked up: `as` everywhere,
the target of `orgs.setRole`, `orgs.removeMember` and the `user` filter of
`orgs.audit`, and the `owner` of `files.put` must each be a non-empty string
with no NUL byte. Checked only after the lookup, a malformed one was a 400 for
an org that exists and a 404 for one that does not.

### Fixed: a refused `orgs.setRole` or `orgs.removeMember` registers nobody

The target user was registered before the change was authorized, and only when
the org existed, so a later `files.list({ as })` told an org that exists from
one that does not. The target is now registered after authorization, in the
same transaction, under the id the audit event names. If a concurrent call
registers the same user first, the attempt is rolled back, audit included, and
run once more, so no event names a row that does not exist. That closes the second
bullet of `LIMITATIONS.md` entry 18; what remains there is `withOrg` in the
same project and the timing difference.

### Changed: `reason` is not enumerable and not in `toJSON()`

`FilelayerError.reason` still reads as before, but it is no longer an
enumerable own property, and `toJSON()` returns `{ name, status, code,
message }`. So `res.json(err)` and `{ ...err }` no longer send `reason`, which
says whether an org exists, to the caller.

---

## [0.37.0] — 2026-11-25

A minor release because two answers change. No schema change (still version
16). Upgrading: `MIGRATIONS.md`, "`0.36.1` → `0.37.0`".

### Changed: what a stranger's answer says about an org id

`files.put({ org, owner })` with an owner who is not a member of an org that
exists now throws `not_found` (404) with reason `no_membership`, the same status
and code as an org that does not exist (reason `unknown_org`). It was
`forbidden` (403). `files.list({ org })` on an org that does not exist now
returns an empty page, as it does for an org the caller cannot read; it threw
`not_found`. That closes the old `LIMITATIONS.md` entry 18.

The true reason is still on the error as `reason` and in the audit log. The
`put` refusal is now recorded, as an `org.access` deny with reason
`no_membership` on that org's chain, where before it wrote nothing; the missing
org on `list` is still an `org.access` deny with reason `unknown_org`.
`reason` is for your server's log and is never shown to the end user: shown,
it says again whether the org exists. `MIGRATIONS.md`, `SEMANTICS.md` §2,
`llms.txt` and the integration skill say so; the examples already answer with
`code` alone.

Arguments are checked before the org is looked up, so a bad one is the same
error either way: `orgs.setRole` checks the role first, `orgs.audit` and
`orgs.verifyAudit` check `as` first, `shares.create` checks `minRole` first,
and `files.list` checks `capability` (any value given, falsy ones included),
`limit` and `cursor` on both paths. A refused `put` no longer registers the
owner it named, so a later `files.list({ as })` cannot tell the two orgs apart
either. `test/org-existence.test.ts` sets an org that exists beside one that
does not for `put`, `list` and every `orgs.*` method.

What a stranger can still learn is `LIMITATIONS.md` entry 18:
`shares.create({ withOrg })` creates the grant for an org in the same project
(an org in another project, or a deleted one, answers like a missing one);
`orgs.setRole` and `orgs.removeMember` register the target user they name only
when the org exists; and a refusal for an org that exists takes longer than one
for an org that does not.

### Fixed: arguments that reached Postgres unchecked

`files.list({ capability })` outside the four capabilities came back as a raw
Postgres error carrying the query text and internal ids; so did
`shares.create({ withOrg, minRole })` with a `minRole` that is not a role,
whose error also held the target org's internal id. Both are now
`invalid_argument`, checked before the org is looked up. So are an
`orgs.audit` / `auditLog` filter with a `file` or `actorId` that is not an id
from this API (a raw error before), and a `decision` other than `allow` or
`deny`, which matched nothing and so read as "no such event".

`since` and `until` take a `Date`, as typed. A string or number that Postgres
used to parse is still accepted when `new Date()` reads it as a valid time
(an ISO string, epoch milliseconds), and is normalised. Postgres-only words
(`'yesterday'`, `'now'`), which used to work against the database server's
clock, are now `invalid_argument`, as are invalid dates, `null` and objects.
`MIGRATIONS.md` lists each case.

### Documented: revoke decides on a direct read of `file_grant`

`SEMANTICS.md` §3 said no direct read of `file_grant` authorizes anything.
Revoke does: it finds the grant with a plain `SELECT`, and the decision reads
the grant's subject and its chain of issuers the same way. It needs no
`live_grant` because a revoke only sets `revoked_at`, so acting on a dead grant
gives no one access, and the caller's own authority over the file still comes
from `live_grant`. The section now says so, and three tests pin it: a dead
grant can be revoked by whoever could revoke it alive, and by no one else.

---

## [0.36.1] — 2026-11-24

A patch release with one authorization fix and support for PGlite 0.6. No
schema change (still version 16) and no change to the API.

### Fixed (security) — holders of one group grant could revoke each other's links

**Scope.** Grants whose subject is a group (`org` or `role`) and that carry
`share`. Grants to one actor, links, and role-derived authority are unchanged.

**What happened.** Revoking needs `share`. Authority that comes from a grant
was limited in `0.2.0`, before the first published release, to that grant's own
subtree, so that holding `share` did not mean holding revoke over every grant
on the file. The rule assumes one holder per grant. A group grant has every member of the group as a holder, all
with the same authority, so every member's links were in every other member's
subtree, and the group grant was the root of each. Any holder of a group grant
could therefore revoke the links a colleague had issued through it, and could
revoke the group grant itself, ending the group's access for everyone in it.

**Impact.** Denial of service among the members of one group: a link stopped
working, or the group lost access, because a colleague revoked it. Nothing was
disclosed and no access was gained. Nobody outside the group could do it.

**Now.** A holder of a group grant revokes only grants on a chain they issued:
a grant they issued, and anything delegated from it. The group grant itself is
revoked by role-derived authority (admin or owner of the file's org, or the
file's owner), the only authority that can issue one. A refusal is `not_found`
(404) with reason `foreign_grant`, audited as a denied `grant.revoke` with
`context.viaGroupGrant: true`. See `SEMANTICS.md` §7c.

**Behaviour change.** A member who revoked a colleague's link, or the group
grant, through a group grant is now refused. Code that relied on that should
revoke as an admin or owner instead.

**Renouncing is always allowed.** Anyone may revoke a grant that names them
(subject `actor`, themselves), with or without `share` on the file. The first
draft of this fix refused a member renouncing a read-only grant a colleague had
issued them under a group grant, which had worked before; the cold review of
the fix found it. Asserted in `test/regression.test.ts`.

**Found** on 2026-11-21 by arm A's reference in `benchmark/productivity/`, which
had to restrict revocation to a link's creator in its own code. Asserted for
both `org` and `role` subjects, and for a chain below one, in
`test/regression.test.ts`.

### Fixed — `quickstart()` refused PGlite 0.6, npm's new `latest`

**What happened.** `@electric-sql/pglite` 0.6.0 was released on 23 November
2026 and became npm's `latest`. 0.36.0 supported `^0.3.11 || ^0.5.8`, so a
project that installed PGlite with no version got 0.6.0, and
`Filelayer.quickstart()` and `createTestDb()` stopped with
`pglite_unsupported_version`. The documented command, which pins `^0.3.11`,
was not affected. Production code, which passes its own `pg.Pool`, never loads
PGlite and was not affected either.

**Now.** The supported range is `^0.3.11 || ^0.5.8 || ^0.6.0`, in
`devDependencies` and in the check that runs when PGlite loads. The whole suite
passes on 0.6.0, with no failure and no test skipped that runs on 0.3.x. As
on 0.5.x, a script that uses `quickstart()` ends with `await fl.close()`, or it
waits about 10 s on exit. Asserted in `test/pglite-range.test.ts`.

**In CI**, an upstream release outside the range now fails one job of its own,
"upstream release outside supported range", instead of the install and
lifecycle jobs; those install the newest release inside the range.

### Documented — a caller can tell an org id that exists from one that does not

`files.put()` answers `404` for an org that does not exist and `403
no_membership` for one the caller is not in; `files.list()` answers `404` for
the first and an empty list for the second. For `put()` that has been so
since 0.36.0, when it stopped creating unknown orgs; for `list()`, since it
took an org. It contradicts what `src/errors.ts` says about those
reasons. It is now `LIMITATIONS.md` entry 18, with
`test/org-existence.test.ts` asserting the behaviour as it is. The next minor
release is planned to answer both cases alike.

### Changed — wording only

The comments on the default org in `src/simple.ts` call it the default org,
`__filelayer_workspace__`, as the rest of the documentation does, and the
comments and test notes that put a refusal's reason right after its status
write the code first and the reason after it, as in `404 not_found` (reason
`unknown_actor`).

---

## [0.36.0] — 2026-11-20

The fix release after the launch. A minor bump, because one behaviour changes
in a way a caller can depend on (see `MIGRATIONS.md`, "`0.35.x` → `0.36.0`").
No schema change (still version 16).

### Changed — `put()` into an org nobody created is refused

`files.put({ org })` into an org that does not exist throws `not_found` (404)
with reason `unknown_org` and writes nothing, and the refusal is audited like
any other unknown org. It used to create the org with no owner and make the
uploader a `member`. Nobody could administer that org, and in an application
that let users type the org name, the first uploader claimed it before the real
customer. Found on 2026-11-11 by a cold first-user run against 0.35.2. Orgs are
created by `orgs.create`, which names the owner.

### Fixed — mistakes a first user makes are named, not raw errors

`invalid_argument` (400), with `reason` naming the argument, for: `new
Filelayer()` with no arguments, a connection string instead of a `pg.Pool`, a
missing storage adapter, an unknown option (with the closest known name, so
`baseURL` says "did you mean baseUrl"), a `baseUrl` without a scheme, a string
body to `files.put`, a method that needs `{ as }` called without it, and a
`role`, `visibility` or `capabilities` value outside its set. The misspelled
option used to be ignored silently. The others came back as a raw `TypeError`
or a CHECK-constraint error.

### Fixed — `filelayer-mcp` checks its seed before it starts

On a database where `FILELAYER_ORG` or `FILELAYER_AS` did not exist, or where
the user was not a member, the server started and every tool answered
`not_found`, the answer a stranger gets. It now exits with code 2 and says
which one is missing and how to create it, or that the schema has not been
applied. It still never creates its own org or user.

### Fixed — a logged `FilelayerError` says why

The first line of the stack, which is what `console.error(err)` and an uncaught
throw print, now carries `reason`: `FilelayerError: not_found (unknown_org)`
instead of `FilelayerError: not_found`. `message` stays the bare code, so an
application that answers a client with `err.message` sends no more than it did:
`reason` is for your logs, and in a response it would tell a stranger which of
two indistinguishable 404s they got.

### Added — `fl.close()`, so a quickstart script exits when it is done

On PGlite 0.5.x any write leaves a timer of about ten seconds pending, so a
script that ran `Filelayer.quickstart()` sat for ten seconds after its last
line before the process exited: 13 s in all, against 2 s on PGlite 0.3.x
(measured 2026-11-15). `await fl.close()` closes the database `quickstart()`
created. On an instance built with your own `pg.Pool` it does nothing, because
the pool is yours. The quickstart's program ends with it.

### Fixed — the MCP server reports this package's version

`initialize` reported the version `1` whatever was installed. It now reports
the package version, so a client can tell which release it is talking to.

### Documentation

- The starter example's notes on creating a tenant describe the new
  behaviour.

---

## [0.35.4] — 2026-11-15

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This patch makes the package installable in a project that already has
PGlite 0.5.x, adds PGlite 0.5.x to the supported versions, and corrects three
silent decisions in the vault example. No schema change (still version 16). The
library's behaviour changes in one place: `createTestDb()` and
`Filelayer.quickstart()` refuse an unsupported PGlite with a named error instead
of failing later.

### Fixed — PGlite 0.5.x is supported, and adding the package beside it stops failing with ERESOLVE

`@electric-sql/pglite` was an optional peer dependency at `^0.3.11`. npm
enforces an optional peer's range once the peer is installed, and PGlite's
`latest` is a 0.5.x release, so a project that had already installed PGlite
with no version could not add `@filelayer/core`: npm refused the whole tree
with ERESOLVE, at the first contact. Installing both in one command happened to
work, because npm then chose a 0.3.x PGlite.

PGlite is no longer a peer dependency, and the supported range is now
`^0.3.11 || ^0.5.8`: the 0.3.x line as before, and the 0.5.x line that npm
installs by default. The recommended install no longer needs a version:

    npm install --save-dev @electric-sql/pglite

The range is checked when PGlite is loaded. With a version outside it (0.4.x,
for example), `createTestDb()` and `Filelayer.quickstart()` throw a
`FilelayerError` with code `pglite_unsupported_version` (status 500), whose
message names the installed version, the supported range and that command.

Production code is unaffected: it passes its own `pg.Pool` and never loads
PGlite. CI runs the whole suite a second time on PGlite's latest. A new release
check, `check:pglite-install`, installs the packed tarball beside PGlite's
latest in both orders and requires the install to succeed and a file to be
stored, installs it beside 0.4.6 and requires the named error with the command,
and requires the command to fix it. Its self-test shows the first install
failing with ERESOLVE on 0.35.3.

`FilelayerError` now carries `meaning` and `fix`, read from the error
catalogue (`errors.json`), for every code.

### Changed — Node 22.0 and later

`engines.node` is `>=22.0`, down from `>=22.18`. The compiled library never
needed 22.18; that floor came from the repository's TypeScript examples, which
run with Node's type stripping and still need it. CI installs the packed
tarball on Node 22.0.0 and runs the same import and round trip as on the other
versions. `npx filelayer doctor` checks for 22.0.

### Changed — the vault example decides three things correctly

`examples/vault/server.ts` had three silent decisions, each counted against it
in `benchmark/decisions.json`:

- `POST /orgs` and `POST /actors` took no credential, so anyone who could reach
  them could create a tenant or an identity. They now need the operator
  credential `x-admin-token`, compared in constant time; `createVaultApp(db,
  storage, { adminToken })` takes it, and with none configured both refuse.
- A new org's owner was `ownerActorId` from the request body. It is now the
  caller (`x-actor-id`), and a body naming someone else is ignored.
- Request bodies were read whole with no limit. They are now capped, 64 KiB and
  16 MiB for an upload's base64, and refused with 413 before they are held.

`test/vault-example.test.ts` has three new checks for these, each seen failing
against the previous example.

### Changed — documentation since 0.35.3

- `docs/MCP.md`: create the MCP server's organization and its first user once,
  before the first start, with the script to do it.
- README: how to run its first block, and the Next.js example's thirty checks.

---

## [0.35.3] — 2026-11-14

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This patch fixes the MCP client configuration we printed, which started
a process that could not run, and changes the Next.js example so the
organization comes from the session. No schema change (still version 16). No
API change.

### Fixed — the documented MCP client configuration starts a working server

The configuration printed in `docs/MCP.md`, the server's own header comment and
`llms.txt`, and given to the MCP registry, was

    "command": "npx", "args": ["-y", "-p", "@filelayer/core", "filelayer-mcp"]

`npx` installs only the packages named with `-p`. `pg` and the MCP SDK are
optional peer dependencies of this package, so they were not installed, and a
client that pasted the block and filled in the `env` got "the pg driver is not
installed" and no server. A first-user run found it on 12 November. The release
check that ran this command ran it with no configuration and accepted the
refusal about storage, which comes before the server loads `pg`, so it could
not see the defect.

The configuration is now

    "args": ["-y", "-p", "@filelayer/core", "-p", "pg", "-p", "@modelcontextprotocol/sdk", "-p", "zod", "filelayer-mcp"]

in every place it is printed and in `server.json`, and each says to apply
`schema.sql` to the database before the first start. When `pg` is missing, the
server's error now prints this line as well as `npm install pg`. `zod` arrives
with the SDK today and is named anyway, so the configuration does not depend on
the SDK's dependency list.

A new release check, `check:mcp-npx`, starts the documented command from an
empty directory with a new npm cache, the package being the packed tarball,
against PostgreSQL with the schema applied, and requires the MCP tool listing to return
the seven default tools over stdio. Its self-test shows it failing on the
0.35.2 configuration and on the new one without the SDK.

**If you configured a client with the old block,** replace its `args` with the
line above. **One case this does not fix:** an MCP client that builds the
command from the registry entry as `npx @filelayer/core@<version> <arguments>`.
npm then cannot choose between this package's two executables, and no
`server.json` can change that. A separate package for the server is being
considered; until then, give such a client the configuration above by hand.

### Changed — the Next.js example takes the organization from the session

`examples/nextjs` read the organization for an upload from a form field and for
a listing from the query string, so the client chose which tenant it wrote
into, and the demo relied on the first upload creating the org. Now:

- `examples/nextjs/lib/filelayer.ts` has `currentOrg()`, beside `currentUser()`, and both upload
  and listing use it. A form field naming another org is ignored.
- The demo's org is created on purpose, with `fl.orgs.create(id, { name, owner
  })`, in `getFilelayer()`, and the comment says where that call belongs in an
  application: where it creates a workspace, never in an upload.
- The README says both, and its stale line saying the imports end in `.ts` (true
  until the Next 16 fix) is corrected.
- `verify.mjs` has two new checks, 30 in all: an org named in the form does not
  move the file out of the session's org, and a signed-in non-member is refused
  by Filelayer. Both were run against the previous route and failed there.

The integration skill's reference for Fetch runtimes says the same.

### Changed — everything else since 0.35.2, all documentation

- **Next.js 16.** The example builds in a new `create-next-app` 16 project
  (with `cacheComponents` on, as that tool now sets it), and CI builds and
  serves it there and checks that a revoked link is refused on the next
  request. `export const dynamic = 'force-dynamic'`, a build error under
  `cacheComponents`, is gone from the example, `QUICKSTART.md` and the skill;
  what they warn against instead is a `'use cache'` around a read.
- **An in-browser demo,** `examples/in-the-browser`: nine steps on PGlite with
  an "Open in StackBlitz" button, and a release check that its output matches
  its README line for line.
- **README:** a first stored file in an organization and a refusal at the top,
  and the comparison of five implementations, from the ones that ran.
- **The npm description and keywords** say what the package is for in the words
  people search with.
- **`SECURITY.md`:** the security@filelayer.dev mailbox is live; private
  advisories on GitHub stay the preferred route.

---

## [0.35.2] — 2026-11-03

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This patch fixes two defects in the local usage report, both found by
the clean-room verification of 0.35.1: on a PostgreSQL server whose time zone
is not UTC, one day of activity could count as two, and the report's schema did
not compile under a standard JSON Schema validator's default settings. No schema
change (still version 16). One exported helper changed its first argument; see
below.

### Fixed — a day in the usage data is the UTC day, whatever the server's time zone

The usage report reads its week and its audit days in UTC, but `usage_daily.day`
and `file_owning_user_daily.day` were written with `current_date`, which follows
the connection's `TimeZone`. On a server set to `Europe/Madrid`, a read at
00:30 local time was filed under the next day, so one day of activity counted as
two in `days_active`, and activity near the end of a week could land in the
next one. Present since 0.35.0. Both tables are now written with the UTC day.

**What existing rows mean.** Rows written before this release carry the day in
the server's time zone at the time of the write. On PGlite, and on a server
whose `TimeZone` is `UTC` (the default of the official `postgres` image), that
already was the UTC day and nothing changes. On a server in another time zone,
an event in the hours between local midnight and UTC midnight was filed one day
away from its UTC day: one day later east of UTC, one day earlier west of it.
Those rows are not rewritten, because the table holds no time of day to correct
them from. A report for a week that ended before the upgrade may therefore
count one extra day in `days_active`, or place a day in the neighbouring week.
A week that starts after the upgrade is exact. The `ops` counts are unaffected:
they come from `audit_event`, which stores a full timestamp.

### Fixed — the usage report's schema compiles under a standard validator's defaults

0.35.1 put the rule "every `null` carries a note that explains it" inside the
schema, as a custom keyword `x-nullRequiresNote`. Ajv, run with its default
options, refuses to compile a schema with an unknown keyword, so an integrator
validating reports that way was stuck. The rule now ships beside the schema, in
`usage-report.null-notes.json`, also served at
`https://filelayer.dev/usage-report.null-notes.json`, and the schema is plain
JSON Schema (draft 2020-12) again. `validateUsageReport()` applies both and
refuses exactly what it refused in 0.35.1.

### Changed

- `unexplainedNulls(rules, report)`: the first argument is now the
  null-to-note rules, `usageReportNullNotes()`, not the schema. In 0.35.1 it
  was the schema, which carried the rules; a schema passed now carries none,
  and would accept every `null`, so the call throws a `TypeError` that says
  what to pass. `validateUsageReport(report)` is unchanged and is the call
  most code wants.
- New exports: `usageReportNullNotes()`, `USAGE_REPORT_NULL_NOTES_PATH` and the
  type `UsageReportNullNotes`.

### Release

0.35.1's entry below says its MCP registry entry was published by the same CI
run as the npm package. It was not: the registry job asked npm once, seconds
after the publish, got a 404 because the version had not propagated yet, and
stopped; the entry went out from a manual catch-up run. The job now waits for
npm to serve the version, up to ten minutes, and still refuses if it never
does.

## [0.35.1] — 2026-11-02

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This patch tightens the local usage report added in 0.35.0: a `null`
must now carry its reason, the fields that are never measured can only be
`null`, and a week before the deployment existed is reported as not measured
rather than as zeros. No API change and no schema change (still version 16).
From this release, the MCP registry entry is published by the same CI run as
the npm package.

### Fixed — the usage report's schema now enforces what its page promised

`docs/USAGE-REPORT.md` says a `null` always carries its reason in `notes`, and
that `errors` and `ops.unshare` are always `null` in format 1. The schema did
not enforce either: `validateUsageReport()` accepted `ops.unshare: 0`, an
`ops.upload: null` with no note explaining it, and `notes: []` beside a `null`
`errors`. Found by the clean-room verification of 0.35.0. Now:

- `ops.unshare` is `null`-only, like `errors`.
- The schema's `x-nullRequiresNote` lists, for every field that can be `null`,
  the note codes that may explain it, and `validateUsageReport()` refuses a
  `null` that none of them explains.
- A week that ended before the schema was created reports its counts,
  `days_active` and `first_success_day` as `null` with the new note
  `before_install`, instead of zeros that read as an idle deployment that did
  not yet exist.

This stays format 1. No report has been submitted to us yet, so no reader
holds a format-1 report that the stricter schema would now refuse.

## [0.35.0] — 2026-11-01

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This release adds a local usage report: one week of a deployment's
activity as aggregate counts, written to a file you read and may choose to
share, with nothing sent anywhere. It adds one table, `filelayer_install`
(schema 15 -> 16, `MIGRATIONS.md` entry 16). The report's schema is also served
at https://filelayer.dev/usage-report.schema.json, the URL its `$id` names.

### Added — a local usage report, which sends nothing

`buildUsageReport(db, { week? })` and `npx filelayer usage-report` produce one
ISO week of a deployment's activity as aggregate counts: files created, reads
allowed and refused, shares created and revoked, direct uploads completed,
maintenance runs, days active, the storage kinds in use, the schema version,
and the size of the deployment in coarse buckets. The command writes it to a
file in the current directory and prints it; nothing is sent anywhere. An
operator who wants to say their deployment exists can share that file, and a
deployment that shares nothing is unknown to us, not zero.

The fields are exactly those in `usage-report.schema.json`, which ships in the
package. The schema is closed: the builder validates its own output against it
and throws on any field the schema does not publish. A count that cannot be
read is `null` with a fixed reason in `notes`, never 0: `errors` is not
measured in this first format, `unshare` leaves no audit row of its own, and a
week from which a trim or an erasure removed events reports its audit-derived
counts as `null` (`audit_trimmed`). No query reads an org, actor, file or grant
id, an IP, a user agent or a name.

Building the report touches nothing but the database it is given: its module
imports no socket library, and the suite builds it with every network entry
point replaced by one that throws.

Schema 15 -> 16: `filelayer_install` holds one random id, written by the first
report, so two reports from one deployment can be recognised as one. See
`MIGRATIONS.md` entry 16.

## [0.34.2] — 2026-11-01

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This patch changes no API and no schema. It is the first version
published from CI with npm provenance, and it carries everything listed under
0.34.1 below.

`v0.34.1` was tagged and never published: the publish workflow's first run
failed `check:links` in a clean checkout, on a reference to a file that exists
only on our own machines, so it stopped before `npm publish`.

### Fixed — `check:links` passed locally on a file git does not track

The gate accepted a path that existed on disk even when `.gitignore` keeps it
out of the repository, so it passed on our machines and failed in CI's clean
checkout. A path inside the repository now counts only if git tracks it.

## [0.34.1] — 2026-11-01

Tagged, never published to npm; its changes ship in 0.34.2.

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This patch changes no API and no schema. It moves publishing to CI
with npm provenance, the shipped test suite no longer fails when run as root,
and two dated sentences that 0.34.0 shipped with the wrong version say the
right one again.

### Fixed — two sentences of history said 0.34.0

`README.md` and `TRUST.md` each carry a sentence about when a published figure
was wrong ("had drifted again by `0.33.0`", "from `0.15.0` to `0.33.0` it said
six"). The 0.34.0 release tooling rewrote both to 0.34.0. They say 0.33.0
again, and the tooling now reads each line together with the one before it, so
a version on a wrapped line is recognised as history.

### Changed — published from CI, with provenance, and no npm token anywhere

From this release `@filelayer/core` is published by
`.github/workflows/publish.yml` when a release tag is pushed, using npm
trusted publishing. npm attaches a provenance statement to the version, so
the registry page shows which commit of `filelayer/filelayer` and which
workflow run built the tarball you install, and `npm audit signatures`
verifies it. The workflow refuses a tag that does not name the version in
`package.json` or does not point at a commit on `main`, and runs both
verification chains before it publishes.

### Fixed — the shipped suite failed one test when run as root

`test/fs-storage.test.ts` checks that an unreadable store is reported as an
error rather than as an empty one, by `chmod 000` on a directory. Root ignores
that mode, so as root the directory stayed readable and the test failed while
the code was right. Agent sandboxes and CI containers often run as root, and
`docs/VERIFY-WHAT-YOU-INSTALLED.md` promises them zero failures. As root the
test now skips with that reason; as any other user it runs unchanged. The
"never written means empty" half of the test runs in both cases.

## [0.34.0] — 2026-10-31

`@filelayer/core` is a TypeScript library for the files your SaaS users upload:
you tell it who the caller is, and it decides what they may do with a file,
serves the bytes and writes the audit event, on your own Postgres and your own
bucket. This release adds `eraseActorFromAuditChain()` and `runMaintenance()`,
puts a default size ceiling on `upload()`, and makes a double-clicked share one
grant. No schema change (still version 15); the two behaviour changes are in
[`MIGRATIONS.md`](MIGRATIONS.md) under `0.33.0` → `0.34.0`.

### Changed — the npm page links to the website

`package.json`'s `homepage` is now https://filelayer.dev. It pointed at the
repository, so the one link npm gives a package's website led back to GitHub.

The npm description now reads: "File authorization middleware for multi-tenant
files on Postgres: file sharing permissions per user, org and role, revocable
links that expire, delegated share links and a hash-chained audit trail." Six
keywords are added: `file-sharing`, `file-permissions`, `revocable-links`,
`expiring-links`, `private-files`, `saas`. Each names a capability the suite
tests.

### Changed — the tarball no longer carries the skill's grading material

`skills/filelayer-integration/evals/` (the scenarios the skill was measured on
and the write-up of that measurement) is excluded from the package. An
installed skill never reads it, and its scenario text is written to look like
instructions to an agent, which is what an automated scanner rated the tarball
for. It stays in the repository, where `llms.txt` and `docs/AGENT-SKILL.md`
already link it. A gate fails if `evals/` appears in `npm pack --dry-run`, or
if the skill itself stops shipping. 196 files instead of 198.

### Fixed — migration 013 recorded the wrong release

`migrations/013-share-idempotency.sql` shipped in `0.33.0` writing
`introduced_in = '0.33.0'` into `filelayer_schema_version`. Migration 13 was
introduced in `0.32.0`. The release tooling rewrote the value along with the
version stamps, and nothing compared a migration file with the manifest. The
file says `0.32.0` again, a gate now compares every migration's recorded row
with the manifest, and the tooling no longer touches shipped migrations.
`MIGRATIONS.md` has the one-line `UPDATE` for a database migrated with the
`0.33.0` file. The schema itself was never affected.

### Added — `eraseActorFromAuditChain()`, so an erasure request has an honest answer

`trimAuditChain()` is retention: it removes a prefix, makes one hole, writes
one checkpoint. An erasure request is not shaped like that. One person's events
are scattered, so removing them makes several holes, and until now the only
answer to "erase this person" was to trim a date range that CONTAINED their
events — taking everyone else's in that range with it. `LIMITATIONS.md` entry
11 said so for four days, between finding the gap and closing it.

`eraseActorFromAuditChain(orgId, actorId, { note })` removes that actor's
events and writes **one checkpoint per contiguous run**, so every hole is
attested and `verifyAuditChain()` returns `valid: true` with `attestedGaps`
equal to the number of holes. Nobody else's events are touched.

**The verifier needed no change, and that is the interesting part.** It already
matched each gap against a Map of checkpoints keyed by hash, so N holes with N
checkpoints verified exactly as one hole with one did. The capability was
latent in code written for a different purpose, and nobody had noticed — the
limitation was in the writer, not the reader.

Runs are found with gaps-and-islands over the chain's own ordering rather than
over `id`: ids come from one sequence shared by every org, so this org's events
are already non-contiguous in id terms, and grouping on id would write a
checkpoint per event. Half of those would be rows nothing ever consumes.

**One guard did change, and it is a real weakening.** Erasing a person whose
events include the most recent ones moves the chain head backwards — the exact
shape of the truncation `truncated_past_seal` exists to catch, arrived at
honestly. A head below a seal is now forgiven when a trim checkpoint reaches
that far. Whoever can delete past a seal can also insert a checkpoint excusing
it, which is the limitation this project has always had about anchors living
in the database they protect. An unattested drop is still reported, and the
only fix that leaves the blast radius is still to pin `lastHash` elsewhere.

**What it is not.** Not legal erasure — that is your counsel's question, not a
library's. Not information-theoretic erasure either: the removed events' hashes
survive in their successors' `prev_hash`, which `LIMITATIONS.md` now states
rather than leaving for a reader to work out. Not the whole job: files, grants,
memberships and your own tables are yours. And **not audited**, because the
event recording it would name the person we were asked to remove — the required
`note` on each checkpoint is the record, and a blank one is refused.

Seven tests, four mutations, each caught: grouping per event instead of per
run, anchoring the checkpoint on the first event of a run instead of the last,
removing the seal forgiveness, and skipping the checkpoint write entirely. The
control asserts that the same removal performed WITHOUT attestation is still
reported as broken; its first version did the DELETE outside a transaction,
where `SET LOCAL` does nothing and the append-only rule suppressed it, and it
reported that rather than passing on a removal that never happened.

### Fixed — a double-clicked share no longer creates two grants

`share()` inserted a grant on every call. One recipient would end up holding
several, `revoke()` on the id the caller happened to be holding left the others
live, and the owner was told the revocation succeeded. `idempotencyKey` has
been the answer since `0.32.0` and it only helps a caller who already knows —
which, for thirty releases, was not the person wiring up a button.

So the common case has a default. It is deliberately a **narrower** promise
than idempotency, and the narrowness is the design:

- **It never applies to a `link`.** A link grant carries a `secret_hash`: the
  grant *is* a URL, and two link shares are two URLs very likely headed for two
  different people. Collapsing them would hand the second recipient the first
  one's link and make one revoke silently cut off both — a worse defect than
  the one being fixed. `idempotencyKey` remains the only way to make a link
  share idempotent, and there is a test whose whole job is to fail if this
  leaks into links.
- **It is bounded in time** (`DOUBLE_SUBMIT_WINDOW_SECONDS`, 60). The question
  it answers is "did the button fire twice", not "did you mean to share this
  again next month".
- **It never resurrects a dead grant.** An explicit key keeps applying after a
  revoke, deliberately — the caller named an act. A derived key names nothing,
  so resolving a repeat to a revoked grant would report access that does not
  exist. **The first implementation did exactly that**: a revoked row keeps its
  key, the retry hit the unique index, and the replay path had no liveness
  check, so share → revoke → share returned the dead grant and claimed success.
  Caught by the test written for it. A dead row now moves the next share to a
  key derived from that row's id: deterministic, so a double click after the
  revoke still collapses with its own twin, and bounded, because each level
  costs a revoke inside the same window.
- **Two shares that differ in window or capabilities stay two grants.** Two
  windows are two intents and merging them is not ours to do.

The index still arbitrates, as it does for an explicit key: a check before the
insert has a gap between the two statements and a double-clicked button is
precisely the traffic that finds it. The one check-then-insert is the lookup of
the *previous* window, which exists only so two clicks either side of a bucket
edge do not both insert; its race is harmless, because simultaneous clicks land
in one bucket and meet at the index.

Three existing suites changed, and the diff is worth reading rather than
trusting: they built their fixtures out of repeated identical `share()` calls,
which now collapse. Each was rewritten to create plurality the way an
application actually gets it — different windows — because several live grants
for one person remain ordinary and `unshare()` is still the operation that
removes all of them. `publish()` twice is now one grant, recorded here because
it is a behaviour change and not only an improvement.

Four mutations, each caught: applying the protection to links, dropping the
time bucket, skipping the dead-grant step-around, and accepting a caller key in
the reserved namespace.

### Added — `runMaintenance()`, so an operator schedules one thing instead of four

"Schedule four background jobs yourself" is a real adoption cost and it was
near the top of an outside reviewer's list. Four crontab lines is four chances
to write three, and the line most often missing is `collectStorageOrphans()`,
whose absence is invisible and bills every month.

**What it refuses to do is the design.** The four jobs do not share a safety
profile, and a wrapper that pretended they did would be worse than the four
lines it replaces:

- `audit_seal` is additive and always runs.
- `upload_reservations` and `storage_orphans` are destructive, so `dryRun`
  stays sticky and still defaults to `true`. A convenience method that quietly
  turned four dry jobs live would delete objects for a reader who called it to
  see what it would do.
- `audit_trim` is destructive **and** has no default this library is entitled
  to choose: how long an audit trail is kept is a retention policy, frequently
  a legal one. It runs only when `auditTrim` is supplied, and is otherwise
  reported as **skipped, with the reason**, rather than omitted. A job nobody
  notices is absent is the precise failure `job_run` was added to remove, so a
  summary that silently listed three jobs would reintroduce it.

Every job still records its own `job_run` row, so existing "has this run
lately?" alerting keeps working whichever way it is invoked. One failure does
not stop the rest — otherwise a single broken job masks three healthy ones —
and the call then throws with the full summary attached as `.summary`, because
a cron entry is judged by its exit status and a runner that returns quietly
after a failure is the silence this library spent a release removing.

Nine tests, each of the four behaviours above checked against a mutation that
removes it: defaulting to live instead of dry, dropping the skipped job from
the summary, stopping at the first failure, and returning quietly instead of
throwing. All four mutations are caught.

### Fixed — the default upload path had no size ceiling and the opt-in one did

`upload()` accepted an object of any size from any authenticated member. There
was no bound in the library at all: not on a declared `size`, not on a
`Uint8Array`, not on a stream. Whatever the HTTP layer in front happened to do
was the only thing standing between a member and an unbounded amount of your
memory, your bandwidth and your storage bill.

`createUpload()` — opt-in, bytes bypass your process entirely — has required
`maxUploadBytes` since it shipped and refuses to construct without it. **The
asymmetry was exactly backwards.** The route whose whole argument is that the
bytes go THROUGH your process, so that you keep control of them, was the one
with no ceiling; the route that takes them out of your hands was capped.

`FilelayerOptions.maxUploadBytes` now bounds `upload()`, defaulting to
`DEFAULT_MAX_UPLOAD_BYTES` (512 MiB, the same figure `collectStream` already
used as its buffered-read ceiling). `null` disables it, which puts that
decision in the adopter's source rather than in our defaults.

**Counted on bytes read, not on bytes declared.** `UploadInput.size` is
documented as advisory and it is: it comes from a `content-length` a client
sent, or from nothing. A ceiling checked against the declared number is a
ceiling any caller clears by declaring a smaller one, so `cappedStream()`
counts what actually passes and fails on the chunk that crosses the limit,
cancelling the source so the producer stops. The declared size and a
`Uint8Array`'s length are still checked first, because refusing before writing
anything is free. What the adapter reports having stored is checked last, as a
backstop for adapters that buffer internally.

A refusal mid-write deletes the partial object. If that delete also fails the
key is an orphan of exactly the kind `collectStorageOrphans()` reclaims, and
the caller still gets the reason they were refused rather than the reason the
cleanup failed.

**On the test that did not test anything.** The first version of this suite
asserted that oversized streams are refused and that no object is left behind.
Every one of those assertions stayed green with the mid-stream counter
disabled, because `MemoryStorage` buffers the body and the backstop then
refuses on what it stored — a correct refusal after holding four times the
ceiling on the heap, which is the precise failure a size limit exists to
prevent. The refusal was never the property worth asserting. The suite now
measures how much was READ, by offering 4x and 40x the ceiling and requiring
the same amount to be consumed in both: a drained stream cannot fake that, and
the mutation that passed before now fails.

Found by an outside reviewer, who listed "no upload size limit" among this
project's gaps. They were right, and they were describing the half of the
product we tell people to use.

## [0.33.0] — 2026-10-15

### A maintenance job that never ran is now an absence rather than silence

Three of the four jobs this library asks an operator to schedule are published
limitations in their own right: `collectStorageOrphans()` (entry 9),
`collectUploadReservations()` (entry 4), and `trimAuditChain()` /
`sealAuditChain()` (entry 12). Each one says, in those words, that nothing calls
it for you.

**The gap was the same shape as limitation 11.** Truncation of recent audit
events is undetectable because nothing records where the chain was supposed to
end, so what remains verifies cleanly. A maintenance job had exactly that
problem: a job that never reports is indistinguishable from one that ran and
found nothing to do. Both are silence, and a cron failing for six weeks produced
the same silence as a clean sweep. The first symptom is a storage bill or a table
nobody can query.

Every run now leaves a row in `job_run`, **including one that failed**, and
`fl.jobStatus()` enumerates the four jobs rather than summarising the rows:

```ts
const status = await fl.jobStatus({ staleAfter: { storage_orphans: 86_400 } });
// [{ job: 'storage_orphans', lastRun: null, ageSeconds: null, stale: true }, ...]
```

`lastRun: null` is the answer that was previously impossible to get. "No rows"
reads as "none of this has ever happened" rather than as "nothing to report",
which is why the jobs are enumerated from a closed set instead of grouped out of
the table.

**No cadence is assumed.** `staleAfter` is per job, in seconds, supplied by the
caller; omit it and `stale` is `null`. How often your orphan sweep should run is
a decision about your bucket and your bill, and a default here would be a number
we invented turning up in somebody's alerting — the same reason `share()` will
not invent an idempotency key.

Schema 14 → 15. `migrations/015-job-run.sql`, additive, nothing to backfill.

Three decisions inside it. **No foreign key on `org_id`**, because migration 011
had to drop the one on `audit_event.org_id`: `ON DELETE CASCADE` plus the
append-only rule made every audited tenant undeletable, and a record of work done
must survive its subject going away. **Append-only** with the same guards as
`audit_checkpoint`, because a failed run that can be deleted is a failed run that
gets deleted — and **not hash-chained**, which is the honest line: this is an
operational record and not evidence. And **`mode` is `'dry' | 'live'`, not a
boolean**, because both sweepers default to dry and six weeks of defaults must
not read as six weeks of sweeping.

### `usage_daily` columns say what they hold, and one of them is gone

`bytes_stored` → **`bytes_written`**. It accumulates bytes written that day; it
is not bytes held, and read as a level it reports a rate as though it were a
quantity. Bytes held is `SUM(size_bytes)`, a query.

**`authz_checks` is dropped.** It was declared when that table was created and
nothing ever incremented it. Filling it honestly is not available: the tenant is
not in hand at the moment of an authorization decision, so resolving one would
add a query to the hot path of every authorized read, and metering only the
ALLOWS gives a numerator that omits every denial. The question it was wanted for
— decisions per delivered read — is a query across `audit_event` and
`file_reads` over a window, which `{ since, until }` has made available since
`0.31.0`. `migrations/014-usage-columns.sql` **refuses to run if any row ever
counted something**, rather than trusting the claim that the column is all zeros.

While we were there, the guarantees on that table got written into the schema,
because they differ between its columns and the comment claimed they did not.
Writes are metered inside the upload transaction and are exact. Reads are
metered outside it with the error swallowed, so that a metering failure can
never fail a delivery already authorized, charged against its cap and audited —
**so reads undercount, always in the payer's favour.** Good enough to compute a
ratio. Not an invoice.

### Four things the suite and the schema refused, and all four were ours

- **`jobStatus({ orgId })`.** "Every public method that names a resource also
  names a principal" failed, correctly: a tenant id with no principal is a
  cross-tenant read of that tenant's operational history. The parameter is gone
  rather than exempted, and the tenant-scoped question keeps its authorized home
  in `auditReader().checkpoints()`, which enforces `read_audit`. Same class as
  the lookup widening that nearly shipped in `0.28.0`.
- **A boolean column.** `security.test.ts` asserts that no boolean column exists
  anywhere in this schema — that is how P1's "there is no `public` flag" is
  enforced rather than merely stated.
- **A test asserting `MemoryStorage` cannot list**, written to force a failure
  path. It lists perfectly well; it is a Map. The failure path now uses the NaN
  hazard the source documents, which is real.
- **Two identical ternary branches**, written and then caught on re-reading.

### `check:migrations` learned that a release can carry more than one migration

`0.33.0` is the first release to ship two, and the state between them has no git
tag — tags are cut per release and nobody tags a half-applied one. Files sharing
a `from`/`to` pair are now applied in version order to one database and compared
once, because the verifiable claim is `v0.32.0 + 014 + 015 = HEAD` rather than
anything about either file alone.

A second defect in the same gate, found immediately after: a transactional
migration whose guard RAISES aborts its transaction, so re-applying 014 left the
connection poisoned and 015's re-application reported an error that belonged to
014. One file per release had never shown either problem, because there was never
a second file to group or to poison.

### `check:since` discovers its surfaces, and `bump:version` exists

The surface list for dated claims was sixteen hand-written paths, and
`skills/filelayer-integration/evals/MEASUREMENT.md` was not among them — which
is why a bulk version replace turned its "Added in `0.31.0`" into `0.32.0`, a
false statement about our own history, in a file that ships in the tarball.
Corrected. The list is now every tracked `.md` and `.txt` minus six declared
exemptions: 16 → 79 surfaces, 34 → 52 dated claims, 26 verified against
published tarballs. The widening found six claims that had never been checked,
on LIMITATIONS, TRUST and two example READMEs, and three of the six probes
written for them were wrong and were refused.

`npm run bump:version` replaces the hand-written find-and-replace that caused
that corruption and two others. A release touches thirty files and three
categories of string that look identical: a current-state claim (replace), a
dated historical claim (never), and a git ref (never — and the discriminator is
that a `v` prefix means a tag). It reports every line it declines to touch, and
it does not touch the counts, which come from a measured run.

Its own first use then over-replaced narrative history in three source comments,
so it now leaves `.mjs` and `.ts` alone entirely. The reasoning is which
direction of error is detectable: under-replacing is caught by
`check:versions`, over-replacing is caught by nothing.

### `check:migration-docs`: every migration has an entry, and the reverse

Migration `012` shipped with `0.17.0` and `MIGRATIONS.md` — the file the README
tells an adopter to budget an upgrade against — did not mention it in any form,
for fifteen releases. `check:migrations` executes every migration against the
schema it upgrades, so the file was never in doubt; nothing compared the files
against their documentation. Both directions now, plus `manifest.expects`
against the highest accounted version. It caught a missing entry on its first
run, written twenty minutes earlier.

### Fixed — the grant-depth figure was fourteen releases stale

`LIMITATIONS.md` entry 2 and the README both said the read cost is **linear** in
grants per subject, quoting 4.3 ms at five grants and 5 911 ms at a hundred
thousand. That stopped being true in `0.17.0`:
`benchmark/load/RESULTS.md` H4b measures 30.4 ms at **two hundred** thousand
concentrated grants, 1.13x the owner read. RESULTS.md carried both tables and
said which was which; the two surfaces everybody reads carried only the old one.

Every instance of this defect so far has been a published claim the artifact
could not satisfy. This is one the artifact beats by a factor of 2 592, left
standing for fourteen releases, and it cost us the first line of an outside
assessment. A limitations list is not safe because its errors are in our
disfavour: it is read as current either way.

## [0.32.0] — 2026-10-14

### A retried share is no longer a second share

A reviewer's first criticism of this library was its read cost under many
grants, quoting `5.9 s at 100 000` from our own README. That figure had been
wrong since `0.17.0` and is corrected in the same release as this (see below).
What his criticism got right, and what no number fixes, is the sentence
underneath it: **`shares.create()` is not idempotent, so a grant id is not a
person's access.**

LIMITATIONS entry 2 has said exactly that since the beginning. Thirty releases
of disclosure did not stop it being a trap:

```
const a = await fl.shares.create(id, { as: 'alice', withUser: 'bob' });
const b = await fl.shares.create(id, { as: 'alice', withUser: 'bob' });  // double click
await fl.shares.revoke(a.grantId, { as: 'alice' });                      // "removed"
await fl.files.get(id, { as: 'bob' });                                   // still reads
```

`test/share-idempotency.test.ts` asserts that sequence directly, so the trap is
on the record before anything claims to fix it.

**`idempotencyKey`, on `share()` and `shares.create()`.** Your own name for one
act of sharing. A repeat of the same key on the same file returns the grant that
already exists, with its ORIGINAL expiry and cap, and `replayed: true`. Schema
version 12 → 13: one nullable column and one unique partial index, additive,
nothing to backfill. `migrations/013-share-idempotency.sql`, not transactional
(`CONCURRENTLY`).

The uniqueness is the mechanism, not a lookup in the engine: two concurrent
retries race to insert, one wins, the loser catches the violation and reads the
winner's row. A SELECT-then-INSERT has a window between the two statements and a
double-clicked button is the traffic that finds it.

**A key is scoped to the FILE, and a key reused for a different subject is
refused** with the new `idempotency_key_reused` (409). Returning the stored
grant because its key matched would tell the caller that this subject has access
when the row belongs to another one — a confused deputy built out of a
convenience feature. A key also keeps applying after its grant is revoked, so a
retry arriving late returns the revoked grant rather than minting access that
was already taken away.

The engine never invents a key. Inventing one would mean choosing an expiry
policy on the caller's behalf, which is the thing this library refuses to do
everywhere else.

### `revoke()` says whether that person can still read the file

It returned `void`, which was the quiet half of the same trap: the call
succeeded and said nothing about whether access had actually gone.

It now returns `{ grantId, subjectType, subjectCanStillRead }`.
`subjectCanStillRead` is computed by re-running the read decision for that actor
after the revoke, inside the same transaction — not by counting remaining
grants, which undercounts. A role grant with a `viewer` floor and one with an
`editor` floor are different subjects that both authorize an editor, so "no
grants left naming this person" can be true while the person still reads.
`null` for a link, an anonymous, an org or a role grant: there is no single
person to ask about, and `false` would read as "nobody can get in now".

**The probe is handed the store with no chain to write to**, and that was a
defect caught by its own test. `authorize()` is pure on an allow — the audit is
always the caller's — but on a DENY it emits the event itself, and a revoked
subject is precisely the deny case. The first version of this put a `file.read`
DENY on the chain attributed to somebody who had asked for nothing: an invented
security signal, which is worse than the convenience it bought. Diagnosed after
reading `authorize()` and not `decideFile()` underneath it.

### The grant-depth number in LIMITATIONS and the README was fourteen releases stale

Both said the read cost is LINEAR in grants per subject and quoted `4.3 ms at
five grants, 5 911 ms at a hundred thousand`. That stopped being true in
`0.17.0`, when the short-circuit moved into SQL: `benchmark/load/RESULTS.md` H4b
measures 30.4 ms at **two hundred** thousand concentrated grants, 1.13x the
owner read. RESULTS.md carried both tables and said which was which; the two
surfaces everybody reads carried only the old one.

Every instance of this defect so far has been a published claim the artifact
could not satisfy. This is one the artifact beats by a factor of 2 592, left
standing for fourteen releases, and it cost us the first line of an outside
assessment. A limitations list is not safe because its errors are in our
disfavour: it is read as current either way.

### `MIGRATIONS.md` was missing entry 12 entirely

Migration `012` shipped with `0.17.0` and this file — the one the README tells
an adopter to budget an upgrade against — did not mention it, in any form.
Nothing checked that the manifest and `MIGRATIONS.md` agree, so a reader
auditing the schema history from there would have concluded there was no change
between `0.16.0` and `0.18.0`. Entry 12 is now written, with the measurements,
and entry 13 describes this release. The README's "ten numbered entries" was
also wrong; there were eleven.

## [0.31.0] — 2026-10-13

### The audit read takes a time window, and its absence was found by an eval

`AuditFilter` had `decision`, `fileId`, `actorId`, `action` and `limit`. No time
range -- while `trimAuditChain` has taken a `before` instant since 0.16.0. **This
API could DELETE history by time and could not READ it by time.** "Show me the
last ninety days", which is the first thing any compliance screen asks, had no
expression: a caller pulled rows under a guessed `limit` and filtered in
JavaScript.

`{ since, until }` on `fl.auditLog()` and `fl.orgs.audit()`, and
half-open -- `[since, until)` -- so consecutive windows tile without
double-counting the row that lands exactly on a boundary. A closed range is
right eleven months a year and wrong on the twelfth. Passed as `Date` objects
and sent as `timestamptz`, so no string formatting and no client timezone can
reinterpret them. A test asserts the tiling property rather than only the two
bounds.

**HOW IT WAS FOUND, because the method is the point.** A scenario ending in a
compliance screen was added to the Agent Skill's eval set and answered twice,
with and without the skill, graded blind against ten assertions written first.
The with-skill answer invented a `since` option and flagged it as a guess to
verify. It was a good guess at an API that should have existed.

A mechanical check -- the facade's method names against the skill's text -- had
run the day before and could only ever find the SKILL wrong. This run found the
PACKAGE wrong, by asking it to do the obvious thing.

### What the same run found in the skill

Two gaps, both now closed where the compliance screen is discussed:

- **The 404-not-403 rule did not transfer.** The skill states it once, about
  file reads. A capability denial behaves identically -- `orgs.audit` without
  `read_audit` is `404 insufficient_role`, the same answer a stranger gets --
  and the answer never said so, so a reader would branch on a thrown error
  rather than on their own session.
- **The resolved audit view was never described**, so the answer invented field
  names (`e.at`, `e.actor`, `e.fileName`) and flagged them as guesses. Now the
  skill names `row.actor.label`, `.externalId`, `row.file.name`, `row.summary`
  and the `resolution: 'unresolved'` case.

Grades: 7/10 with the skill, 2/10 without, seven of ten assertions
discriminating -- the largest gap any run in this project has produced. The
without-skill answer designed a second audit table from scratch for a developer
who had opened by saying they already use the library.

`skills/filelayer-integration/evals/MEASUREMENT.md` carries the run, including what is thin about it: one run
per arm, and the author of the scenario had written the paragraph it rewards
hours earlier, which makes the three FAILURES the trustworthy part and the seven
passes partly a check that a fresh edit reads as intended.

### Also

The skill's audit-growth warning predated the thing that grows it fastest.
Reading the trail has appended an event since 0.27.0, so the compliance screen a
developer builds next is itself a growth source -- about 2 880 rows a day per
viewer at a thirty-second poll -- and the warning named only `trimAuditChain`.
Fixed with the answer attached rather than just the caution: do not poll, load
on open.

And `filelayer audit` is now a decided absence rather than a pending one. The
command exits 2 and prints the three lines to use instead, because answering
`unknown command` would tell an operator they mistyped. The reasoning is in
`cli.ts`: this tool holds `DATABASE_URL`, so a `--as <admin>` flag would run a
permission check that cannot mean anything and would put an administrator's name
on the chain for a read they did not make.

## [0.30.0] — 2026-10-13

### `auditReader(db)`: reading the trail needs a database and nothing else

`cli.ts` has said since the CLI shipped that there is no `filelayer audit`
because "reading the trail needs a Filelayer instance, which needs a storage
adapter it would never use". That was right about the obstacle and wrong about
where it was.

The three reads -- `auditLog`, `verifyAuditChain`, `auditCheckpoints` --
reference `this.storage` **zero times**. `PostgresStore` takes a `Queryable` and
options. `authorizeOrg` takes the store, which is the entire authorization path.
Nothing on the audit read path touches storage: the requirement came from where
the methods LIVE, not from what they DO. A file engine needs somewhere to put
bytes, and these three methods were sitting inside one, inheriting a
precondition that is none of their business.

`auditReader(pool)` returns `{ log, verify, checkpoints }`, taking the same
`Principal` and org id as the long path.

**It is narrower, not more trusting**, and that is the half worth testing.
`read_audit` is enforced, so a plain member of the org gets a 404 and a
cross-tenant read is refused; a successful read still appends the `audit.read`
event 0.27.0 added; and a DENIED read is recorded too, so an attempt through the
narrow door is not invisible. Holding a connection is not standing. Four of the
seven new tests exist for that sentence, because "fewer dependencies" quietly
becoming "fewer checks" is the shape of the privilege escalation this project
nearly shipped in 0.28.0 through a lookup helper.

**One implementation, two doors.** The functions live in `audit-read.ts` and
`Filelayer`'s three methods delegate to them, so there is one authorization path
and one place the event is written. Two copies of an authorization decision
would have been a worse defect than the one being fixed.

### The three things not done instead

- **A memory or null adapter.** It constructs a lie: the object declares a
  `provider`, which is half of `UNIQUE (storage_provider, storage_key)` and so
  part of an object's identity, for a store it never writes to. And an adapter
  that is present is an adapter somebody uses.
- **Querying `audit_event` directly.** Skips `authorizeOrg`, so the read is not
  authorized, and since 0.27.0 it would also not be recorded. Going around a
  feature is not a shortcut.
- **Making `storage` optional and throwing on use.** An object that claims to be
  a file engine and refuses half its methods is a partial truth. The honest
  shape for "less than a Filelayer" is a smaller object.

### What this does NOT settle

Whether `filelayer audit` should exist. The obstacle is gone; the question is
not. That command would have to decide whose authority it reads on, and
`--as <admin>` runs a real `read_audit` check that cannot mean anything in a
tool whose own header says "if you can run it, you were already root" -- the
convincing check on top of root access that the same header refuses. Reading as
an operator identity is defensible and is a new concept in the authorization
model rather than a flag. `cli.ts` now says which half of its old reasoning was
wrong and which half stands.

### Also

A draft of the new suite asserted `file.put` and `org.create` as action names,
which are the facade's method names and not what the engine records
(`file.create`, `member.bootstrap`), and read the chain result as `ok` where the
field is `valid`. Both were invented rather than measured, which is the third
time in three days a test of mine has asserted a vocabulary I did not check. The
names are now read off a run and the test says so.

## [0.29.0] — 2026-10-12

### `doctor` checks whether the credentials work, not just whether a stranger can read

`anonymousReadFinding` asks whether a STRANGER can read the bucket and needs no
credentials to ask it. The complementary question was unanswered: whether the
credentials this deployment holds are accepted at all. An operator with a typo
in `S3_SECRET_ACCESS_KEY` got a completely clean `doctor` and found out on the
first upload, from an end user.

One signed GET on a key nobody has. Three outcomes, each reported as what it is:
accepted, rejected, or not an authentication answer at all -- a 500 from a
broken store is not a verdict on credentials and does not pretend to be.

**GET rather than HEAD, which is a correction.** HEAD was the obvious choice,
no bytes to transfer, and it loses the provider's error code: an HTTP HEAD
response carries no body, so the XML parse finds nothing and every failure
arrives as a bare status. `AccessDenied` and `SignatureDoesNotMatch` are
different problems with different fixes -- a key without permission versus a key
that is wrong -- and collapsing them into "403" makes the operator guess. Found
because a test asserted the code was reported and it was not.

**The store's own sentence is not relayed.** `s3Error` folds the provider's
`<Message>` into the Error, and AWS answers `SignatureDoesNotMatch` with a body
that names the access key id. Only the structured code and status are reported.
A test asserts that a body carrying `AKIAIOSFODNN7EXAMPLE` does not reach the
output, so the choice fails loudly if somebody "improves" it by printing the
message.

**What it still does not prove: that the bucket exists.** A missing bucket
answers the same 404 as a missing key, to both probes. The `ok` finding says so
in its own text rather than letting an operator infer more than was measured.

### The header of cli.ts was advertising a gap that had been closed

That file's "what it is not, yet" section said `doctor` "says nothing about
whether your bucket exists, is reachable or is private, which is a real gap".
`anonymousReadFinding` had closed the privacy half and runs on every path. The
paragraph announcing the absence stayed.

Noticed while reading the header to decide what to add next, which is the only
reason it was noticed at all: no gate here reads prose inside a `.ts` for
staleness. A document that understates the product is a milder defect than one
that overstates it, and it is the same defect -- this one would have had a
reader conclude the tool was less careful than it is, and it had us planning to
build something that existed.

## [0.28.0] — 2026-10-12

### `orgs.audit()` can ask all five questions, not two

`AuditFilter` has always had five fields. The facade exposed `decision` and
`limit` and dropped `fileId`, `actorId` and `action` -- on the tier the README,
the quickstart, the guides and the Agent Skill all teach. So the documented way
to use this library could not ask "who read this file's history" or "what did
this person do", which are the two questions an investigator starts from.

Found while shipping 0.27.0: a draft test passed `action` and typecheck refused
it. The type system was doing its job about a gap nobody had named.

`file` and `user` speak the facade's vocabulary. `file` is the id `files.put()`
returned, which is already the internal one. `user` is an external id and is
resolved by a NEW LOOKUP-ONLY resolver, which is the part that needed thought:
`ids.actor()` upserts, by design, because an external id arriving to own a file
is whatever the host application says it is. On a read path that is wrong --
filtering by a name never seen would CREATE that actor as a side effect of a
question.

**An unknown `user` throws rather than matching nothing.** Deliberately
asymmetric with `file`, which is passed through unchecked, and the asymmetry is
about what a wrong answer would mean. A mistyped name silently matching no
events reads as "this person did nothing", which in an audit context is not an
empty result but a false exoneration. A file id is an opaque uuid the caller got
from this API rather than typed -- and a DELETED file still has events, so
requiring it to exist would break auditing the thing most worth auditing.

### A privilege escalation this nearly introduced, written down because it was close

The new resolver was first written as a WIDENING of the existing `findActor`,
which looked like the same query with one condition relaxed. It is not.
`findActor` also resolves the principal that ACTS -- `resolveActorOrDeny` calls
it for every `as:` on this tier -- where `deleted_at IS NULL` is what stops a
deactivated user from continuing to operate. Relaxing it there would have let a
soft-deleted actor keep acting: a privilege escalation reached through a
convenience for an audit filter.

Caught by `typecheck` complaining about a duplicate implementation, which is a
lucky way to find it rather than a good one.

Two semantics, two names, and the longer one --
`findActorIncludingDeleted` -- is the one that bypasses a deletion check, so
nobody reaches for it by accident. Soft-deleted actors resolve THERE and only
there, because auditing somebody who has left is not an edge case: it is the
main case, and it is why `audit_event.actor_id` carries no foreign key.

A test now pins both halves: a soft-deleted actor cannot act, and what she did
is still answerable.

## [0.27.0] — 2026-10-12

### Reading the audit trail is itself an audited act

`LIMITATIONS.md` entry 16 is closed and gone. A successful read of the trail
used to write nothing, so a caller with standing could read an organisation's
entire history -- every file name, every actor, every denial and its reason --
and leave no trace. The trail answered "who touched this file" and not "who
read the trail", which is a hole in the shape of the person most likely to use
it: several compliance regimes treat access to an audit log as a loggable event
precisely because it is the record an insider consults first.

`auditLog()`, `verifyAuditChain()` and `auditCheckpoints()` each now append one
event. The code carried `emitAllow: false` with the comment "reading the log
should not spam the log", and that sentence was the whole of the argument
against doing this.

**One correction to what the limitation said.** It claimed `orgs.audit()` and
`auditLog()` "write nothing". That was imprecise in our own favour: a DENIED
read has always been recorded, because `emitAllow: false` suppresses only the
allow. The gap was the successful read.

**What is recorded:** one row per call, with the filter the caller asked for in
`context`. `AuditFilter` is five scalars and none is sensitive, and the shape of
the question is the part that matters -- "read everything for actor X" and "read
one file" are different acts.

**What is not, and why, because it is the obvious next field:** the number of
rows returned. The event is written during authorization, before the query runs.
Counting rows means writing after it instead, and then an authorized read that
subsequently fails leaves no trace at all -- when the authorization is precisely
what happened. The row count is a property of the data; the row is a record of
the act.

**On volume.** A dashboard polling the trail every thirty seconds adds about
2 880 rows a day per viewer, and the tempting answer is to coalesce identical
reads by one actor into a single row with a count. Refused: it makes the record
lie exactly where an insider would lean on it -- "I only looked once" when they
looked fifty times. A polling dashboard is an application design problem, and
`audit_checkpoint`'s `trim` is already the designed answer to a chain that has
grown. No schema change: `action` is free text.

**A read sees itself**, since the event is written before the query. Asserted
rather than assumed, because the alternative -- recorded but invisible until the
next read -- would be a chain that lies about its own latest state.

### The MCP audit tool stays off, for a different reason

`exposeAuditTrail` was off *because* of entry 16. That reason is gone, and
reusing a default whose justification has gone is how a default becomes
superstition. It stays off on the argument that always sat underneath and never
depended on the gap: the trail is an organisation's whole history, and a tool
that returns it copies all of it into a model's context. That is the same
argument as `returnFileBytes`, applied to the record instead of the document.
Said in all five places that carried the old reason.

### Two things found while doing it, both recorded rather than bundled in

- **`test/audit-context.test.ts` was written to fail when this shipped**, and it
  did. Turning its assertion around is what forced the published limitation to
  be deleted in the same commit, which is what it was for.
- **`PROPERTY 11` in the security suite counted with two instruments** --
  `countAudit` before and `auditLog().length` after -- so the moment reading
  became auditable the instrument began perturbing the measurement and the delta
  read 2 instead of 1. The added event was correct; mixing instruments was the
  bug. It now counts in the database on both sides and selects the denial rather
  than taking the newest row.
- **The simple facade exposes two of `AuditFilter`'s five fields** (`decision`,
  `limit`; not `fileId`, `actorId`, `action`). Found because a draft of the test
  passed `action` and typecheck refused it. Those three are exactly what an
  investigator reaches for, and `action: 'audit.read'` is the filter this very
  change creates demand for. Not bolted on here: it needs a lookup-only actor
  resolver first, because `ids.actor()` upserts and filtering by an unknown name
  would create an actor row as a side effect of a read.

## [0.26.0] — 2026-10-11

### The MCP registry entry, prepared and checked

`server.json` at the repository root, under the namespace `dev.filelayer/core`
-- DNS-verified on a domain we own rather than tied to a GitHub organisation, so
the published name does not describe a place the repository might move away
from.

`package.json` now carries `mcpName`. That is not decoration: the registry
proves we own `@filelayer/core` by reading that field out of the PUBLISHED
package and comparing it to the server name in the entry. Which is also why
this is a release -- the marker has to be in the tarball before the entry can
be published at all.

The entry documents all fourteen environment variables the server reads, with
`isRequired` on the three it refuses to start without and `isSecret` on the
ones that carry credentials, so a client offering a configuration form offers
one that can work.

**A gate, because that entry restates five things it does not own.** A version
in two places, the package name, the server name, and the exact argv a client
will run. A stale registry entry is the worst kind of stale document in this
project: a client reads it and tries to START something. `check:registry`
holds down that the ownership marker equals the server name, that both versions
equal the package's, that the npm identifier is this package, that the argv is
the same one the README prints -- the README's being the one `check:published`
actually executes, so a difference means the registry entry is the unverified
copy -- and that every variable the server reads is documented with the
required ones marked. Verified by breaking each of those four ways and watching
it name the right one.

Not submitted. It needs a DNS TXT record on filelayer.dev and an authenticated
publish, neither of which can be done without the credentials for the domain and
the registry account, and the registry is in preview with data resets possible.
Prepared up to that point.


## [0.25.1] — 2026-10-11

### The client configuration published in 0.25.0 does not work

The README printed, for a reader to copy into their MCP client:

    "args": ["-y", "@filelayer/core", "filelayer-mcp"]

npm answers that with `could not determine executable to run`. A package with
two binaries has no default, so the package name selects nothing and the second
word is passed as an argument to a binary that was never chosen. The form that
works needs `-p`:

    "args": ["-y", "-p", "@filelayer/core", "filelayer-mcp"]

Corrected in the README and in llms.txt. The wrong one shipped in 0.25.0 and was
hoisted into the packument, which is why this is a release rather than a commit.

**The copy-paste block is now executed.** `check:published` extracts the `args`
array out of README.md and runs it against the package it just installed from
the registry, expecting the server's own refusal about missing storage -- which
is the only outcome that proves the binary resolved rather than npm failing to
find one. Verified in both directions: with the broken configuration restored,
the gate reports `could not determine executable to run` and names the command
it ran.

Nothing could have caught this by reading, and I did not catch it by reading
either. It came out of fetching the registry's own schema documentation to
prepare the submission, reaching the example for an MCP server embedded in a
CLI tool, and noticing that our two binaries make the documented invocation
ambiguous. The lesson is the one this project keeps relearning in new costume:
a configuration block is a claim, and an unexecuted claim is a guess.


## [0.25.0] — 2026-10-10

### `filelayer-mcp`: a server a client can actually start

A second binary. `filelayerMcpServer()` is for an application that already has
an instance and a session, and that shape is unusable as a published entry
because there is nothing to point a client at. This one builds the instance
from the environment, so a client starts it with a command and an `env` block:

    {
      "mcpServers": {
        "filelayer": {
          "command": "npx",
          "args": ["-y", "@filelayer/core", "filelayer-mcp"],
          "env": {
            "DATABASE_URL": "postgres://...",
            "FILELAYER_AS": "user_alice",
            "FILELAYER_ORG": "org_acme",
            "FILELAYER_DATA_DIR": "/srv/filelayer-data"
          }
        }
      }
    }

This exists because of a conclusion rather than a plan. The intention was to
submit the MCP server to the official registry; the registry lists servers
whose installation method is publicly available, and ours had none -- an entry
pointing at `npx @filelayer/core` would have done nothing. Registering it would
have published something that cannot be installed as advertised. So the entry
point came first, and the registry submission is now a defensible thing to do
rather than a box to tick.

**`FILELAYER_AS` comes from whoever configures the client, never from a
conversation.** One process speaks for one subject, fixed before any tool is
registered. If your product has many users you start a server per user. That is
the cost of the property and it is the only reason any of this is safe to hand
to an agent.

**No in-memory storage default.** With neither `FILELAYER_DATA_DIR` nor
`S3_ENDPOINT` set it refuses to start and says why, because a `MemoryStorage`
fallback is the worst possible default: it works in the demo and loses the
first real file when the client restarts the process.

The three dangerous tools stay off unless the operator sets the flag to exactly
`true`, so a typo is off rather than on.

Six tests. Five are refusals and need no database -- each one is a
misconfiguration that would otherwise reach the operator as "server failed to
start" with nothing to act on -- including one asserting that **nothing is
written to stdout while failing**, because stdout carries protocol frames and a
diagnostic on the wrong stream is a parse error that reads like a broken server.
The sixth spawns the binary from a real MCP client over real stdio against a
real PostgreSQL, gets the default seven tools, calls one, and checks the audit
trail carries the agent label. It skips where there is no server, as the
contention suites do.

Writing it left the embedded Postgres running, so the file passed every
assertion and then hung forever -- reported as a timeout with no failing test.
The `after` hook now stops it, which is what the two existing suites that use a
real server already did.

### npm keywords

`mcp`, `model-context-protocol`, `mcp-server`, `agent-skills` and `cli`. Each
one names something this package actually ships; a search for "mcp file
storage" could not find it before.


## [0.24.0] — 2026-10-10

### The Agent Skill ships in the package, because nothing could find it

`skills/filelayer-integration/` is in the tarball. Until now it existed only in
a directory of the repository that nothing pointed at: not the README, not
`llms.txt`, not the website, not `files`. It had been written, graded over two
rounds and had its triggering measured across 26 requests -- and none of that
was worth much, because the measurements all assumed the skill was already
loaded in a session, when the prior problem was that nobody could load it.
Aiming was measured and shelf space was not.

Install it by copying it out of your OWN node_modules:

    mkdir -p .claude/skills
    cp -r node_modules/@filelayer/core/skills/filelayer-integration .claude/skills/

**That channel is the point, not a convenience.** The copy in the package
carries the version it describes and cannot drift from what you installed. A
copy taken from the default branch describes whatever is newest, which may be
API your version does not have -- and a skill that confidently teaches a
function you cannot call is worse than no skill, because the agent trusts it.
The stamp is enforced: `check:copies` fails if the shipped SKILL.md stops
matching the repository's or if its version line goes stale, and
`check:published` fails if `files` ever stops including `skills`.

Under `.claude/skills/` it applies to every session in that repository and is
committed, so a colleague's agent gets it too; `~/.claude/skills/` makes it
personal to one machine.

The README and `llms.txt` now both carry it, which is the half that reaches
somebody who has not installed anything yet. The website does not, and that is
the remaining gap in this channel.


## [0.23.0] — 2026-10-10

### `filelayer doctor` answers the question that actually matters

It now reports whether the bucket serves an **unauthenticated** read, which is
the most common way everything this library provides gets undone: Filelayer
decides who may be GIVEN a URL, and it has no say in who the object store will
answer.

**The probe writes nothing and uses no credential.** An unsigned GET of a key
that does not exist separates the two cases on its own:

  403  the store refuses an anonymous reader, and refuses without revealing
       whether the key exists. This is what a private bucket does.
  404  the store answered the anonymous reader honestly, which means it is
       willing to serve them. For a bucket holding other people's documents
       that is the product undone.

A check that cannot read a credential cannot leak one, and writing nothing
means `doctor` stays read-only and needs no flag and no confirmation. A test
asserts that neither `S3_ACCESS_KEY_ID` nor `S3_SECRET_ACCESS_KEY` reaches the
output even when both are set.

**What it does not establish, and says so.** A refusal is evidence about the
bucket root only: a policy that opens one prefix answers identically and is
still public where it matters. And this says nothing about whether your
credentials work, which needs a signed request and is not here.

**When `S3_ENDPOINT` is unset it says the bucket was not checked**, rather than
saying nothing -- including on the paths where the database never answers,
which is the most common first run. The first version of this ran the storage
check only after a successful connection, so `filelayer doctor` with no
`DATABASE_URL` yet was silent about storage, which is the silence the check
exists to end.

Seven new tests, against a stand-in store that answers one fixed status, since
the three real answers are 403, 404 and anything else. Writing them turned up a
trap worth recording: the test helper used `spawnSync`, which blocks the test
process's event loop, so the spawned CLI asked an in-process HTTP server for
bytes that it could not serve until the spawn returned. A deadlock, which
presented as the whole test file printing `TAP version 13` and nothing else.
The helper is asynchronous now.


## [0.22.0] — 2026-10-09

### A CLI, deliberately small

    npx filelayer doctor
    npx filelayer schema status

Two commands, both read-only. `doctor` reports the Node version, whether
`DATABASE_URL` is set and reachable, and what state the schema is in, with a
`fix` line on every problem and `--json` for an agent to parse.

**What it refuses to be, and why.** This tool reads `DATABASE_URL`, and
whoever holds that string already has complete authority over every file row,
every grant and the audit chain itself. So unlike the MCP server, which is
scoped to one subject and enforces, the CLI cannot enforce anything and must
not pretend to. There is no `filelayer share`, no `filelayer download` and no
`filelayer delete`: those are an application's operations performed with a
credential that bypasses the application, and a convincing permission check on
top of root access is worse than no check, because it reports that something
was authorized when nothing was.

**Secrets do not come from arguments.** There is no `--database-url`, and
passing one -- or `--password`, or `--token` -- is an error rather than being
ignored, so a script that leaks a credential into CI logs fails loudly instead
of appearing to work. A connection failure prints the driver's message and not
the connection string; a test asserts that neither the password nor the
username reaches the output, because that output goes into terminals people
paste from.

Exit codes separate the two kinds of non-zero: **1** means problems were found,
**2** means the command could not run. A script that treats every non-zero the
same cannot tell a misconfigured database from a typo.

`pg` is now declared as an OPTIONAL peer dependency. It is still not a
dependency and `npm install @filelayer/core` still has zero runtime
dependencies; the CLI is the only part that needs a driver, and it asks for it
at runtime and names it, which is what `createTestDb()` already does for
PGlite.

**It says nothing about your bucket.** Not whether it exists, not whether it is
reachable, not whether it is private. A public bucket is the most common way
this product's guarantees get undone, so a clean `doctor` run is not evidence
about storage, and `--help` says so rather than leaving the silence to be read
as approval. There is also no `filelayer audit`: reading the trail needs a
subject, and the subject question is the one this tool cannot answer honestly.
Both are worth building and neither is worth guessing at.

### `examples/mcp`, driven over real stdio

A launchable MCP server and a `verify.mjs` that SPAWNS it as a subprocess and
exchanges protocol frames over its stdin and stdout, in 27 checks, run in CI
against a freshly packed tarball. The package's unit tests use an in-memory
transport: faster, and blind to a whole class of failure, because a server that
writes one stray line to stdout passes every one of them and is unusable from a
client. This was the one agent surface with no runnable example.

Writing it turned up nothing wrong with the library and one thing worth knowing
about the MCP audit tool: a probe at a file id that does not exist is recorded
against the SYSTEM chain rather than the tenant's, because charging an
enumeration attempt to a tenant would itself leak whether the file is theirs.
That chain is cross-tenant, so a server scoped to one subject does not expose
it, and `file_audit` therefore cannot answer "did anyone try ids they should not
have". Documented in the example rather than filed as a limitation, because the
library is doing the right thing and the limit belongs to the tool.

## [0.21.0] — 2026-10-08

### An agent can operate this now, and the audit trail can tell that it did

`@filelayer/core/mcp` builds an MCP server over an instance. Seven tools by
default -- list, describe, list grants, share with a person, create a link,
revoke one grant, remove a person -- plus three that are off unless asked for.

CORRECTION, same day: the first published wording of this entry, and of the
README and llms.txt, said "eight tools by default" while enumerating seven. The
list was right and the number was wrong. Found by smoke-testing the PUBLISHED
package rather than the checkout, which is the only place that count can be
read honestly. `test/mcp.test.ts` now asserts the default set by name, so the
number in the prose is pinned to the code instead of to my memory.
Both sharing tools require an expiry.

**The subject is fixed at construction and is not a tool parameter.** The
obvious design is a `user` argument on every call, and it is a backdoor with a
schema: the agent chooses who it is, so every permission check in the product
becomes advisory. One server speaks for one subject in one organisation.
Serving several people means several servers, which is the cost of the property
and is not hidden.

`allowDestructive`, `returnFileBytes` and `exposeAuditTrail` default to false.
The third one is off because of the limitation below, not out of caution.

The module needs `@modelcontextprotocol/sdk` and `zod`, both OPTIONAL peer
dependencies, so `npm install @filelayer/core` still has zero runtime
dependencies. The factory is async because it loads them dynamically: a static
import of a missing optional peer fails with Node's `ERR_MODULE_NOT_FOUND`,
which names one package and neither the second one nor the command. This names
both and the command, which is what `createTestDb()` already does for PGlite.

### `AsOption` carries audit context

`files.*`, `shares.*` and `orgs.audit` now accept `ip` and `userAgent`, and
record them on every event the call produces.

`Principal` has carried both since the beginning and the route layer passes
them, but this tier -- the one the README, the quickstart, the guides and the
Agent Skill all teach -- did not expose them, so a call made through it wrote an
event with `user_agent` null. That was survivable while every caller was a web
request. It stopped being survivable with an MCP server: an agent acting for a
partner produced a read indistinguishable, in the chain, from the partner
reading it herself. "The partner opened this document" and "the partner's
assistant opened this document" are different facts and the library had nowhere
to put the difference.

Both values are assertions, not measurements. Nothing verifies them and
**no authorization decision reads either one**, which is the same reasoning as
`deliveryFetch` refusing to read `X-Forwarded-For` by itself.

### Said out loud: reading the audit trail is not audited

New LIMITATIONS entry 16. `orgs.audit()` and `auditLog()` write nothing, so a
caller with standing can read an entire organisation's history -- every file
name, every actor, every denial and its reason -- and leave no trace. The trail
answers "who touched this file" and does not answer "who read the trail".

Found while writing a test for the MCP server that asserted the opposite. The
test now pins the current behaviour, so closing the gap fails it and forces the
published limitation to be deleted in the same commit as the fix.

### Also

A new gate, `check:since`, installs the version cited by every "since 0.X.Y"
claim on a published surface AND the version published before it, because
dating a feature late is invisible to a presence check. Two claims in `llms.txt`
were wrong by two releases.

## [0.20.1] — 2026-10-08

No code changed. This release exists because the registry needed a publish, and
saying so is cheaper than inventing a reason.

Releases `0.18.0` through `0.20.0` went out under `--tag alpha`, which the
publish runbook had already ruled against in `0.4.3` and for this exact reason.
Two things followed.

`latest` stayed on `0.17.0` from 6 October until 8 October. For those two days
`npm install @filelayer/core` -- the command printed in this README, in the
quickstart, on the website and in the Agent Skill -- handed a reader a package
with no `deliveryFetch`, no `auditIntegration` and no error catalogue, while
five guides, a worked example and a skill all told them to import exactly
those. Nothing in the suite noticed, because all twenty-three gates packed this
checkout with `npm pack`; none of them had ever run the command the README
prints. There is now a gate that does, and it reads the command out of the
README rather than carrying its own copy.

Moving the dist-tag fixed the install and emptied the description. npm hoists a
version's README into the packument only for the version published *as*
`latest`, and `npm dist-tag add` does not trigger it -- so pointing `latest` at
a version that was published under `alpha` left `"readme": ""` where every
non-browser client and every coding agent looks. This publish restores it. The
README content is unchanged from `0.20.0`; it was in the tarball all along and
simply never hoisted.

---

## [0.20.0] — 2026-10-07

### `auditIntegration()`: check YOUR routes, not ours

Everything else runnable in this project checks us. The suite checks the
library. `examples/starter/verify.mjs` checks the starter and hard-codes the
starter's routes. The guide proofs check the guides. None of them answer the
question an adopter is actually asking, which is whether THEIR application is
correct, and that is where the leak usually is: a route that falls through to a
200, a failed session lookup treated as "no user", a proxy that strips a header
or caches a response it should not.

`auditIntegration({ owner, stranger, app })` takes four callbacks written
against your routes and checks the properties against your running
application. It imports none of your code and knows nothing about your
framework; it makes requests and reads the answers.

What it checks: the owner reads their own file; a stranger cannot, and is
refused **404 rather than 403**, because a 403 confirms the file exists and
lets a stranger enumerate real ids; an anonymous caller cannot; an id your
application has never seen **denies rather than degrading to anonymous**;
`nosniff` and `attachment` are on the bytes; the response is not publicly
cacheable; byte ranges are answered correctly, including the invalid range that
must be **ignored** and the unsatisfiable one that must carry the size; and
revocation lands on the **next request**.

It stops after the first check if the owner cannot read their own file, because
every refusal check below it would pass against a route that refuses everybody.
A harness that cannot start says so as its own problem rather than reporting a
finding about your application.

**The harness is verified against eleven deliberately broken applications**,
each with exactly one property wrong and each of which the matching check must
catch: a stranger served the file, a 403 where a 404 belongs, an unknown id
degrading to anonymous, a stripped `nosniff`, content served inline, a publicly
cacheable response, a 416 for a range that should have been ignored, a 416 with
no size in it, and access surviving revocation. A harness that has only ever
run against a correct application is unverified in the way that matters: every
check could be returning `pass` unconditionally.

---

## [0.19.1] — 2026-10-07

### `0.19.0` shipped the error catalogue and did not export it

`index.ts` never re-exported the errors module. So `ERROR_CODES`, `ErrorCode` and
`isErrorCode` were not importable from `@filelayer/core`, while `llms.txt` and
QUICKSTART both told a reader to use them. `FilelayerError` arrived anyway
through another module's re-export, which is exactly what made it look fine.

**The test did not catch it because the test imported the errors module
directly.** It verified the module, which was never in doubt, and
said nothing about the package surface. That is the same mistake
`check:suite-runs-from-install` exists to prevent one level up: test what ships,
not what you have on disk. The test now imports from the package entry.

`check:errors` now fails the build if the package entry stops re-exporting it,
so this cannot come back quietly.

Nothing else changed. `0.19.0` is not broken, it is incomplete; this supersedes
it.

---

## [0.19.0] — 2026-10-07

**Every error code is enumerated, typed and machine-readable, and the one gate that should have caught a version claim about an unreleased version now does.**

### The version sweep could not see a claim about a version that does not exist

Twice on 7 October a sentence was written about the version the work was going
to ship in, and committed while the registry still said the previous number:
*"until `0.18.0` the Next.js user did not"*, and *"since 0.19.0 `code` was a
union"*. The first was caught by reading a diff. The second was pushed, in
`llms.txt`, which ships -- a published file telling a reader about a release
that did not exist.

`check:versions` let both through, and the reason is worth writing down. The
sweep excuses a version number when a DATING WORD sits in front of it, because
that is how a sentence about the past is supposed to look. `until` and `since`
are dating words. Nothing noticed that the number was in the FUTURE, which no
past tense can make true.

The sweep now rejects any version ahead of `package.json` before it considers
the dating word at all. Both of today's sentences fail it.

### Every error code is enumerated, typed, and machine-readable

**Breaking: `new FilelayerError(status, code)` is now `new FilelayerError(code)`.**
The status is a function of the code, so passing both was 75 chances for the
two to disagree. Checked while changing it: at 73 literal call sites, nobody
had made that mistake yet -- which is the argument for removing the class
rather than adding a check for it. The status is read from the catalogue.

`code` was typed `string`. It is now a union of the 29 codes this library can
produce, so a `switch` over it is exhaustive and `'not-found'` for
`'not_found'` is a compile error rather than a branch that silently never runs.
A code that is not in the catalogue does not build.

**The published tables named eight codes. The library throws twenty-nine.** A
caller who met `upload_not_received`, `bad_cursor` or `upload_size_mismatch`
had nothing to tell them whether those names were stable. Now:

- [`errors.json`](errors.json) ships in the tarball and resolves as
  `@filelayer/core/errors.json`. An agent mapping our codes onto its own
  responses should not have to parse a markdown table, and until now that was
  the only option.
- [`ERRORS.md`](ERRORS.md) is the same thing for a person, with what to do
  about each.

Both are GENERATED from `src/errors.ts` by `npm run build:errors`, and
`check:errors` fails the build if either drifts. It also checks the direction
generation cannot: every code thrown in `src/` is catalogued, and every
catalogued code is reachable -- a catalogue entry nothing can produce is a
promise about an error that does not exist. Three codes are reachable only
through `toPublicError()`, and are listed with that reason rather than left to
look like dead entries.

One distinction the catalogue makes that a bare status cannot: most of the 5xx
codes here are **your configuration**, not a failure. `direct_upload_not_acknowledged`
is a 500 and it means a setting is missing. `internal` is the only one that
means a defect.


---

## [0.18.0] — 2026-10-07

**The delivery routes reach the runtimes that speak `Request` and `Response`, and four published statements that had stopped being true are corrected.**

### `examples/nextjs` was not in the tarball, and every gate passed

Caught by reading a `npm publish --dry-run` listing and noticing an absence,
which is luck rather than a check. `files` in package.json says `examples`, and
that ships whatever is in `packages/core/examples/` -- not whatever is in
`examples/`. The new example was in the second and not the first, so the
document that llms.txt and QUICKSTART both point at was unreachable for the
reader this project says it designs for: an install and no browser.

The list of compared example files was hand-written, which is the third
instance of the same defect found today. It now has to prove it is complete:
every file under `examples/` is either compared against its package copy, or
named in `EXAMPLES_REWRITTEN` with the reason it cannot be identical -- the
four that import the library by a relative path, which cannot be the same
string from two different depths. A file that is in neither fails the build,
and an exemption naming a file that does not exist fails too, so the escape
hatch cannot quietly become a place to hide a deletion.

### The lock file had been two releases behind, and nothing watched it

The package lock file said `0.15.1` while `package.json` said
`0.17.0`. It is not published, so it was on no surface `check:versions`
watched -- but it is the file `npm ci` reads, in CI and on a contributor's
machine. Corrected, and registered as a claim, anchored on the package name
because a bare `"version"` pattern matches every dependency in the file.

### `deliveryFetch`: the delivery routes for Next.js, Hono, Workers, Deno and Bun

**`deliveryHandler(fl)` cannot be mounted in a Next.js App Router**, because it
is a `node:http` handler and an App Router route is `(Request) => Response`.
Nothing in this project said so, and every route it documents is `node:http` --
so the framework most of its readers use was the one with no path through the
documentation. `toResponse()` and `toStreamResponse()` existed and were
mentioned in two lines, but they only build the response: everything AROUND
them was still hand-written on a WHATWG runtime -- `Range` parsing, `206`
derived from `Content-Range`, `416` carrying the object's size, an invalid range
ignored rather than refused, the query-string credential refusal, a path segment
that must be answered rather than thrown on, a password read from a JSON or form
body, and the `401` whose header is the only thing telling a client to retry.

`deliveryFetch(fl, opts)` is those two routes for `Request`/`Response`. It
returns **`null`** for a request it does not own, rather than a 404, so a
catch-all route does not swallow the rest of the application --
`deliveryHandler`'s shape would have.

Two things it will not do for you, both deliberate:

- **It does not read `X-Forwarded-For`.** A `Request` has no socket, so the only
  candidate is a header written by whoever spoke last. On a directly reachable
  deployment that is the client choosing what its own audit log says about it.
  Pass `clientIp` if you sit behind an edge you trust, or record no address.
- **It does not set `dynamic = 'force-dynamic'`.** That is the application's
  file, and without it Next may serve a previously authorized response to a
  later caller.

Nineteen tests, and almost all of them are PARITY tests: the same request goes
through both handlers and the two answers are compared, because a second
implementation of these rules is a second place for them to drift.

### `examples/nextjs`

Upload, list, read, share and revoke in four files, with the one sentence a
reader arriving from the README most needs: the handler in the README does not
work here, and this is the one that does. Twenty-eight checks, driven by CI on
every commit against a freshly packed tarball -- no database and no server,
because `quickstart()` runs PostgreSQL in-process and an App Router handler is a
plain function the harness can call with a real `Request`.

What it does not cover is stated in its README rather than left to be assumed:
Next's own routing, caching, middleware, the edge runtime and the build need a
real Next.js install.

### The documents were telling an agent things that stopped being true

Found by asking what an agent hits when it is handed "add private file uploads
with permissions to this Next.js app" and has only the repo and the tarball.
Three published statements were wrong, and the first one is the expensive kind:

- **`docs/QUICKSTART.md` §7 — the canonical path to production — said there was
  no `schema_version` table and no way to tell what a database has applied.**
  That stopped being true in `0.15.0`: `schema.sql` creates
  `filelayer_schema_version`, stamps it, and refuses a database that already has
  the schema, and `schemaStatus(db)` reports state, version and outstanding
  migrations. Every reader of that paragraph was being sent to hand-roll
  something that already shipped, and `examples/starter/README.md` repeated it.
  Both corrected, with the correction left visible rather than quietly applied.
- **QUICKSTART said to clone the repository to run the suite**, which
  `llms.txt` has said not to do since `docs/VERIFY-WHAT-YOU-INSTALLED.md`
  existed: cloning verifies our checkout rather than the bytes you were sent.
  Now it says what the clone is actually for.
- **Three surfaces gave three different counts for the starter's `verify.mjs`**
  — twenty in the example's own README, twenty-five in `llms.txt`, and
  twenty-four in the script. Both published figures were wrong, in opposite
  directions. `check:versions` now counts the call sites and compares, including
  the one written in words, with the pattern capturing whatever word is there
  rather than the right one.

### `AGENTS.md`

The repository root has 25 Markdown files and nothing said where to start. It
covers the one command (`npm run verify`), the five things that fail a build if
you do not know them — generated pages, byte-identical copies, executed code
samples, measured numbers, the deny-by-default root — and what needs a human.
It points an integrator at `llms.txt` in its second paragraph, because that is a
different reader with a different document.

### A fifth guide, and two gates that were not watching the guides

**[Should I redirect to a presigned URL or proxy private files myself?](docs/guides/serving-private-files.md)**
— the question the first four guides left open, and the one with a measured
answer rather than a preference. A presigned redirect's revocation window is the
URL's remaining TTL, with no operation that shortens it; a proxied read's is one
request. The bill that arrives with proxying is `Range`, and the part that is
easy to get wrong is which failures deserve a `416`: of the five ranges a server
cannot serve as asked, **four must be answered `200`**, because RFC 9110 says an
invalid range is *ignored*. The multi-range case gets its own paragraph, since
the natural implementation — answer the first one under a `206` — is a silent
data-corruption bug.

[`serving-private-files.proof.mjs`](docs/guides/serving-private-files.proof.mjs)
produces both tables against a real HTTP server, and needs no PostgreSQL server:
it runs the database in-process, in about five seconds.

### Two gates were enumerating a growing directory by hand

Found by writing the guide and watching which gates stayed quiet about it.

- **`check:docs`** listed the four guides by path, so a fifth was executed by
  nothing. It now discovers `docs/guides/*.md`.
- **`check:copies`** listed them too, so a new guide could ship in the tarball
  without anything comparing it against the repository copy. The list stays —
  each entry says why that file ships, which is worth the line — but it now has
  to prove it is complete, and adding a guide fails until somebody writes the
  reason down.

Both are the same defect, and it is the one this project keeps finding in its
own tooling: **registration is not coverage.** A checker that was never pointed
at a file reports success.

### Every guide page was publishing an HTML comment as visible text

Found by reading the published page rather than the markdown, which is the one
check nothing here automates. `build-guides` treated an HTML comment as ordinary
prose, so `esc()` turned it into `&lt;!-- ... --&gt;` and all five pages carried
the `<!-- doccheck-setup ... -->` block as a paragraph, in front of readers,
from the day the pages went live. A comment is invisible by definition;
rendering one at all was the bug, and dropping them is not a special case for
one tool's marker. `check:web` now fails on `&lt;!--` in any published
page, so the next escaped-markup defect is caught by a gate rather than by
somebody happening to read the page.

---

## [0.17.0] — 2026-10-06

**Schema version 11 → 12. One index, one query, and a cliff that is gone rather
than fenced.**

### The short-circuit was one layer too late

`resolveStanding` has always stopped at the first live grant supplying the
capability being asked for. It stopped in TypeScript, after the database had
fetched every row and evaluated `grant_is_live(id)` — a recursive function
declared `COST 100` — on each one. A subject holding *n* grants on a file paid
*n* recursive chain walks on every read, for an answer the loop took from the
first.

`share()` does not dedupe, by design, so a retry loop or a nightly re-sync
accumulates them, and anyone holding `share` on a file could do it to one
specific reader through the documented API.

Measured with the new `benchmark/load/grant-depth.mjs`, delegated read, one
machine, before and after:

| grants | before | after |
|---|---|---|
| 5 | 0.88 ms | 0.81 ms |
| 100 | 3.10 ms | 0.63 ms |
| 500 | 9.75 ms | 0.67 ms |
| 2 000 | 38.10 ms | 1.04 ms |

The owner read on the same file stayed flat throughout, which is the control
that makes those numbers mean anything.

Confirmed by `BENCH_CONC=8 npm run bench:load`, H4b, at twice the original
scale:

| concentrated grants | owner p50 | delegated p50 |
|---|---|---|
| 101 000 | 23.6 ms | 26.9 ms |
| 200 000 | 26.9 ms | 30.4 ms |

`RESULTS.md` recorded **5 911 ms** at 100 000 with the owner read at 2.28 ms.

The ROADMAP asked for "a cap, or at least an alarm" — a fence around the cliff.
This removes it instead.

### What it did NOT change, which is the part that needed the care

A capability filter with `LIMIT 1` picks exactly the row the loop picked: the
oldest live grant that supplies the capability. That row also becomes
`parent_grant_id` on delegation, so it sets the ceiling the attenuation trigger
measures a child against, and choosing differently would have been an
authorization change made for speed.

**A miss is not a denial.** When no live grant supplies the capability, the
engine falls back to the full fetch, because it still has to know whether the
subject holds any live grant at all: that is `grant_wrong_capability` versus
`no_membership`, in the refusal and in the audit log. This project shipped that
exact confusion once, in `0.10.0`, when a recipient whose downloads were spent
was refused with `no_membership`. Denials for a subject with many grants still
pay the old cost; allows, the hot path, do not.

### Added

- `getActorGrantSupplying(fileId, actorId, capability)` on the store.
- `benchmark/load/grant-depth.mjs`: one question, on real PostgreSQL, in about
  a minute, with a before/after table. `npm run bench:load` already covers this
  in H4b and remains what settles the number; this is the narrower instrument to
  reach for while changing the lookup.
- `test/grant-lookup.test.ts`, nine tests. Not about speed: about the chosen row
  and the refusal reason being identical to what the loop produced.

### Migration

`migrations/012-grant-lookup-order.sql`, **not transactional**: it is
`CREATE INDEX CONCURRENTLY`, which Postgres refuses inside a transaction.

**Run `ANALYZE file_grant` after applying it.** The file ends with it, and this
is not a nicety: without statistics the planner estimates one row, decides
sorting one row is free, and never considers the new index. Measured at 500
grants, same query and same data: 10.2 ms with the index present and unused,
0.21 ms once it is used.

---

## [0.16.0] — 2026-10-06

**Schema version 10 → 11. A migration, and the first one that fixes something
that raised.**

### The tenant that could not be deleted

`audit_event.org_id` was `REFERENCES org(id) ON DELETE CASCADE`. A cascade is a
DELETE; `audit_no_delete` rewrote that DELETE to nothing; and Postgres refused
its own referential-integrity result:

```
referential integrity query on "org" from constraint
"audit_event_org_id_fkey" on "audit_event" gave unexpected result
```

Creating an org is an audited action, so **every tenant was undeletable**, and
not quietly: the statement raised. Nobody had met it because the library
exposes no org deletion, which means the trap was waiting for whoever first had
to honour an erasure request. The column keeps its meaning and loses the
constraint, exactly as `actor_id`, `file_id` and `grant_id` did before it: an
audit log that forgets what happened when its subject goes away is not an audit
log.

Deleting an org no longer removes its audit history. Erasure is now explicit.

### Retention on a hash chain

A hash chain cannot be cut from the front: the remainder is indistinguishable
from a tampered one. So keeping the log verifiable meant keeping it forever,
and `audit_event` grew without bound for the life of a deployment.

`audit_checkpoint` is the missing piece. A trim records the hash the chain had
reached, how many events went, and over what window. `verifyAuditChain()` meets
the gap, finds the checkpoint accounting for it, and reports an attested gap
instead of a break.

**A removal that leaves no checkpoint is still reported as tampering**, and
that is the property the rest rests on. The delete path is a declaration rather
than a privilege — `SET LOCAL filelayer.audit_trim = 'on'`, scoped to one
transaction — so this stops an accident and an application bug, exactly as the
unconditional rule did, and stops nobody who means it. Attestation is a record,
not a lock, and a trim without a receipt is visible.

### Truncation, from invisible to detectable

`AuditChainResult.lastHash` has always said that replay cannot catch the removal
of the last *n* events: what remains verifies perfectly. `sealAuditChain()`
records where the chain had reached, and a head behind a recorded seal is now
reported as `truncated_past_seal`.

This is a real improvement and **not a solution**, and LIMITATIONS 11 says so in
those words: the seal lives in the same database as the events, so whoever
removes one can remove the other. Pinning `lastHash` outside the database is
still the only fix that leaves the blast radius.

### Added

- `trimAuditChain(orgId, { before | keepLast, note })` — retention, attested.
  `note` is required: a retention run that cannot say why it ran is a deletion
  with a receipt attached.
- `sealAuditChain(orgId, note)` — pin the head without removing anything.
- `auditCheckpoints(orgId)` — what was removed, and the heads on record.
  Authorized like reading the log; the other two are operator jobs and take no
  principal, beside `collectStorageOrphans()` and for the same reason.
- `AuditChainResult` gains `attestedGaps`, `trims` and `seals`, and `problem`
  gains `'truncated_past_seal'`.
- `test/audit-retention.test.ts`, 17 tests on real PostgreSQL. The one that
  matters most deletes through the same privileged path the library uses,
  writes no checkpoint, and requires verification to still call it tampering.

### Migration

`migrations/011-audit-retention.sql`, transactional, refuses a database that
already has `audit_checkpoint`. CI applies it to the `v0.15.2` schema and
compares the result against this release's `schema.sql` built fresh. Entry 11 of
`MIGRATIONS.md` has the reasoning and the two jobs worth scheduling.

Nothing in existing code has to change. If you switch on
`AuditChainResult.problem`, there is a new case.

---

## [0.15.2] — 2026-10-06

**The repository was fixed and the package was not, so for one evening the
website published a procedure the published package could not satisfy.** No
source changes: `src/` is byte-identical to `0.15.1`. What ships is the test
suite fix, the document that tells you how to run it, and a correction to
`llms.txt` that had been sending readers to verify the wrong thing.

### The suite could not be run from an install, three ways

`node --test node_modules/@filelayer/core/test/*.ts` does not work at all. Node
refuses to strip types under `node_modules`, with or without
`--experimental-strip-types` and `--experimental-transform-types`. That is a
Node restriction rather than a bug of ours, but "the tests ship so you can check
every claim from what you installed" rested on it and nobody had ever tried.

`llms.txt` knew about that and answered "clone the repository to run it", which
verifies a checkout rather than the artefact you were sent. That is a different
question, and the weaker one. Corrected.

Copying `test/` and `src/` out, the obvious remedy, leaves fifteen failures: the
suite also reads `schema.sql`, `migrations/` and `examples/`. Copying the whole
package directory out and installing PGlite gives 547 tests, 539 passing, 8
skipped, 0 failing, with no server and no credentials.

### Added

- **`docs/VERIFY-WHAT-YOU-INSTALLED.md`**, which ships. The exact commands, the
  table of counts to expect, and why the obvious invocation does not work. CI
  extracts the command block from that document and runs it verbatim against a
  freshly packed tarball on every commit, then requires the run to match the
  document's own table. The procedure cannot rot without the build going red.

### Fixed

- **`test/real-postgres.ts` imported `pg` at the top level**, so
  `test/contention.test.ts` died with `ERR_MODULE_NOT_FOUND` instead of
  skipping. `pg` is deliberately not a dependency of this package, so anyone
  running the shipped suite hit it: 524 tests and one hard failure instead of
  547 and a clean skip. The skip logic had been correct the whole time and never
  got to execute, because a static import fails before any `before()` hook runs.
  `embedded-postgres` was already imported dynamically ten lines below, so one
  of the two optional dependencies was handled and the other was not.
- **The skip now names which problem it hit.** "No PostgreSQL available" sends a
  reader to check a server that was never involved; the message now distinguishes
  a missing driver from an unreachable server, and says what to install.

### Changed

- `llms.txt` carries a freshness stamp: the version it describes, the date it
  was written, and the one request that cannot be stale. A cached copy of a
  document states a stale version with the same confidence as a current one, and
  in October 2026 an evaluator declined Filelayer while quoting our own sentence
  about live AWS back at us, true when written and false when read.

---

## [0.15.1] — 2026-10-05

**The README led with five paragraphs of warnings and the value was eighty-seven
lines down.** No library code changed; the tarball did, so this is a release.

A reader reviewed the GitHub page and summarised it as "the website sells and
the README frightens". He was right, and two of the specifics were live defects
rather than style:

### Fixed — two live-storage counts disagreed with the suite

README limitation 7 said **"Eleven tests against a real bucket"** while two
other sentences on the same page said twelve. `test/s3-live.test.ts` has
thirteen `it(` with one behind `FILELAYER_TEST_S3_MULTIPART`, so twelve run on
an ordinary commit. Looking for it found a second: `SECURITY.md` said "11 tests
each, a twelfth on the nightly run", which was the count before a test was added
and the sentence did not move.

`check:versions` was green through both, because the live-storage counts are
registered as seven file-and-pattern pairs and neither sentence was one of them.
**That is the third time this gate has been taught the same lesson** — an
allow-list exempts whatever nobody added — so the check now keys on the PHRASE
and applies it to every public surface, spelled-out numbers included, since
`Eleven` is the form that slipped through. The runbook's own version got
registered at the same time, after sitting at `0.13.1` through two releases: the
document that says which commands to run named the wrong release twice.

### Changed — the README leads with what the thing does

Eighty-seven lines to the first line of code became fifty-one. The alpha block
went from forty-seven lines to eleven: one line of status, a link to the trust
page, a link to the limitations, and the design-partner offer.

- **Said once instead of three times.** "Alpha" appeared three times and the
  live-storage evidence three times. The evidence now has one home, a table
  under *What backs that up*, with every number in it gate-checked. Removing it
  from the other two places briefly removed it entirely, which was worse.
- **`LIMITATIONS.md` is a file**, and it ships in the tarball. It was 117 of the
  README's 528 lines. The README keeps the five that would make somebody close
  the tab — no CDN on the private path, read cost linear in grants per subject,
  no resumable upload, org admins reading private files, and alpha — and they
  moved up, to just after the evidence rather than below the licence.
- **`ROADMAP.md`**, which we did not write. It is the nine-item list an
  evaluating agent produced on 5 September 2026 after ranking Filelayer last of
  six, with eight now done and the ninth stated plainly as the one we cannot
  build. It also names what is deliberately never coming, so a reader can rule
  us out without waiting for a version that is not on the way.
- **A three-layer diagram and a comparison table** against hand-rolled presigned
  URLs and Supabase Storage, including the two rows we lose outright: public
  images at volume, and lines of code for a public avatar.
- **Two sentences left.** "This was the single largest blocker to adoption and
  it is resolved" is our history, not the reader's information. And the premise
  that this README is written for an AI agent moved to `llms.txt`, which is the
  file for it — the reader's objection being that stars, issues and design
  partners come from people.

### Added — we are asking for design partners

Three to five, in the README banner and set out in `ROADMAP.md`: help with the
integration and someone on hand while you do, in exchange for being told where
it breaks. No cost, no contract, no exclusivity, and "we evaluated it and here
is why we said no" is a useful outcome.

The same fact as "nobody has deployed this", aimed at the only item on the
roadmap that engineering cannot close.

---

## [0.15.0] — 2026-10-05

**You can now tell which schema version a database is at, and the forward SQL
is a file that has been executed rather than prose that never had been.**

This closes the last engineering item on the list an evaluating agent produced
on 5 September and which has driven the roadmap since: *"a committed
schema-migration story at 1.0"*. Both of the October runs that chose Filelayer
for the contracts scenario named it, unprompted, as the first thing to fix.

### Added — `filelayer_schema_version`, and `schemaStatus(db)`

`schema.sql` creates the table and stamps it as its last statement.
`schemaStatus(db)` reports where a database is, what this build expects, and
which files under `migrations/` are outstanding:

```ts
const s = await schemaStatus(pool);
// { state: 'behind', at: 6, expects: 10, outstanding: [ ... ], history: [ ... ] }
```

`state` is `current`, `behind`, `ahead`, `unversioned`, `partial` or `absent`.

- **`version` is the entry number in `MIGRATIONS.md`**, not the package
  version, and `introduced_in` is the release that introduced it, so neither
  moves when a release ships without a schema change. Most do not.
- **One row per applied change**, not a single mutable value. `max(version)` is
  where the database is; the rows below it are how it got there, which is the
  question an operator has during an incident.
- **A database created from `schema.sql` carries one row**, noting that it was
  created whole and never ran migrations 1 through 9. Nine invented `applied_at`
  timestamps would be a fabricated history in the one table whose entire value
  is being believed.
- **`schemaStatus()` issues no DDL and never will.** There is a test that
  records every statement it issues and fails on any write. A library that
  alters your database because something called a status function is what a
  compliance reviewer refuses, and it would contradict the position
  `MIGRATIONS.md` §2 has always taken: your application owns the migration
  runner. There is still no runner here and there is not going to be one.

### Added — `migrations/`, one file per change, each one executed in CI

`npm run check:migrations` starts a real PostgreSQL, applies `schema.sql` as it
was at the previous release read out of git, applies the migration file, and
compares the result — columns, every constraint definition, every index
definition, enum labels in order, triggers, rules, function signatures — against
the next release's `schema.sql` applied fresh. Then it applies the file a second
time and requires the file's own guard to refuse. Five files, five hops, all
green: `v0.4.4`→`v0.5.0`, `v0.5.0`→`v0.5.1`, `v0.6.0`→`v0.7.0`,
`v0.9.0`→`v0.10.0`, `v0.14.0`→current.

Real PostgreSQL rather than the WASM engine the rest of the suite uses: PGlite
has one backend and answers `CREATE INDEX CONCURRENTLY` with `tuple
concurrently updated`, and two of the five files need it.

### Fixed — the forward SQL in MIGRATIONS.md was a trap

§2 promised "the forward SQL, written to be pasted into your own migration
tool". Checked against the thirteen fenced SQL blocks in that file, it was not
kept:

- **Entry 3 pasted verbatim does both things.** Its block carries
  `2a. Revoke them (recommended)` **and** `2b. ...keep them open and drop the
  inert hash` as consecutive `UPDATE`s, so a runner revokes every
  password-bearing grant and then strips the hashes off what it just revoked.
- **Entry 8 pasted verbatim creates the same index twice.** Three of its four
  blocks are three formulations of one change, offered so you could pick by
  table size.
- **Entry 6's second block carries a `<your_app_role>` placeholder.**
- **Entries 1, 4 and 5 are not complete scripts.** Entry 1 ends by telling you
  to copy three blocks "verbatim from `schema.sql`" at a version this tree no
  longer contains; entry 4 has no forward DDL at all, only a detection `SELECT`;
  entry 5's second block is an `EXPLAIN`.
- **Entries 5 and 8 need `CONCURRENTLY`**, which Postgres refuses inside a
  transaction, so a runner that wraps each file in one — most do — fails.

Nothing in that was false sentence by sentence. Every block is labelled where it
sits. The trap was the instruction plus the shape, and **nobody had walked into
it only because nobody has ever run these migrations: there are no installs.**

That is the third time this project has found the same defect — a claim with no
runner behind it. `examples/starter/verify.mjs` shipped as a test suite nothing
executed. Every documentation gate ran beside the repository rather than inside
an install. And the forward SQL was prose that had never been SQL. The fix was
the same all three times.

§2 is rewritten to say what exists, and §2a documents the table. Entries 1 and
2 are marked unverifiable: they predate `v0.4.4`, the oldest tag, so there is no
earlier schema to apply them to.

### Fixed — `schema.sql` refuses rather than dying part-way

Two guards, on the first statement, inside the implicit transaction Postgres
wraps a multi-statement query in, so a refusal changes nothing:

- Already has the schema → names the version it found and points at
  `migrations/`. It used to reach `CREATE TABLE project` and fail there.
- Has the tables and no version table → says the database predates `0.15.0` and
  to call `schemaStatus(db)`.

`42P07` is still the SQLSTATE, so a first-boot check matching on that is
unaffected. One matching on the message text is not.

### Fixed — `schemaStatus` repeated a defect the starter had already fixed

Its first draft decided `absent` by probing for the `project` table alone.
`project` is a table name an application is entirely likely to already have, so
pointed at the database your own app uses it answered "unversioned, looks like
version 1" — which invites running a migration against somebody else's tables.
`examples/starter/server.ts` had found and fixed exactly this, in a comment
warning about exactly this, and the warning did not travel to the library an
hour later. It counts all nine tables now and reports `partial`, which is either
a half-applied schema or a name collision and in both cases needs a human.

### Fixed — two public surfaces understated how often the schema has changed

README and `TRUST.md` both said the schema "has already had one breaking
change". It has changed six times; `MIGRATIONS.md` has ten numbered entries.
Found by the outside analyst reading only the published package, and it was
understating the cost of adopting us, which is the direction that matters.

### Changed — `examples/starter` uses `schemaStatus()` for first boot

The example readers copy now shows the intended pattern: ask, and act on the
answer. `current` and `absent` proceed; `partial`, `unversioned`, `behind` and
`ahead` stop the boot and print which one it is, with the files to apply and
their `transactional` and `requiresDecision` flags. A server that starts against
a database it does not understand binds the port and then fails every request,
which is a worse outage than not starting.

547 tests, 0 failures. 16 gates green.

---

## [0.14.0] — 2026-10-04

**Six defects, found by giving the published tarball to an outside analyst and
asking it to describe the package.** It was told to look for what the project
does not advertise. It had no access to this repository and was not told who
wrote the catalog it was filling in. Every one of the six is real and every one
had been green in CI, because the whole family of checks in this repository ran
*beside* the repository rather than inside an install.

### Fixed — the shipped test suite could not run from an install

`test/tiers.test.ts` and `test/vault-example.test.ts` imported
`../../../examples/...`. From `packages/core/test/` that is the repository root
and it resolves. From `node_modules/@filelayer/core/test/` it escapes the
package, so both files threw `ERR_MODULE_NOT_FOUND` and **28 tests — every
example-integration test there is — ran for nobody using the shipped suite**,
which is the only audience a shipped suite has.

The copies under `packages/core/examples/` had the mirror-image defect: they
carried the root's `../../packages/core/src/index.ts` verbatim, which from a
copy one level deeper resolves to packages/core/packages/core/src — a doubled
prefix. Two wrong paths that cancelled out in the repository and failed
together everywhere else.

The tests now import `../examples/`, the copies carry `../../src/`, and
`tools/check-package-copies.mjs` gained a declared single-line rewrite so the
rest of those four files stays verified byte for byte — and fails if the
pattern it rewrites ever disappears, rather than quietly collapsing back into
the byte-identity that shipped this.

### Fixed — four documents were cited by files that ship, and did not ship

`TRUST.md`, `SECURITY.md` and `docs/LIVE-S3-TESTS.md` now ship.
`TRUST.md` is the evidence table, the first thing the README links, and the
page that exists so a sceptical engineer can decline quickly — and it was
reachable only over the network, which fails exactly the reader this project
claims to design for: an install and no browser. `docs/LIVE-S3-TESTS.md` is
named three times by the CHANGELOG and `docs/` ships, so a reader who found
`docs/` in their install went looking and came up empty.

QUICKSTART's three relative links into `architecture/` and
`ARCHITECTURE-PROGRESSIVE.md` are absolute URLs now, because those files do not
ship and are not going to; its link to `SEMANTICS.md`, which does ship, is
rewritten per copy so the offline reader gets the local file.

### Fixed — `verifyAuditChain()` loaded the entire chain into memory

One query, no `LIMIT`, mapped into an array. Two facts the project already
documented make that a hazard rather than a style question: the audit log
**grows without bound** and there is **no retention or trimming**. So peak
memory was linear in a tenant's whole history, on the one call an operator
reaches for when they already suspect something is wrong. The growth was
disclosed; that verification loaded all of it at once was not.

It reads in pages of 2,000 now, carrying the chain hash across the boundary.
Replay is sequential by construction, so the **time** is still linear in the
chain and no amount of paging changes that; what is fixed is the memory, which
is the part that turns a slow answer into no answer.

**One behaviour change, and it is why this is a minor rather than a patch.**
`checked` now counts the events actually verified. On a sound chain that is the
same number as before. On a broken one the old value reported the length of the
whole chain — "I checked 40,000" when it had stopped at the eleventh.
`lastId`/`lastHash` are unchanged in meaning and are now fetched in their own
indexed query, so a failure still reports the real head of the chain rather
than the row the replay stopped on; reporting the break point there would make
an operator comparing a pinned head conclude the log had been truncated when it
had not.

Five tests in `test/audit-resolution.test.ts`, including a tampered row on the
far side of a page boundary, which is the one that fails if the hash does not
carry across.

### Fixed — a line in QUICKSTART §9 said we do not do something we have done since 0.10.0

"**Direct browser → storage upload.** Upload bytes go through your server",
under the heading of what Filelayer does not do. `createUpload()` and
`completeUpload()` shipped on 4 October 2026 in `0.10.0`, and `createUpload`
appeared nowhere else in that document. §9 now describes the feature, its
opt-in acknowledgement, its `maxUploadBytes` requirement and the `FsStorage`
exception.

The same section gained the limitation that was previously stated only in a
comment inside `examples/starter/.env.example`: **plain `upload()` and
`fl.files.put()` impose no size ceiling at all.** `maxUploadBytes` belongs to
the direct-upload config and nothing else, so the limit is whatever your
process can allocate — a 400 MB body took the starter from 85 MB resident to
1.3 GB. That is the kind of thing that becomes a memory-exhaustion incident,
and it was not in the README's limitations list.

### Fixed — the two public fields that bypass the entire engine were not in the limitations list

`fl.store` is a public field and `fl.store.db` reaches the raw query interface.
Every method on `PostgresStore` reads and writes rows with no capability check
and no audit event, which SEMANTICS §10 states — as a constraint on a future
`@filelayer/sdk`, not as a fact about this package's own surface. The analyst
read it as a contradiction between the document and the code. It is not one,
but a careful reader arriving at the wrong conclusion about the authorization
boundary is a documentation defect on its own. README limitation 13 now says it
plainly: any code in your process holding a `Filelayer` can read or change any
tenant's files and leave no trace, the boundary is your process, and
`authorize()` protects it from the outside rather than from the inside.

### Fixed — the README and the website said the suite was 405 tests

It was 526 at the time. Both numbers had been right when written and both were
a month stale, and `check:versions` — the gate whose entire job is this — was
green, because it reads a hand-written list of file-and-pattern pairs and
neither line was on it. **Registration is not coverage.** An allow-list of
claims to check silently exempts every claim nobody thought to add, and it does
so most on the surfaces that accumulate the most prose.

### Added — `check:install-reach`, the gate that would have caught four of the six

`tools/check-install-reach.mjs` packs the package, extracts the tarball, and
resolves every relative import and every document reference **from inside the
extracted directory, with the repository out of reach**. A path that only works
because the checkout is one directory up cannot pass. It runs in `npm run
verify` and in the `shipped-surface` CI job, and its negative control injects
an escaping import and an unshipped link on every invocation.

It found more than the analyst did: six unreachable references rather than
four, and one of the four it cleared (26 `.ts` specifiers in the emitted
`.d.ts` files) is a false positive that TypeScript resolves correctly, verified
by typechecking a consumer against the installed `dist/`.

`check:versions` gained the matching inversion: a sweep that reads every public
surface and fails on any number that *looks* like a whole-suite test count and
is not the real one, with a floor at 100 to separate it from the scoped
subsets, and exceptions by shape rather than by line.

### Where this leaves the method

Five agent-integration runs through October found a revocation failure,
world-readable bytes, an audit blind spot, four misleading documents and the
identity gap. This run found six more, and the reason it could is that it was
given the artifact rather than the repository. Nothing a reviewer with commit
access can see would have found the two escaped import paths, because in the
repository they resolve.

---

## [0.13.1] — 2026-10-04

No library code changed. This release exists because `examples/` ships inside
the tarball, so a correction to the starter only reaches a reader through npm.

### Changed — the starter uses the route it is advertising

`0.13.0` added `{ as }` to `deliveryHandler` so an application holding its own
user ids could mount the library's route for authenticated reads. The starter
shipped in that same tarball still hand-wrote its own:

```ts
const f = await fl.files.get(id, { as: user });
res.writeHead(200, f.headers);
res.end(f.body);
```

Three lines, and every property of the real route missing from them. It read
the whole object into the process before writing a byte, so a 2 GB video was a
2 GB allocation; it ignored `Range`, so a browser could not seek and a resumed
download started over; it answered `GET` and 404'd `HEAD`; and it dropped
redirect delivery, so an S3 deployment proxied bytes it could have handed to
the bucket. `GET /files/:id` is now `fileDownloadRoute` mounted a second time,
with `principal: (req) => ({ as: userOf(req) })`.

**Two status codes moved in the example.** No session is now `404` rather than
`401` -- the route has no concept of a missing header; no session is the
anonymous caller, for whom an unpublished file does not exist. `GET /files` is
new and still answers `401`, because a listing cannot be anonymous at all.

### Added — a listing endpoint in the starter, and the field selection it needs

`GET /files?org=&cursor=` uses `fl.files.list()`. It selects fields rather than
echoing the page, and the comment says why: `FileRecord` carries `storageKey`,
`storageProvider` and `ownerId`, so `json(res, 200, page)` would publish your
bucket layout and a Filelayer-internal uuid to every caller. Neither is a
secret that protects anything -- `authorize()` does that -- but a bucket layout
in a client payload is a gift to anyone enumerating your storage.

### Fixed — `examples/starter/verify.mjs` was a test suite with no runner

It shipped on 3 October 2026 opening with "a claim about this repository is
supposed to be executable", and until today **nothing executed it**. The one
artifact a reader is told to copy was the only one no job touched.

`tools/drive-starter.mjs` (`npm run verify:starter`) packs the package,
installs the tarball into a temporary directory, copies the starter in, boots
it over HTTP against a real PostgreSQL and drives `verify.mjs` against it. It
runs in CI inside the `release-gate` job, reusing that job's Postgres service.
`verify:release` proves the library works from an empty directory; this proves
the example does, which is where route mounting, status codes, `Range`,
streaming and the fall-through order between the library's routes and an
application's own are exercised. Three of October's defects were in exactly
that layer.

Calibrated rather than assumed: the harness was run against three deliberate
breaks (a principal that drops the session, a listing that echoes the page
whole, a server that throws on boot) and each one turned it red. 25 checks,
0 failures against the published `0.13.0` tarball.

---

## [0.13.0] — 2026-10-04

**Your own identifiers now reach the whole API, including the HTTP routes.**
Nothing is removed and nothing changes shape; three things were missing and one
of them made the library's own route unmountable.

### Added — `fl.files.list({ as, org })`

The facade had no listing. `fl.listFiles(principal, orgId, …)` on the core API
takes an internal actor uuid and an internal org uuid, so a listing screen — the
most ordinary screen in a file product — was the one feature that forced you out
of the facade and into managing Filelayer's internal identifiers by hand.

Worse: it was **impossible** for any identity the library auto-provisioned.
`put({ owner: 'alice' })` registers `alice` itself, so the application never saw
an internal id for her, and no public call returned one.

```ts
const page = await fl.files.list({ as: 'user_123', org: 'acme', limit: 50 });
```

Same engine, same `listFiles`/`authorize()` set-equality guarantee. It uses
`requireOrg` rather than the get-or-create resolver, so a mistyped tenant is a
`404` rather than a new tenant created by a read.

### Added — `deliveryHandler`'s principal takes `{ as }`

```ts
deliveryHandler(fl, { principal: (req) => ({ as: yourUserId(req) }) })
```

The callback had to return `Principal.actorId`, an internal uuid. **So the
library's own HTTP route for authenticated reads could not be mounted** by an
application holding its own user ids — and the snippet in `QUICKSTART` §6 passed
`yourSession(req).userId` straight into `actorId`, which could not have worked.
`examples/vault/server.ts` sidesteps it by taking the uuid in a header, which is
not an answer for a real application.

An `as` this project has never seen is a `404` and the attempt is **recorded**,
never a silent downgrade to anonymous — that would turn a typo in a session
lookup into a read of every published file. `{ as: null }` is an explicitly
anonymous caller. The `Principal` form is unchanged and is still right when you
hold an internal id or want `ip`/`userAgent` in the audit log.

### Added — `fl.ids`, the escape hatch, documented rather than secret

`fl.ids.actorId(external)` and `fl.ids.orgId(external)` return the internal uuid
or `null` and create nothing. `fl.ids.ensureActor(external)` creates if absent
and is **idempotent** — unlike the core `createActor()`, which is a bare insert
and throws on a second call, which is why it was the wrong thing to build an id
cache on.

Withholding this protected nothing. These are in-process calls resolving ids you
chose, in a database you own, and P2 says the internal uuid is not an input to
any decision — the same reason a file id is safe in a URL. What stops a caller
reading somebody else's file is `authorize()`, not the obscurity of a primary
key. Prefer not to need it: the two additions above exist so the common cases
do not.

### How the gap was found, and how big it was

Four integration tasks were given to agents holding only the published `0.12.0`
tarball — no repository, no access to this codebase. **Three of the four hit
this**, and all three invented the same workaround: a `Map` from their user id to
an internal one, filled by harvesting values out of `FileRecord.ownerId` and
`GrantSummary.subjectId`, the only two places the public API let an internal id
escape. One stated the consequence exactly, which is the sentence that made this
release: *"a listing screen for anyone who is not a file's owner is impossible
unless you called `fl.createActor()` for that user yourself and kept the row."*

### Fixed — one query in two places under two names

`requireOrg` and `requireOrgId`, identical bodies on two different classes,
which is how a duplication survives a search for one of them. Both delegate to
`Identities.requireOrg` now. One copy is one place to get the project scoping
wrong, and a mutation dropping the project filter from the surviving copy
reached the suite before `fl.ids.orgId`'s project test existed.

---

## [0.12.0] — 2026-10-04

Two security fixes and four documents that were sending readers the wrong way.
Every one of them was found the same way, and not by a review: four integration
tasks were handed to agents that had **only the published `0.11.0` tarball** —
no repository, no access to this codebase — and what they got stuck on was read
as the deliverable. Each finding below was then reproduced here before it was
fixed.

> ### ⚠️ If you run `FsStorage` on `0.11.0` or earlier, fix the permissions
>
> The data directory was created `0755` and objects `0644`. On a shared host
> that is **a public bucket on local disk**: object keys are `orgId/fileId` and
> are explicitly not secrets, so any local user could read every tenant's files.
>
> ```bash
> chmod -R go-rwx /path/to/your/filelayer-data
> ```
>
> No advisory: it needs local shell access on the machine running your
> application, and no deployments are known. But it is a one-line fix and
> leaving it undone costs you the privacy of every file.

### Fixed — `FsStorage` wrote world-readable bytes

Directories are now `0700` and objects `0600`, and the mode is set explicitly
rather than left to `mkdir`'s argument, which the umask masks.

**It only ever removes bits.** The first version chmod'd each level to a flat
`0700`, which tightened `0755` correctly and also **widened** anything
stricter — a test that locks a directory to `0500` to prove a failed write
leaves the previous object intact started passing the write instead, because the
library had silently re-granted itself permission an operator had deliberately
removed. The mode is now `current & 0o700`: group and other lose everything, the
owner keeps exactly what was set.

QUICKSTART §7 calls confirming the bucket is private "the one security-sensitive
decision Filelayer cannot make for you" and gives concrete R2 and S3
instructions. It said nothing for `FsStorage` — the adapter recommended for a
single node and the one `examples/starter/` defaults to. It does now, and notes
the one part that is still yours: who **owns** the directory.

### Fixed — the facade did not audit an unknown identifier

Six places resolved `as:` and threw `404 unknown_actor` before the engine ran,
so **nothing was recorded**. The same refusal through the core API writes an
event. Measured on the published `0.11.0`:

```
facade, unknown external id  -> 404 unknown_actor   deny events 0 -> 0
core, well-formed actor uuid -> 404 no_membership   deny events 0 -> 1
```

`schema.sql` says, in a comment on the very column that makes the fix possible,
that `audit_event.actor_id` carries no foreign key **precisely** so a caller
presenting an unregistered id is still recorded, and calls the alternative "a
serious defect in two directions at once". The engine honours that. The
facade — the surface everybody uses — reopened the hole one level up, in the id
space an attacker actually sweeps, because it is the one they can guess. An
unknown **org** name was equally invisible; both are recorded now.

The event goes to the system chain (no tenant can be confirmed without building
a tenant oracle), keeps `unknown_actor` as its reason rather than degrading to
`no_membership`, and carries the presented id in `context`, truncated. The
response is unchanged: still an opaque `404`.

### Fixed — four documents that sent readers the wrong way

Worse than a gap, because a gap makes you look while an instruction makes you
act:

- **`llms.txt` said `put({ owner })` auto-registers that user as a member.**
  False since `0.6.0` for an org that already exists: it is `403
  no_membership`. The agent building a multi-tenant integration hit it, and
  nothing in the package explained it — the behaviour change is in the
  changelog and in a source comment, and the two documents an agent reads first
  were never updated.
- **Three places said direct upload was S3/R2-only and `FsStorage` "cannot
  sign".** False since `0.10.0`. The agent asked to build a browser upload
  nearly reported the task impossible, because the guide `llms.txt` points at
  says it cannot be done.
- **`examples/starter/` mounted the anonymous route at `/public` and advertised
  `GET /public/:id`**, while `publicUrl()` builds `/f` unconditionally. The
  example got away with it only because it never called `publish()`; the moment
  you do, the URL the library hands your user 404s against your own server. The
  example now agrees with the library.
- **QUICKSTART said "two operational jobs are yours to schedule."** There are
  four, and the list now also names the thing no job reclaims: an expired file
  keeps its row, the row keeps referencing its key, and `collectStorageOrphans()`
  skips any key a row references — so expired bytes are paid for indefinitely
  unless you sweep them yourself.

### Still open, recorded rather than fixed

The same exercise named two gaps that are design work rather than patches, and
they are in the README limitations:

- **No public resolver from an external id to an internal `actorId`**, while
  `deliveryHandler`'s `principal` callback requires one. Our own authenticated
  read route cannot be mounted without harvesting ids from `FileRecord.ownerId`
  and `GrantSummary.subjectId`. `createActor()` is a bare insert and throws on a
  second call, so an auto-provisioned identity's id cannot be recovered at all.
- **"Send these headers verbatim" is unimplementable in a browser** for
  `content-length`: it is a forbidden header name and `fetch` computes it. The
  pin still holds, because the computed value is the honest one, but the
  instruction as written cannot be followed by the client the feature exists
  for.

---

## [0.11.0] — 2026-10-04

> ### ⚠️ Read this if you are on `0.10.0` or earlier and you share files with named users
>
> **`shares.revoke(grantId)` could report success and leave the person's access
> working.** If your share endpoint ever ran twice for the same file and the same
> recipient — a double-clicked button, a retry after a timeout, a sync job — then
> two live grants existed and revoking the id you were holding left the other
> one. The owner was told the revocation succeeded. The recipient kept reading.
>
> **Upgrade and use `shares.unshare(fileId, { as, user })`** to remove a named
> user's access. To audit what you already have:
>
> ```sql
> SELECT file_id, subject_id, count(*)
>   FROM file_grant
>  WHERE subject_type = 'actor' AND revoked_at IS NULL
>  GROUP BY file_id, subject_id HAVING count(*) > 1;
> ```
>
> Any row there is a file where a single `revoke()` would not have been enough.
> There is no advisory: it needs the `share` capability, it affects one reader at
> a time, and it reverses the moment the duplicates are revoked. It is here
> rather than in a GHSA because it is a defect in the shape of our API, not an
> attack somebody can mount.

### Fixed — a grant id is not a person's access

`share()` is not idempotent: every call inserts a grant row. `revoke(grantId)`
revokes exactly one row. Both are right in isolation and the combination lost
the property this library is sold on, because the natural implementation of a
share endpoint — keep the id the last call returned, revoke that — leaves the
earlier grant live. Two calls also doubled an effective `maxDownloads: 3` into
six deliveries.

**`Filelayer.revokeFor(principal, fileId, subject)`** and
**`shares.unshare(fileId, { as, user })`** revoke every live grant naming that
subject, in ONE transaction. All-or-nothing: a partial unshare is the same
defect in a smaller form. Idempotent, so a retry is safe, and an unknown user is
`{ revoked: 0 }` rather than a 404, which would have made it an identity oracle.

`unpublish()` now delegates to it. **That is the embarrassing part**: `unpublish`
had done exactly this for anonymous grants since the beginning — list, revoke
every live one, return a count. The plural was understood for the one subject
type that has no id to hand back. For a named user the id became the interface
and the plural stopped being considered, for eight releases.

**`revoke(grantId)` is unchanged**, and is still correct for a share link whose
secret you handed out. The README's headline example used to teach it for a
named user; it now shows `unshare` for that case.

### Fixed — a spent grant reported `no_membership`

`getActorGrants` reads `live_grant`, so an exhausted, expired or revoked actor
grant was invisible to the engine and the refusal got attributed to the
fallback: `insufficient_role`, or `no_membership` for a recipient who never was
a member. **That reason is what reached the audit log**, so a compliance reader
asking why access was refused was told the person was not in the org — true, and
not the reason.

The deny path now consults dead grants and classifies them with
`deadGrantReason`, which the link path has always used. One extra query, on the
deny path only. The response is unchanged — still an opaque `404 not_found`,
because the reason must not become an oracle.

### How both were found

Not by a review. By handing an integration task to an agent that had **only the
published `0.10.0` tarball** — no repository, no access to this codebase,
nothing but what `npm install` provides — and reading what it got stuck on. It
grepped for `idempot`, found that `orgs.create` and `completeUpload` are
documented as idempotent and `share` is not mentioned either way, wrote a probe,
and reported `BOB STILL READS AFTER REVOKING s2`.

That is now how this project looks for defects in the shape of its own API,
because the people and agents who will hit them have exactly that much context
and no more.

### Added — a concurrent measurement, which found the other half

`npm run bench:load`, and
[`benchmark/load/RESULTS.md`](https://github.com/filelayer/filelayer/blob/main/benchmark/load/RESULTS.md).
The first concurrent measurement in this repository, against a real native
PostgreSQL with a real pool. It tests four claims `src/` already made about
itself; one was true, one was unconfirmed and had been stated as a property, and
one was false in a way nothing had noticed:

- **The cost of an authorized read is linear in the live grants that subject
  holds on that file**: 4.3 ms at five, 55 ms at a thousand, 5.9 s at a hundred
  thousand, while an owner read stays at 2.3 ms. `live_grant` evaluates
  `grant_is_live(id)` — a recursive function declared `COST 100` — once per
  matching row, and nothing bounds the row count. Not fixed in this release;
  `unshare` gives you the tool to keep the number small, and the README
  limitation says so.
- **The predicted write hotspot on a shared anonymous grant row did not
  appear** up to concurrency 64. The comment in `#reserve` asserted it as a
  property and now says "predicted and unconfirmed".
- **Table size does not matter**: 100 to 100 000 grants costs a read 3–8%.

And the harness got it wrong first, which is recorded in `RESULTS.md` rather
than quietly fixed: it bulk-inserted without `ANALYZE` and reported a read going
from 12 ms to 6 seconds, which was 12.6× of stale planner statistics and would
have been a false architectural finding. `MIGRATIONS.md` now says to run
`ANALYZE file_grant` after any bulk grant load, because that part is a real
operational hazard.

---

## [0.10.0] — 2026-10-04

Three capabilities and four defects. Two of the defects were found by the work
on the capabilities rather than by a review, and one was found by a test
asserting the wrong status code for the right reason.

**If you query `usage_daily`, read the metering entry below before upgrading**:
`bytes_egressed` and `bytes_stored` both change meaning, and
[`MIGRATIONS.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/MIGRATIONS.md)
Entry 8 has the schema SQL and the one behaviour change outside it.

### Added — pre-authorized direct browser upload. Opt-in, S3/R2 only

`createUpload()` authorizes the caller, reserves a `pending` file row, and
returns a presigned PUT the browser uses directly. `completeUpload()` asks the
object store what actually arrived and promotes the row to `ready`.
`collectUploadReservations()` reclaims the ones nobody redeemed.

Requires the verbatim `DIRECT_UPLOAD_ACKNOWLEDGEMENT` and a `maxUploadBytes` you
choose, because the thing being accepted is not obvious from the feature's name:
with direct upload the DECISION still happens here, but the BYTES do not, so
Filelayer can no longer measure them or reject them on content.

**The size is signed into the credential, which is the part the usual answer
gets wrong.** `content-length` and `content-type` go in
`X-Amz-SignedHeaders`, so SigV4 covers their values and the store recomputes the
signature from the headers it received. A client issued a URL for 204,800 bytes
and sending three gigabytes produces a different signature and a 403 with
nothing stored.

**Verified against live AWS S3**, not only against our own harness: the harness
builds the canonical request the same way the adapter does, so agreement between
those two would have proved nothing. CI run 74, in the live AWS lane,
`a presigned PUT with a signed content-length is enforced by the real store`
passing, with a 64 KB body against a URL signed for 20 bytes refused 403 and the
object left at its honest length. The live per-commit count goes from 11 to 12.

**Not presigned POST**, which is what the write-ups recommend and what our own
guide recommended: **Cloudflare R2 does not implement it**, and R2 is the
documented default store. The signed-header pin is stricter anyway — an exact
value rather than a range.

**`pending` is what makes the reversed ordering safe.** Everywhere else this
library writes bytes before it commits a row, so that a crash leaves an
unreferenced object rather than a row pointing at nothing. A reservation cannot
do that: the bytes arrive later, from someone else. It is safe because
`lifecycleDenial()` has refused `read` on a `pending` file since the schema was
written, so a reservation whose bytes never arrive is invisible rather than
broken. It is visible in a `write`-authorized listing, which is how an
application shows an upload in progress.

**The collector deletes the ROW first, atomically, and the object only for a row
it removed.** The dangerous interleaving is: deadline passes, the job selects the
reservation, the client completes at the last moment, the job deletes the
object — a `ready` file with no bytes. So `completeUpload()` refuses a
reservation past its deadline, the collector's grace period is floored at 60
seconds, and the DELETE repeats `state = 'pending'`. It hard-deletes rather than
soft-deletes: a tombstone still references its key, so `collectStorageOrphans()`
would skip it forever and any late bytes would be billed indefinitely.

Also: one `head()` on completion rather than trusting the client, a
`upload_size_mismatch` refusal whose only job is to catch a store that verifies
less than it claims to, and metering at completion so a reservation nobody
redeems is never billed.

### Added: the same upload shape on `FsStorage`, labelled `via: 'server'`

`new FsStorage(root, { upload: { baseUrl, secret } })` makes `presignPut`
available, minting an HMAC token for `localUploadRoute()`, which you mount. The
client code is then identical in development and in production (one signed URL,
one PUT, the same `createUpload()`/`completeUpload()` pair), which is the point:
the part a developer is most likely to get wrong is the browser-side request,
and it could not be exercised at all without a bucket.

**`PresignedUpload.via` is `'server'` on this adapter and `'storage'` on S3/R2,
and that field is why this is honest rather than merely convenient.** The bytes
go through your process here, exactly as `upload()`'s do. Returning something
that only looked like an object-store URL would let somebody build against it in
development, conclude their server was out of the data path, and deploy on that
belief.

`presignPut` is assigned in the constructor rather than declared as a method, so
an unconfigured instance does not have it and `canPresignPut()` honestly reports
false. That is the shape `presignGet`'s optionality already has. The secret is
refused below 32 characters and the base URL must be absolute, because a public
write endpoint whose only protection is an HMAC is not a place for a key
somebody set to `dev`.

**A defect found by a test asserting the wrong status code for the right
reason.** The route bounded its body read with the `size` out of the raw query
string and verified the signature afterwards. A stranger holding no valid token
could therefore name a large size and make the server buffer that much before
anything checked whether they were allowed to, repeatedly. The token is now
proved first, from the query string alone, and the verified size is the only
size the handler will read to.

Still missing: resumable and multipart direct upload (one PUT is one object) and
`starts-with` policy conditions.

### Fixed — upload bytes were counted as egress, and `bytes_stored` was always zero

`recordUsage()` put every caller's bytes in `usage_daily.bytes_egressed`,
including an upload's. So the column whose name means "bytes we sent out and paid
a transfer charge on" was incremented by bytes arriving, and `bytes_stored` —
in `schema.sql` since the beginning — was written by nothing and was zero for
every org on every day.

The two fail in opposite directions, which is what makes it worth a changelog
entry rather than a one-line fix: stores charge for stored bytes per month and
egressed bytes per transfer, at different rates. A table that reports one too
high and the other as nothing cannot answer the question it exists to answer.

Found while adding the second write-path caller. Nothing reads either column
yet, which is why it survived: a number nobody has looked at is
indistinguishable from a right one. If you query them, see `MIGRATIONS.md`
Entry 8 — historical rows are not rewritten, so a series spanning the upgrade
counts uploads as egress before it and as storage after.

### Changed — the private-uploads guide no longer says we are not the answer

It said Filelayer does not do direct browser-to-storage upload and pointed the
reader at the AWS SDK. That became false with this release, so it was rewritten —
but the useful half went the other way: the guide now documents **signing
`content-length` into a presigned PUT**, which we went looking for only because
R2 left us no presigned POST, and which we could not find written down anywhere.
It works with the AWS SDK and no Filelayer, which is the test every section in
those guides has to pass.

One sentence in it was also wrong: "you can include `Content-Length` as a signed
header, and S3 still does not enforce it server-side for a `PUT`". That is true
of a length passed to a signer that does not put it in `X-Amz-SignedHeaders`,
and false once it does. The new live-AWS test is what settles it.

### Added — `Range` requests, answered by the shipped routes

Everything below the route layer already handled byte ranges: all three storage
adapters took a `ByteRange`, `assertRange()` validated it, and
`sendNodeStream()` / `toStreamResponse()` already derived `206` from the
presence of `Content-Range`. Nothing read the `Range` *request* header, so the
whole capability was unreachable over HTTP — and because it was unreachable, two
defects had been sitting in it untested.

`fileDownloadRoute()`, `shareDownloadRoute()` and therefore `deliveryHandler()`
now parse `Range`. `parseRangeHeader()` is exported for anyone writing their own
route. Supported: `bytes=0-499`, `bytes=500-`, and `bytes=-500` — the suffix
form, which is what a PDF reader sends first to find the cross-reference table
at the end of a document.

**The suffix form costs one `head()` on the object, and resolving it any other
way would have been a bug.** "The last 500 bytes" is not a byte range until
something says how long the object is, and the only authority on that is the
object store. Resolving it from the `size_bytes` column — which this codebase
already distrusts two lines away, for `Content-Length` — would serve the *wrong
bytes*, offset by whatever the disagreement was, under a `Content-Range`
asserting they were the last 500.

### Fixed — an unsatisfiable range was a `404`

Every adapter returns `null` for two different things: "no such object", and "a
range that starts past the end" (`FsStorage` and `MemoryStorage` when
`start > end`; `S3Storage` by mapping the store's own `416`). The delivery layer
collapsed both into `404`.

So a caller who **was authorized to read the file** was told it did not exist.
That inverts what the uniform `404` is for: it exists to keep a tenant from
enumerating files they have no standing for, not to lie to the owner. It is now
a `416` carrying `Content-Range: bytes */<size>` — the field that tells a client
the size it was guessing at, which is the whole reason it asked past the end.

Disambiguated with a `head()` on the error path only, so an ordinary delivery
costs nothing extra. `head` is already mandatory on `StorageAdapter`, so no
third-party adapter has to change.

### Fixed — `Accept-Ranges` was sent only where it was useless

It was attached to ranged responses, which is the one response a client no
longer needs it on. A client discovers range support from the **unranged
`200`** — that is what a video player, a PDF reader or a resuming downloader
reads before deciding whether it can seek. Advertising support only after the
client had already worked it out is the same as not advertising it. It is now on
every proxied response.

### Changed — a download cap now takes precedence over a byte range

A capped grant and byte ranges cannot both keep their meaning, and this is the
decision [`architecture/TIER5-DESIGN-NOTE.md`](https://github.com/filelayer/filelayer/blob/main/architecture/TIER5-DESIGN-NOTE.md)
said would have to be made before ranges could ship. It is neither of the two
options it framed:

- Charging a download per ranged request makes `maxDownloads: 3` mean "three
  seeks" — a cap that is enforced and does not mean what it says, which is the
  exact defect `maxDownloads` was already fixed for in `0.7.0`.
- Not charging them lets ranges bypass the cap outright: a recipient reassembles
  the whole object for free.

So the **range** gives way, not the counter. When a cap binds, the range is
dropped, the whole object is served under a `200`, and `Accept-Ranges: none`
says so — RFC 9110 permits a server to ignore `Range`, and it is the only option
that leaves the client with a working file and the cap with its stated meaning.
A client that is told `none` stops asking rather than retrying into the same
silent widening.

### Still not supported, deliberately

- **Multiple ranges in one request.** `bytes=0-9,20-29` is ignored and the whole
  object is served under a `200`. Answering one of several under a `206` is
  indistinguishable, from the client's side, from an answer to a different
  question, so it stitches the reply in at the wrong offset.
  `multipart/byteranges` is a response format nothing here produces.
- **`If-Range`.** Not parsed. That is safe *here* only because an object key is
  a fresh UUID that is never rewritten, so the representation cannot change
  under a resuming client. It would not be safe in a system with mutable keys.

### Added — `FilelayerError.headers`, and a precedence that is now testable

A `416` without `Content-Range` is half an answer, and the error type had no way
to carry a header. `errorHeaders(extra?)` takes the merge and puts `extra`
*first*, so the security headers win: the channel can add `Content-Range` and
cannot remove `nosniff`. Both parameters are optional, so neither addition
breaks an existing caller.

### Added — `docs/guides/`, starting with the one whose usual answer is wrong

A search for the problem this library exists to solve returns Multer tutorials
and a composed answer that says "write a table, make an IAM user, use presigned
URLs". That is the incumbent, and it wins unopposed because nothing better is
reachable. The guides are the attempt to be reachable, and the rule for them is
that they have to be useful to a reader who never installs this.

The first one is [expiring and revocable file
links](https://github.com/filelayer/filelayer/blob/main/docs/guides/expiring-and-revocable-file-links.md).
It was chosen because the common answer is not merely incomplete, it is wrong: a
presigned URL **cannot be revoked individually**. You can delete the object,
change the bucket policy, or deactivate the credential — which kills every URL
that credential ever signed. AWS says so; the guide cites it.

It gives the schema, the four real options with what each costs, the HTTP
headers people leave out, and the one query that is easy to write wrong. The
measurements in it are not assertions: `expiring-and-revocable-file-links.proof.mjs`
ships beside it, starts a real PostgreSQL as an ordinary user process, and
reproduces all four in about twenty seconds.

What it measured, against two real backends with a cap of one:

| | Served | Counter |
|---|---|---|
| read-decide-write, no `CHECK` | **2** | 2 |
| read-decide-write, with the `CHECK` | 1 | 1, the loser gets SQLSTATE `23514` |
| one `UPDATE ... WHERE ... RETURNING` | 1 | 1 |
| the same, under `REPEATABLE READ` | 1 | 1, the loser gets `40001` and must retry |

The last two rows are why the guide exists in this form: the right answer is one
statement, the constraint is a backstop rather than a fix, and the isolation
level changes which of those two things happens to you.

The TypeScript block in the guide is executed by `npm run check:docs` on every
commit, so if revocation stopped taking effect on the next request the page would
fail the build rather than quietly become untrue. `llms.txt` names the guides,
and they ship in the tarball, so an agent with an install and no browser has
them on disk.

### Added — the second guide: private file uploads

The question is "how do I let users upload files privately", and the usual
answer — private bucket, presigned URL, credentials stay on the server — is
correct as far as it goes. The tutorials get that part right and the guide says
so.

What they leave out is that **a presigned PUT does not constrain the body**. A
URL issued for a 200 KB avatar accepts three gigabytes, up to the 5 GB
single-`PUT` ceiling, and signing `Content-Length` does not help: S3 does not
enforce it server-side for a `PUT`. What you published is an authenticated,
unmetered write into a bucket you pay for. The fix is a presigned **POST** with
a policy, where `content-length-range` is evaluated before the object exists.
Almost none of the tutorials that teach "secure uploads" teach that one.

Then the three traps in the order they bite: the declared content type is
attacker-controlled and becomes stored XSS if you serve it inline from your own
origin; the object key is not access control, however long it is; and the upload
happening outside your transaction leaves orphan objects, rows without bytes, and
replayable callbacks.

**This is the guide where Filelayer is not the answer to the main question.** We
do not do direct browser-to-storage uploads, deliberately, and the guide says to
use the SDK with the policy above instead. A guide that only ever concludes "use
us" is an advertisement, and nothing cites an advertisement.

The executable block in it asserts the two things we do claim: the content type
is decided from the magic bytes rather than from what the client declared, and
`nosniff` plus `attachment` are on the read path and not optional.

### Added — the third guide, and `docs/guides/` becomes a destination

"How do I do multi-tenant file access control?" The usual answer — `tenant_id`,
Row-Level Security, a session variable per request, `FORCE ROW LEVEL SECURITY`,
no `BYPASSRLS` on the application role, composite indexes — is good, and the
guide says so rather than inventing a weakness.

It argues with the conclusion people draw from it. **RLS decides which rows a
session may SEE. It does not decide which rows may EXIST.** Measured against a
real PostgreSQL:

| | |
|---|---|
| A tenant reads its own files only | isolated, as advertised |
| The same session writes a grant joining another tenant's FILE to its own ORG | **`INSERTED`** |
| The same write with `FOREIGN KEY (file_id, org_id) REFERENCES file (id, org_id)` | `REFUSED` 23503 |
| The same write from a role with `BYPASSRLS` and no tenant variable | reads all rows, still `REFUSED` 23503 |

Both policies are satisfied by that second row, and correctly: its `org_id` *is*
the session's tenant. RLS compared the row to the session; nothing compared the
row to the file it points at. The composite foreign key does, in standard SQL,
with no trigger and no extension — and it holds where a policy cannot, because a
policy is advice to a session and a constraint is a property of the data.

The guide also covers the second thing files have that ordinary rows do not: the
bytes are in a bucket, where none of your policies run.

`docs/guides/README.md` is now the index, with the rule these pages are written
to: a guide has to be useful to somebody who never installs this, the code in it
is executed on every commit, and where it states a number a script beside it
reproduces that number.

### Fixed — four findings from the content audit that were left open

The audit of 4 October produced forty-six findings and the commits that followed
applied most of them. These four were not, and three of them are the kind that
sit quietly.

**`SECURITY.md` had no row for `0.5.x`, and pointed the advisory at the release
that fixed it.** The supported-versions table ran `0.6.x` … `< 0.5`, so a user on
`0.5.3` found no row describing their version at all — and the one row carrying
`GHSA-835c-wg3v-pv7q` was `0.6.x`, which is the release where the remote
unauthenticated denial of service and the tenant takeover were *fixed*. Exactly
backwards, on the page somebody reads when they are deciding whether they are
exposed. The table now says `0.5.x and earlier — No, and vulnerable`, names both
defects, and says upgrade rather than patch.

**`MIGRATIONS.md` stopped at Entry 6** (`0.6.0` → `0.7.0`) while the package was
`0.9.0`, and §1 promises an entry per MINOR. The schema coverage was in fact
complete — `schema.sql` is untouched since the `0.7.0` commit — but nowhere said
so, and an absent entry looks the same as a missing one to a reader deciding
whether they are behind. Entry 7 now states that a database on the `0.7.0`
schema runs `0.9.0` unaltered, and records the one call-site change: matching on
SQLSTATE `23514` or on the constraint name must become matching on
`link_is_read_only`.

**A QUICKSTART sample called `yourRouter`**, which is defined nowhere in the
document. The block is marked skip, so `check:docs` never executed it; pasted as
written it is a `ReferenceError`. Commented out, with the fall-through it was
illustrating left in words.

**`ARCHITECTURE-PROGRESSIVE.md` §4.2 printed stale LOC numbers.** The block is
presented as the output of `npm run loc:tiers`; the command now prints 56 / 61 /
44 / 216 against the documented 55 / 58 / 44 / 208. The prose around it is
unaffected — `net`, `imports`, `boot` and `core` all still match — which is
precisely why nobody noticed.

### Added — the fourth guide: deleting files and orphaned objects

Chosen on evidence rather than taste. A search-visibility measurement taken the
same day showed that narrow, technical phrasings land closer to our territory
than broad category questions, so this one is as narrow as the set gets.

The well-covered answer — Postgres and S3 do not share a transaction, run a
sweeper — is right, and the guide credits it. What it adds is the two things
after it.

**Which delete goes first.** Object-then-row leaves a row pointing at nothing,
which every read turns into an error and which cannot be repaired because the
bytes are gone. Row-then-object leaves an orphan, which costs money and is
reclaimable. Fail in the direction you can recover from.

**The sweeper deletes on the strength of an absence**, and a partial answer is
indistinguishable from one. Measured, with the same short listing fed to both
natural shapes of the job:

| | |
|---|---|
| storage-driven ("for each OBJECT, is there a row?") | deletes nothing, hides every orphan |
| DB-driven ("for each ROW, is the object there?") | **three live files erased**, job reports success |

Same bug, opposite catastrophe, depending on which way the loop runs. That
framing came out of running both; it was not what the guide set out to say.

`catch { return [] }` is how it reaches production, because it looks defensive.
The guide notes that a storage adapter in this repository did exactly that for a
directory it could not read, and that a review caught it rather than a test.

Also measured: an upload in flight is indistinguishable from an orphan, and a
sweeper without a grace period deletes a file while the user is creating it.

The guarded version — a listing that reports completeness, errors that
propagate, and a grace period — refuses all three broken inputs and loses
nothing.

### Changed — the homepage no longer leads with the numbers sitting at zero

The trust section opened on a table whose second, third and fourth rows were
`0 production deployments`, `1 maintainer` and `no independent security review`
— before the page had finished making its case. That is an ordering problem
rather than an honesty one, and it is fixed by ordering.

The homepage now carries the figures a job produces on every commit, and points
at [TRUST.md](https://github.com/filelayer/filelayer/blob/main/TRUST.md) for the complete set, naming the rows it does not
show. TRUST.md is unchanged and still carries every row including the zeros,
because that page exists to be the one a sceptic reads.

What did NOT change, and would not have: the alpha banner and the
schema-may-change warning, and the precondition that Filelayer cannot make your
bucket private. Those two are not candour, they are the difference between a
reader who knows what they are taking on and a reader who finds out during an
incident.

### Fixed — a content audit of every public surface, and what it found

Three audits over README, TRUST, SECURITY, CONTRIBUTING, QUICKSTART, SEMANTICS,
MIGRATIONS, LIVE-S3-TESTS, ARCHITECTURE-PROGRESSIVE, TIER5, llms.txt, the
homepage and the OpenAPI generator. Every finding below carries the file and
line in the code that contradicted the sentence; several were settled by
executing the behaviour rather than reading it.

**Claims that were simply false.**

- `SECURITY.md` — "The S3/R2 storage adapter has never been executed against
  live AWS or Cloudflare credentials." False in both halves since 30 September
  and 3 October respectively, on the page a reviewer reads first.
- `ARCHITECTURE-PROGRESSIVE.md` §5 — the same claim, in a list whose own header
  says every item was re-checked against 0.9.0.
- `SEMANTICS.md` — "a hard org delete destroys that tenant's chain". Executed:
  `DELETE FROM org` fails its own referential-integrity check, because
  `audit_no_delete` rewrites the cascade to nothing. The org and its chain
  survive. `MIGRATIONS.md` had it right; SEMANTICS did not.
- `SEMANTICS.md` — `404 insufficient_role` listed as what a caller sees.
  `toPublicError()` has no case for it; the response is `404 not_found` and
  `insufficient_role` is the internal reason. A reader branching on `e.code`
  never matched.
- The homepage — "A signed URL is re-validated on every request". The default
  URL is not signed at all (`/f/<id>`, an opaque id), and the one URL Filelayer
  does sign is the presigned redirect, which is the opposite of re-validated.
  The true claim is stronger: every request is re-authorized.
- `TIER5-DESIGN-NOTE.md` — "no multipart and no resumable upload", while
  `S3Storage.putStream` has used S3 multipart above the part threshold all
  along, and a live test uploads 11 MB through it. The same file named the
  multipart path as the thing that had to change, two paragraphs earlier.
- `TRUST.md` — listed "the storage adapter proven against live R2 and S3" as an
  outstanding requirement, twelve rows below the two rows saying it was done.
- `web/README.md` — said `og.png` does not exist. It has existed since the
  commit that introduced the sentence, and `check-web.mjs` fails without it.

**Counts that had drifted.** README's runnable block said 330 tests (405).
TRUST said 405 run on Node 22/24/26 (397 do; the eight contention tests need a
real PostgreSQL). TRUST's prose said twelve live-storage tests per commit while
its own table said eleven. MIGRATIONS said nine performance tests (ten). The
homepage said `v0.7.0` in the eyebrow and the alpha banner, and `375 tests
across 94 suites` in the prose, while the trust table beneath them said 0.9.0
and 405/100 — three unguarded numbers on a page whose table was watched.

**Things 0.9.0 added that nothing told anyone about.** `FsStorage` and
`examples/starter` appeared ZERO times in README, `llms.txt` and the homepage.
`llms.txt` is the file an AI agent reads to choose a storage adapter, and the
changelog entry below records that an agent in exactly that position wrote
`FsStorage` by hand because nothing offered it one. It now names all three
adapters, says which to pick, and links the starter. README gains a "where the
bytes go" table; the homepage's production checklist no longer requires a
bucket, because `FsStorage` made that false.

**Also corrected.** `llms.txt` gains the share-link capability rule and the fact
that BOTH byte routes refuse a credential in the query string, with the two
different codes they use. QUICKSTART's error table gains `link_is_read_only`.
The OpenAPI generator declares the 400 that `/f/{fileId}` really returns, and
its error enum gains `credential_in_query_string`, which a generated client was
rejecting as an undocumented response. SECURITY's supported-versions table, the
examples lists, the offline file list, the dependency sentence, and the
`npm run verify` enumeration in CONTRIBUTING all now match the tree.

### Added — `check:live`, which asks whether the deployed page is the page we wrote

Every gate here reads the working tree. Nothing had ever made an HTTP request to
the site this repository describes, so a deploy that stopped, cached, or
published the wrong branch would have looked exactly like success.

It exists because of a mistake worth recording. A cached `fetch` of the site
came back as the 0.7.0 page and was reported as "the deployed site is two
releases behind". A no-cache fetch, diffed against `git show HEAD:web/index.html`,
came back byte-identical: the deploy tracks `main` and always had. What was
stale was the FILE. Neither a human nor an agent reading through a cache can
tell "the site is behind" from "my fetch is"; this can. It runs nightly and on
manual dispatch, not on push, because a push legitimately precedes the deploy.

### Changed — the storage adapter now runs against AWS S3, and the documents say so

The `s3-live-aws` CI job was written on 30 September and skipped itself for
three days for want of credentials, announcing that fact in every run summary so
a green tick could not be mistaken for coverage. On 3 October a bucket in
`eu-north-1`, a least-privilege IAM user and the five repository secrets turned
it on: **12 tests against a real AWS bucket, on every commit**, alongside the
same twelve against Cloudflare R2.

Six public surfaces said "never run against AWS S3" and no longer do: README
(three places, and its shipped copy), TRUST.md, llms.txt, SEMANTICS.md,
docs/LIVE-S3-TESTS.md and the homepage. The replacement text is narrower than
"proven" on purpose, and says what is still unexercised: one region, one bucket
configuration, no load, and nothing about S3 Express One Zone, requester pays,
object lock, cross-region replication or a stricter bucket policy.

### Fixed — "12 tests, every commit" was eleven

Found by reading the job summary of the run that was supposed to confirm the
entry above. Both live suites report `ran: 11 test(s)`, not twelve: the twelfth
uploads ~11 MB and is skipped unless `FILELAYER_TEST_S3_MULTIPART=1`, which only
the nightly schedule and a manual dispatch set. The overclaim had been on the R2
side since 30 September and was copied onto the AWS side the same day it was
written, because nobody compared the sentence to the summary that states the
number in plain text.

One test behind a flag is the smallest gap there is between a claim and its
evidence, which is the size of gap this project can least afford: the argument
for reading our numbers at all is that we do not round them in our favour. Seven
surfaces now say eleven per commit and a twelfth nightly, and that count is a
claim in `check-version-claims`, derived from the test file rather than from
memory.

### Fixed — the website's trust table drifted where no gate was looking

The homepage said `0.8.0 — alpha` and `375 across 94 suites` while the package
was 0.9.0 and the suite ran 405 across 100. `check:web` reported clean the whole
time: it verifies the JSON-LD `softwareVersion` and never read the table a human
reads, so the machine-readable claim and the human-readable one were different
numbers on the same page and only one was checked. Those three values are now
claims in `check-version-claims`, which measures them against a real run.

---

## [0.9.0] — 2026-10-03

**`FsStorage`: bytes on a local disk, and three rewrites of how it writes them.**

### Added — `FsStorage`, the adapter between a Map and a bucket

Until now this package shipped two: `MemoryStorage`, which dies with the
process, and `S3Storage`, which needs a bucket and real credentials. Everything
between them -- a laptop, a single VM, a container with a volume, a CI job, or
anyone evaluating this before creating an IAM user -- had nothing. We know the
size of that gap because we measured it: an agent integrating this library from
npm, reading only the published documentation, hit exactly one hard stop before
its first stored byte, and wrote sixty lines of this adapter itself.

`new FsStorage('./data')`. Keys are hashed, so traversal, absolute paths, NULs
and length limits are all the same non-problem. `presignGet` is deliberately
absent -- a presigned URL promises that some other server will serve the bytes,
and a directory has no other server -- so `canPresign()` reports false and
redirect delivery is unavailable rather than broken.

**The format is one file per object: a JSON header line, then the bytes.** That
is not the obvious design and it is the third one we tried. The obvious design
keeps the bytes in one file and the metadata in another, and it cannot work,
because two files cannot be replaced atomically. Each ordering was written,
measured, and thrown away:

- bytes in place, metadata after: `writeFile` opens `O_TRUNC`, so every
  overwrite passes through a zero-length metadata file, and a concurrent
  `list()` read an empty one on the first round of every run;
- both through temp+rename, bytes first: a crash between the renames left bytes
  that `list()` could never report, because it walks metadata -- storage nothing
  could ever reclaim;
- both through temp+rename, metadata first: no unreclaimable bytes, but a reader
  landing between the renames got the new etag over the old bytes. 7 bad reads
  in 480 under load; 0 on an idle machine.

One file is one `rename`, and `rename(2)` is atomic within a filesystem. **Then
the same defect reappeared one layer down**: a reader that opened the file twice
-- once for the header, once for the payload -- straddled that rename anyway, at
5 bad reads in 480. `stream()` now opens once and reads the payload from the
descriptor the header came from, because a descriptor refers to the inode and no
rename can move it.

Also in the adapter, each found by an adversarial sweep and each with a test that
fails without the fix: `list()` skips a file it cannot read a header from instead
of throwing out of the whole walk; `list()` raises `EACCES` rather than
reporting an unreadable store as an empty one; a failed `put` cleans up its temp
file; a ranged `stream()` reads the range rather than the object (a 10-byte range
on a 100 MiB file used to cost 200 MiB of resident memory); the `limit` ceiling
is 1,000, as on the other two adapters, not 10,000; and neither adapter can hide
the empty key from every page of a listing.

### Changed — a share link refuses capabilities beyond `read` with a 400

`grant_link_read_only` has refused the row since 0.5.1, so the rule was never
missing -- only the path to it. The only way to reach it was the `INSERT`, and a
CHECK violation arrives as a pg error: SQLSTATE 23514, the constraint name, and
a `detail` field carrying the failing row. For `file_grant` that row contains
`secret_hash`, so an application that logged the error logged a credential, and
one that mapped `err.status` found there was none and answered 500 to what is a
400.

`shares.create(id, { as, capabilities })` and `share({ subject: { type: 'link' },
capabilities })` now throw `FilelayerError(400, 'link_is_read_only')` before any
query. **If you were matching on the SQLSTATE or on `grant_link_read_only`, match
on the code instead.** The database constraint is unchanged and still refuses the
row, which is the point: two independent writers are refused, not one check
tested twice.

### Added — a deployable example, and the gaps it closed

`examples/starter/` is an application against a Postgres you own, with bytes
that survive a restart: configuration in one block, the schema applied once
under an advisory lock, `FsStorage` by default, and the route helpers mounted
next to routes of your own. `verify.mjs` drives it over HTTP in twenty checks.

An adversarial sweep then broke the example four ways, all fixed: it looked for
a `project` table to decide whether the schema was applied, and `project` is a
name a host application may already have (it now counts all nine tables and
stops on a partial match); `readBody` had no ceiling, so a 400 MB upload took the
process from 85 MB resident to 1.3 GB; path segments were not percent-decoded
while `searchParams` were, so `POST /orgs/my%20team` and `POST /files?org=my
team` created two different tenants; and the error handler logged raw error
objects, which is how the `secret_hash` above would have reached a log file.

### Changed — two gates that could be made to verify nothing

`check-offline-reach` asked `existsSync`, so a zero-byte README passed every
step including `npm pack`; it now has per-anchor size floors. Its second check
read the backticked filenames out of a sentence in `llms.txt` and skipped the
literal `this file`, so a rewording that kept the sentence and moved the list
into plain prose left zero names to check and the gate reported clean -- on the
exact defect it was written for. It now requires a floor of eight names and a
named set of five.

`check-register` counted U+2014 only, so replacing every em dash with an en dash
-- one find-and-replace, visually almost identical -- took every surface to zero
while the gate reported clean. It counts the dash family now, and its header says
what a clean run does and does not mean.

### Fixed — four public surfaces claimed a test count nobody had measured

`check-version-claims` compared the test counts on the public surfaces WITH EACH
OTHER and never with a test run. TRUST.md, ARCHITECTURE-PROGRESSIVE.md (three
places) and PUBLISH-RUNBOOK.md all said 375 tests across 94 suites while the
suite ran 405 across 100, and the gate reported clean because they agreed.
Consistency is not accuracy.

`npm run test:counted` now runs the suite and records what it counted, and the
gate reads that and fails if the record is missing or older than the code. The
numbers on all four surfaces come from a run.

It failed on its own first CI run, which is worth recording: the wrapper did not
pin `--test-reporter`, and Node's default differs by version. The machine it was
written on emitted `# tests 405` and the runner emitted `ℹ tests 405`, so no
local test could have caught it. The reporter is pinned now, the parser reads
either prefix, and `node tools/run-suite.mjs --self-test` checks it against
captured output from both -- the fixtures are copied from the failing run rather
than written from memory, because a fixture built to confirm a fix will confirm
it.

### Fixed — six gates existed and CI did not run them

`check:copies`, `check:versions`, `check:web`, `check:web-samples`,
`check:register` and `check:offline` were all written and all wired into
`npm run verify`, and none of them was in the CI workflow. They therefore ran
whenever a maintainer remembered to run the whole gate locally, which is the
definition of a check you do not have -- and it is why the stale test count
above survived a day of green builds. They are in the workflow now, with the
counts check in its own job, with Postgres, so the number it verifies is the
number from a full run.

---

## [0.8.0] — 2026-10-03

**The sweep nobody had done: the storage adapter and the delivery routes.**

Three previous reviews went at authorization, the published package, and
lifecycle. None had gone at `storage.ts` or at what happens to bytes between the
object store and a browser, so that is where this one went, with the usual rule:
a finding is real only if there is an executed test that fails before the fix and
passes after. Fourteen were real.

Also in this release, and the reason it exists at all: **concurrency is no longer
argued.**

### Added — eight contention tests against a real PostgreSQL, on every commit

PGlite has a single backend. Two transactions never overlap on it, so a
check-then-act race cannot be staged and a lock that is never contended cannot be
observed to work. Three races were found by review on 2 October and fixed on
reasoning alone, because nothing in CI could produce the interleaving they defend
against.

`test/contention.test.ts` now runs against a real server with real, separate
connections: two backends demoting two owners of the same org, ten simultaneous
redemptions against a cap of three, twenty concurrent writers on one audit chain,
and cross-tenant traffic under load. Three of them carry a **calibration
control** that drives the same interleaving with the protection removed and
asserts the bad outcome does occur — zero owners, a counter over its cap, a chain
that fails replay — because a concurrency test that has never been seen to fail
is indistinguishable from one that cannot fail.

`npm test` is unchanged: no server, no download, two seconds. The suite opts in
via `npm run test:contention`, and CI sets `FILELAYER_TEST_DATABASE_URL` and then
refuses to let it skip.

### Added — the AWS S3 job, waiting on credentials

"Storage adapter against live AWS S3: never run" has been a row on the trust page
since publication. The job is now written, identical to the R2 one including the
guard that fails the build if credentials are present and the suite skips itself.
Five secrets turn it on; `docs/LIVE-S3-TESTS.md` lists them and the minimum IAM
policy. Until then it stays green and says in the run summary that it did not run.

### Fixed — an unauthenticated probe could still make itself invisible

`GET /f/%00`. Four characters, no credential, and the 0.6.0 defect was back.

0.6.0 fixed a route its own URL could kill and chose, deliberately, to keep an
unrecognisable identifier verbatim in the audit event's `context` so that a probe
left a record. That changelog entry put it well: *"the probe left no record,
because the write that would have recorded it was the write that failed."* But
`context` is `jsonb`, and jsonb refuses U+0000 exactly as the `uuid` column it
replaced did. So the NUL decoded cleanly, travelled to the audit INSERT, and died
there with SQLSTATE 22P05: an unauthenticated 500, and again no audit row. The
defect had moved one column over rather than closed, and an attacker could sweep
the file namespace invisibly by appending `%00`.

Refusing the NUL outright was the first fix and it was quietly worse: the probe
then vanished from the log entirely, which is the same invisibility with better
manners. U+FFFD is substituted instead, at the route and again in the store, so
the attempt is denied and recorded.

### Fixed — a closed browser tab leaked an object-store connection

`sendNodeStream` awaited `drain` and only `drain`. Once a client disconnects the
response is destroyed, `write()` returns false forever and `drain` never fires
again, so the handler suspended permanently. Measured: 150 abandoned downloads,
150 handlers still suspended, zero upstream streams cancelled.

The suspended promise was not the cost. `S3Storage.stream()` hands back a live
undici response body, so every abandoned download held an open socket to the
object store — four of five still open eight seconds later against a real signing
server. And because `await route(req, res)` never resolved, every per-request log
line, metric and cleanup written after it silently stopped running.

Now the wait races `drain` against `close`, the loop breaks when the response is
gone, and the reader is cancelled rather than merely released.

### Fixed — `scope: 'all-grants'` redirected deliveries that came from no grant

The option is documented as widening redirects from anonymous grants to "link and
actor grants too". The only `via` check lived inside the narrow scope, so under
the wide one nothing checked where the authority came from and an **owner read of
a private file** was handed out as a presigned URL that outlives a revocation.
`grantId === null` is how the rest of the class already tells the two apart; it
is why an owner read is not charged against a download cap.

### Fixed — a ranged read was silently widened to the whole object

The redirect arm never read `opts.range`. A caller asking for six bytes got a 302
for all of them, with no `Content-Range`, no `Accept-Ranges`, and nothing in the
response to detect it by. A range now forces the proxy path.

### Fixed — the storage adapter trusted the response shape

- **A 3xx was followed.** No signature covers where a redirect points, so an
  endpoint able to shape its responses could substitute arbitrary bytes for an
  authorized object — served under the real file's pinned content-type and
  audited as a successful read. It also forwarded `x-amz-security-token`, which
  undici does not strip across origins, to a host of the redirector's choosing.
  `redirect: 'error'` now.
- **A 200 carrying an `<Error>` body was a successful write.** `res.ok` was the
  whole check, so a store that answers 200 for everything got a byte count back
  that became `file.size_bytes` — a row describing an object that does not exist.
  A missing `ETag` is now a failure, as it already was for `uploadPart`. The same
  applies to `delete()`, where it matters more: the caller has already been told
  the bytes are gone.
- **A HEAD with no `content-length` reported `size: 0`.** `stream()` got the
  identical case right twenty lines away, so one adapter gave two answers about
  one response.
- **`head()` and `delete()` discarded the store's error code**, while every other
  method reported it, because they drained the body before testing the status.
- **A malformed `ByteRange` was formatted straight into the header.** RFC 9110
  says a recipient must ignore a `Range` it cannot parse, so the store returned
  the WHOLE object and the adapter reported an unranged read. `MemoryStorage`
  disagreed with the S3 path on the same input, which meant a range test passing
  against the in-memory double proved nothing. `assertRange` is now exported and
  enforced by both.
- **A non-finite presign TTL signed `X-Amz-Expires=NaN`.** `Math.max(1,
  Math.min(Math.floor(NaN), n))` is NaN at every step, and being signed it could
  not be stripped.
- **A part could exceed `partSizeBytes`.** `readAtLeast` carried whatever the
  last source chunk brought with it, so a 12 MiB chunk against a 5 MiB part size
  produced a 12 MiB part — measured off the wire. The documented invariant
  ("peak memory is bounded by ONE part") was false; the overshoot is now carried.
- **The multipart ETag came back XML-escaped**, so one field had two formats
  depending on object size and the multipart one was not a valid entity-tag.
- **An endpoint carrying a path was silently dropped.** The limitation is fine;
  the silence was not.

### Fixed — two smaller delivery gaps

`fileDownloadRoute` did not apply the query-string credential refusal that
`deliveryHandler` advertises for the whole surface: `/d/x?token=abc` was a 400 and
`/f/<id>?token=abc` a 200. And `HEAD` was unroutable, so an existing authorized
file answered 404 to HEAD and 200 to GET, which misreports existence to every
cache and link checker. Note that a HEAD now spends a download against a capped
grant; `stat()` is the call that does not.

### Tests

383 across 98 suites, of which 375 run on PGlite on every commit and 8 against a
real PostgreSQL. Ten new regression tests, each observed to fail against `0.7.0`
and pass here. The two scratch probe files the review produced were deleted; what
survives is in `regression.test.ts` with the rest.

Two of those ten were weak when first written and passed against the pre-fix tree
— one exercised the engine instead of the route, the other pointed its redirect at
an unreachable port, so the fetch failed either way and proved nothing. Both were
rewritten until they discriminated. That check is the only reason the suite means
anything, and it is worth recording that it caught its own author twice.

## [0.7.0] — 2026-10-02

**A correctness release, from the sweep that followed `0.6.0` by about an hour.**

`0.6.0` shipped as a security release, and the obvious next question was whether
the sweep that produced it had looked hard enough. It had not. Three independent
agents were given the tree with one rule — a finding is real only if you have an
executed test that fails here and passes once it is fixed — and they came back
with 66 probes and eleven defects. None of them is an authorization bypass; the
engine held again. All of them are in the surface around it.

The one that should not have shipped:

### Fixed — an expired file could not be deleted by anyone

`lifecycleDenial` returned `file_expired` for every capability, `delete`
included, while the two gates on either side of it were already scoped —
`pending` to `read`, `retention_hold` to `delete`. Expiry was the only unscoped
line, which is how we know it was an oversight rather than a decision.

`delete()` is the only method in the library that removes bytes and it authorizes
`delete` first; the orphan collector skips any key that still has a row. So an
expired file was terminal in both directions at once: the row could not go and
the bytes could not be collected. A plain member could manufacture one with
`expiresIn`, no org owner could clean it up, and the bytes billed forever. An
erasure request against an expired file could not be satisfied through the API.

Expiry gates *use*. Deleting is not use. Retention, which is the control that is
supposed to block deletion, is unchanged and still binds owners.

### Fixed — two ways to leave a tenant with no owner and no way back

An org admin could delete the sole owner's membership the moment that owner was
soft-deleted. `authorizeMembershipChange` read the target's role through
`getMembership`, which excludes soft-deleted actors, so the role came back `null`
and both guards that protect an owner — `superior_target` and `last_owner` —
stood down at once. Restoring the actor afterwards returned an identity with no
role. The event was recorded as `member.add` with `fromRole: null`: the log
described a destruction as an addition.

Separately, `createOrg` ran its three statements in three transactions. A
well-formed but unregistered `ownerActorId` is enough for the membership insert
to fail after the org row had already committed, and the result was permanent:
nobody held `manage_members` so no first membership could be created, `createOrg`
again hit the unique constraint, and `orgs.create` correctly refused to bootstrap
into an org that already existed. The external id was burned.

Membership decisions now read the row **on paper**, soft-deleted actors included,
and enforce two invariants rather than one: at least one owner membership row
must survive (recoverability), and at least one live owner must survive
(administrability). `createOrg` is one transaction.

### Fixed — bytes written for requests that were refused

`retainFor` greater than `expiresIn` violates a CHECK that fires on the INSERT,
which is *after* `storage.put()`. The caller got a raw SQLSTATE 23514 instead of
a 400, and every rejected attempt left an orphaned object with no row and no
audit event to find it by — a member could run up an unbounded storage bill in a
loop. Validated now before the bytes go out, which fixes the status code and the
orphan with one check.

### Fixed — the collector could be talked out of its grace period

`Math.max(60, x)` clamps every finite number, so `0` and `-Infinity` were
harmless. `Math.max(60, NaN)` is `NaN`, `cutoff` becomes `NaN`, and
`lastModified > NaN` is false for everything — the skip never fired and the
60-second floor disappeared. `Number(process.env.GC_GRACE)` on a misspelled
variable is `NaN`, so a correct caller with a typo in a deployment config could
collect uploads still in flight and turn a committed file into one whose object
does not exist.

### Fixed — a destructive job that recorded nothing when it failed

`collectStorageOrphans` wrote its audit event after the delete loop, so a
`storage.delete()` that threw on the third of three destroyed the first two and
recorded nothing at all. The event now goes out in a `finally` and names the keys
actually destroyed, with `complete: false` when it did not finish. On the happy
path it used to record only counts, so even a successful run was
unreconstructable.

### Fixed — a failed `storage.delete()` stranded bytes permanently

`delete()` commits the soft delete and then removes the bytes. If that throws —
one transient S3 error — the row survived, and because the orphan collector
skipped any key with a matching row, the tombstone shielded its own bytes
forever. There is no retry, no reconciler, and the second `delete()` is a 404.
The collector now ignores soft-deleted rows whose retention has lapsed, which is
the same operation finishing rather than a race with it: a file row has no
undelete.

### Fixed — argument validation that reached Postgres raw

`maxDownloads` of `0`, `-1`, `1.5` and `2^31` surfaced as SQLSTATE `23514`,
`23514`, `22P02` and `22003`. Because `23514` is not one of the named `grant_*`
triggers in `SCHEMA_REFUSAL`, the deny-audit branch never fired either, so a
caller hammering it left no row and no trace. `limit: 0` was handled three
different ways on three surfaces: honoured by `fl.auditLog`, discarded by
truthiness in `fl.orgs.audit`, and clamped *up* to one row by `listFiles`.
Negative and non-integer limits reached the driver unvalidated. All are 400s now.

Soft-deleting an actor who belongs to no org wrote no audit event anywhere — the
fan-out loop was the whole audit, and over an empty set it did nothing. It now
falls back to the system chain, as the project lifecycle paths already did.

### Changed — the tamper-evidence claim is narrower, and true

The audit chain detects any edit to a recorded event, the removal of one from the
middle, and the removal of the first. It does **not** detect truncation of the
most recent events: replay walks forward and nothing in the table records where
the chain was supposed to end, so what remains verifies cleanly and reports
`valid: true`. An emptied chain is indistinguishable from one that never existed.

We are not fixing this with an anchor inside the same database, because that
would not be a fix — whoever can delete the rows can rewrite the anchor in the
same transaction. `verifyAuditChain()` now returns `lastId` and `lastHash` so the
head can be pinned somewhere outside, which is the only place the comparison
means anything. `schema.sql`, `README.md` and `TRUST.md` say so plainly, and
`TRUST.md` says how long it said otherwise.

`TRUNCATE audit_event` also bypassed the append-only rules entirely — Postgres
rewrite rules are per-DML-statement-type and `TRUNCATE` is not DML. A
statement-level `BEFORE TRUNCATE` trigger now refuses it. See MIGRATIONS.md Entry
6; the migration is additive.

Two schema comments described things that do not exist and have been corrected: a
"retention trimming path" (there is none, and the log grows without bound) and
`SEMANTICS.md` §5's claim that expiries are "extendable" (nothing in the library
ever updates `expires_at` after the upload).

### Changed — lock ordering on membership changes

`authorizeMembershipChange` counts the owners and then writes. Both halves were
already in one transaction, but the only lock in the unit was the audit chain
lock, taken from the *settle* step — after the count. Two backends demoting two
different owners could both read the pre-state and both commit. The per-org chain
lock is now taken as the first statement of the unit, which preserves the
documented global ordering (chain lock before any row lock) where a `FOR UPDATE`
on `membership` would have inverted it. Not proven under contention: the test
engine has one backend. Disclosed in TRUST.md, unchanged.

### Documented

`Queryable.query` now states its contract: every call in a unit of work must
reach the same backend connection. Every shape we document is safe — a `pg.Pool`
is used through `connect()`, a `Client` is one connection, PGlite has one backend
— but the type accepts a hand-rolled forwarding wrapper, and with one of those
`withTransaction` issues `BEGIN` on one connection and the write on another. The
call looks transactional and has no atomicity at all.

### Tests

364 across 90 suites, up from 352 across 83. Ten new regression tests, each
observed to fail against `0.6.0` and pass here. Two existing tests changed, and
both deserve naming: one used `retainFor > expiresIn` as its failure injection,
which was relying on the defect above to stage itself; the other asserted that
the collector never touches a soft-deleted row, on a rationale — "a retention
hold blocks the delete, so the row survives" — that cannot happen, because a hold
blocks the delete and the file therefore never reaches `state = deleted`.

## [0.6.0] — 2026-10-02

**A security release. Upgrade from any earlier version.**

`0.3.0` through `0.5.3` contain a remote unauthenticated denial of service and a
tenant takeover. Both were found by an adversarial review of the *published*
package, not of a working tree, and both were reproduced against the tarball
before anything was changed. Earlier versions are deprecated on npm.

### Fixed — critical

- **A single unauthenticated request could stop the process.**
  `shareDownloadRoute` decoded the secret path segment *outside* its `try`, so a
  malformed percent-escape — `GET /d/%%%`, four characters, no credential, no
  valid secret, no body — threw `URIError`. The returned async handler rejected,
  `node:http` had nowhere to catch it, and Node's default `unhandledRejection`
  policy terminated the process.

  It was reachable through `deliveryHandler()`, which is the one-liner the
  quickstart, the homepage and `examples/vault/server.ts` all recommend. Both
  route helpers are now total: nothing before the `try` can throw, and a segment
  that is not valid percent-encoding is the same 404 as a secret we never issued.

- **`orgs.create()` on an existing tenant made the named identity an owner of
  it.** The method is documented as idempotent, which invites calling it on every
  signup. On an `external_id` that already existed it returned that tenant *and*
  bootstrapped the named identity as an **owner** — no principal, no
  authorization check. Any caller who controlled the tenant slug could read the
  tenant's private files, read its audit log, and evict the real owner.

  It worked on the implicit single-tenant workspace too, so a tier-2 application
  that had never heard the word "org" was equally exposed:
  `orgs.create('__filelayer_workspace__', { owner: 'mallory' })`.

  `Filelayer.createOrg` refused the same call with a unique violation. The facade
  was more permissive than the engine it wraps, which is the one thing a facade
  must never be. It is now idempotent only for a genuine retry — same owner, same
  answer — and `409 org_exists` otherwise.

### Fixed — high

- **A project-bound instance could soft-delete, and restore, another customer's
  project.** `#setOrgDeleted` and `#setActorDeleted` both carry the project
  filter; `#setProjectDeleted`, twelve lines below them, did not. Deleting took
  every tenant in the victim project dark. Restoring is the worse direction: it
  silently re-arms every share link an operator believed revoked when they
  terminated that customer. An instance built with an explicit `projectId: null`
  is the control plane and may still reach any project.

- **`files.put({ org, owner })` auto-joined an arbitrary existing tenant.** One
  byte uploaded into someone else's named org added the uploader as a `member`,
  which is read access to every `visibility: 'org'` file in it and a listing of
  the tenant's documents. `addMember` denies that exact call. Auto-join now
  happens only in the default workspace — where it is the single-tenant design —
  or in an org the same call just created.

- **A malformed file id was a 500 with no audit event, where an unknown one is a
  404 with a deny.** A non-uuid reached the audit write, whose `file_id` column
  is `uuid`, and raised `22P02`. That is not a `FilelayerError`, so the shipped
  routes could not map it: an existence oracle on the one input an internet user
  types, and the probe left *no* record, because the write that would have
  recorded it was the write that failed. Malformed identifiers are now kept
  verbatim in the event's `context` — inside the hash digest, so as
  tamper-evident as the rest of the row — exactly as malformed addresses already
  were.

  Found while fixing it: the audit `INSERT` read `actor_id` and `file_id` from
  the caller's input while the chain digest was computed over the normalised
  values. Both now come from the same object, so a row can no longer be covered
  by a hash over data it does not hold.

### Fixed — behaviour changes you may notice

- **`expiresIn: 0` and `expiresIn: NaN` meant "never expires".** Both call sites
  were `input.expiresIn ? … : null`. `NaN` is what `Number(req.body.ttl)` returns
  for a missing field, and `0` is what someone writes meaning "immediately", so
  the most restrictive value anyone could ask for produced the least restrictive
  outcome — while `-1`, which is nonsense, failed closed. The same shape as the
  password that was accepted and never enforced in `0.5.0`. Non-finite and
  non-positive values are now `400 invalid_argument`, for `expiresIn` and
  `retainFor`, on uploads and on shares.

- **The credential-in-the-query refusal was case-sensitive.** `?password=` was a
  400; `?Password=` was served with a 200. A guard that depends on the attacker's
  shift key is decoration. Matching is now case-insensitive.

### Added

- Nine regression tests in `test/regression.test.ts`, each observed to fail
  against the `0.5.3` sources and pass here. The suite is **352 tests across 83
  suites**.

### A note on where the defects were

Three independent agents attacked in parallel. The authorization **engine**
held: 1,440 differential comparisons between `listFiles` and `authorize` over
soft-delete axes the shipped corpus never touched, 54 delete/restore orderings,
cross-tenant isolation, delegation attenuation, audit-chain lock ordering — zero
discrepancies.

Every defect above is in the surface *around* the engine: the convenience facade,
the HTTP route helpers, and the control plane. 343 tests and twelve gates did not
see them, because all of them tested what the library decides and none of them
tested what the library does with a request that is merely malformed.

---

## [0.5.3] — 2026-09-30

**Two public surfaces contradicted two other public surfaces.** No code change.

### Fixed

- **`examples/vault/server.ts` claimed an independent security review.** Its
  revision-3 header said four defects were found by *"an independent security
  review"*. `TRUST.md` lists **Independent security review: none**, and that is
  the true one — the review was internal. A page that trades on accuracy cannot
  have one file quietly awarding itself a credential another file disclaims, and
  of the two possible fixes, deleting the claim was the only honest one.

- **The homepage linked `openapi.yaml` under a heading promising the tarball.**
  §7 opens with *"Every surface below already exists in the repository and ships
  inside the npm tarball"*, and the OpenAPI card linked the YAML. The tarball
  ships `openapi.json` only. The card now links the JSON and says where the YAML
  lives.

### Not a defect, checked

The homepage does not mention the opt-in redirect delivery mode, which trades a
bounded revocation window for cacheability. The page describes the **default**
byte path, where revocation is immediate, and that description is accurate. An
omission of a mode you have to switch on is not a false claim about the mode you
get. `TRUST.md` and `README.md` both document the window.

---

## [0.5.2] — 2026-09-30

**An org could be left with no living owner, and a failed membership change was
recorded as a success.** Both found by re-verifying our own audit report, which
also turned out to contain two findings that were not real. That is written up
below too.

### Fixed

- **`countOwners` counted soft-deleted owners.** It feeds exactly one decision:
  the `last_owner` guard that refuses to demote an org's final owner, so that no
  org is left with nobody accountable for it. The query read `membership` alone,
  while `getMembership` — two methods above it — has always excluded deleted
  actors. An org whose other owner had been deleted therefore read as having two,
  the guard stood down, and the last living owner could demote herself.

  The result was an unadministrable org: no member could be added, no file
  deleted, no audit log read, and no supported call could repair it. A deleted
  actor cannot act, so it must not count toward the quorum that proves somebody
  can.

- **`addMember` and `removeMember` are now one transaction with their audit
  event.** They authorized — which *writes* the allow event — and then mutated,
  as two autocommit statements. A well-formed but unregistered actor id is enough
  to make the `INSERT` fail on its foreign key, and the call then threw while
  leaving `member.add / allow` in the log for a privilege grant that never
  happened.

  A log that records privilege grants which did not occur is worse than a log
  with a gap, because the gap is visible. `test/persistence.test.ts` has asserted
  this property since 0.4.0 under the name *"the mutation and the audit event
  that records it commit together"* — for uploads and revocations. Membership,
  which is the privilege that confers every other privilege, was the one mutation
  it did not cover. It is covered now, in both directions: the failure path
  leaves nothing behind, and the success path is asserted to take the chain lock
  before the row lock, as every other mutation does.

- **`shares.create` now types its return correctly for the link case.** A share
  with neither `withUser` nor `withOrg` is a link, and a link always carries a
  secret — but `ShareResult.secret` is optional, because an `actor`, `org` or
  `role` grant has nothing to hand out. An overload now narrows it, so
  `redeem(share.secret)` typechecks without a non-null assertion. The shortest
  correct version of our own headline example needed a `!`, which reads as the
  library's types being wrong about the library.

### Added

- **`npm run check:web-samples`.** Typechecks every TypeScript block on the
  homepage against the real library under `--strict`. `check-doc-samples.mjs` has
  compiled and executed every sample in `README.md` and `docs/QUICKSTART.md`
  since before the site existed; the homepage was never added to a list, so the
  most-read code we publish was the only code we published that nobody checked.
  It is a typecheck rather than an execution because homepage samples are
  deliberately elided, and a sample rewritten to be executable is no longer the
  sample on the page.

  Four negative controls, including the exact defect that shipped.

### A note on the audit report

Of the six HIGH findings in the 2026-09-29 internal audit, **two were not real**
and one was overstated. They are recorded here because the report was used to
order this work, and a defect list that invents entries is worse than no list:

- **H1 — "a malformed `X-Forwarded-For` rolls back the transaction." False.**
  `store.audit()` has kept an unparseable address in `context.rawIp` since the
  initial `0.3.0` release, and `context` is covered by the audit digest, so the
  value is preserved *and* tamper-evident while the request survives. Verified
  against `v0.4.4` as well, to rule out an incidental fix.
- **H6 — "every example tells you to run a command that does not exist." False.**
  The documents reference `npm run example:tier1` … `:vault`, and all four exist.
  The broken form appears only inside the audit report itself.
- **H5 — "two website code samples do not compile." One sample**, failing at two
  lines with one root cause, fixed above.

H2, H3 and H4 were real, are fixed, and each now has a test that fails against
the release before it.

---

## [0.5.1] — 2026-09-30

**Every index on `file_grant` was unreachable. Authorization cost grew with the
size of the table.**

No correctness defect, no API change, and no behavioural change. The published
`0.5.0` — and every release before it — performed every authorization decision
without using a single one of the six indexes on `file_grant`.

### Fixed

- **The partial indexes on `file_grant` are now usable.** Five of the six are
  partial on `revoked_at IS NULL`, and a partial index can only be used by a
  query the planner can prove implies its predicate. No query in `store.ts`
  did — for two different reasons. Every grant lookup reads `live_grant`, whose
  predicate was `grant_is_live(id)`; a function call is opaque, so
  `revoked_at IS NULL` was unprovable. And `findGrantBySecret()`, which reads
  `file_grant` directly, simply never stated it.

  `live_grant` now states `revoked_at IS NULL` alongside `grant_is_live(id)`.
  The conjunct is **logically redundant** — `grant_is_live` already requires it
  of the row itself — so the view returns exactly the rows it did before, which
  is asserted in both directions and against `live_grant_recursive`, the
  independent formulation that shares no code with `grant_is_live`.

  The cost was worse than a sequential scan. On the `live_grant` paths the
  planner evaluated `grant_is_live(id)` — a recursive CTE declared `COST 100` —
  once per candidate row. `getActorGrants()` was not even a scan: it used the
  composite unique key, read every grant on the file, and called the function on
  all of them.

  Measured on 6,001 grants with a tenth revoked:

  | lookup | before | after |
  |---|---|---|
  | `findGrantBySecret` | Seq Scan, 6001 rows filtered | `grant_secret_idx`, 0 |
  | `findLiveGrantBySecret` | Seq Scan, 6001 rows filtered | `grant_secret_idx`, 0 |
  | `getActorGrants` | 6001 rows filtered | `grant_subject_idx`, 0 |
  | `getAnonymousGrant` | 6000 rows filtered | `grant_file_subject_type_idx`, 0 |

- **`grant_secret_idx` is no longer partial on `revoked_at`**, deliberately.
  `redeemStream()` resolves a link secret to a file *before* authorizing
  anything, because a revoked link has to reach the engine for its denial to be
  attributed to the right tenant instead of vanishing onto the system chain. So
  that lookup must see revoked rows — and an index excluding them left the one
  path an unauthenticated caller reaches, `GET /d/<secret>`, scanning the whole
  table, growing with every grant ever issued.

- **`grant_file_subject_type_idx` added**, on `(file_id, subject_type)` where not
  revoked, for the anonymous and actor lookups. A file that has been shared for a
  year has many link grants on it, and `grant_file_idx` alone returned all of
  them for the `subject_type` filter to throw away.

### Added

- `test/performance.test.ts`. Nine tests asserting the **shape of the plan**
  rather than a wall-clock number, which would measure the machine: that no grant
  lookup sequentially scans `file_grant`, that none of them reaches the filter
  with rows an index should have discarded, and — with `enable_seqscan = off` —
  that the indexes are *usable* rather than merely sometimes chosen. Those are
  different failures and only the first is a defect.

  Two of the nine are negative controls that reintroduce each half of the fix and
  assert the plans regress. Against the 0.5.0 schema, five of the nine fail.

  This is the gap the defect lived in: the suite tests behaviour exhaustively,
  and the return values were always correct. Nothing was looking at how they were
  obtained.

### Changed

- `MIGRATIONS.md` no longer says nothing has been published to npm. It has been
  since `0.3.0`.

### Migration

Entry 5 in [`MIGRATIONS.md`](MIGRATIONS.md). One `CREATE OR REPLACE VIEW`, an
index swap and one new index, all safe online; use `CONCURRENTLY` on a large
table. A deployment that does not run it keeps working and stays slow.

---

## [0.5.0] — 2026-09-29

**Two security defects found by internal audit, in the published `0.4.4`.**
Neither had a known victim, because there are no known deployments. Both are
recorded here anyway, because a quietly patched authorization bug is how a
project teaches people not to trust its changelog.

Both carry a migration: see `MIGRATIONS.md` entries 3 and 4.

### Fixed — a password was accepted where it was never enforced

`share()` hashed and stored `password` for **every** subject type, but
`authorize()` consults `password_hash` on the **link** branch alone. So

```ts
share(principal, fileId, { subject: { type: 'anonymous' }, password: 'hunter2' })
```

was accepted, stored the hash, and published the file **to anybody, with no
password at all** — silently, with nothing in the audit log to notice, while at
the call site it looked exactly like publishing behind a password. The link path
enforced the same option correctly, which is what made the mistake plausible.

Fixed in two independent places, because one `if` is a thing a refactor drops:
`share()` now raises `400 password_requires_link_subject`, and
`grant_password_only_on_link` refuses the row from any writer including `psql`.
`grant_subject_coherent` already pinned every *other* subject column for exactly
this reason; `password_hash` was the one it missed.

### Fixed — a client IPv6 address could mark a tenant's audit chain as forged

`auditHashTail()` builds the digest in the application process from the
submitted address; the column is `inet`, which Postgres canonicalises; and
`verifyAuditChain()` recomputes from `host(ip)`. `normalizeIp()` validated the
shape and returned the string **unchanged**.

`2001:0db8::1` — one leading zero, which plenty of clients emit — therefore
hashed one value and verified against another, and that tenant's chain read
`hash_mismatch` from that row onward. Permanently: `audit_event` is append-only.
`X-Forwarded-For` is attacker-controlled, so this was one header away from
anybody. `schema.sql` states the standard it failed: tamper evidence that cries
wolf is not tamper evidence.

`normalizeIp()` now returns exactly what `host(inet)` reads back — the
`inet_ntop` algorithm, not an approximation — and is **differentially tested
against Postgres** over a randomised corpus, because "matches libc" is a claim
that has to be checked against libc rather than reasoned about.

### Fixed — `TRUST.md` stated the wrong version

It said `0.4.3` while the package was `0.4.4`, on the one page every other
surface sends a sceptic to. `tools/check-version-claims.mjs` — added in 0.4.4 to
prevent precisely this — had no `TRUST.md` entry. It does now.

### Tests

324 → **330** across **76** suites. Six new, all regression tests for the above:
four for the password refusal (API, link still works, database, and a
non-vacuous control) and two for the address canonicalisation (the differential
test against Postgres, and a chain that survives a non-canonical address).

---

## [0.4.4] — 2026-09-06

Documentation only. **No API change, no schema change, no behaviour change.**
The `schema.sql` and `authz.ts` edits are comments; the SQL and the decision
logic are byte-for-byte the behaviour of `0.4.3`.

### Corrected — security claims that overstated what is enforced, and where

We described Filelayer in a way that implied it supersedes database-level
enforcement. It does not, and the repository contradicted itself about it: the
README disparaged predicate-based enforcement while our own published Supabase
comparison concluded that authorization living next to the data "is a
structurally stronger position than middleware." The second one is right.

The corrected framing, now consistent across every public surface:
**Filelayer is authorization middleware, not row-level security. It decides for
calls made through it. Some invariants — cross-tenant grants, cross-project
identities, and delegation that amplifies authority or subject breadth — are
refused by constraints and triggers and therefore bind every writer, including
a `psql` session. All read authorization is in `authz.ts`. There is no RLS
policy in `schema.sql`, and a direct `SELECT` is not filtered. The two layers
compose; this one does not replace the other.**

- **`README.md`** — removed "there is exactly one place a decision is made, and
  it is not in your application", which was false for any caller that bypasses
  the library. Added the middleware/RLS paragraph.
- **`README.md`, P3** — was "Cross-tenant *access* is unrepresentable, not
  merely prevented by a `WHERE` clause." Two faults: *access* is a read and the
  composite foreign key constrains writes, and the comparison disparaged the
  mechanism RLS is built on. Now "cross-tenant grants are structurally
  impossible to write", scoped to the row.
- **`packages/core/schema.sql`** — the P3 header comment carried the same two
  faults verbatim. Corrected. This is the file both `README.md` and `TRUST.md`
  send a sceptical reviewer to first.
- **`packages/core/src/authz.ts`** — the module header made the same
  exclusivity claim and listed "every RLS policy" as a source of leaks.
- **`TRUST.md`** — "enforces them at the data layer" was false for the read
  half of P1 and P3, and for P2 and P5. Now says which properties bind every
  writer and which bind only library callers.
- **`llms.txt`** — added the middleware/RLS distinction to the opening, because
  an agent that assumes data-layer enforcement will write an unsafe direct
  query.
- **`docs/QUICKSTART.md`** — "Nobody else can" now states the two caveats it
  omitted: org admins and owners can read `private` files, and a direct query
  against the `file` table is not filtered.
- **`examples/`** — removed "no RLS policies" from the vault's list of absences
  and said explicitly that the absence is not a claim that database-level
  enforcement is unnecessary; removed "no way to write one wrong" (the bucket
  is a way); qualified tier 2's "readable by alice and by nobody else".
- **`packages/core/package.json`** — description now reads "authorization
  middleware" and "a single decision point".
- **`openapi.yaml` / `openapi.json`** — "Authorization … is **entirely ours**"
  is gone. It was the strongest exclusivity claim we made, on the surface an
  integrating agent is most likely to read *instead of* the README. It is now
  scoped to requests that reach the two routes, and carries both the
  middleware/RLS distinction and the precondition the document cannot enforce:
  **your object bucket must be private.** Storage keys are `orgId/fileId` and
  are deliberately not secrets (P2), so a world-readable bucket makes the rest
  of the document inapplicable — and nothing in it had said so. Edited in
  `tools/openapi.mjs`, which generates both files.
- **`ARCHITECTURE-PROGRESSIVE.md` §4.3** — the "6.7× fewer places to get right"
  figure sits directly under a row reading "Supabase + RLS", which invites
  exactly one misreading. The measurement stays, unaltered; what is added is
  the sentence that makes it honest: **reduction in decisions and strength of
  enforcement are different axes, and RLS wins the second.** It now cites our
  own published comparison, which concludes that authorization living next to
  the data "cannot be bypassed by a new code path" and is "a structurally
  stronger position than middleware."

### Fixed — stale version and test counts on public surfaces

`SECURITY.md` said `0.3.0` and listed `0.3.x` as the supported line, so the
security policy declared the current release unsupported.
`ARCHITECTURE-PROGRESSIVE.md` and `architecture/TIER5-DESIGN-NOTE.md` said
"current as of 0.3.0", and the former claimed 313 tests across 68 suites. It is
**324 across 74**. `PUBLISH-RUNBOOK.md` still instructed the publisher to expect
an `E404` from the registry, which would abort every release after the first.

### Added — a gate so the version drift cannot happen again

`npm run check:versions` (`tools/check-version-claims.mjs`, wired into
`npm run verify`) fails the build when a public surface states a version that
disagrees with `packages/core/package.json`, when the supported-versions table
in `SECURITY.md` does not list the current minor, or when two surfaces disagree
about the test or suite count. Historical mentions — "Fixed in `0.3.0`", the
ranges in `MIGRATIONS.md` — are not claims and are not checked; the gate matches
specific current-state phrasings instead. It carries a negative control, and it
was validated by reintroducing the exact drift described above and confirming it
is caught.

One policy file changed to support this work. `.internal-language.json` now
exempts the comparison-implementation term when every occurrence on the line is
part of a published `benchmark/baseline-supabase/`-style path — mirroring the
exemption its neighbouring rule already carried, for the same reason: a file
reference is not the framing the rule exists to ban, and the reports in those
directories are evidence we cite against ourselves. Bare uses remain violations,
verified with a negative control. The gate then caught this very changelog entry
on its first draft, which is the behaviour we wanted.

---

## [0.4.3] — 2026-09-06

Distribution only. No product change, no API change, no schema change, no
change to any authorization decision. Two defects in how the package reaches a
reader, one of which turned out not to be where we thought it was.

### Fixed

- **The npm packument carried no README, and the diagnosis we started with was
  wrong.** `https://registry.npmjs.org/@filelayer/core` answers with
  `"readme": ""` and `"readmeFilename": ""`. That matters more than it sounds:
  npmjs.com returns 403 to every non-browser client, so for a tool or an agent
  the registry JSON is the entire package description, and what it contains is
  a 178-character summary and twelve keywords including `s3` and `r2`. From
  that the reasonable inference is "an S3 wrapper" — which is precisely the
  inference the README's alpha banner, its "never run against live
  credentials" warning and its Limitations section exist to prevent.

  The suspected cause was ordering: `packages/core/README.md` was generated by
  `prepack`, so on a clean checkout it did not exist, and npm was assumed to
  build the publish manifest before `prepack` runs. **That is not what npm
  does.** `npm publish` reads the manifest, packs (which runs `prepack`), and
  then reads the manifest *again* — the comment in npm's own publish command
  says "The purpose of re-reading the manifest is in case it changed" — and it
  is that second read that is sent to the registry.
  Publishing a clean clone at a local capture registry, under both npm 10.9.8
  and npm 11.12.1 (the version that published 0.4.0–0.4.2), produced a manifest
  carrying `readme` of 20,793 characters and `readmeFilename: "README.md"`. The
  README was already reaching npm.

  What is actually happening is on the registry side. npm hoists a version's
  `readme` to the top of the packument and deletes it from the version
  document, and it does that only for the version that is `latest` at the
  moment of publish. Every version of this package was published with
  `--tag alpha`, and the evidence is visible in the packument: 0.4.0, 0.4.1 and
  0.4.2 still carry a per-version `readmeFilename`, meaning they were never
  hoisted, while in every package we compared against — `chalk`, `semver`,
  `typescript`, `next`, `@electric-sql/pglite` — exactly the `latest` version
  has had its `readmeFilename` stripped and every non-`latest` tagged version
  has kept it. The empty string at the top of our packument dates from the
  0.3.0 publish that created it and has never been rewritten, because no
  publish since has been a `latest` publish. Moving the tag afterwards with
  `npm dist-tag` does not re-run the hoist.

  So the remedy is in the publish step, not in the package: `publish.sh` now
  publishes to `latest` and adds the `alpha` tag immediately afterwards, and
  then *asserts* that the packument's `readme` is non-empty rather than
  assuming it. `latest` has already pointed at this alpha since 0.4.2, so this
  changes what npm records about the package and not what `npm install
  @filelayer/core` resolves to.

- **`llms.txt` and `openapi.json` were not in the tarball.** Both are written
  for a reader who is not a person with a browser, and neither was reachable
  from an install: `tar tzf` on the published 0.4.2 artifact lists a README, a
  LICENSE and a NOTICE under the tarball's `package/` prefix, and nothing else
  of the kind. An agent whose whole world is `node_modules/@filelayer/core` had
  the README and the source, and no map. They now ship, and resolve as subpath
  imports — `@filelayer/core/llms.txt` and `@filelayer/core/openapi.json`,
  alongside the `@filelayer/core/schema.sql` that already existed — so nothing
  has to guess at the layout of `node_modules`.

### Changed

- **README, LICENSE, NOTICE, `llms.txt` and `openapi.json` are tracked inside
  `packages/core` instead of being copied in by `prepack`.** This is not what
  fixes the packument — see above, and the note at the top of
  `tools/check-package-copies.mjs`, which says so where someone would otherwise
  re-derive the wrong conclusion from the diff. It fixes a smaller, real thing:
  on a clean checkout those files did not exist until something ran `pack`, and
  every gate that reads "what the package ships" was reading absent files and
  passing. `tools/check-publication-boundary.mjs` expands the `files` array
  against the disk and skips entries that are not there; on a fresh clone it
  skipped all three.

  Tracking a copy creates a second source of truth, which is only an
  improvement if the copy is verified rather than trusted. `npm run verify` now
  runs `tools/check-package-copies.mjs`, which compares each pair as bytes — a
  trailing newline or a BOM is a difference — and additionally requires that
  each copy is tracked by git, is listed in `files`, is not written by
  `prepack`, and carries a version stamp equal to the version being published.
  It runs a negative control first, on ten pairs whose correct classification
  is known, including two empty files (which are identical) and an empty file
  against a full one (which is not): a comparator written with a truthiness
  test gets both wrong while appearing to work.

- **`prepack` is now just `npm run build`.** It no longer copies anything.

---

## [0.4.2] — 2026-09-06

The audit log now answers in your identifiers instead of ours. No schema
change, no API break, no change to any authorization decision.

### Changed

- **`auditLog()` answers "who touched this?" in the caller's own vocabulary.**
  The log stored `actor_id`, `file_id` and `org_id` — internal uuids — and
  shipped no supported way back to the ids the caller had supplied. So the one
  question the audit trail exists to answer rendered as
  `97cf1649-dd8...` where the developer had written `marco`, and the only route
  to a readable answer was to find the `actor` table in `schema.sql` and write
  SQL against it. The first developer to try it from the public docs lost about
  eight minutes there, on the step this product is *for*.

  Every row returned by `fl.auditLog()` (and therefore by `fl.orgs.audit()`) is
  now a `ResolvedAuditRow`, which is `AuditRow` **plus** four fields:

  ```ts
  const [row] = await fl.orgs.audit('acme', { as: 'ceo', decision: 'deny' });

  row.summary;        // '2026-09-06T10:12:41.002Z marco file.read deny:grant_revoked contract.pdf @acme'
  row.actor.label;    // 'marco'         — the `as:` that was passed
  row.file.label;     // 'contract.pdf'
  row.org.label;      // 'acme'          — the `org:` that was passed
  row.actorId;        // the uuid, unchanged, exactly where it has always been
  ```

  - **Additive, deliberately.** Every internal id is still on the row, in the
    same field, with the same value. Something downstream may be keyed on them;
    replacing them would have been a breaking change wearing a usability
    costume.
  - **`label` is never null**, so a row always prints. An access with no
    principal — a share link, a public URL — reads as `anonymous` rather than a
    null the caller has to interpret. An event with no tenant (the system
    chain, `org_id IS NULL`) reads as `system`. An id that resolves to nothing
    keeps its uuid and says `resolution: 'unresolved'` rather than inventing a
    name. `.actor.externalId`, `.org.externalId` and `.file.name` are the same
    values without the fallback, for callers who want the null.
  - **It is still one query.** Resolution is three `LEFT JOIN`s on the statement
    that already reads the events, not a lookup per row: an audit read happens
    during an incident, and turning it into N+1 round trips would be a worse
    defect than the one being fixed.
  - **The joins are project-scoped (P8).** An audit event may legitimately name
    an identifier belonging to another application — that is what a probe looks
    like — and such an id must resolve to nothing rather than print another
    customer's vocabulary into this tenant's trail.
  - `packages/core/test/audit-resolution.test.ts` covers the legible answer, a
    denial with its reason and the principal who was refused, anonymous access,
    the system chain, the project boundary, and the single-statement claim.

### Fixed — documentation

- **`packages/core/CHANGELOG.md` asserted in bold that "No version of this
  package has been published to npm", directly above dated entries for `0.3.0`,
  `0.4.0` and `0.4.1`, all of which are on the registry.** It was true when it
  was written and nobody deleted it at the first publish. The same staleness had
  left everything shipped in `0.3.0` and `0.4.0` sitting under an
  `[Unreleased]` heading; that material is now filed under the releases it went
  out in, with its text unchanged.
- `llms.txt` announced the current version as `0.3.0`, and `README.md` dated its
  Limitations list "current as of `0.3.0`". Both are `0.4.2`.
- The HTML comment in `README.md` explaining that the CI and npm badges "render
  as unknown until the repository is pushed and the package is published" has
  outlived both conditions and is gone.
- `TRUST.md` and `README.md` both put the suite at 313 tests. It is 324.

---

## [0.4.1] — 2026-09-06

A single defect, in the first command a new user runs. Nothing else changed: no
API change, no schema change, no behaviour change. If you already have a working
install, this release does nothing for you.

### Fixed

- **The documented command for installing PGlite could not resolve against the
  peer range this package declares.** `0.4.0` declares
  `peerDependencies: { "@electric-sql/pglite": "^0.3.11" }`, as an optional peer.
  The install command in the `createTestDb()` error message, in `README.md`, in
  `docs/QUICKSTART.md`, in `llms.txt` and in the changelog entry above carried no
  version at all. PGlite's `latest` on npm is `0.5.8`, outside `^0.3.11`, so
  following our own written instructions could put a version on disk that the
  declared range does not admit — and npm then refuses the whole tree:

  ```
  npm error Could not resolve dependency:
  npm error peerOptional @electric-sql/pglite@"^0.3.11" from @filelayer/core@0.4.0
  ```

  It is deterministic for anyone whose project already has PGlite, or who asks
  for a specific version, and it is a hard stop about sixty seconds in. Every
  install command in this repository is now version-explicit:

  ```bash
  npm install --save-dev "@electric-sql/pglite@^0.3.11"
  ```

  The quotes are for the shell, not for npm — `^` is a glob operator under `zsh`
  with `extendedglob` and an escape character in `cmd.exe`, and a command that
  breaks in a common shell is the same defect wearing a different hat.

### Not changed, deliberately

- **The peer range is still `^0.3.11`. PGlite 0.5.x is not supported.** Before
  choosing between widening the range and fixing the instructions, the full
  suite was run against `0.5.8`. It does not pass. `tsc --noEmit` is clean and
  every assertion that executes passes, but seven test files are killed by the
  operating system and the run aborts after 92 of 313 tests. Reproduced in
  isolation with 3.6 GB free, so it is not a plain out-of-memory: one suite runs
  20 of 21 subtests green and is then killed. Against `0.3.16` the identical
  suite is 313 of 313.

  We have not diagnosed it further, because the supported range is the decision
  in front of us and the cause is upstream. What we will not do is widen the
  range to whatever npm installs by default and describe an untested
  configuration as supported. When 0.5.x passes, the range moves and this entry
  gets a successor.

### Added

- **`tools/check-install-commands.mjs`, wired into `npm run verify`.** It reads
  every tracked file and fails the build if an install command names a
  version-constrained package without a version constraint, or pins one to a
  range that is not the range `packages/core/package.json` declares. The
  comparison is semver intervals rather than string equality and runs in both
  directions, so widening the peer range without updating the documentation
  fails, and so does the reverse. No network and no install: it is a check on
  what we wrote, evaluated against what we declared.

  It carries a negative control that runs on every invocation, before the real
  scan: fourteen commands whose correct classification is known — including the
  exact unversioned command `0.4.0` shipped, in each of the five forms it was
  written in — plus seven pieces of text that must *not* be read as install
  commands. If the detector misclassifies any of them the check exits `2` and
  says the detector is broken rather than reporting a clean repository. A
  checker that has never rejected anything is a green tick of unknown value.

### Changed

- **The release gate now runs the documented command instead of its own.**
  `tools/verify-release.mjs` reads the install command out of `README.md` at run
  time and executes that string in its empty consumer directory. It used to
  write its own equivalent, which is why a green gate and a broken instruction
  could coexist for a whole release: the gate was testing a command no user
  would ever type.
- **The gate also installs in the other order.** Phases 1 and 2 install the
  package first and PGlite second, and in that order npm can rescue a bad
  instruction by quietly walking `latest` back into the peer range — which is
  precisely how `0.4.0`'s command passed. A new phase does it the other way
  round, in a second directory that has never contained anything: the documented
  command first, then `@filelayer/core` on top. There is nothing left to rescue
  there, so the resolution failure is either real or absent. It asserts, too,
  that the version actually installed satisfies the declared range, because an
  install that succeeds by giving the reader something other than what they
  asked for is still a broken instruction.
- `README.md`, `docs/QUICKSTART.md` and the `createTestDb()` error message now
  state the supported range in words as well as in the command: the 0.3.x line
  is supported, 0.5.x is not, and the reason is that the suite does not pass
  against it.

---

## [0.4.0] — 2026-09-06

### Changed

- **`@electric-sql/pglite` is no longer a runtime dependency.** It is now a
  dev dependency and an *optional* peer. The published package declares zero
  runtime dependencies. A library whose premise is "run it against your own
  Postgres" should not install an embedded WASM Postgres into every production
  deployment; it did, and that was wrong.
  `createTestDb()` and `Filelayer.quickstart()` still need it, and now say so
  with an actionable message instead of a module-resolution error. If you use
  either in tests, add
  `npm install --save-dev "@electric-sql/pglite@^0.3.11"`. Nothing
  else changes; production code paths never imported it.

  *(The command in this entry originally omitted the version constraint. That
  omission is the defect fixed in 0.4.1, and the command has been corrected here
  so that nobody reading the history copies the broken one.)*

### Added

- A CI job that exercises the S3/R2 storage adapter against live object storage
  when credentials are configured, and states plainly in the build summary when
  they are not. See `docs/LIVE-S3-TESTS.md`.
- `TRUST.md` — the current state of this project in numbers, including the ones
  that are zero, and what would change them.

### Fixed

- `FILELAYER_TEST_S3_PREFIX` used `??` rather than `||`, so the empty string CI
  supplies for an unset variable became a real value and rooted test objects at
  the bucket root instead of under the prefix cleanup deletes.

---

## Detail for 0.4.0 and 0.3.0

Everything below shipped. It was written under an `[Unreleased]` heading and
stayed there through two releases; the heading was wrong, the text was not, so
the text is kept verbatim and correctly filed. **Packaging** — the published
tarball having no runtime dependencies — and the live-storage CI job are
`0.4.0`. **Group grant subjects** (RFC-001), the byte-range status fix and the
`getActorGrants` ordering fix are `0.3.0`. The dated entries above and below are
the short form of the same work; this is the long form, kept because it is where
the reasoning is.

### Changed — packaging

- **`@electric-sql/pglite` is no longer a runtime dependency.** It was the only
  one, and it should never have been one: it is an embedded WebAssembly
  PostgreSQL, and a library whose entire premise is "run it against your own
  Postgres" has no business putting a second Postgres into every production
  `node_modules`. It is used by exactly two functions — `createTestDb()` and the
  `Filelayer.quickstart()` built on it — and both are development helpers.
  - It is now a **`devDependency`** (the suite needs it) *and* an **optional
    peer dependency** (`peerDependenciesMeta.optional: true`). A consumer who
    wants `createTestDb()` is told what to install and at which version range; a
    consumer who does not gets no install warning and no WASM blob.
  - **Installing `@filelayer/core` now installs one package.** Asserted from
    inside the installed copy by the release gate and by the packaging job, so
    a runtime dependency cannot be reintroduced without a red build.
  - **Nothing about the public API changed.** `createTestDb`, `SCHEMA_PATH` and
    `loadSchemaSql` are exported exactly as before, and production code — a
    `pg.Pool` (or anything satisfying `Queryable`) passed to `new Filelayer()` —
    never touches the removed dependency. If you use `quickstart()` or
    `createTestDb()`, add
    `npm install --save-dev "@electric-sql/pglite@^0.3.11"`.
- **`createTestDb()` without PGlite installed now explains itself.** It used to
  surface Node's raw `ERR_MODULE_NOT_FOUND` from inside `dist/`, naming a
  package the caller never asked for. It now throws an error that names
  `@electric-sql/pglite`, gives the exact install command, says why the package
  is optional, and points at the production alternative (`pg.Pool` plus
  `psql -f node_modules/@filelayer/core/schema.sql`). The original resolution
  error is preserved as `cause`. A resolution failure *inside* PGlite — a broken
  install rather than a missing one — is passed through untouched.
- **The release gate now runs the whole lifecycle twice, in both shapes.** Once
  in the shape a production consumer installs — the packed tarball and nothing
  else, no embedded database on disk, driven against a real PostgreSQL server
  through `pg` — and once through `Filelayer.quickstart()` after explicitly
  installing the optional peer dependency. The assertions are written once and
  run in both. It also asserts that a missing optional peer produces no install
  warning, and that `createTestDb()`'s error names the package and the command.

### Added — testing

- **The live S3/R2 suite now runs in CI.** `test/s3-live.test.ts` has always
  skipped itself without credentials; it now has a job that runs it when the
  repository secrets are present. This is the code path every download goes
  through, and a local harness that verifies signatures cannot speak for TLS,
  real IAM evaluation, R2's divergences from S3, read-after-write visibility or
  the error codes a real store returns.
  - **A fork does not go red.** Secrets are unavailable to pull requests from
    forks, so the job decides for itself whether it has credentials and skips
    the work if not.
  - **The skip is visible.** It is written to the job summary and raised as a
    workflow notice, naming the missing secrets. A green tick that ran nothing
    is worse than an honest "skipped: no credentials", because the two look
    identical. The converse is checked too: credentials present and the suite
    skipping itself anyway is a **failure**, not a pass.
  - **`docs/LIVE-S3-TESTS.md`** is the single place the bucket, the minimal R2
    token / IAM policy and the exact secret names are specified. The test file
    header used to restate them and now points at it.
  - The multipart test (~11 MB of uploads) runs on a nightly schedule and on
    manual dispatch, rather than on every push.
- Fixed while wiring the above: an *empty* `FILELAYER_TEST_S3_PREFIX` — what a
  workflow hands you for an unset repository variable — was taken as a real
  value by `??`, rooting every test key at `/` instead of under the prefix the
  cleanup deletes.

### Fixed

- **A byte range could be sent as `HTTP 200`, which is silent data corruption.**
  `readStream()` and `redeemStream()` accept a byte range and attach
  `Content-Range` when the store serves one, but `sendNodeStream()` and
  `toStreamResponse()` both hardcoded `200`. Anyone following the documented
  advice to wire the `Range` request header themselves emitted a **truncated
  body under a 200** — which every HTTP client treats as the complete
  representation, so it is cached, hashed and handed on with no error anywhere.
  Both writers now derive the status from the delivery: `206` with
  `Content-Range` when a range was served, `200` otherwise. There is deliberately
  no status parameter — there is no value a caller could supply that the writer
  does not already know, and every value they could supply by mistake is wrong.
  Covered by four tests in `test/delivery.test.ts`.

### Added

- **`grant_subject := actor | org | role | link | anonymous`.** A grant's
  subject is a principal set, and `org` / `role` are the missing middle between
  "one person" and "everyone". Two new columns on `file_grant`,
  `subject_org_id` and `subject_min_role`.
  - **Resolution is a join, never a materialization.** Adding or removing an org
    member changes access on the very next request, with no recomputation and no
    write to any grant row. Asserted by fingerprinting every `file_grant` row
    across a join, a leave and a role change.
  - **Cross-org grants inside a project are the point** ("the company that
    posted this job may read this CV"). Cross-**project** ones are
    unrepresentable, by composite foreign key.
  - No custom groups, no nested orgs, no configurable inheritance, no deny
    rules. `subject_min_role` is only a threshold over the existing
    `viewer | member | admin | owner` enum.
- **I6 — subject breadth may not be amplified by delegation.** An issuer whose
  authority is role-derived may mint any subject type; an issuer whose authority
  is grant-derived may mint only `actor` or `link`. Enforced in
  `authorizeShare()` (reason `subject_breadth_amplification`, `403`, audited)
  **and** in the `file_grant_attenuate()` trigger (`grant_subject_amplification`),
  so it binds a caller issuing raw SQL. The trigger now also fires on the subject
  columns, so a delegated grant cannot be widened by a later `UPDATE`.
- `AuthzPath` gains `grant:org` and `grant:role`. Group allows carry `viaOrgId`,
  `viaMinRole` and `viaRole` in the audit context, so a compliance auditor can
  see which membership conferred access.
- `shares.create(fileId, { as, withOrg, minRole })` on the tiered API.
  `withOrg` does **not** auto-provision a tenant: an unknown org is `404`.

### Changed

- `grant_scope_is_live()` takes a fourth argument and gains one term: a grant is
  live only while its **subject org** is live (I2). Deleting an org now kills the
  grants held by its members, as it already killed the grants on its files.
- `file.visibility = 'org'` is **retained**, and is now describable as an
  implicit org grant.

### Fixed

- **`getActorGrants` had no `ORDER BY`, and the delegation parent depended on
  it.** `resolveStanding` attributes an allow to the first returned grant
  carrying the requested capability, and on the share path that grant becomes
  the child's `parent_grant_id` — the ceiling the attenuation trigger measures
  against. With no ordering, Postgres returned heap order, which is undefined
  and moves with page layout, `VACUUM` and row width. A principal holding
  several grants on one file could therefore have `share()` succeed or fail
  depending on physical storage. Fail-closed, never a disclosure, but not a
  semantics anyone could document. Now ordered oldest-first. Found while adding
  the columns above, which was enough to flip it.

### Known, recorded rather than hidden

- `authorizeShare` computes the issuer's held capabilities as the **union** over
  every source, while `parent_grant_id` is a **single** grant. A principal
  holding several grants on one file can therefore be approved for a capability
  set that no one ancestor covers, and the attenuation trigger then refuses the
  insert. The outcome is a `403` rather than a disclosure, so P4 is intact; what
  is wrong is that a legitimate delegation can be refused. Closing it means
  changing the delegation model (pick a covering parent, or mint one child per
  contributing ancestor) and was out of scope for RFC-001.

---

## [0.3.0] — 2026-09-05

The release that makes the package installable, and the one that closes the
last cross-tenant defect.

### Added

- **Compiled output.** The package now ships `dist/` (JavaScript plus `.d.ts`)
  and its `exports` point at it. Previously `exports` pointed at `src/index.ts`,
  which is not importable from an install: Node refuses to strip types from
  files under `node_modules`
  (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). The package was installable
  and unusable.
- **The TypeScript source and the full test suite ship in the tarball**, so
  every claim in the README is inspectable from what you installed. They cannot
  be *run* from `node_modules` for the reason above; clone the repository.
- `SEMANTICS.md`, `MIGRATIONS.md`, `CHANGELOG.md` and `LICENSE` are in the
  tarball.
- **A transaction abstraction.** `withTransaction()`, `Tx`, and `Queryable`
  gaining an optional `withTransaction` hook. `pg.Pool` is now used through
  `connect()`, so a transaction stays on one connection instead of scattering
  across the pool.
- **Streaming.** `upload()` accepts a `ReadableStream`; the storage interface
  gained `stream()`, `head()` and an optional `list()`; delivery can stream
  rather than buffer. `toStreamResponse()` returns a streaming WHATWG
  `Response`.
- **Byte-range reads** at the storage and delivery API level. The shipped HTTP
  route helpers still do not parse the `Range` request header and never return
  `206`.
- **Redirect delivery** — an opt-in mode that hands out a short-lived presigned
  URL instead of proxying bytes, for deployments that need a CDN. Off by
  default; restricted to anonymous grants unless widened; requires passing a
  verbatim acknowledgement constant, because it trades a bounded revocation
  window for the byte path and that trade must be made deliberately.
- `collectStorageOrphans()` — collection for objects written by an upload whose
  metadata never committed.

### Fixed

- **Cross-project identity collision (HIGH).** `org.external_id` and
  `actor.external_id` were globally unique. In any deployment where more than
  one application shares a database, application B calling `put({ org: 'acme'
  })` did not get an error — it got application A's org id, and the identity
  resolver then added B's user to A's tenant as a `member`. Same shape for
  actors, so `as: 'alice'` resolved across the boundary too. A complete
  cross-tenant compromise reachable from the most ergonomic entry point in the
  library. Fixed by introducing a **project** scope above the tenant and making
  every access-bearing table carry `project_id` under a composite foreign key,
  so a cross-project row is unrepresentable rather than merely unlikely.
  **Breaking schema change — see [`MIGRATIONS.md`](MIGRATIONS.md) entry 1.**
- **A soft-deleted org stopped conferring membership but did not kill
  outstanding grants.** Deleting a tenant removed the owner's access and left a
  contractor's share link serving bytes. Nobody chose that; it was an emergent
  asymmetry between two store methods, found because the set query and the point
  check disagreed. Grant liveness is now a predicate over the whole scope — the
  file, its org, that org's project, the subject actor and the issuing actor —
  evaluated on every request, with no cascading write, so a restore revives
  exactly what the delete killed.
- **`maxDownloads` was charged only on the share-link path.** An actor grant
  carrying `maxDownloads: 3` permitted unlimited direct authenticated reads,
  because nothing on that path touched the counter. The field meant "link
  redemptions" on one path and nothing at all on the other, while being named,
  documented and billed as a download cap. A download is now charged whenever
  bytes leave through a grant, by any principal, on any path. Authority derived
  from an org role is not charged (a role is not a metered credential) and
  metadata reads are not charged (no bytes leave).
- **The audit hash chain could fork under concurrent writers.** It was built
  with a `SELECT` of the last hash followed by an `INSERT`, from application
  code, in two statements — atomic only under a single serialized writer. It is
  now one call to `audit_append()`, which takes `pg_advisory_xact_lock` on the
  chain, reads the predecessor and inserts, inside one statement. The library
  runs that in the same transaction as the mutation it describes, so the lock
  covers both. Caveat stated plainly: the suite runs on PGlite, which has one
  backend, so the test proves the lock is taken on the write path — the
  multi-process argument rests on Postgres advisory-lock semantics.
- **The audit write was not in the same transaction as the thing it audited.**
  `put()` performed five independent statements; a failure after the second left
  a file with no audit record. For a product whose selling point is a
  tamper-evident trail, an intact chain that simply does not mention what
  happened is a hole in the premise.
- **`file.storage_provider` was written as the literal `'memory'` on every
  insert**, regardless of the configured adapter, so a production deployment
  recorded every object as living in an in-process map. It participates in a
  unique index with the key and is therefore half of an object's identity, not a
  label.
- **Unauthenticated audit-chain growth is now bounded.** A caller probing org
  ids can only reach a tenant chain inside a project they are already
  authenticated for; probes at every other id land on the system chain. Still
  requires rate limiting at ingest — denials are audited by design and that is
  not negotiable — but the reach went from "any internet caller, any tenant" to
  "an authenticated customer, their own tenant".

### Changed

- **Breaking:** the schema requires a `project` row. A default project is
  inserted by `schema.sql`, so a single-application deployment needs no project
  vocabulary.
- **Breaking:** `engines.node` is `>=22.18` and enforced.
- **Licensed under Apache-2.0.** `license` was `UNLICENSED` and `LICENSE` was an
  explicit placeholder granting no rights; both are resolved before this version
  is published. `LICENSE` is now the verbatim Apache License 2.0 and ships in
  the tarball alongside a `NOTICE` file, so the grant travels with the package
  rather than only with the repository. See
  [LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE) and
  [NOTICE](https://github.com/filelayer/filelayer/blob/main/NOTICE).
- Scratch and diagnostic scripts moved out of the package root into `dev/` and
  are excluded from the tarball. The `package.json` scripts that referenced them
  moved to the repository root.
- Documentation was swept of internal review vocabulary, and a CI check now
  fails the build if it comes back.

### Known limitations at this version

Listed in the README, and repeated here because a changelog that only records
wins is not one: no `Range` responses from the shipped routes; no direct
browser-to-storage upload; org admins can read `private` files; identifiers are
per-project, not per-org; the S3/R2 adapter has never run against live
credentials; orphan collection and ingest rate limiting are jobs you schedule.

---

## [0.2.0] — 2026-09-05

The security rebuild. Twelve defects found by an independent review of the
authorization core plus five found while fixing them. This is the release where
the delivery layer stopped being the developer's problem.

### Fixed — authorization

- **A delegated grant outlived the grant that created it (HIGH).** Revoking a
  grant left everything delegated from it alive, which meant the central claim —
  a URL never outlives its permission — was true only for directly-issued
  grants. Liveness is now evaluated over the whole ancestor chain, in the
  schema, so revocation is transitive at any depth with no cascading write.
- **Capability amplification through `share` (HIGH).** A holder of `read` could
  mint a grant carrying `delete`. Attenuation is now enforced by the
  authorization engine *and* again by a `BEFORE INSERT` trigger, so it binds a
  migration or a `psql` session as well as an API call.
- **Membership management had no authorization and no audit (HIGH).** Anyone who
  could reach the method could change anyone's role. Now: you may not grant a
  role above your own, may not modify anyone who outranks you, may not remove
  the last owner, and every attempt — allowed or denied — is audited.
- **Holding `share` conferred revoke over every grant on the file.** A
  contractor given the ability to share could revoke the owner's grants.
  Narrowed to the grants in your own delegation subtree.
- **A `link` grant could carry `delete`.** A leaked share link could destroy the
  file it pointed at. Share links are read-only by database constraint now.

### Fixed — the audit trail

- **Enumeration left no trace (HIGH).** Decisions that could not be attributed
  to a tenant — a probe against a file id that does not exist, a sweep against
  link secrets — were dropped rather than recorded, which made exactly the
  reconnaissance the log exists to catch invisible. They now go to a system
  chain (`org_id IS NULL`) that no tenant can read.
- **An exhausted download cap was not audited.** "Why did my link stop working"
  was unanswerable from the log.
- **The hash chain did not cover the forensic fields.** The digest covered seven
  columns; `reason`, `grant_id`, `ip`, `user_agent` and `context` — the fields an
  incident responder relies on and an attacker would rewrite — were outside the
  commitment, which made the chain decorative for the questions that matter. The
  digest now covers every forensically relevant column, encoded as canonical
  JSON rather than concatenated, because concatenation lets a forger shift field
  boundaries.
- **A well-formed but unregistered actor id crashed the audit write (HIGH).**
  `audit_event.actor_id` carried a foreign key to `actor`, so a caller
  presenting an unknown-but-valid id could not be audited at all: the insert
  raised, the exception propagated out of `authorize()`, the denial was never
  recorded, and the caller got a 500 where a real stranger gets a 404 — an
  actor-existence oracle and a silent hole in the denial log, at once. The
  foreign key is gone; recording identifiers that do not exist is the audit
  log's job.

### Fixed — the error surface and delivery

- **The error surface was an existence oracle.** Denials are now uniformly 404
  and the evaluation order that makes that true is itself a security property.
- **`Content-Disposition` filenames were interpolated, not encoded** — response
  splitting through an uploaded filename. On one comparison implementation the
  same bug turns every share download of an affected document into a permanent
  500.
- **`upload()` took a bare actor id (HIGH)**, so ownership was forgeable from a
  request body. It takes an authorized principal now.
- **Byte delivery was the developer's problem (HIGH).** `read()` returned a
  `Uint8Array` and the application chose `Content-Type`,
  `Content-Disposition`, `X-Content-Type-Options` and `Cache-Control` — three
  security-sensitive decisions handed back to the developer by a library
  claiming to have removed them, and the example got them wrong. `get()` now
  returns `headers`, computed from the file record, with no option to disable
  them.
- **A credential could be passed in a share-link query string.** Refused with
  `400 credential_in_query`, before any work, without consuming a download.
  Query strings end up in access logs, proxy logs and browser history.

### Added

- **An authorized listing primitive (HIGH — its absence was the defect).** There
  was no way to ask "which files may this caller see?", so building a listing
  screen meant hand-rolling the org filter, the visibility rule, the owner
  check, the role check and a union over the grant table in application SQL.
  `listFiles()` answers it in one query and one audit event, with no filter
  parameter to forget. `test/listing.test.ts` asserts set equality against
  `authorize()` over a randomized corpus on every capability, every run — a set
  query that is too wide *or* too narrow fails the build.
- **File-level `visibility`.** Every member of an org could previously read
  every file in it. Files are now `private` by default — owner and org admins
  only — and org-wide visibility is something the creator asks for.

### Known and reported, not fixed at this version

- `authorize()` is file-scoped, so creation authorization sits outside it.
  Narrowed to a single `authorizeOrg('create_file')` call, not eliminated.
- Unauthenticated callers can append denial events to a known tenant's audit
  chain. Bounded in 0.3.0.
- `maxDownloads` charged only on redemption. Fixed in 0.3.0.
- The audit chain could fork under concurrent writers. Fixed in 0.3.0.
- A soft-deleted org left outstanding grants alive. Fixed in 0.3.0.

---

## [0.1.0] — 2026-09-04

Initial implementation.

- The data model: projects had not been invented yet, so orgs, actors, files,
  memberships, grants and a hash-chained audit log, with tenant isolation
  enforced by composite foreign key rather than by `WHERE` clause.
- The authorization engine: one decision core, reached from a point check.
- The tiered facade — `files`, `orgs`, `shares` — over it.
- `MemoryStorage`, and an S3/R2 adapter that had not been run against anything.
- Share links with expiry, password and download cap.

Every defect in the 0.2.0 list above was present in this version.
