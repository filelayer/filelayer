# Migrations and the compatibility promise

How schema changes reach you, what upgrading costs, and what we do and do not
promise before 1.0.

---

## 1. The promise, stated narrowly

Filelayer is `0.x`. The version is `0.MINOR.PATCH` and it means:

| Change | Version bump | What you must do |
|---|---|---|
| Breaking API change, breaking schema change, or both | **MINOR** (`0.3.x` → `0.4.0`) | Read the entry in this file. Run its SQL. Possibly edit call sites. |
| Additive API, bug fix, doc fix, new optional column with a default | **PATCH** (`0.3.0` → `0.3.1`) | `npm update`. Nothing else. |

There is no long-term support branch, no backporting, and no deprecation period
before 1.0. A minor bump may remove a method in the same release that replaces
it. That is what `0.x` means and it is why this file exists: the compensation
for moving fast is that every break is written down, with the SQL, before it
ships.

At 1.0 this changes to ordinary semantic versioning, and schema changes become
additive-with-a-deprecation-window rather than replace-in-place.

**No migration in this file has been executed by anyone other than us.** The
package is published — `0.3.0` onward are on npm — but there are no known
deployments, so every entry below is written as if it had run somewhere, because
sooner or later one will and that is not the moment to start being careful.

---

## 2. How a schema change is delivered

There is no migration framework and there is not going to be one. Filelayer
owns a schema; your application owns a migration runner. Wrapping ours in a tool
that competes with yours would be the wrong kind of opinionated.

That position has not changed. What changed on 4 October 2026 is that the
things it leaves you to do are now artifacts you can run and read, rather than
prose you have to transcribe.

### What we ship

1. **`schema.sql` is the whole, current, canonical schema.** It creates a
   database from nothing. It is not a sequence of migrations and will not
   upgrade an existing one — and since `0.15.0` it **refuses, on its first
   statement, with the version it found**, instead of dying part-way on
   `relation "project" already exists`. Programmatic access, so a runner does
   not hardcode a path:

   ```ts
   import { SCHEMA_PATH, loadSchemaSql } from '@filelayer/core';
   ```

2. **`migrations/` holds one `.sql` file per schema change**, numbered by its
   entry in this document, each with exactly one runnable path and a
   precondition guard that refuses if the database is not in the state it
   expects. `migrations/manifest.json` is machine-readable so your runner can
   enumerate them, and carries the two flags that matter: `transactional`
   (false where the file needs `CREATE INDEX CONCURRENTLY`, which Postgres
   refuses inside a transaction) and `requiresDecision` (true where the file
   makes a choice on your behalf and you should read it first).

3. **`schemaStatus(db)` tells you where a database is**, what this library
   expects, and which files are outstanding. It is read-only and will stay that
   way; see §2a.

4. **Every numbered entry below is still here, with its reasoning**, which is
   what the files do not carry: what the defect was, what it cost, and what it
   breaks in the API.

### What the prose promised and did not deliver

Until `0.15.0` this section said every entry carried "the forward SQL, written
to be pasted into your own migration tool". **That was not true of the thirteen
fenced SQL blocks in this file**, and it is recorded here because the honest
version of a migration document is one that says which of its scripts have been
run:

* **Entry 3 pasted verbatim does both things.** Its forward block carries
  `2a. Revoke them (recommended)` **and** `2b. ...keep them open and drop the
  inert hash` as consecutive `UPDATE`s. A runner executes both — revoking every
  password-bearing grant and then stripping the hashes off what it just revoked.
* **Entry 8 pasted verbatim creates the same index twice.** Three of its four
  blocks are three formulations of the same change, offered so you could pick
  by table size, not three steps.
* **Entry 6's second block carries a `<your_app_role>` placeholder** and is a
  privilege recommendation rather than part of the migration.
* **Entries 1, 4 and 5 are not complete scripts.** Entry 1 ends by telling you
  to copy three blocks "verbatim from `schema.sql`" at a version this tree no
  longer contains. Entry 4 has no forward DDL at all; its only block is a
  detection `SELECT`. Entry 5's second block is an `EXPLAIN`.
* **Entries 5 and 8 need `CREATE INDEX CONCURRENTLY`**, so a runner that wraps
  each file in a transaction — most do, by default — fails on them.

Nothing in that was false sentence by sentence. Every block is labelled where it
sits. The trap was the instruction plus the shape, and nobody had walked into it
only because **nobody has ever run these migrations: there are no installs.**

### The files have been executed

`npm run check:migrations` creates a real PostgreSQL, applies `schema.sql` as it
was at the previous release, applies the migration file, and compares the
resulting structure — columns, every constraint definition, every index
definition, enum labels in order, triggers, rules, function signatures — against
the next release's `schema.sql` applied fresh. A file that does not reproduce
the next schema fails the build. It also applies each file twice and requires
the second run to be refused by the file's own guard.

Real PostgreSQL rather than the WASM engine the rest of the suite uses, because
`CONCURRENTLY` needs more than one backend.

| | from | to | verified |
|---|---|---|---|
| `003-password-only-on-link.sql` | `v0.4.4` | `v0.5.0` | yes |
| `005-grant-indexes.sql` | `v0.5.0` | `v0.5.1` | yes |
| `006-audit-no-truncate.sql` | `v0.6.0` | `v0.7.0` | yes |
| `008-upload-reservation.sql` | `v0.9.0` | `v0.10.0` | yes |
| `010-schema-version.sql` | `v0.14.0` | current | yes |

**Entries 1 and 2 have no file and cannot be verified.** They predate `v0.4.4`,
the oldest tag in the repository, so there is no previous schema to apply them
to. Entries 4, 7 and 9 changed no schema. The gaps in the numbering are the
entries that cost you nothing.

---

## 2a. Recording which version your database is at

`filelayer_schema_version` lands in `0.15.0`. This section used to say "there is
no `schema_version` table today, and that is a gap we are naming rather than
hiding", and told you to write `COMMENT ON SCHEMA public` yourself. Three
independent evaluations of the published package, each holding nothing but the
tarball, named that gap back at us. Here is the table.

```sql
CREATE TABLE filelayer_schema_version (
    version         integer PRIMARY KEY,
    introduced_in   text NOT NULL,
    applied_at      timestamptz NOT NULL DEFAULT now(),
    note            text NOT NULL
);
```

**One row per applied change, not a single mutable value.** `max(version)` is
where the database is; the rows below it are how it got there, which is the
question an operator has during an incident.

**`version` is the entry number in this document**, deliberately, rather than a
second numbering nobody asked for. **`introduced_in` is the release that
introduced that schema version**, not the release you installed, so it does not
move when a later release ships without a schema change — which is most of them.

A database created from `schema.sql` carries **one row**, noting that it was
created whole and never ran migrations 1 through 9. Writing nine rows with
invented `applied_at` timestamps would be a fabricated history in the one table
whose entire value is being believed.

### Asking

```ts
import { schemaStatus } from '@filelayer/core';

const s = await schemaStatus(pool);
// { state: 'behind', at: 6, expects: 10,
//   outstanding: [ { version: 8, file: '008-upload-reservation.sql', ... }, ... ],
//   history: [ { version: 6, introducedIn: '0.7.0', appliedAt: ..., note: ... } ] }
```

`state` is one of:

| | |
|---|---|
| `current` | at the version this library expects |
| `behind` | older; `outstanding` lists the files to apply, in order |
| `ahead` | newer than this library understands. Upgrade the library rather than downgrading the database |
| `unversioned` | the tables are there and the version table is not, so it predates `0.15.0`. `inferred` says which version it looks like **and names the object that establishes it**, so you can check the inference rather than trust it |
| `absent` | no filelayer schema. Apply `schema.sql` |

**`schemaStatus()` issues no DDL and never will.** A library that alters your
database because something called a status function is what a compliance
reviewer refuses, and it would contradict the first sentence of §2. It answers
the question and hands you the statements; running them is yours. There is a
test that records every statement it issues and fails on any write.

### Upgrading a database created before `0.15.0`

