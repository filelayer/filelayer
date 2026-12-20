// The 1.0 schema, in its own Postgres schema "filelayer" so it never meets the app's tables.
// Tables follow the data-model decision record; collection and job exist from the start and A1
// does not use them yet. Every row carries project_id, and the tables that hang off a file
// reference it by (workspace_id, id), so a version, an upload or a grant cannot belong to a
// different workspace than its file.
export interface Queryable {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

export const SCHEMA_VERSION = 7;

/**
 * Every schema version, the oldest code that can work with a database at it (minReader), and what
 * it changed (N318). A version that only adds -- a table (with its row-security policy), a column
 * that may be null or has a default the old code never needs to write, an index -- keeps minReader
 * where it was. Anything else raises it to its own version: removing or renaming, NOT NULL without
 * a default, a CHECK, policy or trigger the old code could break, a new VALUE in a column the old
 * code reads (a state, an audit action) unless a test shows the old code tolerates it, or changing
 * what a value means. Such a change goes in two versions: one adds and the code moves to it, the
 * next removes. Permissions: grants are per table and Managed repeats them after each migration,
 * except the maintenance role's per-column grants on audit_retention_seen and project, which a new
 * column there needs in its own migration; a new table needs its row-security policy.
 * Versions 1 to 6 were never checked for this, so each reads as its own.
 */
export const SCHEMA_HISTORY: ReadonlyArray<{ version: number; minReader: number; change: string }> = [
  { version: 1, minReader: 1, change: 'the first schema' },
  { version: 2, minReader: 2, change: 'not recorded as additive' },
  { version: 3, minReader: 3, change: 'not recorded as additive' },
  { version: 4, minReader: 4, change: 'not recorded as additive (Managed production, 13 December 2026)' },
  { version: 5, minReader: 5, change: 'not recorded as additive (filelayer 1.0.0-alpha.3)' },
  { version: 6, minReader: 6, change: 'not recorded as additive (Managed staging)' },
  { version: 7, minReader: 6, change: 'file_version.delete_tried_at and schema_version.min_reader, both nullable (N315, N318); the trash.empty audit action, which the code at 6 (c22d6b4) reads and tolerates in audit.list and audit.export, run against it on 20 December 2026' },
];

/** The oldest code that can work with a database at this version: the highest minReader up to it, so it never goes down. */
export const MIN_READER = Math.max(...SCHEMA_HISTORY.filter((h) => h.version <= SCHEMA_VERSION).map((h) => h.minReader));

/** The tables whose rows belong to one project: every one carries project_id (project itself, its id). */
export const PROJECT_TABLES = ['project', 'workspace', 'actor', 'membership', 'storage_location', 'collection', 'file', 'file_version', 'upload_session', 'grant', 'audit_event', 'job', 'audit_retention_seen', 'project_secret'] as const;

/**
 * The project a Managed request runs as, set with set_config(..., true) inside its transaction.
 * NULLIF: once a transaction that set it ends, the connection reads '' (not NULL), and ''::uuid
 * would be an error where no rows is meant.
 */
export const CURRENT_PROJECT = "NULLIF(current_setting('filelayer.project', true), '')::uuid";

// Row security, the second layer for Managed (M1). The owner of the tables (self-hosted, and the
// migration in Managed) is not subject to it: nothing changes for a self-hosted app. A role that
// is neither owner nor BYPASSRLS sees and writes only the rows of the project its transaction set.
const ROW_SECURITY_SQL = PROJECT_TABLES.map((t) => {
  const table = `filelayer.${t === 'grant' ? '"grant"' : t}`;
  const column = t === 'project' ? 'id' : 'project_id';
  return `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = '${t}' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON ${table} FOR ALL USING (${column} = ${CURRENT_PROJECT}) WITH CHECK (${column} = ${CURRENT_PROJECT}); END IF; END $$;
`;
}).join('');

export const SCHEMA_SQL = `
CREATE SCHEMA IF NOT EXISTS filelayer;

CREATE TABLE IF NOT EXISTS filelayer.schema_version (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
-- 7: the oldest code that can work with the database as this version leaves it (N318). Null, as
-- code before 7 writes its row, means the version itself.
ALTER TABLE filelayer.schema_version ADD COLUMN IF NOT EXISTS min_reader integer;

CREATE TABLE IF NOT EXISTS filelayer.project (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Managed: the region the project lives in, an id from the service's list of regions (no fixed
-- set here). Self-hosted leaves it empty.
ALTER TABLE filelayer.project ADD COLUMN IF NOT EXISTS region text;

CREATE TABLE IF NOT EXISTS filelayer.workspace (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES filelayer.project(id),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, external_id),
  UNIQUE (project_id, id)
);

CREATE TABLE IF NOT EXISTS filelayer.actor (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES filelayer.project(id),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 255),
  -- 'agent': an agent acting under a delegated permission (not used in A1). An agent's id never
  -- collides with a user's: the identity is (project, kind, external id).
  kind text NOT NULL DEFAULT 'user' CONSTRAINT actor_kind CHECK (kind IN ('user', 'system', 'agent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT actor_identity UNIQUE (project_id, kind, external_id)
);
-- Schema 3 and earlier: the same constraints under the names Postgres gave them.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'filelayer.actor'::regclass AND conname = 'actor_kind') THEN ALTER TABLE filelayer.actor DROP CONSTRAINT IF EXISTS actor_kind_check; ALTER TABLE filelayer.actor ADD CONSTRAINT actor_kind CHECK (kind IN ('user', 'system', 'agent')); END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'filelayer.actor'::regclass AND conname = 'actor_identity') THEN ALTER TABLE filelayer.actor DROP CONSTRAINT IF EXISTS actor_project_id_external_id_key; ALTER TABLE filelayer.actor ADD CONSTRAINT actor_identity UNIQUE (project_id, kind, external_id); END IF; END $$;

-- What the application last asserted. A row is the role; no row means "not a member".
CREATE TABLE IF NOT EXISTS filelayer.membership (
  workspace_id uuid NOT NULL REFERENCES filelayer.workspace(id),
  actor_id uuid NOT NULL REFERENCES filelayer.actor(id),
  project_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('viewer', 'member', 'admin', 'owner')),
  source text NOT NULL DEFAULT 'asserted' CHECK (source IN ('asserted', 'legacy')),
  asserted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, actor_id)
);

CREATE TABLE IF NOT EXISTS filelayer.storage_location (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES filelayer.project(id),
  workspace_id uuid REFERENCES filelayer.workspace(id),
  provider text NOT NULL,
  bucket text,
  key_prefix text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'read_only', 'retired')),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS filelayer.collection (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES filelayer.workspace(id),
  parent_id uuid REFERENCES filelayer.collection(id),
  path uuid[] NOT NULL DEFAULT '{}',
  name text NOT NULL,
  created_by uuid REFERENCES filelayer.actor(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  trashed_at timestamptz,
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS filelayer.file (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  workspace_id uuid NOT NULL REFERENCES filelayer.workspace(id),
  collection_id uuid,
  owner_id uuid REFERENCES filelayer.actor(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  state text NOT NULL CHECK (state IN ('uploading', 'ready', 'trashed', 'purged')),
  current_version_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}',
  retain_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  trashed_at timestamptz,
  trashed_by uuid REFERENCES filelayer.actor(id),
  purge_after timestamptz,
  purged_at timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, collection_id) REFERENCES filelayer.collection(workspace_id, id),
  CHECK ((current_version_id IS NULL) = (state IN ('uploading', 'purged')))
);
CREATE INDEX IF NOT EXISTS file_list ON filelayer.file (workspace_id, state, id DESC);

CREATE TABLE IF NOT EXISTS filelayer.file_version (
  id uuid PRIMARY KEY,
  file_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number >= 1),
  storage_location_id uuid NOT NULL REFERENCES filelayer.storage_location(id),
  storage_key text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  content_type text NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'ready', 'purged')),
  created_by uuid REFERENCES filelayer.actor(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  purged_at timestamptz,
  UNIQUE (file_id, number),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, file_id) REFERENCES filelayer.file(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS filelayer.upload_session (
  id uuid PRIMARY KEY,
  file_id uuid NOT NULL,
  version_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  actor_id uuid NOT NULL REFERENCES filelayer.actor(id),
  strategy text NOT NULL CHECK (strategy IN ('single', 'multipart')),
  declared_size bigint NOT NULL CHECK (declared_size >= 0),
  declared_content_type text NOT NULL,
  requested_access text NOT NULL CHECK (requested_access IN ('private', 'workspace', 'public')),
  part_size bigint,
  part_count integer,
  store_upload_id text,
  state text NOT NULL CHECK (state IN ('open', 'completing', 'completed', 'aborted', 'expired')),
  idempotency_key text,
  request_hash text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  FOREIGN KEY (workspace_id, file_id) REFERENCES filelayer.file(workspace_id, id),
  FOREIGN KEY (workspace_id, version_id) REFERENCES filelayer.file_version(workspace_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS upload_idempotency ON filelayer.upload_session (workspace_id, actor_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS filelayer."grant" (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  file_id uuid,
  collection_id uuid,
  parent_grant_id uuid REFERENCES filelayer."grant"(id),
  subject_type text NOT NULL CHECK (subject_type IN ('actor', 'workspace', 'role', 'link', 'anonymous')),
  subject_actor_id uuid REFERENCES filelayer.actor(id),
  subject_workspace_id uuid REFERENCES filelayer.workspace(id),
  subject_min_role text,
  capabilities text[] NOT NULL,
  secret_hash text UNIQUE,
  expires_at timestamptz,
  max_downloads integer CHECK (max_downloads IS NULL OR max_downloads >= 1),
  download_count integer NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  revoke_reason text,
  created_by uuid REFERENCES filelayer.actor(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text,
  request_hash text,
  -- Named, so a later migration that adds a target (a label, an owner) replaces them by name.
  CONSTRAINT grant_target CHECK ((file_id IS NULL) <> (collection_id IS NULL)),
  CONSTRAINT grant_downloads CHECK (max_downloads IS NULL OR download_count <= max_downloads),
  CONSTRAINT grant_link_secret CHECK ((subject_type = 'link') = (secret_hash IS NOT NULL)),
  FOREIGN KEY (workspace_id, file_id) REFERENCES filelayer.file(workspace_id, id),
  FOREIGN KEY (workspace_id, collection_id) REFERENCES filelayer.collection(workspace_id, id)
);
CREATE INDEX IF NOT EXISTS grant_file ON filelayer."grant" (file_id) WHERE revoked_at IS NULL;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'filelayer."grant"'::regclass AND conname = 'grant_target') THEN ALTER TABLE filelayer."grant" DROP CONSTRAINT IF EXISTS grant_check, DROP CONSTRAINT IF EXISTS grant_check1, DROP CONSTRAINT IF EXISTS grant_check2; ALTER TABLE filelayer."grant" ADD CONSTRAINT grant_target CHECK ((file_id IS NULL) <> (collection_id IS NULL)), ADD CONSTRAINT grant_downloads CHECK (max_downloads IS NULL OR download_count <= max_downloads), ADD CONSTRAINT grant_link_secret CHECK ((subject_type = 'link') = (secret_hash IS NOT NULL)); END IF; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS grant_idempotency ON filelayer."grant" (workspace_id, created_by, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS filelayer.audit_event (
  id bigserial PRIMARY KEY,
  project_id uuid NOT NULL,
  workspace_id uuid REFERENCES filelayer.workspace(id),
  actor_id uuid REFERENCES filelayer.actor(id),
  action text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('allow', 'deny')),
  reason text,
  file_id uuid,
  grant_id uuid,
  upload_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  format smallint NOT NULL DEFAULT 2
);
CREATE INDEX IF NOT EXISTS audit_workspace ON filelayer.audit_event (workspace_id, id);
-- Schema 5: the request each row came from, to match it with the app's logs.
ALTER TABLE filelayer.audit_event ADD COLUMN IF NOT EXISTS request_id text;
-- Schema 6: when the database recorded the row, by its own clock. Retention cuts by this, never by
-- occurred_at, which a refusal written after its request takes from the process.
ALTER TABLE filelayer.audit_event ADD COLUMN IF NOT EXISTS recorded_at timestamptz NOT NULL DEFAULT now();
-- An attempt on this workspace's file by someone of another workspace (AU-3): no actor, no origin.
ALTER TABLE filelayer.audit_event ADD COLUMN IF NOT EXISTS external boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS audit_recorded ON filelayer.audit_event (project_id, recorded_at);
-- Every auditRetention value a process ran with, and when it last did: a shorter one applies only
-- once no longer one was seen in the last 7 days. 'none' is null, keep everything.
CREATE TABLE IF NOT EXISTS filelayer.audit_retention_seen (
  project_id uuid NOT NULL,
  value text NOT NULL,
  last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, value)
);
-- A random key per project, made by the first core that needs it: the opaque ids and cursors of
-- audit.list are derived from it, so they are stable across restarts and signing key rotations.
CREATE TABLE IF NOT EXISTS filelayer.project_secret (
  project_id uuid PRIMARY KEY,
  audit_key text NOT NULL
);
-- A seen retention value only moves forward in time (AB-2): pulling last_seen back, or renaming the
-- value, would let a shorter window apply before its week. One line: the schema is split at ';' + newline.
CREATE OR REPLACE FUNCTION filelayer.audit_retention_seen_forward() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.project_id <> OLD.project_id OR NEW.value <> OLD.value OR NEW.last_seen < OLD.last_seen THEN RAISE EXCEPTION 'filelayer: audit_retention_seen only moves last_seen forward'; END IF; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS audit_retention_seen_forward ON filelayer.audit_retention_seen;
CREATE TRIGGER audit_retention_seen_forward BEFORE UPDATE ON filelayer.audit_retention_seen FOR EACH ROW EXECUTE FUNCTION filelayer.audit_retention_seen_forward();

CREATE TABLE IF NOT EXISTS filelayer.job (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  workspace_id uuid,
  kind text NOT NULL CHECK (kind IN ('purge_file', 'close_upload', 'collect_orphans')),
  file_id uuid,
  upload_id uuid,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- 7: when jobs.run last asked the store to delete a purged file's bytes (N315). A refused delete
-- goes to the back of the queue instead of taking the first places on every run.
ALTER TABLE filelayer.file_version ADD COLUMN IF NOT EXISTS delete_tried_at timestamptz;

${ROW_SECURITY_SQL}
INSERT INTO filelayer.schema_version (version, min_reader) VALUES (${SCHEMA_VERSION}, ${MIN_READER}) ON CONFLICT (version) DO UPDATE SET min_reader = EXCLUDED.min_reader;
`;

/**
 * Grants for Managed, run by the service's deploy as the tables' owner after every migrate(), so a
 * table a migration adds is granted (and checked: no table the app can write lacks a policy). The app
 * role reads and writes the filelayer tables, under row security. The maintenance role (the jobs
 * loop over projects, account deletion) can only list project ids; it does the work itself as the
 * app role with each project set.
 */
export function managedGrantsSql(appRole: string, maintenanceRole: string): string[] {
  for (const r of [appRole, maintenanceRole]) if (!/^[a-z_][a-z0-9_]*$/.test(r)) throw new Error(`filelayer: role name ${JSON.stringify(r)} is not a plain identifier`);
  return [
    `GRANT USAGE ON SCHEMA filelayer TO ${appRole}, ${maintenanceRole}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA filelayer TO ${appRole}`,
    // schema_version has no project and no policy: the app may read it (ready() checks it), never write it (N43).
    `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON filelayer.schema_version FROM ${appRole}`,
    // The audit trail is append-only for the app: a fault in the core, or anyone with this role, can add rows, never change or remove them.
    `REVOKE UPDATE, DELETE, TRUNCATE ON filelayer.audit_event FROM ${appRole}`,
    // AB-2: the key behind audit.list's ids is written once; the retention values seen are added and
    // renewed (last_seen, forward only by trigger), never removed: else a shorter window skips its week.
    `REVOKE UPDATE, DELETE, TRUNCATE ON filelayer.project_secret FROM ${appRole}`,
    `REVOKE UPDATE, DELETE, TRUNCATE ON filelayer.audit_retention_seen FROM ${appRole}`,
    `GRANT UPDATE (last_seen) ON filelayer.audit_retention_seen TO ${appRole}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA filelayer TO ${appRole}`,
    `GRANT SELECT (id) ON filelayer.project TO ${maintenanceRole}`,
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'project' AND policyname = 'filelayer_maintenance') THEN CREATE POLICY filelayer_maintenance ON filelayer.project FOR SELECT TO ${maintenanceRole} USING (true); END IF; END $$`,
  ];
}

/** Applies the schema when it is not there. Idempotent. */
/** The schema version the database has, or null when Filelayer's tables are not there. */
export async function schemaVersion(db: Queryable): Promise<number | null> {
  // Two queries: Postgres resolves every table a statement names, even in a branch it never takes.
  const exists = await db.query<{ ok: boolean }>(`SELECT to_regclass('filelayer.schema_version') IS NOT NULL AS ok`);
  if (!exists.rows[0]?.ok) return null;
  const r = await db.query<{ version: number | null }>('SELECT max(version) AS version FROM filelayer.schema_version');
  return r.rows[0]?.version ?? null;
}

/**
 * What code at codeVersion may do with this database (N318). The newest row decides: its min_reader
 * already accounts for every version before it, so a database that skipped versions is judged right.
 */
export async function schemaVerdict(db: Queryable, codeVersion: number = SCHEMA_VERSION): Promise<
  { kind: 'none' } | { kind: 'same' } | { kind: 'older'; version: number } | { kind: 'newer'; version: number; minReader: number; compatible: boolean }> {
  const version = await schemaVersion(db);
  if (version === null) return { kind: 'none' };
  if (version === codeVersion) return { kind: 'same' };
  if (version < codeVersion) return { kind: 'older', version };
  const hasColumn = (await db.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'filelayer' AND table_name = 'schema_version' AND column_name = 'min_reader') AS ok`)).rows[0]?.ok;
  const row = hasColumn
    ? (await db.query<{ min_reader: number | null }>('SELECT min_reader FROM filelayer.schema_version WHERE version = $1', [version])).rows[0]
    : undefined;
  const minReader = row?.min_reader ?? version;
  return { kind: 'newer', version, minReader, compatible: minReader <= codeVersion };
}

/** The refusal for a database newer than this code that does not accept it. */
export function newerSchemaMessage(version: number, minReader: number, codeVersion: number = SCHEMA_VERSION): string {
  return `filelayer: the database schema is at ${version}, which needs code for schema ${minReader} or later, and this version is for ${codeVersion}. Deploy a newer version of filelayer; this one changes nothing in the database.`;
}

/**
 * Applies the schema when it is not there or is older. Idempotent. A database NEWER than this code
 * is never touched: if it accepts this code it is used as it is, and this says so once; if not,
 * it is refused (N318).
 */
export async function ensureSchema(db: Queryable, codeVersion: number = SCHEMA_VERSION): Promise<void> {
  const v = await schemaVerdict(db, codeVersion);
  if (v.kind === 'same') return;
  if (v.kind === 'newer') {
    if (!v.compatible) throw new Error(newerSchemaMessage(v.version, v.minReader, codeVersion));
    console.warn(`[filelayer] the database schema is at ${v.version}, newer than this code's ${codeVersion}, and accepts it: left as it is.`);
    return;
  }
  for (const statement of SCHEMA_SQL.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    await db.query(statement);
  }
}
