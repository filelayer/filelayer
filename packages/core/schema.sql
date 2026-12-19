-- =============================================================================
-- FILELAYER CORE SCHEMA
-- Multi-tenant file authorization + lifecycle
-- =============================================================================
--
-- DESIGN PRINCIPLES (each of these is a security property we sell):
--
-- P1. DENY BY DEFAULT. There is no row that grants access implicitly. Access
--     exists only as an explicit row in `membership` or `grant`. Absence of a
--     row is denial. There is no "public" boolean anywhere in this schema --
--     public delivery is a *separate, explicitly created* grant with
--     subject_type='anonymous'. This is the single most important decision in
--     the file: the Fiverr/Cloudinary tax-return leak and the entire "the
--     bucket was public" class of incident are impossible to express here.
--
--     P1 now holds at the FILE boundary as well as the tenant boundary. A file
--     is created `private` unless the creator explicitly asks for org-wide
--     visibility (see `file.visibility`). Previously every viewer in an org
--     could read every file in it; that defect is fixed.
--
-- P2. NO AMBIENT AUTHORITY. Every authorization answer is derived from
--     (actor, file) -> traversal of membership + grants. Storage location is
--     never an input to an access decision. Knowing an object key, a URL, or a
--     file id grants nothing.
--
-- P3. CROSS-TENANT GRANTS ARE STRUCTURALLY IMPOSSIBLE TO WRITE. Every
--     access-bearing table carries org_id, and every uniqueness/foreign-key
--     constraint is org-scoped, so a grant's org_id must equal its file's
--     org_id (composite FK, see `grant` table). No writer -- including a
--     migration or a psql session -- can create such a row. This is a
--     write-side integrity constraint, not a read filter: there is no RLS
--     policy in this file, and reads are scoped by authz.ts, which only sees
--     calls made through the library.
--
-- P4. A SIGNED URL MAY NEVER OUTLIVE THE PERMISSION THAT CREATED IT.
--     This is the defect in Convex ("the only way to revoke a file URL is by
--     deleting the file"), Cloudinary ("once a URL is exposed, anyone with it
--     can access the asset"), and raw S3 presigning. Here, every signed URL
--     embeds a grant_id; delivery re-validates the grant on every request.
--     Revocation is therefore immediate and beats a live URL. This property is
--     the product. If we ever relax it for performance, we have no product.
--
--     P4 IS NOW TRANSITIVE. A grant may be delegated (see `parent_grant_id`),
--     and liveness is evaluated over the whole ancestor chain: a grant is live
--     only if it AND every ancestor is unrevoked, unexpired and under cap.
--     Revoking a grant kills everything ever delegated from it, at any depth,
--     with no cascading write. Previously a delegated grant survived revocation
--     of its parent, which was the reason P4 was only true for
--     directly-issued grants. That is fixed here, in the schema, because it is
--     a data-model property and cannot be a convention.
--
-- P5. EVERY ACCESS DECISION IS AUDITED, INCLUDING DENIALS. Denials are the
--     security-relevant events. A trail that only records successes cannot
--     evidence an attempted breach. Decisions that cannot be attributed to a
--     tenant (a probe against a file id that does not exist, a sweep against
--     link secrets) are written to the SYSTEM chain, `org_id IS NULL`, which no
--     tenant can read. Attributing them to a guessed org would itself be an
--     existence oracle; dropping them, which is what we used to do, made
--     enumeration invisible.
--
-- P6. COUNTERS ARE ATOMIC. Download caps are enforced by a conditional UPDATE
--     that is itself the reservation. Read-then-write is a bypass under
--     concurrency and would make "max 3 downloads" a lie. A download now
--     consumes the budget of the whole ancestor chain, so a delegated link
--     cannot spend more than its parent had left.
--
--     P6 NOW COVERS EVERY DELIVERY, NOT JUST REDEMPTIONS. The cap used
--     to be charged only by the share-link path, so an actor grant carrying
--     `max_downloads = 1` permitted unlimited direct reads: the dimension was
--     enforced on one path and decorative on the other, while being named and
--     documented as a download cap. A download is now charged whenever bytes
--     leave through a GRANT, by any principal, on any path. Authority from an
--     org role is not charged -- it is not a metered credential -- and metadata
--     reads are not charged, because no bytes leave. See `Filelayer.deliver()`.
--
-- P7. DELETION IS A PREDICATE, NOT A CASCADE. A grant is live only while
--     its whole SCOPE exists: its file, that file's org, that org's project,
--     the actor it was issued to, THE ORG WHOSE MEMBERS IT NAMES (for a group
--     grant), and the actor who issued it. Delete any of
--     them and every grant beneath dies on the next request, at any delegation
--     depth, with no cascading write -- and restoring it revives exactly what
--     it killed, because nothing was written. Deleting a tenant that leaves its
--     share links serving bytes is not a deletion. See `grant_scope_is_live`.
--
--     Soft delete SUSPENDS ACCESS; it does not erase. It touches no row a
--     retention hold protects and it leaves the tenant's audit chain intact and
--     verifiable, so it cannot be used to destroy records under legal hold.
--
-- P8. THE CUSTOMER'S ID SPACE IS THE CUSTOMER'S. In a hosted deployment,
--     every customer application shares this database, so `external_id` is
--     unique WITHIN a project and meaningless across projects. Every table that
--     can name an actor carries `project_id` under a composite foreign key, so
--     a cross-project membership, ownership, grant subject or grant issuer is
--     unrepresentable -- P3, one level up.
--
-- Target: PostgreSQL 15+ (`ON DELETE SET NULL (column)`). Runs on PGlite for
-- test/CI, which is PostgreSQL 17 (real planner, constraints, enums, arrays,
-- rules, advisory locks and transactional semantics).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- REFUSE TO RUN AGAINST A DATABASE THAT ALREADY HAS THIS SCHEMA
-- -----------------------------------------------------------------------------
--
-- This file creates a database from nothing. It is NOT a sequence of migrations
-- and it will not upgrade an existing one -- a position MIGRATIONS.md states and
-- this project is keeping, because your application already owns a migration
-- runner and ours has no business competing with it.
--
-- What changed on 4 October 2026 is the failure mode. Running this file against
-- a database that already had it died in the middle, on
-- `relation "project" already exists`, which tells an operator that something is
-- duplicated but not what to do, and leaves them reading a 2,000-line file to
-- find out how far it got. Three independent evaluators holding only the
-- published package wrote the same sentence: there is no version table, so you
-- cannot tell which version a database is at.
--
-- So: two guards, and they fail on the FIRST statement with the answer in the
-- message. Postgres wraps a multi-statement simple query in one implicit
-- transaction, so a refusal here leaves the database exactly as it was.
DO $$
DECLARE at_version integer;
BEGIN
    IF to_regclass('filelayer_schema_version') IS NOT NULL THEN
        SELECT max(version) INTO at_version FROM filelayer_schema_version;
        RAISE EXCEPTION
            'filelayer: this database is already at schema version %. schema.sql creates a database from nothing and will not upgrade one -- apply the files under migrations/ with your own runner (see MIGRATIONS.md section 2), or point this at an empty database.',
            at_version
            USING ERRCODE = 'duplicate_table';
    END IF;

    -- THE TABLES WITHOUT THE VERSION TABLE means a database created before
    -- 0.14.0, which is the one case that needs a human decision rather than a
    -- rerun: which version it is at cannot be read off the database, only
    -- inferred from which columns and constraints are present.
    IF to_regclass('project') IS NOT NULL THEN
        RAISE EXCEPTION
            'filelayer: this database has the filelayer tables but no filelayer_schema_version table, so it was created before 0.15.0. Call schemaStatus(db) to see which version it looks like and the one statement that stamps it; do not rerun schema.sql.'
            USING ERRCODE = 'duplicate_table';
    END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- SCHEMA VERSION -- which release's schema this database is holding
-- -----------------------------------------------------------------------------
--
-- MIGRATIONS.md promised this table "before 1.0" and named its absence as a gap
-- rather than hiding it. Three evaluations in a row named the same gap back, so
-- here it is.
--
-- ONE ROW PER APPLIED CHANGE, not a single mutable value. `max(version)` is
-- where the database is; the rows below it are how it got there, which is the
-- question an operator actually has during an incident.
--
-- `version` IS THE ENTRY NUMBER IN MIGRATIONS.md, deliberately, rather than a
-- second numbering nobody asked for. Entries that changed no schema (7 and 9)
-- have no file and no row, so the gaps in this table are the entries that cost
-- you nothing -- which is easier to verify than a renumbering would be.
--
-- `introduced_in` is the `@filelayer/core` release that introduced that schema
-- version, NOT the release you installed. It does not change when a later
-- release ships without a schema change, which is why this file can carry it
-- literally and a version-stamp gate does not have to rewrite it every week.
CREATE TABLE filelayer_schema_version (
    version         integer PRIMARY KEY,
    introduced_in   text NOT NULL,
    applied_at      timestamptz NOT NULL DEFAULT now(),
    -- How this row came to exist, in words, because "applied by a migration" and
    -- "created whole from schema.sql" are different facts about the same version
    -- and an operator reading a chain of them deserves to know which.
    note            text NOT NULL
);

-- -----------------------------------------------------------------------------
-- PROJECT -- the customer's application (P8)
-- -----------------------------------------------------------------------------
--
-- A HOSTED, SHARED DATABASE MADE THIS NECESSARY, AND IT IS A BREAKING CHANGE.
--
-- `org.external_id` and `actor.external_id` used to be GLOBALLY unique. That is
-- correct for a library each customer runs against their own database, and it
-- is a cross-customer data breach the moment Filelayer owns the database and
-- every customer's application shares it. Two facts made it worse than a
-- collision:
--
--   * `Identities.org()` resolves a customer's own org id with
--     `INSERT ... ON CONFLICT (external_id) DO UPDATE ... RETURNING id`. Under
--     a global unique index, customer B calling `put({ org: 'acme' })` does not
--     get an error -- it gets customer A's org id, and then `Identities`
--     helpfully adds B's user to A's tenant as a `member`. That is a complete
--     cross-tenant compromise reachable from the most ergonomic entry point we
--     ship, with no attacker skill required beyond picking a common org name.
--   * `Identities.actor()` is the same shape, so `as: 'alice'` in customer B's
--     app resolves to customer A's Alice.
--
-- The fix is a scope above the tenant: the PROJECT, which is one customer
-- application. `external_id` is the customer's id space, so it is unique
-- WITHIN a project and meaningless across projects.
--
-- A project is also the unit an API key authenticates (see SEMANTICS.md, "The
-- ingest boundary"), which is what turns audit-chain flooding from "any
-- internet caller can flood any tenant's audit chain" into "an authenticated
-- customer can flood their own tenant's chain", i.e. a quota problem rather
-- than a security one.
--
-- MIGRATION: there are no customers, so the migration is a drop and recreate.
-- For a deployment that had data:
--   ALTER TABLE org   DROP CONSTRAINT org_external_id_key;
--   ALTER TABLE actor DROP CONSTRAINT actor_external_id_key;
--   INSERT INTO project (id, key, name) VALUES (DEFAULT_PROJECT_ID, ...);
--   ALTER TABLE org   ADD COLUMN project_id uuid NOT NULL DEFAULT <that id>;
--   ALTER TABLE actor ADD COLUMN project_id uuid NOT NULL DEFAULT <that id>;
--   ...then the unique/foreign keys below. Every existing row lands in one
--   project, which is exactly what a pre-hosted deployment was.

CREATE TABLE project (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key             text NOT NULL UNIQUE,    -- OUR id for the customer app
    name            text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz
);

-- The project every row lands in when nobody named one. It exists so that a
-- single-project deployment (self-hosted, CI, the examples) needs no project
-- vocabulary at all, and so that the migration above is a one-liner. It is NOT
-- a hole in the model: it is a real project row with a real id, exactly as
-- DEFAULT_WORKSPACE is a real org. The hosted API layer always names a project
-- explicitly, because it resolves one from the request's API key.
INSERT INTO project (id, key, name)
VALUES ('00000000-0000-0000-0000-0000000f11e1', '__filelayer_default_project__', 'Default project');

-- -----------------------------------------------------------------------------
-- TENANCY
-- -----------------------------------------------------------------------------

CREATE TABLE org (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-0000000f11e1'
                         REFERENCES project(id) ON DELETE CASCADE,
    external_id     text NOT NULL,           -- the customer's own org id
    name            text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,

    -- P8. The customer's id space is scoped to the customer.
    UNIQUE (project_id, external_id),
    -- ...and this is what lets every access-bearing table below carry a
    -- project_id that is PROVABLY the org's, by composite foreign key, in the
    -- same way P3 makes a grant's org provably its file's.
    UNIQUE (id, project_id)
);

CREATE TABLE actor (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      uuid NOT NULL DEFAULT '00000000-0000-0000-0000-0000000f11e1'
                         REFERENCES project(id) ON DELETE CASCADE,
    external_id     text NOT NULL,           -- the customer's own user id
    created_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,
    UNIQUE (project_id, external_id),
    UNIQUE (id, project_id)
);

-- P3, ONE LEVEL UP. Every table that can name an actor also carries the
-- project, and the pair (actor_id, project_id) is a foreign key into
-- actor(id, project_id). A membership, a file ownership, a grant subject or a
-- grant issuer that crosses a project boundary is therefore UNREPRESENTABLE,
-- not merely unlikely -- the same standard the cross-tenant case is held to.
--
-- The project column is DERIVED, never supplied: this trigger overwrites
-- whatever a writer passed with the value read from the org. So there is no
-- way to write a row whose project_id disagrees with its org, and the foreign
-- keys then do the rest. A writer that supplies a wrong actor gets a foreign
-- key violation rather than a silently cross-project row.
CREATE FUNCTION project_from_org() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    SELECT o.project_id INTO NEW.project_id FROM org o WHERE o.id = NEW.org_id;
    IF NEW.project_id IS NULL THEN
        RAISE EXCEPTION 'project_unresolved: org % does not exist', NEW.org_id;
    END IF;
    RETURN NEW;
END;
$$;

-- Roles are fixed and ordered. We deliberately do NOT ship custom roles in v1:
-- an unbounded role system is the fastest way to reintroduce the complexity we
-- claim to remove, and it makes the claim unfalsifiable.
CREATE TYPE org_role AS ENUM ('viewer', 'member', 'admin', 'owner');

CREATE TABLE membership (
    org_id          uuid NOT NULL REFERENCES org(id) ON DELETE CASCADE,
    actor_id        uuid NOT NULL,
    project_id      uuid NOT NULL,           -- derived from org, see trigger
    role            org_role NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, actor_id),
    FOREIGN KEY (org_id, project_id)   REFERENCES org (id, project_id)   ON DELETE CASCADE,
    FOREIGN KEY (actor_id, project_id) REFERENCES actor (id, project_id) ON DELETE CASCADE
);

CREATE TRIGGER membership_project
    BEFORE INSERT OR UPDATE OF org_id ON membership
    FOR EACH ROW EXECUTE FUNCTION project_from_org();

CREATE INDEX membership_actor_idx ON membership (actor_id);

-- -----------------------------------------------------------------------------
-- FILES
-- -----------------------------------------------------------------------------

CREATE TYPE file_state AS ENUM ('pending', 'ready', 'deleted');

-- Who, inside the owning org, can see a file at all before anybody shares
-- it. This is a product decision made explicit rather than an emergent property
-- of the role table:
--
--   'private' (DEFAULT) -- the file exists for its owner and for org
--                          admins/owners only. Every other member of the org,
--                          at any role, needs an explicit grant. This is P1 at
--                          the file boundary.
--   'org'               -- every member of the org may read it, as before.
--                          Correct for a genuinely shared workspace; wrong for
--                          HR, legal and finance documents, which is the Vault
--                          scenario.
--
-- The default is the restrictive one on purpose: the failure mode of the wrong
-- default in this direction is "someone has to ask for access", and in the
-- other direction it is a disclosure. Org admins/owners keep access under both
-- settings, because a file no administrator can reach cannot be retained,
-- deleted, or produced under legal hold -- and a compliance control that the
-- accountable party cannot exercise is not a control.
--
-- RELATIONSHIP TO GROUP GRANTS (RFC-001). Now that `subject_type = 'org'`
-- exists, `visibility = 'org'` is exactly describable as an IMPLICIT ORG GRANT:
-- a read grant whose subject org is the file's own org. It is RETAINED as sugar
-- for that one case, deliberately, for two reasons. It is the case that needs
-- no vocabulary at all ("this document is for the team"), and it is a column on
-- the file rather than a row, which is what lets the role matrix stay a total
-- function over 4 roles x 2 ownerships x 2 visibilities -- the enumeration the
-- listing predicate is DERIVED from. It does not violate P1: it is still not a
-- boolean that opens a file to a population beyond the tenant that owns it, and
-- every wider audience is still an explicit, revocable, auditable grant row.
CREATE TYPE file_visibility AS ENUM ('private', 'org');

CREATE TABLE file (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id          uuid NOT NULL REFERENCES org(id) ON DELETE CASCADE,
    project_id      uuid NOT NULL,            -- derived from org, see trigger
    owner_id        uuid,

    name            text NOT NULL,
    content_type    text NOT NULL,
    size_bytes      bigint,
    checksum_sha256 text,

    -- Storage is an implementation detail and is never an access input (P2).
    storage_provider text NOT NULL DEFAULT 'r2',
    storage_key      text NOT NULL,

    state           file_state NOT NULL DEFAULT 'pending',
    visibility      file_visibility NOT NULL DEFAULT 'private',

    -- Lifecycle
    expires_at      timestamptz,              -- hard lifecycle expiry
    retain_until    timestamptz,              -- retention floor: blocks deletion
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at      timestamptz,

    -- PRE-AUTHORIZED DIRECT UPLOAD. Both NULL for a file created by the
    -- ordinary `upload()`, which writes bytes before it inserts and therefore
    -- never has a reservation to describe.
    --
    -- `upload_expires_at` is the deadline on the RESERVATION, and it is not
    -- `expires_at`: one is "the upload credential stops working", the other is
    -- "the file stops being readable". Conflating them would mean a file could
    -- not outlive the window in which it was uploaded.
    --
    -- `upload_expected_bytes` is the size that was SIGNED INTO the upload
    -- credential. It is kept rather than compared-and-discarded so that
    -- `completeUpload()` can check the object the store actually accepted
    -- against the size the store was told to enforce. On AWS and R2 that check
    -- is redundant -- SigV4 covers `content-length`, so a wrong length never
    -- gets a 200 -- and that is exactly why it is worth keeping: it is the
    -- assertion that fires if an S3-compatible store verifies less than it
    -- claims to. A redundant check whose only job is to catch a broken
    -- dependency is not redundant.
    --
    -- Both are left in place after completion. They record HOW the file was
    -- created, which the audit chain also records but which a `SELECT` on this
    -- row should not have to join to discover.
    upload_expires_at     timestamptz,
    upload_expected_bytes bigint CHECK (upload_expected_bytes IS NULL OR upload_expected_bytes >= 0),

    metadata        jsonb NOT NULL DEFAULT '{}'::jsonb,

    -- P3: this composite unique is what makes cross-tenant grants
    -- unrepresentable. `grant` references (file_id, org_id) as a pair, so a
    -- grant can never point at a file in a different org.
    UNIQUE (id, org_id),

    -- P8: the owner must be an identity from the SAME project as the file's
    -- org. `ON DELETE SET NULL (owner_id)` names the column explicitly (PG 15+)
    -- so that a hard actor delete nulls the owner without also trying to null
    -- project_id, which is NOT NULL. Hard deletes are not the model -- see
    -- SEMANTICS.md, actors are soft-deleted -- but the constraint must still be
    -- coherent if one happens.
    FOREIGN KEY (org_id, project_id)   REFERENCES org (id, project_id)   ON DELETE CASCADE,
    FOREIGN KEY (owner_id, project_id) REFERENCES actor (id, project_id) ON DELETE SET NULL (owner_id),

    CONSTRAINT file_retention_before_expiry
        CHECK (retain_until IS NULL OR expires_at IS NULL OR retain_until <= expires_at),

    -- A reservation is both halves or neither. Half a reservation is a row the
    -- collector below cannot reason about: a deadline with no expected size
    -- cannot be verified on completion, and an expected size with no deadline
    -- is a `pending` row nothing will ever reclaim.
    CONSTRAINT file_upload_reservation_complete
        CHECK ((upload_expires_at IS NULL) = (upload_expected_bytes IS NULL))
);

CREATE TRIGGER file_project
    BEFORE INSERT OR UPDATE OF org_id ON file
    FOR EACH ROW EXECUTE FUNCTION project_from_org();

CREATE INDEX file_org_idx      ON file (org_id) WHERE deleted_at IS NULL;
CREATE INDEX file_owner_idx    ON file (owner_id) WHERE deleted_at IS NULL;
CREATE INDEX file_expiry_idx   ON file (expires_at) WHERE deleted_at IS NULL AND expires_at IS NOT NULL;
CREATE UNIQUE INDEX file_storage_key_idx ON file (storage_provider, storage_key);
-- The collector's index. Narrow on purpose: it must find ONLY abandoned upload
-- reservations, never an ordinary `pending` row that arrived some other way.
-- `upload_expires_at IS NOT NULL` is what makes "this row is a reservation"
-- explicit rather than inferred from the state alone.
CREATE INDEX file_upload_deadline_idx ON file (upload_expires_at)
    WHERE state = 'pending' AND upload_expires_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- GRANTS -- the core of the product
-- -----------------------------------------------------------------------------
--
-- A grant is a first-class, revocable, queryable resource. This is the central
-- difference from every competitor, all of whom represent sharing as an opaque
-- signed string that the system cannot subsequently see, list, or revoke.
--
-- Because a grant is a row:
--   - it can be listed  ("what have we shared, with whom?")
--   - it can be revoked (immediately, even for URLs already in the wild)
--   - it can be capped  (download limits, atomically)
--   - it can be audited (it has an id that appears in every access event)
--   - it can expire     (server-side, not merely encoded in a token)
--   - it can be DELEGATED, and the delegation is a row too, pointing at its
--     parent -- which is what makes revocation transitive (P4).

-- A GRANT'S SUBJECT IS A PRINCIPAL SET (RFC-001).
--
-- The three original subject types were already sets; we simply never said so:
--
--   actor      exactly one principal
--   link       whoever holds the secret (bearer, not identity)
--   anonymous  everyone
--
-- The gap was that nothing sat between "one" and "everyone" except a bearer
-- token, so "every member of this organization may read this file" had no
-- representation at all. Two subject types close it:
--
--   org        every member of `subject_org_id`, at ANY role
--   role       every member of `subject_org_id` at role >= `subject_min_role`
--
-- `org` is `role` with the floor at 'viewer'. Both exist because the common
-- case should not require naming a role.
--
-- BREADTH ORDERING (this is what invariant I6, below, attenuates over):
--
--     actor  <  role  <=  org  <  anonymous
--     link   -- orthogonal: a bearer credential, not an identity
--
-- WHAT THIS DELIBERATELY IS NOT. There are no custom groups, no nested orgs, no
-- configurable inheritance and no arbitrary permission sets. A group IS an org,
-- and `subject_min_role` is ONLY a threshold over the existing four-value
-- `org_role` enum. A general group table is the road to the unauditable
-- permission model this schema exists to refuse.
--
-- RESOLUTION IS A JOIN, NEVER A MATERIALIZATION. There is no fan-out table and
-- no per-member row. A `role`/`org` grant matches a principal iff that
-- principal has a live `membership` row in `subject_org_id` at a sufficient
-- role, evaluated at read time. THAT IS THE POINT: adding or removing a member
-- changes access on the very next request, with no recomputation and no write
-- to any grant -- the same property that makes revocation immediate. Fan-out
-- would make membership eventually-consistent with access, which is the
-- property we sell.
CREATE TYPE grant_subject AS ENUM ('actor', 'org', 'role', 'link', 'anonymous');
CREATE TYPE grant_capability AS ENUM ('read', 'write', 'delete', 'share');

CREATE TABLE file_grant (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),

    file_id         uuid NOT NULL,
    org_id          uuid NOT NULL,
    project_id      uuid NOT NULL,            -- derived from org, see trigger

    -- P4, transitive. NULL means "issued directly from an org role", i.e. this
    -- grant is a root of a delegation tree. Non-NULL means the issuer's own
    -- authority was itself a grant, and this grant can never be more than that
    -- grant was: not in capability, not in lifetime, not in download budget.
    parent_grant_id uuid REFERENCES file_grant(id) ON DELETE CASCADE,

    subject_type    grant_subject NOT NULL,
    subject_id      uuid,                     -- when subject_type='actor'

    -- I1 / P3 / P8, ONE LEVEL UP AGAIN. The org whose members are the subject,
    -- when subject_type is 'org' or 'role'. It is NOT required to equal
    -- `org_id`: a cross-ORG group grant inside one project is exactly the case
    -- this exists for ("the company that posted this job may read this CV").
    -- What is unrepresentable is a cross-PROJECT one, and it is unrepresentable
    -- structurally -- see the composite foreign key below -- not by a WHERE
    -- clause somebody has to remember.
    subject_org_id  uuid,

    -- The role FLOOR, when subject_type='role'. A threshold over the existing
    -- `org_role` enum and nothing else: there are no custom roles, no nested
    -- roles and no configurable inheritance here. 'org' leaves it NULL, which
    -- reads as the floor being 'viewer'.
    subject_min_role org_role,

    capabilities    grant_capability[] NOT NULL,

    -- Link-type grants: the secret is stored ONLY as a hash. A database dump
    -- does not yield working share links.
    secret_hash     text,

    -- Optional password on top of the link secret (two-factor for a share).
    password_hash   text,

    -- Lifecycle of the grant itself
    expires_at      timestamptz,
    max_downloads   integer CHECK (max_downloads IS NULL OR max_downloads > 0),
    download_count  integer NOT NULL DEFAULT 0,

    revoked_at      timestamptz,
    created_by      uuid,
    created_at      timestamptz NOT NULL DEFAULT now(),

    -- THE CALLER'S OWN NAME FOR ONE ACT OF SHARING, so that retrying it is not
    -- a second share. `share()` inserts a row every time it is called, by
    -- design -- two calls with `expiresIn` are two legitimately different
    -- windows and nothing here can tell those from a double-clicked button.
    -- The consequence was a trap: one reader ends up holding two grants, and
    -- revoking the id the caller happens to be holding leaves the other live.
    --
    -- A key is OPTIONAL and the engine never invents one, because inventing one
    -- would mean choosing an expiry policy on the caller's behalf. When it is
    -- supplied, the UNIQUE INDEX below -- not application code -- is what makes
    -- the retry safe: two concurrent calls race to insert, one wins, the loser
    -- reads the winner's row back. A check-then-insert in TypeScript would have
    -- the window this does not.
    --
    -- Unique per FILE and for all time, revoked or not. A key that stopped
    -- applying once its grant was revoked would mean a retry after a revoke
    -- silently minting new access, which is the failure this exists to stop.
    idempotency_key text CHECK (
        idempotency_key IS NULL
        OR (length(idempotency_key) BETWEEN 1 AND 200
            AND idempotency_key = btrim(idempotency_key))
    ),

    -- P3: cross-tenant grants are structurally unrepresentable.
    FOREIGN KEY (file_id, org_id) REFERENCES file (id, org_id) ON DELETE CASCADE,

    -- P8: and so are cross-PROJECT grants. Neither the subject of a grant nor
    -- its issuer may be an identity belonging to a different customer
    -- application. `subject_id` and `created_by` are nullable and these are
    -- MATCH SIMPLE foreign keys, so a link or anonymous grant (subject_id NULL)
    -- and a grant issued by the control plane (created_by NULL) are unaffected.
    --
    -- `created_by` CASCADES, it does not SET NULL. A NULL issuer means the
    -- control plane, which liveness does not check, so SET NULL turned every
    -- grant a deleted actor had issued into a server grant and made it live
    -- again -- including the ones softDeleteActor() had suspended. Deleting
    -- the actor's row now deletes what they issued, and parent_grant_id's own
    -- cascade takes what was delegated below it (migration 017).
    FOREIGN KEY (org_id, project_id)     REFERENCES org (id, project_id)   ON DELETE CASCADE,
    FOREIGN KEY (subject_id, project_id) REFERENCES actor (id, project_id) ON DELETE CASCADE,
    FOREIGN KEY (created_by, project_id) REFERENCES actor (id, project_id) ON DELETE CASCADE,

    -- I1. THE GROUP SUBJECT IS HELD TO THE SAME STANDARD AS EVERY OTHER
    -- IDENTITY IN THIS TABLE. `project_id` is DERIVED FROM THE FILE'S ORG by
    -- the trigger below and can therefore never be supplied by a writer, so
    -- this composite key says exactly: the subject org must live in the same
    -- PROJECT as the file. A cross-project group grant is unrepresentable --
    -- P8, and the same standard P3 already holds cross-tenant grants to.
    -- Cross-ORG group grants within a project remain legal, which is the point
    -- of the feature.
    FOREIGN KEY (subject_org_id, project_id) REFERENCES org (id, project_id) ON DELETE CASCADE,

    -- ...and so is delegation ACROSS files. A child grant must concern the same
    -- file as its parent. This is the confused-deputy check for delegation, and
    -- like the tenant one it is a foreign key rather than a rule someone has to
    -- remember: (parent_grant_id, file_id) must be an existing (id, file_id).
    UNIQUE (id, file_id),
    FOREIGN KEY (parent_grant_id, file_id) REFERENCES file_grant (id, file_id),

    CONSTRAINT grant_no_self_parent CHECK (parent_grant_id IS NULL OR parent_grant_id <> id),

    -- A grant must have a subject appropriate to its type. Total over the enum:
    -- every subject type appears exactly once and pins EVERY subject column, so
    -- a row carrying, say, both a `subject_id` and a `subject_org_id` -- which
    -- would be a grant with two different meanings depending on which query read
    -- it -- cannot be written at all.
    CONSTRAINT grant_subject_coherent CHECK (
        (subject_type = 'actor'     AND subject_id IS NOT NULL AND secret_hash IS NULL
                                    AND subject_org_id IS NULL     AND subject_min_role IS NULL)
     OR (subject_type = 'link'      AND subject_id IS NULL     AND secret_hash IS NOT NULL
                                    AND subject_org_id IS NULL     AND subject_min_role IS NULL)
     OR (subject_type = 'anonymous' AND subject_id IS NULL     AND secret_hash IS NULL
                                    AND subject_org_id IS NULL     AND subject_min_role IS NULL)
     OR (subject_type = 'org'       AND subject_id IS NULL     AND secret_hash IS NULL
                                    AND subject_org_id IS NOT NULL AND subject_min_role IS NULL)
     OR (subject_type = 'role'      AND subject_id IS NULL     AND secret_hash IS NULL
                                    AND subject_org_id IS NOT NULL AND subject_min_role IS NOT NULL)
    ),

    -- A password belongs to a link and to nothing else, because the link path is
    -- the only one that has a credential to prompt for. `authorize()` reads
    -- `password_hash` on the link branch alone, so a hash stored on any other
    -- subject type is a hash nothing will ever check.
    --
    -- This is not hypothetical tidiness. Before this constraint existed,
    -- `share({ subject: { type: 'anonymous' }, password })` was accepted, the
    -- hash was stored, and the file was then readable by anybody with no
    -- password at all -- while the call site looked exactly like publishing
    -- behind a password. The row is the thing that made it survivable, so the
    -- row is where it is fixed: `grant_subject_coherent` above pins every other
    -- subject column for precisely this reason, and this one was missed.
    CONSTRAINT grant_password_only_on_link CHECK (
        password_hash IS NULL OR subject_type = 'link'
    ),

    -- Capability escalation guard: an anonymous grant may only ever read.
    CONSTRAINT grant_anonymous_read_only CHECK (
        subject_type <> 'anonymous' OR capabilities = ARRAY['read']::grant_capability[]
    ),

    -- Same rule for link grants. A share link is a bearer credential that
    -- travels through mail clients, chat logs and browser history; anything it
    -- carries beyond `read` turns a disclosure into a destruction. "Share link"
    -- reads as read-only to everyone who will ever use this API, so the schema
    -- now says so. Delegation onward from a link is likewise not possible,
    -- because `share` is not an available capability here: only a named actor
    -- can be trusted to pass authority on, and a named actor is revocable and
    -- attributable.
    CONSTRAINT grant_link_read_only CHECK (
        subject_type <> 'link' OR capabilities = ARRAY['read']::grant_capability[]
    ),

    CONSTRAINT grant_capabilities_nonempty CHECK (cardinality(capabilities) > 0),

    CONSTRAINT grant_downloads_within_cap CHECK (
        max_downloads IS NULL OR download_count <= max_downloads
    )
);