`schemaStatus()` will report `unversioned` and infer a version from the objects
present. Apply anything in `outstanding` before `010-schema-version.sql`, which
refuses unless the database is already at the `0.14.0` schema — because a
database stamped `10` that is actually missing migration `008` would then be
skipped by every later check, and the next upgrade would fail somewhere
unrelated.

---

### The order that is safe

Schema changes below are written to be applied **before** the new library
version is deployed, not after. Every one of them is designed so that the
previous library version keeps working against the new schema for the length of
a deploy — which means the safe sequence is always:

1. apply the SQL,
2. verify the old processes are still healthy,
3. roll the new library version out,
4. run any backfill the entry mentions.

Where an entry cannot honour that, it says so in bold at the top.

---

## 3. Migrations

### Entry 1 — `0.2.x` → `0.3.0`: identifiers become per-project

**Breaking. Schema and API. This is a security fix; do not skip it.**

#### What was wrong

`org.external_id` and `actor.external_id` were **globally unique**. That is
correct for a library where each customer runs their own database, and it is a
cross-customer data breach the moment more than one application shares one.

The failure was not a collision error. It was a silent success:

- The identity resolver upserts a customer's own org id with
  `INSERT ... ON CONFLICT (external_id) DO UPDATE ... RETURNING id`. Under a
  global unique index, application B calling `put({ org: 'acme' })` did not get
  an error — it got application A's org id, and then the resolver helpfully
  added B's user to A's tenant as a `member`.
- Actor resolution had the same shape, so `as: 'alice'` in application B
  resolved to application A's Alice.

A complete cross-tenant compromise, reachable from the most ergonomic entry
point in the library, requiring no attacker skill beyond picking a common org
name.

#### What changed

A scope above the tenant: the **project**, which is one customer application.
`external_id` is the customer's id space, so it is unique *within* a project and
meaningless across projects.

- New table `project`, plus a default project row
  (`00000000-0000-0000-0000-0000000f11e1`) so that a single-application
  deployment needs no project vocabulary at all.
- `org` and `actor` gain `project_id`, and their unique constraints become
  `UNIQUE (project_id, external_id)`.
- Every table that can name an actor carries `project_id` under a composite
  foreign key, so a cross-project membership, ownership, grant subject or grant
  issuer is *unrepresentable* — the same standard cross-tenant access is held
  to, one level up.
- `project_id` is **derived, never supplied**: a trigger overwrites whatever a
  writer passed with the value read from the owning org.

#### The migration

For a deployment that has data. Every existing row lands in one project, which
is exactly what a pre-project deployment was.

```sql
BEGIN;

-- 1. The project table, and the default project every existing row belongs to.
CREATE TABLE project (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key         text NOT NULL UNIQUE,
    name        text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz
);

INSERT INTO project (id, key, name)
VALUES ('00000000-0000-0000-0000-0000000f11e1',
        '__filelayer_default_project__',
        'Default project');

-- 2. Drop the global uniqueness that was the defect.
ALTER TABLE org   DROP CONSTRAINT org_external_id_key;
ALTER TABLE actor DROP CONSTRAINT actor_external_id_key;

-- 3. Scope both id spaces to a project.
ALTER TABLE org   ADD COLUMN project_id uuid NOT NULL
                  DEFAULT '00000000-0000-0000-0000-0000000f11e1'
                  REFERENCES project(id) ON DELETE CASCADE;
ALTER TABLE actor ADD COLUMN project_id uuid NOT NULL
                  DEFAULT '00000000-0000-0000-0000-0000000f11e1'
                  REFERENCES project(id) ON DELETE CASCADE;

ALTER TABLE org   ADD CONSTRAINT org_project_external_key   UNIQUE (project_id, external_id);
ALTER TABLE actor ADD CONSTRAINT actor_project_external_key UNIQUE (project_id, external_id);

-- 4. The composite keys that make a cross-project row unrepresentable.
ALTER TABLE org   ADD CONSTRAINT org_id_project_key   UNIQUE (id, project_id);
ALTER TABLE actor ADD CONSTRAINT actor_id_project_key UNIQUE (id, project_id);

COMMIT;
```

Then apply, from the `0.3.0` `schema.sql`, in this order:

1. the `project_id` columns and composite foreign keys on `membership`, `file`
   and `grant`;
2. the `project_from_org()` trigger function and its triggers;
3. the updated `grant_scope_is_live()` — it now also requires the owning
   project to be live.

Copy those blocks verbatim from `schema.sql`; they are commented at the
constraint that enforces each property. Doing it by hand from this file would be
transcription, and transcription is how a security migration goes wrong.

#### If you would rather not migrate

There were no installs at `0.2.x`, so the supported answer is: **drop and
recreate.** If your data is disposable, that is one command and it is the path
we took.

#### What it costs

- Three new columns, three new unique indexes, one trigger per affected table.
  Negligible at any size we can currently defend claims about.
- The composite foreign keys are validated on `ALTER TABLE`, which takes an
  `ACCESS EXCLUSIVE` lock. On a large `grant` table, add them `NOT VALID` first
  and `VALIDATE CONSTRAINT` afterwards.

#### What it breaks in the API

Nothing, for a single-application deployment. `Filelayer.quickstart()` and the
`fl.files` / `fl.orgs` / `fl.shares` facades resolve into the default project
and read exactly as before. If you run more than one application against one
database, you must name a project — and before this change you could not, which
was the whole problem.

#### The secondary effect worth knowing

Project scoping is also what bounds unauthenticated audit-chain growth. A caller
probing org ids can only reach a tenant chain inside a project they are already
authenticated for; probes at every other id land on the system chain. That turns
"any internet caller can degrade any tenant" into "an authenticated customer can
degrade their own tenant" — a quota question rather than a security one. Ingest
rate limiting is still required; see `SEMANTICS.md`.

---

### Entry 2 — `0.3.0` → `0.4.0`: group grant subjects (RFC-001)

#### What was missing

`grant_subject` was `actor | link | anonymous`. Org-wide access existed only as
`file.visibility = 'org'`, which applies only to the file's **own** org. So
"every member of *that* organization may read this file" had no representation
at all, and "all admins of this org" had none either. Both were being worked
around with per-user fan-out, which makes membership changes only *eventually*
consistent with access — the opposite of the property the product sells.

#### What changed

`grant_subject := actor | org | role | link | anonymous`, plus two columns on
`file_grant`. Resolution is a join against `membership`, never a
materialization. See `SEMANTICS.md` §1a and §7b.

**This is a breaking schema change and an additive API change.** No existing
call site changes; `ShareInput.subject` gains two variants and
`shares.create` gains `withOrg` / `minRole`.

#### The migration

```sql
BEGIN;

-- 1. Two new subject types. They must be added in breadth order for the
--    enum's declaration order to remain meaningful to a reader; nothing in
--    the code depends on it (the role threshold is generated from
--    ROLE_RANK in authz.ts, never from the enum's ordinals).
ALTER TYPE grant_subject ADD VALUE IF NOT EXISTS 'org'  AFTER 'actor';
ALTER TYPE grant_subject ADD VALUE IF NOT EXISTS 'role' AFTER 'org';

COMMIT;   -- an added enum value must commit before it can be used

BEGIN;

-- 2. The subject columns. Both nullable; every existing row is unaffected.
ALTER TABLE file_grant ADD COLUMN subject_org_id   uuid;
ALTER TABLE file_grant ADD COLUMN subject_min_role org_role;

-- 3. I1/P8: the subject org must be in the same PROJECT as the file.
--    `project_id` is derived from the file's org by trigger, so this is
--    what makes a cross-project group grant unrepresentable.
--    NOT VALID first on a large table, then VALIDATE, to avoid holding
--    ACCESS EXCLUSIVE for the scan.
ALTER TABLE file_grant
  ADD CONSTRAINT file_grant_subject_org_id_project_id_fkey
  FOREIGN KEY (subject_org_id, project_id) REFERENCES org (id, project_id)
  ON DELETE CASCADE NOT VALID;
ALTER TABLE file_grant VALIDATE CONSTRAINT file_grant_subject_org_id_project_id_fkey;

-- 4. Subject coherence, replaced wholesale. Copy the new constraint body
--    verbatim from schema.sql rather than transcribing it.
ALTER TABLE file_grant DROP CONSTRAINT grant_subject_coherent;
-- ...then the five-branch CHECK from schema.sql.

CREATE INDEX CONCURRENTLY grant_subject_org_idx ON file_grant (file_id, subject_org_id)
  WHERE revoked_at IS NULL AND subject_org_id IS NOT NULL;

COMMIT;
```

