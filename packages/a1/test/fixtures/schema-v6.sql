-- Filelayer schema version 6, exactly as SCHEMA_SQL in packages/a1/src/schema.ts at c22d6b4e854a7e4a29a4faa832c5216df8077af1.
-- Written once to test migrating from it; never edited.

CREATE SCHEMA IF NOT EXISTS filelayer;

CREATE TABLE IF NOT EXISTS filelayer.schema_version (
  version integer PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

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

ALTER TABLE filelayer.project ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'project' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.project FOR ALL USING (id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.workspace ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'workspace' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.workspace FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.actor ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'actor' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.actor FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.membership ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'membership' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.membership FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.storage_location ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'storage_location' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.storage_location FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.collection ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'collection' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.collection FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.file ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'file' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.file FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.file_version ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'file_version' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.file_version FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.upload_session ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'upload_session' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.upload_session FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer."grant" ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'grant' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer."grant" FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.audit_event ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'audit_event' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.audit_event FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.job ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'job' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.job FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.audit_retention_seen ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'audit_retention_seen' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.audit_retention_seen FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;
ALTER TABLE filelayer.project_secret ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'filelayer' AND tablename = 'project_secret' AND policyname = 'filelayer_project') THEN CREATE POLICY filelayer_project ON filelayer.project_secret FOR ALL USING (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid) WITH CHECK (project_id = NULLIF(current_setting('filelayer.project', true), '')::uuid); END IF; END $$;

INSERT INTO filelayer.schema_version (version) VALUES (6) ON CONFLICT DO NOTHING;