CREATE TRIGGER file_grant_project
    BEFORE INSERT OR UPDATE OF org_id ON file_grant
    FOR EACH ROW EXECUTE FUNCTION project_from_org();

-- INDEXES, AND THE PREDICATE THAT HAS TO BE VISIBLE FOR THEM TO WORK
--
-- Most of these are PARTIAL on `revoked_at IS NULL`, which is correct: a revoked
-- grant is dead forever, so there is no reason to carry it in an index that only
-- authorization reads. But a partial index can only be used by a query the
-- planner can PROVE implies the index predicate, and until 0.5.1 not one query in
-- `store.ts` did. Every grant lookup reads `live_grant`, whose predicate was
-- `grant_is_live(id)` -- an opaque function to the planner, so `revoked_at IS
-- NULL` was unprovable and every one of these indexes was dead weight.
--
-- The fix is in the VIEW, two hundred lines below: it now states
-- `revoked_at IS NULL` explicitly alongside `grant_is_live(id)`. That conjunct is
-- logically redundant -- `grant_is_live` already requires it for the row itself --
-- and it is what makes every index here reachable. It also lets the planner
-- discard a revoked row BEFORE paying for `grant_is_live`, which is a recursive
-- CTE declared COST 100.
--
-- So: if you ever add a partial index here, its predicate must be one the
-- queries actually state. And if you change the view, check these are still
-- usable. `test/performance.test.ts` fails if they stop being.
CREATE INDEX grant_file_idx    ON file_grant (file_id) WHERE revoked_at IS NULL;
CREATE INDEX grant_subject_idx ON file_grant (subject_id) WHERE revoked_at IS NULL AND subject_id IS NOT NULL;
CREATE INDEX grant_org_idx     ON file_grant (org_id);
CREATE INDEX grant_parent_idx  ON file_grant (parent_grant_id) WHERE parent_grant_id IS NOT NULL;
-- Serves the ON DELETE CASCADE from actor: without it, deleting one actor reads
-- every grant to find the ones that actor issued (migration 017).
CREATE INDEX grant_created_by_idx ON file_grant (created_by, project_id) WHERE created_by IS NOT NULL;