Then replace, verbatim from the `0.4.0` `schema.sql`:

1. `grant_scope_is_live()` — it takes a fourth argument, `p_subject_org_id`, and
   gains the I2 term. **Its five call sites must be updated together**:
   `grant_is_live()` (twice), `live_grant_recursive` (twice) and
   `consume_download()`. Missing one leaves a group grant alive after its
   subject org is deleted.
2. `file_grant_attenuate()` — it gains the **I6** check, and its trigger's
   `UPDATE OF` list gains the four subject columns. Without the trigger change,
   a delegated grant can be widened to an entire organization by a second
   `UPDATE` statement.

#### What it costs

Two nullable columns, one partial index, one foreign key. The added subject-org
liveness term costs **+6.5%** on an eight-deep grant lookup, and the two extra
columns account for a further low-single-digit percentage through row width.
A group-grant decision is **~1.9 ms** against **~1.3 ms** for an actor-grant
decision on PGlite — one extra query, one join, and **independent of the size of
the named org**: the figure is measured against a 200-member org holding two
grant rows in total. Reproduce the timings with `npm run dev:bench` from the
repository root of a clone.

Authorization via an **org role** is unchanged (0.61 ms before and after):
standing resolution reaches the role first and returns before the group lookup
is issued.

#### What it does not do

No custom groups, no nested orgs, no configurable inheritance, no deny rules.
`file.visibility = 'org'` is retained and is unchanged.

### Entry 3 — `0.4.x` → `0.5.0`: a password is refused where it was never enforced

#### The defect

`share()` hashed and stored `password` for **every** subject type, but
`authorize()` consults `password_hash` on the **link** branch alone. A hash
stored on any other subject type was therefore a hash nothing ever read.

The consequence was not cosmetic. This call:

```ts
await fl.share(principal, fileId, {
  subject: { type: 'anonymous' },
  capabilities: ['read'],
  password: 'hunter2',
});
```

was accepted, stored the hash, and published the file to **anyone, with no
password at all**. There was no error, no warning, and nothing in the audit log
to notice, and at the call site it looked exactly like publishing behind a
password. The link path enforced the same option correctly, which is what made
the mistake plausible.

Found by internal audit on 2026-09-29, in the published `0.4.4`. No known
deployment was affected, because there are no known deployments — we are
recording it here anyway, per `SECURITY.md`.

#### What changed

Two independent refusals, because one `if` is a thing a refactor can drop:

- `share()` raises `400 password_requires_link_subject` when `password` is
  supplied with a subject that is not `link`.
- `file_grant` gains `CONSTRAINT grant_password_only_on_link`, so the row is
  refused from any writer, including `psql`.

`ShareInput.password` keeps its type and its meaning on links. Nothing else
changes.

**This is a breaking change** in the narrow sense that a call which previously
returned a grant now raises. If you were passing `password` with a non-link
subject, that call was not doing what it appeared to do, and the fix is to
remove the argument or to switch the subject to `link`.

#### The migration

The constraint will refuse to apply if any offending row exists. Find them
first — and treat each one as a file that has been publicly readable:

```sql
-- 1. Anything here was published without the protection its creator intended.
SELECT id, file_id, org_id, subject_type, created_at
  FROM file_grant
 WHERE password_hash IS NOT NULL
   AND subject_type <> 'link';
```

Decide per row: revoke it, or clear the hash that was never doing anything.
Revoking is the safer default, because the grant is not what its author asked
for.

```sql
BEGIN;

-- 2a. Revoke them (recommended), OR
UPDATE file_grant
   SET revoked_at = now()
 WHERE password_hash IS NOT NULL AND subject_type <> 'link';

-- 2b. ...keep them open and drop the inert hash. Only if you have confirmed
--     each file is genuinely meant to be public.
UPDATE file_grant
   SET password_hash = NULL
 WHERE password_hash IS NOT NULL AND subject_type <> 'link';

-- 3. Now the constraint applies.
ALTER TABLE file_grant
  ADD CONSTRAINT grant_password_only_on_link
  CHECK (password_hash IS NULL OR subject_type = 'link');

COMMIT;
```

Note that 2a alone is not enough to let step 3 succeed: a revoked grant still
has its `password_hash`. Run 2a **and** 2b if you revoke.

---

### Entry 4 — `0.4.x` → `0.5.0`: client addresses are canonicalised before hashing

#### The defect

`auditHashTail()` builds the audit digest in the application process from the
submitted address string. The column is `inet`, which Postgres canonicalises on
the way in, and `verifyAuditChain()` recomputes the digest from `host(ip)`.
`normalizeIp()` validated the shape and returned the string **unchanged**.

So `2001:0db8::1` — one leading zero, which plenty of clients emit — hashed one
value and verified against another, and that tenant's chain read as
`hash_mismatch` from that row onward. Permanently, because `audit_event` is
append-only. `X-Forwarded-For` is attacker-controlled, so this was one header
away from anybody.

#### What changed

`normalizeIp()` now returns the address in exactly the form `host(inet)` reads
back — the `inet_ntop` algorithm, not an approximation of it. It is
differentially tested against Postgres over a randomised corpus in
`test/persistence.test.ts`, because "matches libc" is a claim that has to be
checked against libc.

No schema change. No API change.

#### The migration

**None for new events.** Existing chains that were already broken by this cannot
be repaired — the rows are append-only and the digest is over data that was
never stored. To find out whether you are affected:

```sql
SELECT DISTINCT org_id
  FROM audit_event
 WHERE family(ip) = 6
   AND host(ip) <> text(ip);
```

If that returns nothing, no chain was ever broken by this. If it returns rows,
`verifyAuditChain()` will report `hash_mismatch` at the first of them for those
tenants, and will verify cleanly for every event appended after upgrading.

---

### Entry 5 — `0.5.0` → `0.5.1`: every index on `file_grant` becomes reachable

#### The defect

Not a correctness defect. Every authorization decision read `file_grant` without
using any of its indexes, and the cost grew with the number of grants in the
database.

`file_grant` carries six indexes, five of them partial on `revoked_at IS NULL`. A
partial index is only usable by a query whose predicate the planner can prove
implies the index predicate — and no query in `store.ts` did.

Two separate reasons, same symptom. Every grant lookup reads `live_grant`, which
was `SELECT * FROM file_grant WHERE grant_is_live(id)`; a function call is opaque
to the planner, so `revoked_at IS NULL` was unprovable. And
`findGrantBySecret()`, which reads `file_grant` directly, never stated it.

The consequence was worse than a sequential scan. On the `live_grant` paths the
planner evaluated `grant_is_live(id)` — a recursive CTE declared `COST 100` —
once per candidate row. `getActorGrants()` was not even a scan: it used the
composite unique key, read every grant on the file, and called the function on
all of them.

Which request paid for it matters. `redeemStream()` resolves a link secret to a
file **before** authorizing anything, because a revoked link has to reach the
engine for its denial to be attributed to the right tenant. So the table scan sat
on the one path an unauthenticated caller reaches with `GET /d/<secret>`.

Measured on 6,001 grants with a tenth revoked, before → after:

| lookup | before | after |
|---|---|---|
| `findGrantBySecret` | Seq Scan, 6001 rows filtered | `grant_secret_idx`, 0 |
| `findLiveGrantBySecret` | Seq Scan, 6001 rows filtered | `grant_secret_idx`, 0 |
| `getActorGrants` | 6001 rows filtered | `grant_subject_idx`, 0 |
| `getAnonymousGrant` | 6000 rows filtered | `grant_file_subject_type_idx`, 0 |

#### What changed

