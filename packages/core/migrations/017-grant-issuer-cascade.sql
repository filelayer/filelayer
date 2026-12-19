-- =============================================================================
-- 017 — a grant goes when the actor who issued it is deleted
-- =============================================================================
--
-- Schema version 16 -> 17. Introduced in 0.38.0.
--
-- Run this inside a transaction. One foreign key changes its ON DELETE action,
-- and one index is added so that the cascade finds an actor's grants without
-- reading the whole table.
--
-- WHAT IT COSTS WHILE IT RUNS. Dropping and re-adding the key takes an ACCESS
-- EXCLUSIVE lock on file_grant until COMMIT, and re-adding it reads every row to
-- check it; the index is then built under that same lock. No row is changed.
-- Measured once, on one laptop, with PostgreSQL 17 and 1,000,000 grants:
-- 0.7 s for the key and 1.0 s for the index, so file_grant was locked for
-- about 2 s. Your hardware and table will differ: time it on a copy of your
-- database before you run it on the real one. Adding the key NOT VALID and
-- validating it in a second transaction would shorten the lock by about 0.4 s
-- per million, and is not done here: the drop needs the same lock anyway, and
-- the index build holds it longer.
--
-- -----------------------------------------------------------------------------
-- WHAT IT CHANGES
-- -----------------------------------------------------------------------------
--
-- `file_grant.created_by` was `ON DELETE SET NULL (created_by)`. A grant with
-- no `created_by` is one the control plane issued, and liveness does not ask
-- whether its issuer is still there, so deleting an actor's row left every
-- grant that actor had issued live -- including the ones `softDeleteActor()`
-- had suspended. It is now `ON DELETE CASCADE`: deleting the row deletes the
-- grants that actor issued, and `parent_grant_id`'s own cascade takes the
-- grants delegated below them.
--
-- WHAT IT DOES NOT CHANGE: a database where an actor row was already deleted.
-- Those grants already have `created_by` NULL and stay live. MIGRATIONS.md
-- entry 17 has the query that finds them, using the audit events that recorded
-- who issued each one. Run it after this file.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    fk text;
BEGIN
    -- Asked first: a database created whole from schema.sql at 17 has no row
    -- for 16, and "apply the outstanding migrations" would send its owner
    -- looking for migrations that do not exist.
    IF EXISTS (SELECT 1 FROM filelayer_schema_version WHERE version >= 17) THEN
        RAISE EXCEPTION
            'filelayer migration 017 is already applied: filelayer_schema_version has version 17. Nothing to do.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM filelayer_schema_version WHERE version = 16) THEN
        RAISE EXCEPTION
            'filelayer migration 017: this database is not at schema version 16. Apply the outstanding migrations first; schemaStatus(db) lists them.'
            USING ERRCODE = 'undefined_object';
    END IF;

    SELECT c.conname INTO fk
      FROM pg_constraint c
     WHERE c.conrelid = 'file_grant'::regclass
       AND c.contype = 'f'
       AND c.confrelid = 'actor'::regclass
       AND c.conkey = ARRAY[
             (SELECT attnum FROM pg_attribute WHERE attrelid = 'file_grant'::regclass AND attname = 'created_by'),
             (SELECT attnum FROM pg_attribute WHERE attrelid = 'file_grant'::regclass AND attname = 'project_id')
           ]::int2[];
    IF fk IS NULL THEN
        RAISE EXCEPTION
            'filelayer migration 017: file_grant has no foreign key (created_by, project_id) -> actor. This database does not have the 0.37 schema; do not apply this file to it.';
    END IF;

    EXECUTE format('ALTER TABLE file_grant DROP CONSTRAINT %I', fk);
    EXECUTE format(
        'ALTER TABLE file_grant ADD CONSTRAINT %I FOREIGN KEY (created_by, project_id) REFERENCES actor (id, project_id) ON DELETE CASCADE',
        fk);
END;
$$;

CREATE INDEX grant_created_by_idx ON file_grant (created_by, project_id) WHERE created_by IS NOT NULL;

INSERT INTO filelayer_schema_version (version, introduced_in, note) VALUES
    (17, '0.38.0', 'file_grant.created_by is ON DELETE CASCADE: deleting an actor deletes the grants that actor issued')
ON CONFLICT (version) DO NOTHING;

COMMIT;