-- NOT partial on `revoked_at IS NULL`, deliberately, and this is the one place
-- where that is the point rather than an oversight. `findGrantBySecret` resolves
-- a link secret to a FILE before any authorization, and it MUST see revoked rows:
-- that is how a redemption of a revoked link gets attributed to the right tenant
-- and recorded with the right reason instead of vanishing into the system chain.
-- An index that excluded them would leave exactly the pre-authorization path --
-- the one an unauthenticated caller reaches -- scanning the whole table.
CREATE INDEX grant_secret_idx  ON file_grant (secret_hash) WHERE secret_hash IS NOT NULL;

-- THE IDEMPOTENCY KEY, AND IT IS THE CONSTRAINT RATHER THAN A LOOKUP.
--
-- Also NOT partial on `revoked_at IS NULL`, for a different reason than the
-- index above: a key must keep applying after its grant is revoked, or a retry
-- that arrives late mints access the caller already took away.
--
-- The predicate is one the query states. `WHERE file_id = $1 AND
-- idempotency_key = $2` implies `idempotency_key IS NOT NULL`, which the
-- planner can prove, so this index is reachable -- which the long note above
-- `grant_file_idx` exists to make somebody check before adding one.
--
-- Scoped to the FILE and not to (file, subject): the same key arriving with a
-- DIFFERENT subject is a reused key, and the only safe answer is to refuse.
-- Returning the stored grant because its key matched would tell a caller that
-- Bob has access when the row says Alice does, which is a worse defect than
-- the duplicate it was meant to prevent.
CREATE UNIQUE INDEX grant_idempotency_idx
    ON file_grant (file_id, idempotency_key)
 WHERE idempotency_key IS NOT NULL;