`live_grant` now states `revoked_at IS NULL` alongside `grant_is_live(id)`. That
conjunct is **logically redundant** — `grant_is_live` already requires it of the
row itself — so the view returns exactly the rows it returned before. Asserted
both ways in `test/performance.test.ts`, including against
`live_grant_recursive`, the independent formulation that shares no code with
`grant_is_live`.

`grant_secret_idx` loses its `revoked_at IS NULL` predicate, deliberately: the
pre-authorization lookup **must** see revoked rows, and an index that excluded
them would leave that path scanning.

`grant_file_subject_type_idx` is new, for the lookups that filter by
`subject_type` on a file with many link grants.

No API change. No behavioural change. `test/performance.test.ts` fails against
the 0.5.0 schema — five of its ten tests — which is how we know the assertions
are load-bearing rather than decorative.

#### The migration

Safe to run online. Index builds take a lock that blocks writes to `file_grant`,
so on a large table use `CONCURRENTLY` (outside a transaction) as shown.

```sql
-- 1. Make the cheap conjunct visible to the planner. Changes no result.
CREATE OR REPLACE VIEW live_grant AS
SELECT * FROM file_grant WHERE revoked_at IS NULL AND grant_is_live(id);

-- 2. The pre-authorization secret lookup must reach revoked grants.
CREATE INDEX CONCURRENTLY grant_secret_all_idx
    ON file_grant (secret_hash) WHERE secret_hash IS NOT NULL;
DROP INDEX CONCURRENTLY grant_secret_idx;
ALTER INDEX grant_secret_all_idx RENAME TO grant_secret_idx;

-- 3. The subject-type lookups.
CREATE INDEX CONCURRENTLY grant_file_subject_type_idx
    ON file_grant (file_id, subject_type) WHERE revoked_at IS NULL;

-- 4. The planner needs statistics to choose any of this.
ANALYZE file_grant;
```

Step 2 is in that order on purpose: build the replacement before dropping the
original, so there is no window in which the secret lookup has no index at all.

To confirm it took effect:

```sql
EXPLAIN (ANALYZE) SELECT * FROM file_grant
 WHERE subject_type = 'link' AND secret_hash = 'not-a-real-hash' LIMIT 1;
```

An `Index Scan using grant_secret_idx` with `Rows Removed by Filter: 0` is
correct. A `Seq Scan`, or any non-zero `Rows Removed by Filter`, means step 1 or
step 4 did not run.

---

### Entry 6 — `0.6.0` → `0.7.0`: `TRUNCATE` on the audit log is refused

#### What was wrong

`audit_event` carries two rewrite rules that turn `UPDATE` and `DELETE` into
no-ops, and the schema described the table as append-only on the strength of
them. Postgres rewrite rules are per-DML-statement-type, and `TRUNCATE` is not
DML — so `TRUNCATE audit_event` emptied the whole table, every tenant chain and
the system chain with it, with both rules fully in place and no error.

This is a gap in a stated property, not a privilege escalation: it needs the
`TRUNCATE` privilege, which a least-privileged application role does not have.
It matters because nothing in our own quickstart creates a least-privileged
role — the documented deployment hands the application the same `DATABASE_URL`
that applied the schema, and that connection owns the table.

#### What changed

A statement-level `BEFORE TRUNCATE` trigger that raises. Statement-level
TRUNCATE triggers do fire, which is the whole reason this works where the rule
did not.

Also corrected, in the same release, two comments in this schema that described
things which do not exist: that deletion of history is detectable (it is not, for
truncation of the most recent events — see `AuditChainResult.lastHash`), and that
retention trimming is "a separate privileged path" (there is no such path; the
table grows without bound).

#### The migration

Additive and safe to apply at any time, with no downtime and no backfill:

```sql
CREATE FUNCTION audit_no_truncate() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_event is append-only: TRUNCATE is refused'
        USING ERRCODE = 'raise_exception';
END;
$$;

CREATE TRIGGER audit_no_truncate
    BEFORE TRUNCATE ON audit_event
    FOR EACH STATEMENT EXECUTE FUNCTION audit_no_truncate();
```

#### What it does not do

It is not a privilege boundary and we do not present it as one. The trigger is
owned by the table owner and `DROP TRIGGER` is one statement. It stops an
accident, a stray script and an application bug. If your audit log needs to
survive someone who owns the database, the head hash has to live outside it:
`verifyAuditChain()` returns `lastId` and `lastHash` for exactly that.

#### Recommended alongside

Give the runtime a role that is not the owner:

```sql
REVOKE TRUNCATE, DELETE, UPDATE ON audit_event FROM <your_app_role>;
```

Nothing in the library needs any of the three.

---

### Entry 7 — `0.7.0` → `0.9.0`: no schema change, and one call site

#### What changed in the schema

Nothing. `schema.sql` has not been modified since the `0.7.0` commit, whose only
diff was the `audit_no_truncate()` trigger in Entry 6 above. **A database running
the `0.7.0` schema runs `0.9.0` unaltered**, and there is no SQL to apply.

This entry exists anyway, because §1 promises an entry per MINOR release and two
of them have shipped. An absent entry and an entry saying "nothing to do" look
identical to a reader deciding whether they are missing something, and only one
of them is an answer.

What those two releases contained is in the changelog: `0.8.0` was a review of
the storage adapter and the delivery routes plus the contention suite, and
`0.9.0` added `FsStorage` and the deployable example. Neither needed a column.

#### What you do have to change, if you match on it

`shares.create(id, { as, capabilities })` and `share({ subject: { type: 'link' },
capabilities })` now refuse anything beyond `read` **before any query**, with
`FilelayerError(400, 'link_is_read_only')`.

Until `0.9.0` the only thing standing in the way was the `grant_link_read_only`
CHECK constraint, so the refusal surfaced as a raw Postgres error: SQLSTATE
`23514`, the constraint name, and a `detail` field carrying the failing row —
which for `file_grant` includes `secret_hash`.

```ts
// Before 0.9.0
catch (e) { if (e.code === '23514') … }           // or matched on the constraint name

// 0.9.0 and later
catch (e) { if (e.code === 'link_is_read_only') … }
```

The constraint is unchanged and still refuses the row, so a writer going around
the library — a `psql` session, a migration script — is held to the same rule.
Two independent writers refused, not one check moved.

---

### Entry 8 — `0.9.0` → `0.10.0`: two columns, an index and a constraint

#### What changed in the schema

Pre-authorized direct upload needs to remember two things about a reservation
between the moment it is issued and the moment the bytes arrive. Both columns
are nullable and both are NULL for every file created by the ordinary
`upload()`, so **existing rows need no backfill**.

```sql
ALTER TABLE file
    ADD COLUMN upload_expires_at     timestamptz,
    ADD COLUMN upload_expected_bytes bigint
        CHECK (upload_expected_bytes IS NULL OR upload_expected_bytes >= 0);

ALTER TABLE file
    ADD CONSTRAINT file_upload_reservation_complete
        CHECK ((upload_expires_at IS NULL) = (upload_expected_bytes IS NULL));

CREATE INDEX file_upload_deadline_idx ON file (upload_expires_at)
    WHERE state = 'pending' AND upload_expires_at IS NOT NULL;
```

On a large `file` table, `CREATE INDEX CONCURRENTLY` instead — it cannot run
inside a transaction, so it goes in its own migration step:

```sql
CREATE INDEX CONCURRENTLY file_upload_deadline_idx ON file (upload_expires_at)
    WHERE state = 'pending' AND upload_expires_at IS NOT NULL;
```

Both `ADD COLUMN`s are metadata-only on PostgreSQL 11 and later (a nullable
column with no default rewrites nothing). The two `CHECK`s are validated against
existing rows, which for `file_upload_reservation_complete` is a full scan —
every existing row satisfies it trivially, since both sides are NULL, but the
scan still takes an `ACCESS EXCLUSIVE` lock. On a table large enough for that to
matter, add it `NOT VALID` and validate separately:

```sql
ALTER TABLE file ADD CONSTRAINT file_upload_reservation_complete
    CHECK ((upload_expires_at IS NULL) = (upload_expected_bytes IS NULL)) NOT VALID;
ALTER TABLE file VALIDATE CONSTRAINT file_upload_reservation_complete;
```

**A database running the `0.9.0` schema does NOT run `0.10.0` unaltered** if you
call `createUpload()`: the INSERT names both columns. Every other code path is
unaffected, so a deployment that never turns direct upload on can apply this
whenever it likes.

#### Why `expires_at` was not reused

`expires_at` means "the file stops being readable". `upload_expires_at` means
"the upload credential stops working". Conflating them would make a file unable
to outlive the window it was uploaded in, which is not a lifecycle anybody
wants.

#### Why the claimed size is a column and not `size_bytes`

While a reservation is pending, `size_bytes` is NULL and
`upload_expected_bytes` holds the size that was signed into the credential. The
cheaper design — put the claim in `size_bytes` and overwrite it on completion —
would make one column mean "measured by the adapter" on one path and "asserted
by a browser" on another. That is the shape of the `max_downloads` defect
described in `schema.sql`, and once was enough.

#### One behaviour change outside the schema

`recordUsage()` now writes upload bytes to `usage_daily.bytes_stored` instead of
`usage_daily.bytes_egressed`. If you query those columns, the numbers change
meaning: `bytes_egressed` becomes bytes actually delivered, and `bytes_stored`
stops being zero for every org on every day. Historical rows are not rewritten,
so a series that spans the upgrade has uploads counted as egress before it and
as storage after.

---

### Run `ANALYZE file_grant` after any bulk load

Not a migration, and the only reason it is here is that this is the page you are
reading when you bulk-load grants.

Immediately after a bulk import -- a migration from another system, a seed, a
restore -- authorized reads are an **order of magnitude slower** until
autovacuum analyzes `file_grant`. Measured on 100 000 grants: 23.0 ms per read
before `ANALYZE`, 1.82 ms after, same query and same rows. With stale statistics
the planner prefers `(file_id, subject_type)` and applies both `subject_id` and
the `COST 100` `grant_is_live(id)` as a filter over every actor grant on the
file; with current ones it picks `(subject_id)` and reads five rows.

```sql
ANALYZE file_grant;
```

at the end of the load, rather than waiting for autovacuum to get there.
`benchmark/load/RESULTS.md` has the measurement.

---

### Entry 9 — `0.10.0` → `0.14.0`: no schema change, and one return value

#### What changed in the schema

Nothing. `schema.sql` has not been modified since the `0.10.0` commit in Entry 8
above, so **a database running the `0.10.0` schema runs `0.14.0` unaltered** and
there is no SQL to apply. `0.11.0`, `0.12.0`, `0.13.0`, `0.13.1` and `0.14.0`
are all API, documentation, packaging and gate work; the changelog has each one.

As in Entry 7, this entry exists because §1 promises one per minor and an absent
entry is indistinguishable from an oversight.

#### What you do have to change, if you read `checked`

`verifyAuditChain()` now reads the chain in pages of 2,000 instead of one
unbounded query, because the audit log grows without bound and verification was
therefore linear in memory over a tenant's entire history. The replay, the
detection, `valid`, `brokenAt`, `problem`, `lastId` and `lastHash` are all
unchanged.

`checked` changed meaning **on the failure path only**:

```ts
// Before 0.14.0, on a broken chain
{ valid: false, checked: 40_000, brokenAt: 11, … }   // 40,000 is the chain length

// 0.14.0 and later
{ valid: false, checked: 10,     brokenAt: 11, … }   // ten were actually verified
```

On a sound chain the number is identical, so a caller that only reads `checked`
when `valid` is true needs no change. A caller using it as a row count for a
tenant should query `audit_event` for that instead; `checked` now means what its
name says.

---

### Entry 10 — `0.14.0` → `0.15.0`: the schema version table

#### What changed in the schema

One table, and nothing else touched.

```sql
CREATE TABLE filelayer_schema_version (
    version         integer PRIMARY KEY,
    introduced_in   text NOT NULL,
    applied_at      timestamptz NOT NULL DEFAULT now(),
    note            text NOT NULL
);
```

`schema.sql` creates it and stamps it as its last statement, so **a new install
needs nothing from this entry.** The file at `migrations/010-schema-version.sql`
is for a database created before `0.15.0`, and it refuses unless that database is
already at the `0.14.0` schema.

Full reasoning in §2a. In short: §2a used to say there was no version table and
call it a gap it was naming rather than hiding; three evaluations of the
published package named it back; this is the table.

#### What you do have to change

Nothing in your code. `schemaStatus(db)` is new and additive, nothing was
removed, and no existing call changes shape.

Two behaviours moved, and both are improvements you may be relying on the old
version of:

* **`schema.sql` now refuses a database that already has it**, on the first
  statement, with the version it found and a pointer to `migrations/`. It used
  to get as far as `CREATE TABLE project` and fail there. If your first-boot
  code catches the duplicate-table error by SQLSTATE, `42P07` is still what it
  gets. If it matches on the MESSAGE, that message has changed.
* **A pre-`0.15.0` database gets a different refusal** — the tables are present
  and the version table is not — telling you to call `schemaStatus(db)` rather
  than rerun the file.

#### The one thing worth doing by hand

Nothing requires it, but it is cheap and it is what the table is for: after
stamping, record the head somewhere outside this database on a schedule, the
same way the README's limitations section asks you to pin the audit chain head.
A version row in the database you are migrating is evidence about that database
held by that database.

---

### Entry 11 — `0.15.2` → `0.16.0`: audit retention, and a tenant you can delete

#### What changed in the schema

Three things on the audit log, one of which was a live bug.

```sql
-- 1. The cascade that made a tenant undeletable.
ALTER TABLE audit_event DROP CONSTRAINT audit_event_org_id_fkey;

-- 2. DELETE becomes conditional on a declaration rather than impossible.
DROP RULE audit_no_delete ON audit_event;
CREATE RULE audit_no_delete AS ON DELETE TO audit_event
    WHERE coalesce(current_setting('filelayer.audit_trim', true), 'off') <> 'on'
    DO INSTEAD NOTHING;

-- 3. The record of what a trim removed.
CREATE TABLE audit_checkpoint (...);
```

The runnable file is `migrations/011-audit-retention.sql`. It is transactional,
it refuses a database that already has `audit_checkpoint`, and CI applies it to
the `v0.15.2` schema and compares the result against `0.16.0`'s `schema.sql`
built fresh.

#### The bug, because it is the reason this entry is not optional

`audit_event.org_id` was `REFERENCES org(id) ON DELETE CASCADE`. A cascade is a
DELETE. `audit_no_delete` rewrote that DELETE to nothing. Postgres then found
that its own referential-integrity check had returned something impossible:

```
referential integrity query on "org" from constraint
"audit_event_org_id_fkey" on "audit_event" gave unexpected result
```

**So an org that had ever been audited could not be deleted.** Creating an org
is an audited action, so that is every org. Nobody had hit it because the
library exposes no org deletion, which means the trap was waiting for whoever
first had to honour an erasure request — the worst imaginable moment to meet a
database error you have never seen.

#### What you do have to change

Nothing, unless you were relying on behaviour that did not work:

* **If you deleted orgs by `DELETE FROM org`,** you did not: it raised. It works
  now, and it no longer removes the tenant's audit history, deliberately. An
  audit log that forgets what happened when its subject goes away is not an
  audit log. To erase, call `trimAuditChain(org, { keepLast: 0, note })` and
  then delete the org. The checkpoint survives and holds an org id, two hashes,
  a count and a time window: nothing about any person.
* **If anything in your code does `DELETE FROM audit_event`,** it did nothing
  before and does nothing now. Deletion requires a transaction that declares
  `SET LOCAL filelayer.audit_trim = 'on'`, which `trimAuditChain()` does for
  you.
* `verifyAuditChain()` gains `attestedGaps`, `trims` and `seals`, and can now
  return `problem: 'truncated_past_seal'`. If you switch on `problem`, there is
  a new case.

#### The one thing worth doing by hand

Schedule two jobs, and they are not the same job:

* `sealAuditChain(org, note)` — cheap, removes nothing, and is what makes the
  removal of recent events visible at all. Read limitation 11 before relying on
  it: a seal in the same database as the events is not proof against someone
  who removes both.