-- The group-grant path: (file, subject org) is what the membership join keys on,
-- and it is what keeps a group grant one index probe rather than a scan.
CREATE INDEX grant_subject_org_idx ON file_grant (file_id, subject_org_id)
    WHERE revoked_at IS NULL AND subject_org_id IS NOT NULL;

-- The anonymous and actor lookups filter by (file, subject_type), and a file with
-- many link grants on it -- the normal shape for anything that has been sharing
-- documents for a year -- made `grant_file_idx` alone return every one of them for
-- the `subject_type` filter to throw away, calling `grant_is_live` on each.
CREATE INDEX grant_file_subject_type_idx ON file_grant (file_id, subject_type)
    WHERE revoked_at IS NULL;

-- THE INDEX THAT LETS THE LOOKUP STOP EARLY, and without it the `LIMIT 1` in
-- `getActorGrantSupplying` buys nothing at all.
--
-- That query wants the FIRST live grant of one subject on one file, in
-- `created_at, id` order, that supplies a capability. With only the index
-- above, Postgres can find the subject's rows but not in that order, so it
-- filters every one of them -- evaluating `grant_is_live(id)`, a recursive
-- function declared COST 100, on each -- and sorts afterwards. The LIMIT then
-- discards all but one row whose cost has already been paid.
--
-- Carrying `created_at, id` in the index makes the order free, so the executor
-- walks rows in order and stops at the first that qualifies. With duplicate
-- grants, which is the shape that produces the cliff, that is the first row it
-- looks at.
--
-- `subject_id` is in the key rather than the predicate because this lookup
-- always names one subject, and the partial index on `revoked_at IS NULL`
-- keeps revoked rows out of the walk entirely.
CREATE INDEX grant_subject_order_idx
    ON file_grant (file_id, subject_type, subject_id, created_at, id)
    WHERE revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- GRANT LINEAGE AND LIVENESS (P4, transitive)
-- -----------------------------------------------------------------------------
--
-- The delegation chain, root last. Walks UP from a grant through its parents.
-- Depth is bounded by GRANT_MAX_DEPTH below and by the attenuation trigger, so
-- this terminates even if a cycle were somehow written.

CREATE FUNCTION grant_ancestry(p_grant_id uuid)
RETURNS TABLE (id uuid, depth integer)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE chain AS (
        SELECT g.id, g.parent_grant_id, 1 AS depth
          FROM file_grant g
         WHERE g.id = p_grant_id
        UNION ALL
        SELECT p.id, p.parent_grant_id, c.depth + 1
          FROM chain c
          JOIN file_grant p ON p.id = c.parent_grant_id
         WHERE c.depth < 64
    )
    SELECT chain.id, chain.depth FROM chain;
$$;