* `trimAuditChain(org, { before, note })` — your retention policy. Nothing is
  trimmed unless you call it, so a deployment that never does still grows
  without bound.

### Entry 12 — `0.16.0` → `0.17.0`: one index, and the cliff it removed

**This entry was missing until `0.32.0`.** The migration shipped with `0.17.0`
and `migrations/012-grant-lookup-order.sql` has been in the tarball since, with
its own reasoning inside it — but this file, the one the README tells you to
budget an upgrade against, did not mention it. Nothing checked that the manifest
and this document agree. A reader auditing the schema history from here would
have concluded there was no change between `0.16.0` and `0.18.0`.

`migrations/012-grant-lookup-order.sql`. One index, built `CONCURRENTLY`, so
the file is **not transactional**: if your runner wraps each migration in a
transaction by default, this one has to be run outside it.

```sql
CREATE INDEX CONCURRENTLY grant_subject_order_idx
    ON file_grant (file_id, subject_type, subject_id, created_at, id)
    WHERE revoked_at IS NULL;
```

No column changed and no behaviour changed, so there is nothing to do in your
application. What changed is cost. `resolveStanding` has always stopped at the
first live grant that supplies the capability being asked for, and it stopped in
application code — after the database had fetched every matching row and
evaluated `grant_is_live(id)`, a recursive function declared `COST 100`, on each
one. A subject holding *n* grants on a file paid *n* chain walks per read.

Measured, delegated read: 55 ms at a thousand grants and 5 911 ms at a hundred
thousand before; 30 ms at **two hundred** thousand after, which is 1.13x the
owner read on the same file. Run `ANALYZE file_grant` after applying it — the
file ends with that statement for a reason. Without statistics the planner
estimates one row and never considers the index.

### Entry 13 — `0.31.0` → `0.32.0`: an idempotency key on a share

`migrations/013-share-idempotency.sql`. One nullable column and one unique
index, built `CONCURRENTLY`, so this file is **not transactional** either.

```sql
ALTER TABLE file_grant ADD COLUMN idempotency_key text;

CREATE UNIQUE INDEX CONCURRENTLY grant_idempotency_idx
    ON file_grant (file_id, idempotency_key)
 WHERE idempotency_key IS NOT NULL;
```

**Additive, and nothing needs backfilling.** The column is nullable with no
default, so every existing grant reads as "no key" and every existing caller
keeps the behaviour it had. The index covers only rows that carry a key, so it
is empty the moment the migration finishes.

What it buys you is in the API rather than the schema: `share()` and
`shares.create()` now accept an `idempotencyKey`, and a repeat of the same key
on the same file returns the grant that already exists instead of inserting a
second one. Without it, a double-clicked share button gives one reader two
grants and `revoke()` on the id you are holding leaves the other live. See
limitation 2.

The uniqueness is the mechanism, not a lookup in the engine: two concurrent
retries race to insert, one wins, and the loser reads the winner's row back. A
check-then-insert in application code has a window between the two statements,
and a double-clicked button is the traffic that finds it.

Two things worth knowing before you adopt the key. It is scoped to the FILE, so
the same key arriving for a different recipient is refused with
`idempotency_key_reused` rather than resolved — returning the stored grant would
report that this subject has access when the row belongs to another one. And it
keeps applying after its grant is revoked, so a retry that arrives late returns
the revoked grant rather than minting access you have already taken away;
re-sharing after a revoke is a new act and needs a new key.

`revoke()` also stopped returning `void`. It now answers
`subjectCanStillRead` — whether that person can still read that file — computed
by re-running the read decision after the revoke. Ignoring the return value is
safe; reading it is how you find out that revoking one grant did not remove
somebody's access.

### Entry 14 — `0.32.0` → `0.33.0`: the metering columns say what they hold

`migrations/014-usage-columns.sql`. Transactional. Two changes to
`usage_daily`, and **nothing to do in your application**: no API changed and
nothing reads these columns yet.

```sql
ALTER TABLE usage_daily RENAME COLUMN bytes_stored TO bytes_written;
ALTER TABLE usage_daily DROP COLUMN authz_checks;
-- and the NOT NULL constraint's generated name, which RENAME COLUMN leaves behind
```

**`RENAME COLUMN` does not rename the `NOT NULL` constraint.** PostgreSQL 17
and later catalogue it as `<table>_<column>_not_null`, so without the third
statement a migrated database keeps `usage_daily_bytes_stored_not_null` while a
fresh one has `usage_daily_bytes_written_not_null` — the same rule under two
names, which is two schemas. The statement is conditional, because on an older
server there is no catalogued name to rename and nothing would have differed.

**`bytes_stored` was a flow with the name of a stock.** It accumulates bytes
WRITTEN on that day; it is not bytes held. Read as a level, which the name
invites, it reports a rate as though it were a quantity. Bytes currently held is
`SUM(size_bytes)` over live files, which is a query and not a row.

**`authz_checks` was declared when the table was created and nothing ever
incremented it**, so every row holds zero. It is dropped rather than wired up,
and the migration **refuses to run if any row is non-zero** rather than trusting
that claim about your database.

Filling it honestly is not available: the tenant is not in hand at the moment
of an authorization decision, so resolving one would add a query to the hot path
of every authorized read, and metering only the ALLOWS gives a count that
silently omits every denial. The question it was wanted for — decisions per
delivered read — is a query across `audit_event` and `usage_daily.file_reads`
over a window, which `{ since, until }` has made available since `0.31.0`.

While we were here, the guarantees on that table got written down, because they
differ between its columns and the comment claimed they did not. Writes are
metered inside the upload transaction and are exact. Reads are metered outside
it with the error swallowed, deliberately, so that a metering failure can never
fail a delivery already authorized, charged against its cap and audited — so
**reads undercount, always in the payer's favour.** Good enough to compute a
ratio. Not an invoice.

### Entry 15 — `0.32.0` → `0.33.0`: `job_run`, so a job that did not run is visible

**Entries 14 and 15 both ship in `0.33.0`, and 14 goes first.** This is the
first release carrying two migrations, and the state between them has no tag
because tags are cut per release. Apply `014-usage-columns.sql` and then
`015-job-run.sql`; `schemaStatus(db)` lists them in that order, and each file
refuses a database that is not in the state it expects, so running them the
wrong way round fails loudly rather than half-applying.

`migrations/015-job-run.sql`. Transactional. One table, its index, and the
append-only guards. **Additive**: nothing reads or writes it before this
migration, nothing needs backfilling, and a deployment that has never recorded
a run reads as "never ran", which is the truth.

Three of the four jobs this library asks you to schedule are limitations in
their own right — entry 9 (`collectStorageOrphans()`), entry 4
(`collectUploadReservations()`), entry 12 (`trimAuditChain()` and
`sealAuditChain()`) — and each says nothing calls it for you.

**The gap was the same shape as entry 11.** Truncation of recent audit events is
undetectable because nothing records where the chain was supposed to end, so
what remains verifies cleanly. A maintenance job has exactly that problem: a job
that never reports is indistinguishable from one that ran and found nothing to
do. Both are silence, and a cron that has been failing for six weeks produces
the same silence as a clean sweep.

Every run now leaves a row, **including one that failed**, and `fl.jobStatus()`
enumerates the four jobs rather than summarising the rows — so "no rows" reads
as "none of this has ever happened" rather than as "nothing to report".
`lastRun: null` is the answer that was previously impossible to get.

```ts
const status = await fl.jobStatus({ staleAfter: { storage_orphans: 86_400 } });
// [{ job: 'storage_orphans', lastRun: null, ageSeconds: null, stale: true }, ...]
```

**No cadence is assumed.** Pass `staleAfter` in seconds per job and each comes
back `stale: true | false`; omit it and `stale` is `null`. Choosing how often
your orphan sweep should run is a policy decision about your bucket and your
bill, and a default here would be a number we invented turning up in your
alerting.

Three details that are decisions rather than accidents:

- **No foreign key on `org_id`.** Migration 011 had to drop the one on
  `audit_event.org_id`, because `ON DELETE CASCADE` plus the append-only rule
  made every audited tenant undeletable. A record of work done must survive its
  subject going away.
- **Append-only, not hash-chained.** The same two rules and truncate guard as
  `audit_checkpoint`, because a failed run that can be deleted is a failed run
  that gets deleted. Not chained: this is an operational record and not
  evidence, and chaining it would claim a property it does not have.
- **`mode` is `'dry' | 'live'`, not a boolean.** This schema has no boolean
  columns at all — that is how P1's "there is no `public` flag" is enforced
  rather than stated — and both sweepers default to dry, so six weeks of
  defaults must not read as six weeks of sweeping.

No retention job of its own and it does not need one: one row per execution is
on the order of four rows a day.

---

### `0.33.0` → `0.34.0`: no schema change, and two behaviours you may notice

#### What changed in the schema

Nothing. The schema is still version 15, and a database running the `0.33.0`
schema runs `0.34.0` unaltered: there is no SQL to apply. The one line of
`schema.sql` that moved is the `introduced_in` value it writes into
`filelayer_schema_version` on a fresh install, which records the release that
created the database rather than describing the schema.

This section has no entry number on purpose. Entry numbers are schema
versions, and `schemaStatus()` compares a database against the highest one, so
a number spent on a release with no SQL would report every current database as
behind. The next schema change is version 16.

#### One row to correct, if you migrated with the `0.33.0` package

`migrations/013-share-idempotency.sql` as shipped in `0.33.0` recorded
`introduced_in = '0.33.0'` for schema version 13. Migration 13 was introduced
in `0.32.0`; the schema it applies is unaffected, only the label that
`schemaStatus()` shows. The file is corrected in `0.34.0`. To correct a
database migrated with the `0.33.0` file:

```sql
UPDATE filelayer_schema_version SET introduced_in = '0.32.0'
 WHERE version = 13 AND introduced_in = '0.33.0';
```

#### What you may have to change, if you upload large objects

`upload()` now refuses an object larger than `maxUploadBytes` with
`payload_too_large` (413). The default is `DEFAULT_MAX_UPLOAD_BYTES`, 512 MiB.
Before `0.34.0` there was no ceiling on this path at all.

The bound is counted on the bytes actually read, not on a declared `size`, so
a client cannot clear it by declaring less. A refusal mid-stream deletes the
partial object.

If you upload objects larger than 512 MiB through `upload()`, set
`maxUploadBytes` in the options you pass to `Filelayer` to the size you accept,
or to `null` to restore the previous behaviour of no ceiling. `createUpload()`
is unaffected; it has required its own `maxUploadBytes` since it shipped.

#### What you may have to change, if you call `share()` twice on purpose

Two `share()` calls with the same file, subject, capabilities, `expiresIn` and
`maxDownloads`, made within about `DOUBLE_SUBMIT_WINDOW_SECONDS` (60 seconds)
of each other, now return one grant instead of creating two. `publish()` twice is likewise one grant.
This never applies to `link` grants, never resolves to a revoked grant, and an
explicit `idempotencyKey` still takes precedence.

Code that relied on repeated identical calls to create several live grants for
one subject (most often a test fixture) now gets one. Give the grants different
expiries or download limits, which is how an application ends up with several. `unshare()` still
removes every grant a subject holds.

#### One verification result that changes

`verifyAuditChain()` used to report `truncated_past_seal` whenever the chain
head fell below a seal. It now accepts that when a trim checkpoint reaches past
the seal, because `eraseActorFromAuditChain()` can legitimately move the head
backwards. An unattested drop below a seal is still reported. The limit this
moves is in `LIMITATIONS.md`: whoever can delete past a seal can also write a
checkpoint excusing it, and pinning `lastHash` outside the database remains the
only defence that does not share that blast radius.

---

### Entry 16 — `0.34.x` → `0.35.0`: `filelayer_install`, one random id for the usage report

`migrations/016-install-id.sql`. Transactional. One table and one index.
**Additive**: nothing reads or writes it before this migration, and it starts
empty.

`0.35.0` adds a local usage report (`buildUsageReport()` and
`filelayer usage-report`): one week of a deployment's activity as aggregate
counts, written to a file the operator reads and may choose to share. Nothing
is sent anywhere. Two reports from the same deployment weeks apart have to be
recognisable as one deployment, so the first report writes a random id into
`filelayer_install` and every later report repeats it.

The id is linked to nothing: no org, no actor, no host. One row at most,
enforced by a unique index on a constant. Deleting the row is allowed, and the
next report then writes a new id, which is how an operator gives the
deployment a new identity.

If you never run a usage report, the table stays empty and costs nothing.

---

### `0.35.x` → `0.36.0`: no schema change, and three behaviours you may notice

#### What changed in the schema

Nothing. The schema is still version 16 and there is no SQL to apply. Like the
`0.34.0` section above, this one has no entry number, because entry numbers
are schema versions.

#### What you may have to change, if you upload into an org you never created

`files.put({ org })` into an org that does not exist now throws `not_found`
(404) with reason `unknown_org`, and writes nothing. Before `0.36.0` it created
the org on the spot, with no owner, and made the uploader a `member` of it.
Nobody could administer that org afterwards, and in an application that let a
user type the org name, the first uploader took the name before the real
customer's `orgs.create` could.

Create each org once with `fl.orgs.create(org, { owner })`, which names its
owner, before the first upload into it. `orgs.create` with the same owner is
idempotent, so calling it where you provision a tenant is safe on a retry. The
default org, `__filelayer_workspace__`, used when `put` names no org, is
unchanged.

#### What you may have to change, if you construct `Filelayer` with a typo

The constructor now refuses, with `invalid_argument`, what it used to accept or
fail on later: no arguments, a connection string where the `pg.Pool` goes, a
missing storage adapter, an option it does not know (`baseURL`, for example,
which used to be ignored, so links came back without a URL), and a `baseUrl`
that is not an absolute `http(s)` URL. `reason` names the argument.

#### What else returns `invalid_argument` instead of another error

A string body to `files.put`, a method that needs `{ as }` called without it,
and a `role`, `visibility` or `capabilities` value outside its set. These used
to surface as a raw `TypeError` or as the schema's CHECK constraint. Code that
caught those by message should catch `FilelayerError` with
`code === 'invalid_argument'`.

### `0.36.0` → `0.36.1`: no schema change, and one call that is now refused

A security fix, recorded here for transparency. The schema is still version 16
and there is no SQL to apply.

#### What is refused, if your members revoke through a group grant

A holder of a grant to a group (subject `org` or `role`) with `share`, revoking:

- that group grant itself, or
- a grant another holder issued through it,

now gets `not_found` (404) with reason `foreign_grant`. Before `0.36.1` both
succeeded, so any member could revoke a colleague's links or end the group's
access. The rule documented since `0.2.0` already said that authority from a
grant revokes only its own subtree; a group grant has many holders, and the
rule was not applied to that case. See `SEMANTICS.md` §7c.

What still works: a holder revokes what they issued and anything delegated
from it; anyone renounces a grant that names them; and an admin or owner of the
file's org, or the file's owner, revokes any grant on the file, the group grant
included. If your application lets a
member revoke a colleague's link, do it as an admin or owner.

### `0.36.1` → `0.37.0`: no schema change, and two answers that no longer tell an org exists

The schema is still version 16 and there is no SQL to apply. Until `0.37.0`
a caller could tell an org id that exists from one that does not by the answer
alone (it was `LIMITATIONS.md` entry 18). Both pairs below now get the same
answer; the true reason is still on the error as `reason` and in the audit log.

`reason` is for your server's log, never for the end user. Shown to them, in a
response body, a page or an error toast, it says again whether the org exists,
and the change below is undone. Answer the caller with `code` (or `status`)
alone, as the shipped HTTP routes and the examples do.

#### What you may have to change, if you catch `403` from `files.put`

`files.put({ org, owner })` into an org that exists, with an owner who is not a
member of it, now throws `not_found` (404) with reason `no_membership`, the
same status and code as an org that does not exist (reason `unknown_org`).
Before `0.37.0` it was `forbidden` (403). It is also recorded now, as an
`org.access` deny on that org's chain; before, it wrote nothing.