-- -----------------------------------------------------------------------------
-- GRANT SCOPE LIVENESS (P7) -- what a soft delete means
-- -----------------------------------------------------------------------------
--
-- THE DEFECT. `getMembership()` joined `org` on `deleted_at IS NULL`, so
-- soft-deleting a tenant removed every membership-derived access. Nothing
-- touched grants. So revoking an organization removed the OWNER's access and
-- left the CONTRACTOR's share links serving bytes, indefinitely. Nobody chose
-- that; it was an emergent asymmetry between two store methods, and it was a
-- silent ambiguity in the one property we sell hardest.
--
-- THE DECISION. A grant is live only while its SCOPE exists. Scope is the
-- transitive containment of the grant: its file, that file's org, that org's
-- project -- and the identities the grant is about: its subject and its issuer.
-- Delete any of them and every grant in that scope is dead on the next request,
-- at any delegation depth, with no cascading write.
--
--   project deleted -> every grant in every org of that project dies
--   org deleted     -> every grant on every file of that org dies
--   file deleted    -> every grant on that file dies
--   subject deleted -> every grant TO that actor dies
--   SUBJECT ORG deleted -> every group grant naming that org dies
--   issuer deleted  -> every grant THAT actor minted dies
--
-- WHY EACH, BRIEFLY (the long form is in SEMANTICS.md):
--
--  * ORG. A tenant whose deletion leaves its share links working is not
--    deleted. This case is indefensible on its face: "we
--    offboarded that customer" must mean the URLs stop.
--  * SUBJECT. Offboarding a person must end that person's access. This is the
--    least surprising rule in the file and it did not exist.
--  * SUBJECT ORG (I2, RFC-001). A group grant's subject is "the members of org
--    O". Delete O and that set is not empty, it is GONE -- there is no longer a
--    tenant whose members the grant could mean. The rule already says a deleted
--    org kills the grants ON its files; symmetry (and the plain reading of "we
--    offboarded that customer") requires it to kill the grants HELD BY its
--    members too. Without this term, soft-deleting a partner org would leave
--    its former members reading the other tenant's documents, which is the
--    org-deletion defect P7 exists to close, re-opened on a new axis.
--  * ISSUER. This is the one that is a judgement call, and the call is P4:
--    "a signed URL may never outlive the permission that created it". A root
--    grant is minted from the issuer's org-role authority. Delete the identity
--    and that authority is gone, so the grant must go with it. The alternative
--    -- links outliving the person who made them -- is the "the intern left
--    two years ago and their Dropbox link still works" failure, which is the
--    failure this product exists to remove. Note the deliberate asymmetry with
--    REMOVING A MEMBERSHIP, which does NOT kill issued grants: membership
--    removal is a role change inside a living tenant (duties get transferred),
--    identity deletion is erasure. See SEMANTICS.md.
--
-- WHY IT IS HERE AND NOT IN authz.ts. Exactly the reason transitive liveness is
-- here: a rule that lives in application code binds only the application. This
-- one predicate is what `live_grant`, `consume_download` and the attenuation
-- trigger all read, so there is no query that can opt out of it.
--
-- REVERSIBLE, BY CONSTRUCTION. Nothing is written when a scope is deleted, so
-- clearing `deleted_at` restores exactly the grants that were live before and
-- no others. Undelete is free precisely because delete was derived. That is
-- also why soft delete cannot be used to defeat RETENTION: it changes no row a
-- retention hold protects, and `retain_until` still blocks the hard delete.
--
-- NOT INCLUDED, DELIBERATELY: file EXPIRY. Expiry is a time gate, it is
-- extendable, and it is already evaluated by `lifecycleDenial()` on every
-- access and by the listing predicate. Scope liveness is about EXISTENCE. Two
-- different questions kept as two different mechanisms.
CREATE FUNCTION grant_scope_is_live(
    p_file_id       uuid,
    p_subject_id    uuid,
    p_created_by    uuid,
    p_subject_org_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
             SELECT 1
               FROM file f
               JOIN org o      ON o.id  = f.org_id
               JOIN project pr ON pr.id = o.project_id
              WHERE f.id = p_file_id
                AND f.deleted_at IS NULL
                AND f.state <> 'deleted'
                AND o.deleted_at  IS NULL
                AND pr.deleted_at IS NULL
           )
       AND NOT EXISTS (
             SELECT 1 FROM actor a WHERE a.id = p_subject_id AND a.deleted_at IS NOT NULL
           )
       AND NOT EXISTS (
             SELECT 1 FROM actor a WHERE a.id = p_created_by AND a.deleted_at IS NOT NULL
           )
       -- I2: the SUBJECT ORG of a group grant. Written as NOT EXISTS(deleted),
       -- exactly like the two actor terms above, so a NULL argument -- every
       -- actor, link and anonymous grant -- passes without touching `org`. The
       -- project half is already covered: the composite FK pins the subject org
       -- to the file's project, and the file's project is checked in the first
       -- term. So this term is exactly "is that tenant still there".
       --
       -- MEASURED COST, because this runs for EVERY grant on EVERY liveness
       -- check and most grants are not group grants: +6.5% on an
       -- eight-deep actor-grant lookup (0.848ms -> 0.902ms, PGlite, 400
       -- samples, same database, term removed vs present). An
       -- `p_subject_org_id IS NULL OR ...` short-circuit was tried and measured
       -- SLOWER (0.913ms) -- the planner already resolves the NULL probe
       -- without a scan -- so the simpler form is the one that ships. See the
       -- measurement section of the RFC-001 report.
       AND NOT EXISTS (
             SELECT 1 FROM org g WHERE g.id = p_subject_org_id AND g.deleted_at IS NOT NULL
           );
$$;

-- A grant is LIVE iff it, and every one of its ancestors, is unrevoked,
-- unexpired, under its download cap, AND within a scope that still exists.
--
-- WHY A FUNCTION AND NOT A TOP-DOWN RECURSIVE VIEW:
-- the obvious formulation is a view that recurses downward from live roots.
-- It is correct and it is also unusable: Postgres cannot push a predicate into
-- a recursive CTE, so `SELECT * FROM live_grant WHERE file_id = $1` would walk
-- every delegation tree in the entire database on every authorization check.
-- Packaging the recursion as a per-grant function keeps the predicate exactly
-- once (this function IS the definition; the view below is written in terms of
-- it) while letting the planner use grant_file_idx / grant_secret_idx first and
-- evaluate liveness only for the handful of rows that survive. COST 100 tells
-- the planner to order it last among the quals.
--
-- FAILS CLOSED: an unknown id, a chain longer than GRANT_MAX_DEPTH, or a cycle
-- all return false.
CREATE FUNCTION grant_is_live(p_grant_id uuid)
RETURNS boolean
LANGUAGE sql STABLE COST 100 AS $$
    WITH RECURSIVE chain AS (
        SELECT g.id,
               g.parent_grant_id,
               1 AS depth,
               (    g.revoked_at IS NULL
                AND (g.expires_at IS NULL OR g.expires_at > now())
                AND (g.max_downloads IS NULL OR g.download_count < g.max_downloads)
                AND grant_scope_is_live(g.file_id, g.subject_id, g.created_by, g.subject_org_id)
               ) AS self_live
          FROM file_grant g
         WHERE g.id = p_grant_id
        UNION ALL
        SELECT p.id,
               p.parent_grant_id,
               c.depth + 1,
               (    p.revoked_at IS NULL
                AND (p.expires_at IS NULL OR p.expires_at > now())
                AND (p.max_downloads IS NULL OR p.download_count < p.max_downloads)
                -- Scope is checked for every ANCESTOR too, not just the leaf.
                -- Delegation is same-file by foreign key, so the file/org/
                -- project half is redundant here -- but the SUBJECT and ISSUER
                -- halves are not: deleting the person a parent grant was issued
                -- to, or the person who minted it, must kill everything
                -- delegated below it. That is P7 obeying P4 transitively.
                AND grant_scope_is_live(p.file_id, p.subject_id, p.created_by, p.subject_org_id)
               )
          FROM chain c
          JOIN file_grant p ON p.id = c.parent_grant_id
         WHERE c.depth < 64
           AND c.self_live          -- stop as soon as an ancestor is dead
    )
    SELECT coalesce(bool_and(chain.self_live), false)
           -- If we stopped because of the depth bound rather than because we
           -- ran out of ancestors, we have not proven liveness. Deny.
           AND NOT EXISTS (
               SELECT 1 FROM chain d
                WHERE d.depth >= 64 AND d.parent_grant_id IS NOT NULL
           )
      FROM chain;
$$;

-- The liveness predicate, expressed once, so no caller can get it subtly wrong.
-- Every grant lookup in store.ts reads through this view.
--
-- `revoked_at IS NULL` IS REDUNDANT HERE, AND IT IS LOAD-BEARING ANYWAY.
-- `grant_is_live(p_grant_id)` already requires it of the row itself, in the
-- `self_live` term of the non-recursive branch above, so this conjunct cannot
-- change which rows the view returns. Removing it is a correctness no-op and a
-- performance regression, which is the worst combination a future edit can have:
-- the tests would still pass and every authorization decision would get slower.
--
-- What it buys: a function call is opaque to the planner, so with only
-- `grant_is_live(id)` here, `revoked_at IS NULL` was unprovable and EVERY partial
-- index on `file_grant` was unusable from every query in `store.ts`. Stating it
-- makes them reachable, and lets a revoked row be discarded before paying for a
-- recursive CTE declared COST 100.
--
-- Measured on 6,001 grants with a tenth revoked, before -> after:
--   findGrantBySecret       Seq Scan, 6001 rows filtered -> grant_secret_idx, 0
--   findLiveGrantBySecret   Seq Scan, 6001 rows filtered -> grant_secret_idx, 0
--   getActorGrants          6001 rows filtered           -> grant_subject_idx, 0
--   getAnonymousGrant       6000 rows filtered           -> grant_file_subject_type_idx, 0
--
-- `test/performance.test.ts` asserts both halves of this: that the view still
-- returns exactly the rows the old definition did, and that no grant lookup
-- filters rows an index should have discarded.
CREATE VIEW live_grant AS
SELECT * FROM file_grant WHERE revoked_at IS NULL AND grant_is_live(id);

-- An INDEPENDENT, top-down formulation of the same property, used only by the
-- test suite as a cross-check on `grant_is_live`. Two implementations that must
-- agree on every row is a much stronger statement than one implementation
-- agreeing with itself. Not used on any hot path -- see the comment above for
-- why it must not be.
CREATE VIEW live_grant_recursive AS
WITH RECURSIVE live AS (
        SELECT g.*
          FROM file_grant g
         WHERE g.parent_grant_id IS NULL
           AND g.revoked_at IS NULL
           AND (g.expires_at IS NULL OR g.expires_at > now())
           AND (g.max_downloads IS NULL OR g.download_count < g.max_downloads)
           AND grant_scope_is_live(g.file_id, g.subject_id, g.created_by, g.subject_org_id)
        UNION ALL
        SELECT c.*
          FROM live p
          JOIN file_grant c ON c.parent_grant_id = p.id
         WHERE c.revoked_at IS NULL
           AND (c.expires_at IS NULL OR c.expires_at > now())
           AND (c.max_downloads IS NULL OR c.download_count < c.max_downloads)
           AND grant_scope_is_live(c.file_id, c.subject_id, c.created_by, c.subject_org_id)
    )
SELECT * FROM live;

-- -----------------------------------------------------------------------------
-- ATTENUATION -- enforced by trigger, and why it must be
-- -----------------------------------------------------------------------------
--
-- The rule: a delegated grant may never exceed its parent in ANY dimension --
-- capability set, expiry, or remaining download budget.
--
-- WHY NOT A CHECK CONSTRAINT: a CHECK may only reference columns of the row
-- being written. This invariant is inter-row (child vs parent), and Postgres
-- rejects subqueries in CHECK. So a CHECK is not merely weaker here, it is
-- impossible to express.
--
-- WHY NOT APPLICATION CODE: it was application code (`filelayer.share()`), and
-- that is precisely the defect -- any second writer, including
-- a psql session, a migration, an admin tool or a future endpoint, bypasses it.
--
-- A BEFORE ROW trigger is therefore the strongest enforcement Postgres offers
-- for this shape of invariant: it binds every writer, it runs inside the same
-- transaction as the INSERT, and it can normalise as well as reject.
--
-- Capabilities are REJECTED when they exceed the parent (silently narrowing an
-- authority someone asked for would hide a bug). Lifetime and budget are
-- CLAMPED to the parent's, because "inherit the parent's expiry" is the correct
-- and expected behaviour for a delegation with no expiry of its own -- and the
-- API returns the effective values, so the clamp is visible rather than silent.
--
-- -----------------------------------------------------------------------------
-- I6 -- SUBJECT BREADTH MAY NOT BE AMPLIFIED BY DELEGATION (RFC-001)
-- -----------------------------------------------------------------------------
--
-- THE RULE:
--
--   An issuer whose authority is ROLE-DERIVED (admin/owner of the file's org,
--   or the file's owner) may create ANY subject type.
--
--   An issuer whose authority is GRANT-DERIVED may delegate only to `actor`
--   or `link`. Never `org`, never `role`, never `anonymous`.
--
-- WHY. Capability attenuation already prevents a delegate from DOING MORE than
-- the authority they were handed. It says nothing at all about REACHING MORE
-- PEOPLE. Without I6, a contractor holding a single `{read, share}` grant --
-- the narrowest useful authority we issue -- could re-grant to an entire
-- organization, or to `anonymous`, and every capability check would still pass
-- because the child's capability set is a subset of the parent's. One
-- consultant's read access becomes a public link, and attenuation is satisfied
-- the whole way. Both dimensions have to be attenuated or neither is.
--
-- WHY IT IS ENFORCED HERE, IN THE KERNEL, AND NOT ONLY IN authz.ts. Precisely
-- the argument that put capability attenuation in this trigger: a rule that
-- lives in application code binds only the application. A psql session, a
-- migration, an admin tool or a future endpoint that writes `file_grant`
-- directly would otherwise bypass I6 completely. `parent_grant_id IS NOT NULL`
-- IS the definition of "this authority was grant-derived" -- it is the column
-- the engine sets from `decision.grantId`, and it is the same column the whole
-- of P4 is already built on -- so the invariant is expressible against the row
-- being written and needs no knowledge of the caller.
--
-- WHY NOT A CHECK CONSTRAINT: it could be one, since it only reads columns of
-- NEW. It lives in the trigger anyway so that the two halves of attenuation --
-- what you may DO and who you may REACH -- are stated, and refused, in one
-- place, with one vocabulary of `grant_*` refusal names that `schemaRefusal()`
-- in authz.ts already mirrors.

CREATE FUNCTION file_grant_attenuate() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    p          file_grant%ROWTYPE;
    v_remain   integer;
    v_depth    integer;
BEGIN
    -- Re-parenting is how a cycle would be created, and a cycle in a liveness
    -- graph is a denial-of-service at best. Lineage is immutable.
    IF TG_OP = 'UPDATE' AND NEW.parent_grant_id IS DISTINCT FROM OLD.parent_grant_id THEN
        RAISE EXCEPTION 'grant_lineage_immutable: parent_grant_id cannot be changed';
    END IF;

    IF NEW.parent_grant_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- I6. SUBJECT BREADTH. Checked FIRST, and before the parent is even read,
    -- because it is the one attenuation dimension that does not depend on the
    -- parent's contents: grant-derived authority may name a person or mint a
    -- bearer link, and nothing wider, whatever the parent happens to hold.
    IF NEW.subject_type NOT IN ('actor', 'link') THEN
        RAISE EXCEPTION
            'grant_subject_amplification: a delegated grant may only name an actor or a link, not % (I6)',
            NEW.subject_type;
    END IF;

    SELECT * INTO p FROM file_grant WHERE id = NEW.parent_grant_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'grant_parent_missing: parent grant % does not exist', NEW.parent_grant_id;
    END IF;

    -- Delegation depth is bounded so that liveness evaluation is bounded.
    SELECT count(*) INTO v_depth FROM grant_ancestry(NEW.parent_grant_id);
    IF v_depth >= 32 THEN
        RAISE EXCEPTION 'grant_delegation_too_deep: delegation chain would exceed 32';
    END IF;

    -- You cannot delegate an authority you no longer have. (Belt; the recursive
    -- liveness check is the braces -- a child minted in a race with the
    -- parent's revocation is born dead rather than orphaned.)
    IF NOT grant_is_live(p.id) THEN
        RAISE EXCEPTION 'grant_parent_not_live: cannot delegate from a dead grant';
    END IF;

    -- Capability attenuation. The child's set must be a subset.
    IF NOT (NEW.capabilities <@ p.capabilities) THEN
        RAISE EXCEPTION 'grant_capability_amplification: % exceeds parent %',
            NEW.capabilities, p.capabilities;
    END IF;

    -- Lifetime attenuation. A child may be shorter-lived, never longer.
    IF p.expires_at IS NOT NULL
       AND (NEW.expires_at IS NULL OR NEW.expires_at > p.expires_at) THEN
        NEW.expires_at := p.expires_at;
    END IF;

    -- Budget attenuation, against the parent's REMAINING budget.
    IF p.max_downloads IS NOT NULL THEN
        v_remain := p.max_downloads - p.download_count;
        IF v_remain <= 0 THEN
            RAISE EXCEPTION 'grant_parent_exhausted: parent has no downloads left to delegate';
        END IF;
        IF NEW.max_downloads IS NULL OR NEW.max_downloads > v_remain THEN
            NEW.max_downloads := v_remain;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

-- `UPDATE OF` matters: this must NOT fire for `consume_download` (which touches
-- only download_count) or for revocation (revoked_at), both of which can make a
-- parent legitimately non-live while its children are being updated.
--
-- The subject columns are in the list for I6. Attenuation that binds only at
-- INSERT is attenuation a second statement walks around: without them,
-- `UPDATE file_grant SET subject_type='org', subject_org_id=... WHERE id=<child>`
-- would widen a delegated grant from one person to an entire organization and
-- never touch this function.
CREATE TRIGGER file_grant_attenuation
    BEFORE INSERT OR UPDATE OF parent_grant_id, capabilities, expires_at, max_downloads,
                               subject_type, subject_id, subject_org_id, subject_min_role
    ON file_grant
    FOR EACH ROW EXECUTE FUNCTION file_grant_attenuate();

-- -----------------------------------------------------------------------------
-- ATOMIC DOWNLOAD RESERVATION (P6)
-- -----------------------------------------------------------------------------
-- The reservation is the write. There is no window between checking and
-- consuming, so N concurrent requests against max_downloads=1 yield exactly 1
-- success.
--
-- A download now consumes the budget of the ENTIRE ancestor chain. Without
-- that, "a child's cap may not exceed the parent's remaining budget" is true
-- only at the instant of creation: mint three children from a parent with 5
-- downloads left and you have sold 15. Charging every ancestor makes the
-- parent's cap a real budget over the whole delegation tree, and it makes
-- exhaustion propagate downward for free through `grant_is_live`.
--
-- Rows are locked in id order, which is what makes concurrent redemptions of
-- two siblings deadlock-free.
--
-- This ALWAYS returns exactly one row. Denial is `(false, 0)`, not the
-- absence of a row, so the plausible caller mistake `rows[0]?.granted ?? true`
-- can no longer fail open.
CREATE FUNCTION consume_download(p_grant_id uuid)
RETURNS TABLE (granted boolean, remaining integer)
LANGUAGE plpgsql AS $$
DECLARE
    v_ids       uuid[];
    v_id        uuid;
    v_ok        boolean;
    v_remaining integer;
BEGIN
    SELECT array_agg(a.id ORDER BY a.id) INTO v_ids FROM grant_ancestry(p_grant_id) a;
    IF v_ids IS NULL THEN
        RETURN QUERY SELECT false, 0;
        RETURN;
    END IF;

    -- Deterministic lock order over the whole chain.
    FOREACH v_id IN ARRAY v_ids LOOP
        PERFORM 1 FROM file_grant g WHERE g.id = v_id FOR UPDATE;
    END LOOP;

    -- The same four dimensions `grant_is_live` uses, re-evaluated here UNDER THE
    -- ROW LOCKS rather than trusted from the caller's earlier check. Scope
    -- liveness (P7) adds
    -- the fourth: a grant whose org, project, file, subject or issuer has been
    -- deleted may not spend a download, even in the window between the
    -- authorization decision and the reservation.
    SELECT bool_and(
               g.revoked_at IS NULL
               AND (g.expires_at IS NULL OR g.expires_at > now())
               AND (g.max_downloads IS NULL OR g.download_count < g.max_downloads)
               AND grant_scope_is_live(g.file_id, g.subject_id, g.created_by, g.subject_org_id)
           )
      INTO v_ok
      FROM file_grant g
     WHERE g.id = ANY (v_ids);

    IF NOT coalesce(v_ok, false) THEN
        RETURN QUERY SELECT false, 0;
        RETURN;
    END IF;

    UPDATE file_grant g
       SET download_count = g.download_count + 1
     WHERE g.id = ANY (v_ids);

    -- The binding constraint is the tightest remaining budget in the chain.
    SELECT min(g.max_downloads - g.download_count)
      INTO v_remaining
      FROM file_grant g
     WHERE g.id = ANY (v_ids) AND g.max_downloads IS NOT NULL;

    RETURN QUERY SELECT true, v_remaining;
END;
$$;

-- -----------------------------------------------------------------------------
-- AUDIT (P5)
-- -----------------------------------------------------------------------------
-- Append-only. Records denials as well as successes. Hash-chained per org, and
-- the chain detects THREE of the four things that can be done to it: any edit
-- to a recorded event, the removal of an event from the middle, and the removal
-- of the first. It does NOT detect truncation of the most recent events,
-- because replay walks forward and nothing in the table records where the chain
-- was supposed to end.
--
-- That limit is structural rather than an oversight waiting to be fixed: an
-- anchor kept in this database is editable by anyone who can edit the rows.
-- `verifyAuditChain` therefore returns the head (`lastId`, `lastHash`) so the
-- operator can pin it somewhere outside, which is the only place the comparison
-- actually means anything. Said plainly on TRUST.md and in the README
-- limitations, because a compliance artifact that oversells itself is worse
-- than one that does not exist.
--
-- org_id IS NULLABLE, and that is a security feature, not laxity. A probe
-- against a file id that does not exist, or a sweep against link secrets, has
-- no tenant to charge it to. Guessing one would leak existence; dropping the
-- event, which is what we did before, made the single most characteristic
-- reconnaissance pattern against an object store completely invisible.
-- Such events go to the SYSTEM chain (org_id IS NULL), which is chained
-- and verifiable like any other and which no tenant-facing API can read.

CREATE TABLE audit_event (
    id              bigserial PRIMARY KEY,

    -- `org_id` CARRIES NO FOREIGN KEY EITHER, since 0.16.0, and the reason is
    -- the same one given below for the other three plus one that was a live
    -- bug.
    --
    -- THE BUG. It used to be `REFERENCES org(id) ON DELETE CASCADE`. A cascade
    -- is itself a DELETE, `audit_no_delete` rewrote that DELETE to nothing, and
    -- Postgres then found that its own referential-integrity check had returned
    -- something impossible:
    --
    --     referential integrity query on "org" from constraint
    --     "audit_event_org_id_fkey" on "audit_event" gave unexpected result
    --
    -- So a tenant that had ever been audited -- which is every tenant, because
    -- creating one is an audited action -- COULD NOT BE DELETED AT ALL. Not
    -- soft-deleted-and-retained: the statement raised. Nobody had hit it
    -- because the library exposes no org deletion, so the trap was set for
    -- whoever first needed to honour an erasure request, which is the worst
    -- possible moment to meet a database error.
    --
    -- THE PRINCIPLE, which was already written for `actor_id`: an audit log
    -- that forgets who did something is not an audit log, and deleting a
    -- subject must not rewrite what they did. A tenant's history outliving the
    -- tenant row is correct. Erasing it is a separate, explicit, attested
    -- operation -- see `audit_checkpoint` below -- and not a side effect of
    -- deleting something else.
    org_id          uuid,                                        -- NULL = system chain

    occurred_at     timestamptz NOT NULL DEFAULT now(),
    action          text NOT NULL,          -- file.read, grant.revoke, member.add, ...
    decision        text NOT NULL CHECK (decision IN ('allow', 'deny')),
    reason          text,                   -- why denied; null when allowed

    -- These three carry NO foreign key, and that is deliberate.
    --
    -- `actor_id` used to be `REFERENCES actor(id) ON DELETE SET NULL`, and it
    -- was a serious defect in two directions at once:
    --
    --  (a) A caller presenting a WELL-FORMED BUT UNREGISTERED actor id could
    --      not be audited at all: the INSERT raised a foreign-key violation,
    --      the exception propagated out of `authorize()`, the denial was never
    --      recorded, and the caller received a 500 instead of the uniform 404.
    --      A registered actor with no access got 404 and an unregistered one
    --      got 500, so the error surface was an ACTOR-EXISTENCE ORACLE -- the
    --      existence oracle reopened on a different axis -- and an actor-id
    --      sweep left no trace, which is exactly the invisible-enumeration
    --      defect this table exists to prevent.
    --  (b) `ON DELETE SET NULL` erased attribution from history when an actor
    --      was deleted. An audit log that forgets who did something is not an
    --      audit log; deleting a user must not rewrite what they did.
    --
    -- `file_id` and `grant_id` were already FK-free for reason (a). The audit
    -- log must be able to record an identifier that does not exist, because
    -- recording probes at identifiers that do not exist is its job.
    actor_id        uuid,
    file_id         uuid,
    grant_id        uuid,

    ip              inet,
    user_agent      text,
    context         jsonb NOT NULL DEFAULT '{}'::jsonb,

    -- Tamper evidence: each event chains to the previous event in its org.
    -- The chain now commits to every forensically relevant column, not
    -- just the seven that used to be covered.
    prev_hash       text,
    hash            text NOT NULL
);

CREATE INDEX audit_org_time_idx ON audit_event (org_id, occurred_at DESC);
CREATE INDEX audit_file_idx     ON audit_event (file_id) WHERE file_id IS NOT NULL;
CREATE INDEX audit_actor_idx    ON audit_event (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX audit_deny_idx     ON audit_event (org_id, occurred_at DESC) WHERE decision = 'deny';
CREATE INDEX audit_system_idx   ON audit_event (occurred_at DESC) WHERE org_id IS NULL;

-- Append-only enforcement, and an honest account of its limits.
--
-- The two rules rewrite UPDATE and DELETE to nothing. Note SILENTLY: the
-- statement succeeds and reports zero rows, so a caller who believes they
-- trimmed the log is not told otherwise. That is a deliberate trade -- failing
-- loudly would let a prober distinguish this table from any other -- but it is
-- worth knowing before you build anything on top of it.
--
-- RULES DO NOT COVER TRUNCATE. Postgres rewrite rules are per-DML-statement-
-- type, and TRUNCATE is not DML, so `TRUNCATE audit_event` empties the table
-- including the system chain with the rules fully in place. The trigger below
-- closes that, because a statement-level TRUNCATE trigger does fire.
--
-- Neither mechanism is a privilege boundary. Both are owned by the table owner
-- and can be dropped by it in one statement. They stop an accident and an
-- application bug; they do not stop whoever owns the database. If the audit log
-- needs to survive its own DBA, the head hash has to be pinned outside this
-- database -- see `AuditChainResult.lastHash` in store.ts.
--
-- THE RETENTION PATH, added in 0.16.0, and what it is honestly worth.
--
-- This comment used to say there was none, and before that it wrongly claimed
-- there was. There is one now, and it is deliberately NOT a privilege: it is a
-- DECLARATION OF INTENT, scoped to one transaction.
--
-- `audit_no_delete` is now conditional. A DELETE is still rewritten to nothing
-- unless the transaction has said, in so many words, that it is trimming:
--
--     SET LOCAL filelayer.audit_trim = 'on';
--
-- `SET LOCAL` dies with the transaction, so the window cannot be left open.
-- What this stops is what the unconditional rule stopped: an accidental DELETE,
-- and an application bug that believes it is tidying up. What it does not stop,
-- and never could, is somebody who means it. The paragraph above about
-- privilege boundaries still applies in full.
--
-- WHY A DECLARATION RATHER THAN A LOCK. The alternative was a SECURITY DEFINER
-- function that disables the rule, which opens the gate for every session for
-- as long as it runs. A session-local GUC opens it for one transaction that had
-- to name what it was doing.
--
-- AND THE REAL PROTECTION IS NOT PREVENTION, IT IS ATTESTATION. Every trim must
-- leave an `audit_checkpoint` row carrying the hash of the last event it
-- removed. `verifyAuditChain()` then finds the surviving chain pointing at a
-- predecessor that is gone, looks for a checkpoint attesting to exactly that
-- hash, and reports an ATTESTED GAP rather than tampering. A trim that leaves
-- no checkpoint is indistinguishable from tampering, which is the correct
-- outcome and the reason this design does not need the delete path to be
-- unreachable.
CREATE RULE audit_no_update AS ON UPDATE TO audit_event DO INSTEAD NOTHING;
CREATE RULE audit_no_delete AS ON DELETE TO audit_event
    WHERE coalesce(current_setting('filelayer.audit_trim', true), 'off') <> 'on'
    DO INSTEAD NOTHING;

CREATE FUNCTION audit_no_truncate() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    -- TG_TABLE_NAME rather than a literal, because this same guard is attached
    -- to `audit_checkpoint` too and a message naming the wrong table sends the
    -- reader to the wrong place.
    RAISE EXCEPTION '% is append-only: TRUNCATE is refused', TG_TABLE_NAME
        USING ERRCODE = 'raise_exception';
END;
$$;

CREATE TRIGGER audit_no_truncate
    BEFORE TRUNCATE ON audit_event
    FOR EACH STATEMENT EXECUTE FUNCTION audit_no_truncate();

-- -----------------------------------------------------------------------------
-- AUDIT CHECKPOINTS: what was removed, and where the chain had got to
-- -----------------------------------------------------------------------------
--
-- A hash chain cannot be trimmed from the front. Delete the oldest events and
-- the first survivor's `prev_hash` points at something that is gone, which is
-- exactly what a tampered log looks like -- so before 0.16.0 the only way to
-- keep the log verifiable was to keep it forever, and `audit_event` grew
-- without bound for the life of the deployment.
--
-- A checkpoint is the missing piece: a row that says "the chain reached THIS
-- hash at THIS event id, and the n events up to it were removed on purpose, in
-- this time window, for this reason". `verifyAuditChain()` meeting a gap looks
-- for a checkpoint whose `through_hash` is the `prev_hash` it was expecting. If
-- there is one, the gap is attested and replay resumes from there. If there is
-- not, it is a break, as before.
--
-- WHAT THIS IS AND IS NOT WORTH, because the paragraph above about privilege
-- boundaries has not stopped applying:
--
--   * It distinguishes a deliberate, recorded trim from a deletion nobody
--     admits to. That is the whole claim.
--   * It does NOT stop anyone who can delete events from also writing a
--     checkpoint that attests to the deletion. They know the hash: they had the
--     row. Attestation is a record, not a lock.
--   * Checkpoints are never deleted. The delete rule below is unconditional,
--     unlike `audit_event`'s, because the point of the record is to outlive
--     what it records. A checkpoint holds an org id, two hashes, a count and a
--     time window; it carries nothing about any person, which is what lets the
--     record of an erasure survive the erasure.
--
-- A `seal` is the same row with nothing removed: it pins where the chain had
-- reached at a moment in time. Written periodically, it is what turns "the last
-- n events were removed and the remaining chain verifies perfectly", described
-- in `AuditChainResult.lastHash` as the thing replay cannot catch, into a
-- detectable condition -- a chain whose head is now BEHIND a seal it has on
-- record was truncated. That is a genuine improvement and still not a solution:
-- whoever removes the events can remove the seals in the same transaction. The
-- only fix that leaves the blast radius is still to pin `lastHash` outside this
-- database.
CREATE TABLE audit_checkpoint (
    id                bigserial PRIMARY KEY,

    -- No foreign key, for the reason given on `audit_event.org_id`: the record
    -- that a tenant's history was erased has to outlive the tenant.
    org_id            uuid,                 -- NULL = the system chain
    kind              text NOT NULL CHECK (kind IN ('trim', 'seal')),
    created_at        timestamptz NOT NULL DEFAULT now(),

    -- The chain state this row attests to: the last event covered, and its
    -- hash. For a trim, that event is gone and this hash is the only surviving
    -- evidence of where the chain had reached.
    through_event_id  bigint NOT NULL,
    through_hash      text NOT NULL,

    -- What a trim removed. A seal removes nothing.
    removed_count     bigint NOT NULL DEFAULT 0 CHECK (removed_count >= 0),
    removed_from      timestamptz,
    removed_to        timestamptz,

    -- NOT NULL on purpose. A retention run that cannot say why it ran is a
    -- deletion with a receipt attached, which is not the same as a record.
    note              text NOT NULL,

    CONSTRAINT checkpoint_seal_removes_nothing CHECK (
        kind <> 'seal' OR (removed_count = 0 AND removed_from IS NULL AND removed_to IS NULL)
    ),
    CONSTRAINT checkpoint_trim_removes_something CHECK (
        kind <> 'trim' OR (removed_count > 0 AND removed_from IS NOT NULL AND removed_to IS NOT NULL)
    )
);

-- The hash index is the one verification uses: given the `prev_hash` that leads
-- nowhere, is there a checkpoint that accounts for it?
CREATE INDEX audit_checkpoint_org_idx  ON audit_checkpoint (org_id, id DESC);
CREATE INDEX audit_checkpoint_hash_idx ON audit_checkpoint (through_hash);

CREATE RULE checkpoint_no_update AS ON UPDATE TO audit_checkpoint DO INSTEAD NOTHING;
CREATE RULE checkpoint_no_delete AS ON DELETE TO audit_checkpoint DO INSTEAD NOTHING;

CREATE TRIGGER checkpoint_no_truncate
    BEFORE TRUNCATE ON audit_checkpoint
    FOR EACH STATEMENT EXECUTE FUNCTION audit_no_truncate();

-- -----------------------------------------------------------------------------
-- JOB RUNS -- so that "the sweeper did not run" is a row's ABSENCE and not
-- silence
-- -----------------------------------------------------------------------------
--
-- Three of the four things this library asks an operator to schedule are
-- limitations in their own right: `collectStorageOrphans()` (entry 9),
-- `collectUploadReservations()` (entry 4), and `trimAuditChain()` /
-- `sealAuditChain()` (entry 12). Each one says, in the limitations list, that
-- nothing calls it for you.
--
-- WHAT WAS MISSING IS THE SAME SHAPE AS LIMITATION 11. Truncation of the most
-- recent audit events is undetectable because nothing records where the chain
-- was supposed to end -- what remains verifies cleanly. A maintenance job has
-- exactly that problem: **a job that never reports is indistinguishable from
-- one that ran and found nothing to do.** Both are silence. An operator who
-- believes their cron is sweeping orphans and whose cron has been failing for
-- six weeks has no signal at all, and the first symptom is a storage bill or a
-- table nobody can query.
--
-- So each run leaves a row, INCLUDING A RUN THAT FAILED. A row saying `failed`
-- with the error is a different fact from no row at all, and collapsing the two
-- is how "it is running" stays believed.
--
-- NO FOREIGN KEY ON `org_id`, deliberately, and this is a lesson rather than an
-- oversight: migration 011 had to DROP the one on `audit_event.org_id` because
-- `ON DELETE CASCADE` plus the append-only rule made every audited tenant
-- undeletable. A record of work done must survive its subject going away, for
-- the same reason an audit event must.
--
-- APPEND-ONLY, with the same two rules and truncate guard as
-- `audit_checkpoint`: a failed run that can be deleted is a failed run that
-- gets deleted. NOT hash-chained, and that is the honest line -- this is an
-- operational record, not evidence, and chaining it would claim a property it
-- does not have.
--
-- Growth is bounded in practice rather than by a policy: one row per job
-- execution is on the order of four rows a day, so a year is under two
-- thousand. No retention job of its own, and it does not need one.
CREATE TABLE job_run (
    id           bigserial PRIMARY KEY,

    -- The closed set, because an open one makes `jobStatus()` unable to report
    -- a job that has NEVER run -- it would have nothing to enumerate, and
    -- "never ran" is the answer this table exists to give.
    job          text NOT NULL CHECK (job IN (
                     'storage_orphans', 'upload_reservations',
                     'audit_trim', 'audit_seal'
                 )),

    -- NULL for the two jobs whose scope is the deployment rather than a tenant.
    org_id       uuid,

    started_at   timestamptz NOT NULL,
    finished_at  timestamptz NOT NULL DEFAULT now(),

    outcome      text NOT NULL CHECK (outcome IN ('ok', 'failed')),

    -- A dry run is a real run that changed nothing, and conflating it with a
    -- live one would let an operator believe six weeks of `dryRun: true` were
    -- six weeks of sweeping. `collectStorageOrphans()` and
    -- `collectUploadReservations()` both DEFAULT to dry.
    --
    -- TEXT AND NOT A BOOLEAN, and the suite is what insisted: `security.test.ts`
    -- asserts that NO boolean column exists anywhere in this schema, which is
    -- how P1's "there is no `public` flag" is enforced rather than merely
    -- stated. The first draft of this column was `dry_run boolean` and the test
    -- refused it.
    --
    -- The invariant turns out to be the better design here too. `'live'` reads
    -- correctly in a query result; `dry_run = false` requires the reader to
    -- remember which way round it is, and a flag whose polarity you have to
    -- recall is the kind somebody leaves on by accident.
    mode         text NOT NULL CHECK (mode IN ('dry', 'live')),

    scanned      bigint,
    acted        bigint,

    detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
    error        text,

    CONSTRAINT job_run_error_iff_failed CHECK ((outcome = 'failed') = (error IS NOT NULL)),
    CONSTRAINT job_run_counts_iff_ok CHECK (
        outcome <> 'ok' OR (scanned IS NOT NULL AND acted IS NOT NULL)
    ),
    CONSTRAINT job_run_finished_after_started CHECK (finished_at >= started_at)
);

-- "The last run of each job, per scope" is the only read this table has, and it
-- is what `jobStatus()` asks. `id DESC` makes it an index-only walk.
CREATE INDEX job_run_latest_idx ON job_run (job, org_id, id DESC);

CREATE RULE job_run_no_update AS ON UPDATE TO job_run DO INSTEAD NOTHING;
CREATE RULE job_run_no_delete AS ON DELETE TO job_run DO INSTEAD NOTHING;

CREATE TRIGGER job_run_no_truncate
    BEFORE TRUNCATE ON job_run
    FOR EACH STATEMENT EXECUTE FUNCTION audit_no_truncate();

-- -----------------------------------------------------------------------------
-- THE CHAIN CANNOT FORK
-- -----------------------------------------------------------------------------
--
-- THE DEFECT. The chain was appended by a SELECT (read the last hash) followed
-- by an INSERT, in application code, in two separate statements. That is atomic
-- only if there is exactly one writer. With two, both read the same `prev_hash`
-- and both insert: the chain FORKS. `verifyAuditChain` then reports
-- `prev_hash_mismatch` at the second of the two -- so a perfectly honest log
-- looks tampered with, and, worse, a genuinely tampered log is no longer
-- distinguishable from routine concurrency. Tamper evidence that cries wolf is
-- not tamper evidence.
--
-- It was documented as a single-writer limitation. A hosted deployment WILL
-- have concurrent writers -- one per API process, many per box -- so the
-- limitation is now a defect.
--
-- THE FIX, AND WHY IT IS ONE STATEMENT. `pg_advisory_xact_lock` is held until
-- the end of the TRANSACTION. In autocommit -- which is how the store issues
-- queries, and how `pg.Pool.query` behaves -- each statement is its own
-- transaction, so taking the lock in one statement and inserting in the next
-- releases it in between and buys nothing at all. The lock, the read of the
-- predecessor, the hash and the insert must therefore be ONE statement. They
-- are: this function. `SELECT * FROM audit_append(...)` is a single statement,
-- so the lock is held from the moment it is taken until the row is committed,
-- and a second writer on the same chain waits.
--
-- It also means the chain construction is no longer something a caller can get
-- wrong or skip: there is no supported path that writes `audit_event` without
-- coming through here.
--
-- WHY THE HASH IS COMPUTED IN SQL, AND WHY THAT IS NOT A SECOND IMPLEMENTATION.
-- The digest input is `JSON.stringify([prevHash, orgId, ...])`, and `prevHash`
-- is the FIRST element -- deliberately, so that everything AFTER it can be
-- serialized by the caller and passed in as `p_hash_tail`. This function only
-- prepends the predecessor it just read under the lock. So the canonical
-- encoding still exists in exactly one place (store.ts, `auditHashTail`), and
-- this function performs one string concatenation, not a re-implementation.
-- `verifyAuditChain` recomputes the whole digest in TypeScript on read, so
-- every write is cross-checked against an independent implementation by every
-- test that verifies a chain.
--
-- WHAT PGlite CANNOT PROVE: PGlite has ONE backend. Two transactions cannot
-- exist at the same instant, so no test in this repository can demonstrate lock
-- contention, a waiting writer, or a fork prevented. What the tests DO prove is
-- stated in test/semantics.test.ts: that the lock is taken on the write
-- path, that the key is per-chain, that the SQL digest equals the TypeScript
-- digest, and -- by simulating the fork the old code would have produced -- that
-- a forked chain is detected. Proving serialization requires a real
-- multi-connection Postgres and belongs in the deployment test suite.

-- One lock namespace, so that Filelayer's chain lock cannot collide with an
-- advisory lock taken by anything else sharing the database. The system chain
-- (org_id IS NULL) is its own chain and gets its own key.
CREATE FUNCTION audit_chain_lock_key(p_org_id uuid) RETURNS bigint
LANGUAGE sql IMMUTABLE AS $$
    SELECT (hashtext('filelayer.audit_chain')::bigint << 32)
         | (hashtext(coalesce(p_org_id::text, '__system__'))::bigint & x'ffffffff'::bigint);
$$;

CREATE FUNCTION audit_append(
    p_org_id      uuid,
    p_occurred_at timestamptz,
    p_action      text,
    p_decision    text,
    p_reason      text,
    p_actor_id    uuid,
    p_file_id     uuid,
    p_grant_id    uuid,
    p_ip          inet,
    p_user_agent  text,
    p_context     jsonb,
    p_hash_tail   text        -- JSON.stringify([...everything after prev_hash])
)
RETURNS TABLE (id bigint, prev_hash text, hash text)
LANGUAGE plpgsql AS $$
DECLARE
    v_prev text;
    v_hash text;
BEGIN
    -- Serializes every writer on this chain for the rest of the transaction.
    -- Because this function is invoked as one statement, "the rest of the
    -- transaction" is "until this row is committed".
    PERFORM pg_advisory_xact_lock(audit_chain_lock_key(p_org_id));

    SELECT a.hash INTO v_prev
      FROM audit_event a
     WHERE a.org_id IS NOT DISTINCT FROM p_org_id
     ORDER BY a.id DESC
     LIMIT 1;

    v_hash := encode(
        digest(
            convert_to(
                '[' || coalesce(to_json(v_prev)::text, 'null') || ',' || p_hash_tail,
                'utf8'),
            'sha256'),
        'hex');

    RETURN QUERY
    INSERT INTO audit_event
        (org_id, occurred_at, action, decision, reason, actor_id, file_id,
         grant_id, ip, user_agent, context, prev_hash, hash)
    VALUES
        (p_org_id, p_occurred_at, p_action, p_decision, p_reason, p_actor_id,
         p_file_id, p_grant_id, p_ip, p_user_agent, p_context, v_prev, v_hash)
    RETURNING audit_event.id, audit_event.prev_hash, audit_event.hash;
END;
$$;

-- -----------------------------------------------------------------------------
-- METERING
-- -----------------------------------------------------------------------------
-- Two per-tenant, per-day rollups an operator needs and cannot reconstruct
-- after the fact, because neither is derivable from the object store and the
-- audit trail is an append-only record of decisions rather than a counter.
--
-- The work this system does is dominated by the authorization decision, not by
-- the bytes. Every read, every share redemption and every listing walks
-- membership, roles and grants; that walk scales with the number of distinct
-- people who hold files, not with how much they hold. A deployment that only
-- watches stored bytes therefore has no signal for the load it is carrying and
-- no way to answer "which tenant is driving this?" when latency moves.
--
-- WHAT EACH COUNTER IS WORTH, because the two halves of this table do not have
-- the same guarantee and saying "best-effort" about all of it was wrong.
--
--   WRITES are exact. `recordUsage(org, 'write', bytes)` runs INSIDE the upload
--   transaction, so an upload that rolls back does not meter and one that
--   commits meters exactly once.
--
--   READS are best-effort and deliberately so. They are metered outside the
--   transaction with the error swallowed, because a metering failure must never
--   fail a delivery that was already authorized, charged against its download
--   cap and audited. The consequence, stated rather than discovered: this
--   UNDERCOUNTS, always in the payer's favour.
--
-- So: these are good enough to compute a RATIO -- reads per file, bytes per
-- tenant, decisions per delivered read -- and that is what choosing a pricing
-- unit needs. They are NOT an invoice, and an undercounting signal must not be
-- turned into one by anybody reading this later. The audit trail is the record
-- of what happened; this is the record of how much work it was.
--
-- `file_owning_user_daily` below is the exception on both counts: its primary
-- key makes it idempotent, so it survives a retry, and nothing trims it.

CREATE TABLE usage_daily (
    org_id          uuid NOT NULL REFERENCES org(id) ON DELETE CASCADE,
    day             date NOT NULL,

    -- THE DECISION COUNTER IS GONE, and its absence is deliberate. `authz_checks`
    -- stood here from the beginning and nothing ever incremented it.
    --
    -- Wiring it needs the tenant at the moment of the decision, and that is
    -- exactly where we do not have it: `authorize()` answers without resolving
    -- an org, and fetching one would add a query to the hot path of every
    -- authorized read in order to populate a counter. Metering only the ALLOWS,
    -- where the org is already in hand, would give a numerator that silently
    -- omits denials -- useless for the one ratio it was wanted for.
    --
    -- The audit trail already carries every decision WITH its tenant, and since
    -- 0.31.0 it can be read over a half-open time window. So "decisions per
    -- delivered read" is a query -- decisions from `audit_event`, deliveries
    -- from `file_reads` below -- over a recent window, which is all an analysis
    -- needs and does not care that retention trims older rows.
    --
    -- A weaker second measurement of something already measured exactly is not
    -- coverage, it is a number that can disagree with the record.

    file_reads      bigint NOT NULL DEFAULT 0,
    file_writes     bigint NOT NULL DEFAULT 0,

    -- A FLOW, NOT A STOCK, and it was called `bytes_stored` until 0.33.0. It
    -- accumulates bytes WRITTEN that day; it is not bytes held. Read as a level
    -- it would report a rate as though it were a quantity, and the one use this
    -- table has is pricing arithmetic, where that error is a wrong invoice.
    -- Bytes currently held is a SUM over `file.size_bytes`, not a row here.
    bytes_written   bigint NOT NULL DEFAULT 0,

    bytes_egressed  bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (org_id, day)
);

-- Distinct actors who owned or accessed a file on a given day. `usage_daily`
-- tells you how much work happened; this tells you how many distinct people it
-- was spread across, which is the quantity authorization load actually tracks.
-- The primary key makes it idempotent: one row per actor per day, however many
-- files that actor touches.
CREATE TABLE file_owning_user_daily (
    org_id          uuid NOT NULL REFERENCES org(id) ON DELETE CASCADE,
    day             date NOT NULL,
    actor_id        uuid NOT NULL REFERENCES actor(id) ON DELETE CASCADE,
    PRIMARY KEY (org_id, day, actor_id)
);

-- One random identifier for this deployment, for the local usage report
-- (`buildUsageReport()`, `filelayer usage-report`). Written by the first report,
-- never by anything else, and linked to nothing: no org, no actor, no host. Its
-- only purpose is to let two reports from the same deployment, weeks apart, be
-- recognised as one deployment by whoever the adopter chooses to send them to.
-- One row at most, enforced by the unique index on a constant. Deleting the row
-- is allowed and is how an operator gives the deployment a new identity.
CREATE TABLE filelayer_install (
    id          uuid PRIMARY KEY,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX filelayer_install_one_row ON filelayer_install ((1));

-- -----------------------------------------------------------------------------
-- THE STAMP, LAST
-- -----------------------------------------------------------------------------
--
-- Deliberately the final statement in this file. If anything above it fails,
-- there is no version row, and `schemaStatus()` reports "tables present, no
-- version" -- which is true -- rather than a version the database never
-- reached.
--
-- ONE ROW, NOT TEN. A database created from this file never ran migrations 1
-- through 9, and writing nine rows with invented `applied_at` timestamps would
-- be a fabricated history in a table whose whole purpose is to be believed. The
-- note says which it is.
INSERT INTO filelayer_schema_version (version, introduced_in, note) VALUES
    (17, '0.38.0', 'created whole from schema.sql at this version; migrations 1-16 were never run against this database because it never held an earlier schema');