Code that branched on `status === 403` or `code === 'forbidden'` to say "add
this user to the org first" should branch on `err.reason === 'no_membership'`.
The fix is unchanged: `orgs.setRole(org, user, role, { as: admin })` before the
first upload.

#### What you may have to change, if you catch `404` from `files.list`

`files.list({ org })` on an org that does not exist now returns an empty page,
`{ files: [], nextCursor: null }`, as it does for an org the caller cannot
read. Before `0.37.0` it threw `not_found` with reason `unknown_org`. The miss
is still an `org.access` deny with reason `unknown_org` in the audit log, and
a bad `cursor` or `limit` is still refused, the same way for both. A listing
that relied on the throw to report a mistyped org should look the org up with
`fl.ids.orgId(org)`, which returns `null` for one that does not exist.

#### Arguments that are now refused rather than passed on

These were bugs and are now `invalid_argument` (400). Code that sends a typed
call does not meet them.

- `files.list({ capability })` outside `read`, `write`, `delete`, `share`: it
  was a raw Postgres error. That includes `''`, `null`, `0` and `false`, which
  the facade used to treat as "no capability" (`read`) and now refuses: leave
  the field out for `read`.
- `shares.create({ withOrg, minRole })` (and `share()` with a `role` subject)
  with a `minRole` outside `viewer`, `member`, `admin`, `owner`: a raw Postgres
  error before. An empty `minRole: ''` is refused too; leave it out for an
  org-wide grant.
- An `orgs.audit` (or `auditLog`) filter whose `file` or `actorId` is not an id
  from this API: a raw Postgres error before. A `decision` other than `allow`
  or `deny`: it matched nothing, and now is refused.
- `since` / `until`. A `Date` works as before. So does a string or a number
  that `new Date()` reads as a valid time (`'2026-01-01'`, an ISO timestamp,
  epoch milliseconds), which Postgres used to parse and the library now
  normalises. Refused: anything `new Date()` cannot read, including
  Postgres-only words such as `'yesterday'` or `'now'`, which used to work and
  meant the database server's clock and time zone; pass a `Date` instead. An
  invalid `Date` object, `null` or an object is refused too (before: a raw
  error, or, for `null`, no rows).
- `orgs.setRole` checks the role, and `orgs.audit` / `orgs.verifyAudit` check
  `as`, before looking the org up, so these come back as `invalid_argument`
  even for an org that does not exist (they were `404` there).

A `files.put` refused with `no_membership` no longer registers the owner it
named. If you relied on a failed upload to create the user, call
`fl.ids.actor(user)` or add them with `orgs.setRole` first.

### `0.37.0` → `0.37.1`: no schema change; malformed input is `invalid_argument`, and `reason` stays on your side

The schema is still version 16 and there is no SQL to apply.

#### `reason` is no longer enumerable, and `toJSON()` leaves it out

`err.reason` reads as before. It is no longer an enumerable own property, and
`FilelayerError` has a `toJSON()` that returns `{ name, status, code, message }`.
So `res.json(err)`, `JSON.stringify(err)` and `{ ...err }` no longer carry
`reason` (or `headers`) to the caller, where it would say again whether an org
exists. `reason` is for your server's log. If you serialized the error
on purpose to log it, log `err.reason` explicitly.

#### Malformed arguments are `invalid_argument`

A NUL byte in a name, an id or a metadata value, an object where a string
goes, or a value Postgres cannot read as its column type used to come back as a
raw Postgres error, with the SQL text and internal ids in `query` and `params`.
From every public method declared `async` on `Filelayer` and on `fl.files`,
`fl.orgs`, `fl.shares` and `fl.ids`, such a database error is now
`invalid_argument` (400) with a reason that names the kind of value and nothing
else. The original error is `err.cause`: not enumerable and not in `toJSON()`,
for your server log only, like `reason`. Code that caught the raw errors by
`code` (`'22021'`, `'22P02'`) should catch `invalid_argument`. The lower
layers the package exports are not wrapped (`LIMITATIONS.md` entry 19).

Two errors that were not database errors are now checked where they arise, and
are `invalid_argument` too: an `expiresIn` too large to be a date (it was a
`RangeError`), and a link secret or a password that is not a string (a
`TypeError`). Any other `RangeError` or `TypeError`, for example from your own
`StorageAdapter`, is left as it is: it is not the caller's argument.

`orgs.setRole`, `orgs.removeMember` and `orgs.audit` check the user they name,
and every method checks `as`, before they look the org up: a non-empty string
with no NUL byte. So does `files.put` for `owner`. An authorized
`orgs.setRole(org, '', role)` used to register a user with an empty id and give
it the role; it is now `invalid_argument`.

`new Filelayer(db, storage, { projectId })` with a `projectId` that is not a
uuid now throws at construction. Before, every later call failed with a raw
Postgres error.

#### A refused `orgs.setRole` or `orgs.removeMember` registers nobody

The target user is registered only once the change is authorized, in the same
transaction. Before, the target was registered first, so a refused call left
the user registered (and only when the org existed). If you relied on that to
create users, call `fl.ids.ensureActor(user)` first.

### `0.37.1` → `0.37.2`: nothing to do

Documentation and tests only. The schema is still version 16, and no answer,
status or default changes. The one line of `src/` that differs is the catalogue
text of `forbidden`, which `err.fix` and `errors.json` return.

### Entry 17 — `0.37.x` → `0.38.0`: a grant goes when the actor who issued it is deleted

`migrations/017-grant-issuer-cascade.sql`. Transactional. One foreign key
changes its `ON DELETE` action, and one index is added so that deleting an
actor finds the grants they issued without reading the whole table. No row is
changed, but `file_grant` is locked against reads and writes until the
migration commits: re-adding the key reads every row to check it, and the index
is built under the same lock. Measured once, on one laptop, with PostgreSQL 17
and 1,000,000 grants: about 2 seconds in all. Your hardware and table will
differ, so time it on a copy of your database first, and run it when a pause of
that length is acceptable.

`file_grant.created_by` was `ON DELETE SET NULL (created_by)`. A grant with no
`created_by` is one your server issued, and liveness does not look for an
issuer it does not have, so `DELETE FROM actor` left every grant that person
had issued live: their share links, public links, grants to people, orgs and
roles, and everything delegated below them. That included the grants
`softDeleteActor()` had suspended, which the delete made live again. A grant
carrying `delete` let its holder delete the file, for good.

From schema version 17 the key is `ON DELETE CASCADE`. Upgrading the package
without applying this file leaves the old behaviour in place. Deleting an
actor's row deletes the grants that actor issued, and `parent_grant_id`'s
cascade takes the grants delegated below them. `softDeleteActor()` is unchanged
and is still the way to remove a person: it keeps the row their audit events
point to.

**The migration does not repair a database where an actor row was already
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

If you never deleted an actor row, the migration changes nothing you can see.
From now on, deleting one also removes the shares other people were using
through it.

---

## 4. What is not covered here

- **Data migration between storage adapters.** Moving objects from one bucket to
  another is outside the library. `file.storage_provider` and
  `file.storage_key` form a unique pair and are half of an object's identity, so
  changing `provider` on an existing deployment repoints every row at a store
  that does not have the bytes. There is no supported path for this yet.
- **Downgrades.** None of the entries above has a reverse script. Restore from a
  backup.
- **Audit chain rewriting.** By construction there is none: `audit_event` has
  rules that make `UPDATE` and `DELETE` no-ops, a trigger that refuses
  `TRUNCATE`, and the chain is verified by recomputation. A migration that needed
  to rewrite history would invalidate every subsequent hash, and we would rather
  that be impossible than documented. Note the limit of "verified by
  recomputation": replay detects edits and interior deletions, not truncation of
  the most recent events. See Entry 6.
- **Audit log retention.** Nothing trims `audit_event` for you: it grows until
  you call `trimAuditChain()` or `eraseActorFromAuditChain()`. Deleting an `org`
  row keeps that tenant's audit events; to remove them, trim the chain first.
  See the 0.16.0 entry.
