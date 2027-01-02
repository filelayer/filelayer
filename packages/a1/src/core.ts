// The self-hosted core of slice A1. Every operation of the spec, as an in-process call.
// The rules it implements are the spec's (conventions.roles, conventions.refusals); the names,
// inputs and outputs are generated from it. Nothing here decides who is a member: the app says so
// on every call, through the actor.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ROUTES, type ActorContext, type AuditEvent, type AuditExportEvent, type FileObject, type Settings, type Share, type Upload, type Access, type Role, type SignedRequest } from './generated/api.ts';
import { FilelayerError } from './errors.ts';
import { decodeId, encodeId, uuidv7 } from './ids.ts';
import { ensureSchema, schemaVerdict, newerSchemaMessage, SCHEMA_VERSION, type Queryable } from './schema.ts';
import type { ProjectScopedDatabase } from './project-scope.ts';
import { inTransaction, type Database } from './db.ts';
import { instrument } from './timing.ts';
import { resolveSettings, seconds, type ResolvedSettings } from './settings.ts';
import { TooLarge, UploadGone, signs, type ByteRange, type StorageAdapter, type UploadedPart } from './storage.ts';
import { withS3CleanupBudget } from './storage-timeout.ts';
import { checkPart } from './validate.ts';

/** Create or update Filelayer's tables, in schema "filelayer". Run it at deploy time with migrations: 'deploy'. */
export async function migrate(database: Database): Promise<void> {
  await ensureSchema(database);
  await database.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [SELF_HOSTED_PROJECT]);
}

/** D167: what fileAccess is asked. The file as the app knows it, never its storage key. */
export type FileAccessAction = 'read' | 'download' | 'share' | 'manage';
export interface FileAccessQuery {
  actor: { user: string; workspace: string; role: Role | null } | null;
  action: FileAccessAction;
  file: { id: string; workspace: string; uploadedBy: string | null; access: 'private' | 'workspace' | 'public'; name: string; contentType: string; metadata: Record<string, unknown> };
}
/** true allows; anything else, a throw, or no answer in time denies. It can only take access away. */
export type FileAccess = (query: FileAccessQuery) => boolean | { allow: false; reason: string } | Promise<boolean | { allow: false; reason: string }>;

export interface CoreOptions {
  database: Database;
  /** D167: the app's own rule per file, asked after Filelayer's rules allow. Self-hosted only. */
  fileAccess?: FileAccess;
  /** How long fileAccess may take, in ms: 100 to 10000, default 2000. Past it, the access is denied. */
  fileAccessTimeoutMs?: number;
  /** The project this core serves. Self-hosted, the one fixed project; Managed, one core per project. */
  projectId?: string;
  /** Managed: the plan's audit window in days. The window in force is the shorter of it and auditRetention, never under 30. */
  auditRetentionCapDays?: number;
  /**
   * Managed, for the service's own cores (the jobs cron): false and this core never records the
   * auditRetention it runs with, nor writes an audit.retention event, in ready() or jobs.run; it reads
   * the values the app's cores recorded and applies their window. A core built without settings
   * would otherwise record 'none' on every run, keep the project's whole trail, and show the customer
   * a change nobody made (N300). Default true.
   */
  noteRetention?: boolean;
  /**
   * Managed: the region of this core's database and bucket, an id from the service's list (any
   * lower-case id; no fixed set). The project must already exist there with this region; the core
   * never creates it, and its tokens are refused by a core of another region.
   */
  region?: string;
  /**
   * Managed: deliveries go to https://<project>.<domain>/<token>/<name>, served by the content
   * Worker (design, section 12), instead of a URL signed by the bucket. Needs region.
   */
  delivery?: ContentDelivery;
  storage: StorageAdapter;
  /** The URL people reach the app at. Upload, download and share URLs are built on it. */
  publicUrl: string;
  /** The origins whose pages may change things through the handler. Default: publicUrl's origin. */
  allowedOrigins?: string[];
  /** Where the handler is mounted. */
  mount?: string;
  settings?: Settings;
  /**
   * Signs the short-lived upload and download tokens. A string, or { current, keys } to rotate
   * without breaking the URLs in flight: sign with current, accept any key listed. Default: random
   * per process.
   */
  signingSecret?: SigningSecret;
  /**
   * auto: create or update Filelayer's tables on first use (the default, for a single app server).
   * deploy: never touch the schema at run time; migrate() runs at deploy. A database at an older
   * version is refused, and one at a newer version too unless that version says it can work with
   * this code (serverless, several instances, Managed).
   */
  migrations?: 'auto' | 'deploy';
}

const SELF_HOSTED_PROJECT = '00000000-0000-7000-8000-000000000001';

/** A region id: an entry of the service's list, never a fixed set in the code or the spec. */
export const REGION_ID = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;
const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
const BASE32 = '0123456789abcdefghjkmnpqrstvwxyz';
export const AUDIT_RETENTION_MIN_DAYS = 30;

interface AuditRow {
  id: string;
  occurred_at: Date;
  action: string;
  decision: 'allow' | 'deny';
  reason: string | null;
  file_id: string | null;
  grant_id: string | null;
  upload_id: string | null;
  request_id: string | null;
  actor_ext: string | null;
  grant_file_id?: string | null;
  upload_file_id?: string | null;
  external?: boolean;
}
const SINGLE_UPLOAD_HOURS = 1;
export const MULTIPART_UPLOAD_HOURS = 24;
/** How long to wait before asking the store a second time about an upload it said it does not hold. */
const STORE_RETRY_MS = 300;
// An open store upload counts as an orphan only once it is older than the longest an upload can
// live, plus one more day, so jobs.run never aborts an upload that could still complete.
export const ORPHAN_AGE_DEFAULT_SECONDS = (MULTIPART_UPLOAD_HOURS + 24) * 3600;

/** Rows a jobs.run step claims per transaction: short enough that a transaction never holds rows long. */
/** N275. What a purged file keeps of the people who touched it, and of its name: nothing. The name
 *  becomes PURGED_NAME (the column must hold 1 to 255 characters), the metadata is emptied, and the
 *  owner, who trashed it, who made each version, who made or holds each grant, and its upload
 *  sessions' idempotency keys are dropped. The audit trail keeps only ids, and the actor row, the person's identity, stays while
 *  anything else of theirs uses it (account deletion is a separate procedure). */
export const PURGED_NAME = 'purged';
const FORGET_FILE = `name = '${PURGED_NAME}', metadata = '{}', owner_id = NULL, trashed_by = NULL`;
/** A purged file that FORGET_FILE has not cleaned (one purged before 1.0.0-alpha.4). Only the file's
 *  own columns: FORGET_FILE and forgetPeople run in one statement, so a file whose columns are clean
 *  has clean versions, shares and sessions too, and a check of those tables (two have no index on
 *  file_id) would run over every purged file on every call. */
const STILL_NAMES = `(name <> '${PURGED_NAME}' OR metadata <> '{}'::jsonb OR owner_id IS NOT NULL OR trashed_by IS NOT NULL)`;
/** An upload session keeps its row, so uploads.get still answers expired and a late complete
 *  upload_expired; it loses the caller's idempotency key and the hash of the request. Its actor_id
 *  stays, an id like the audit trail's. */
const FORGET_SESSION = `idempotency_key = NULL, request_hash = NULL`;
/** CTE clauses that forget the people of the files in `cte` (a CTE returning id). With `sessions`, the
 *  file's upload sessions too; the expire path, which is closing them in that statement, does it there. */
function forgetPeople(cte: string, sessions = true): string {
  return [
    `g AS (UPDATE filelayer."grant" SET revoked_at = COALESCE(revoked_at, now()), revoke_reason = CASE WHEN revoked_at IS NULL THEN 'file_purged' ELSE revoke_reason END,
             subject_actor_id = NULL, created_by = NULL, idempotency_key = NULL, request_hash = NULL WHERE file_id IN (SELECT id FROM ${cte}))`,
    `v AS (UPDATE filelayer.file_version SET created_by = NULL WHERE file_id IN (SELECT id FROM ${cte}))`,
    ...(sessions ? [`s AS (UPDATE filelayer.upload_session SET ${FORGET_SESSION} WHERE file_id IN (SELECT id FROM ${cte}))`] : []),
  ].join(',\n           ');
}
const JOBS_BATCH = 25;

/** What jobs.run did, as counts: no names, no keys. */
export interface JobsResult {
  /** Trashed files made purged (their bytes follow). */
  purged: number;
  /** Uploads closed because they expired open. */
  expired: number;
  /** Store uploads aborted with no upload behind them (signing stores). */
  orphans: number;
  /** Audit events removed past auditRetention (self-hosted). */
  audit: number;
  /** Purged files whose bytes this call removed from the store (a purge in an earlier call included). */
  bytesRemoved: number;
  /** Store calls that failed; their rows stay for the next run. */
  storeFailures: number;
  /**
   * True when a step made progress and stopped at limit or maxMs with overdue work left: call again. A
   * delete the store keeps refusing does not make it true, so a loop on it can stop with some bytes
   * still waiting behind refused ones; the next scheduled run removes them, and oldestPendingAt shows
   * them. With dryRun, whether more than limit is due.
   */
  more: boolean;
  /** When the oldest overdue work still there fell due (RFC 3339), or null. */
  oldestPendingAt: string | null;
}

function jobsOptions(options: unknown): { limit: number; maxMs: number | undefined; dryRun: boolean; sweepOrphans: boolean; orphanAgeSeconds: number | undefined } {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new FilelayerError('invalid_argument', 'The options must be an object.', { param: 'options' });
  const o = options as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!['limit', 'maxMs', 'dryRun', 'sweepOrphans', 'orphanAgeSeconds'].includes(k)) throw new FilelayerError('invalid_argument', `jobs.run has no option ${JSON.stringify(k)}.`, { param: `options.${k}` });
  }
  const whole = (k: string, min: number): number | undefined => {
    const v = o[k];
    if (v === undefined) return undefined;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new FilelayerError('invalid_argument', `${k} must be a whole number, at least ${min}.`, { param: `options.${k}` });
    return v;
  };
  for (const k of ['dryRun', 'sweepOrphans']) {
    if (o[k] !== undefined && typeof o[k] !== 'boolean') throw new FilelayerError('invalid_argument', `${k} must be true or false.`, { param: `options.${k}` });
  }
  return { limit: whole('limit', 1) ?? 100, maxMs: whole('maxMs', 1), dryRun: o['dryRun'] === true, sweepOrphans: o['sweepOrphans'] !== false, orphanAgeSeconds: whole('orphanAgeSeconds', 0) };
}
/** What trash.empty did in one call. marked and bytes are what it MARKED due now, not what is removed yet. */
export interface TrashEmptyResult {
  /** The cutoff: files trashed at or before it. Pass it back unchanged on the next call. */
  before: string;
  marked: number;
  bytes: number;
  /** Trashed before the cutoff, under retention (retain_until in the future): counted, not touched. */
  held: number;
  heldBytes: number;
  /** True while files under this cutoff are left to mark: call again, with the same before. */
  more: boolean;
}

function trashOptions(options: unknown): { limit: number; before: Date | undefined } {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new FilelayerError('invalid_argument', 'The options must be an object, with scope: "project".', { param: 'options' });
  const o = options as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!['scope', 'before', 'limit'].includes(k)) throw new FilelayerError('invalid_argument', `trash.empty has no option ${JSON.stringify(k)}.`, { param: `options.${k}` });
  }
  // The scope is never implied: emptying a whole project must be asked for by name.
  if (o['scope'] !== 'project') throw new FilelayerError('invalid_argument', 'scope must be "project": trash.empty empties the whole project\'s trash, and says so.', { param: 'options.scope' });
  let before: Date | undefined;
  if (o['before'] !== undefined) {
    const v = o['before'];
    before = typeof v === 'string' ? new Date(v) : new Date(NaN);
    if (Number.isNaN(before.getTime())) throw new FilelayerError('invalid_argument', 'before must be the before of an earlier trash.empty result, unchanged.', { param: 'options.before' });
  }
  const l = o['limit'];
  if (l !== undefined && (typeof l !== 'number' || !Number.isInteger(l) || l < 1)) throw new FilelayerError('invalid_argument', 'limit must be a whole number, at least 1.', { param: 'options.limit' });
  return { limit: (l as number | undefined) ?? 1000, before };
}
const SIGNED_PART_MINUTES = 15;
const PART_SIZE = 8 * 1024 * 1024;
const MAX_PARTS = 10_000;
const FIRST_SIGNED_PARTS = 100;
export { normalizeContentType, servesInline } from './content-types.ts';
import { open as unseal, seal, sealKey } from './seal.ts';
import { checkDelivery, contentUrl, CONTENT_TOKEN_MAX_MS, issueContentToken, type ContentDelivery } from './content-token.ts';
import { normalizeContentType, servesInline } from './content-types.ts';

/** Who is asking, resolved: Filelayer's ids, and the role the app asserted (null: not a member). */
export interface Principal {
  projectId: string;
  workspaceId: string;
  actorId: string;
  user: string;
  workspace: string;
  role: Role | null;
}

interface FileRow {
  id: string;
  workspace_id: string;
  owner_id: string | null;
  name: string;
  state: 'uploading' | 'ready' | 'trashed' | 'purged';
  current_version_id: string | null;
  metadata: Record<string, string | number | boolean>;
  retain_until: Date | null;
  created_at: Date;
  updated_at: Date;
  trashed_at: Date | null;
  purge_after: Date | null;
  size_bytes: string | number | null;
  content_type: string | null;
  storage_key: string | null;
  workspace_ext: string;
  owner_ext: string | null;
  access: Access;
}

export interface Meta {
  idempotencyKey?: string;
}

export interface Delivery {
  status: 200 | 206 | 302;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
}

export class Core {
  readonly db: Database;
  readonly storage: StorageAdapter;
  readonly settings: ResolvedSettings;
  readonly #publicUrl: string;
  readonly #allowedOrigins: string[] | undefined;
  readonly #fileAccess: FileAccess | null;
  readonly #fileAccessTimeoutMs: number;
  readonly mount: string;
  readonly projectId: string;
  readonly region: string | null;
  readonly migrations: 'auto' | 'deploy';
  readonly #secrets: Map<string, Buffer>;
  readonly #kid: string;
  #ready: Promise<void> | null = null;
  #locationId: string | null = null;
  #auditKey: Buffer | null = null;
  readonly #auditRetentionCapDays: number | null;
  readonly #noteRetention: boolean;

  /** Set when the database is project-scoped (Managed): every request runs in its transaction. */
  readonly #scoped: ProjectScopedDatabase | null;
  readonly #delivery: { domain: string; kid: string; secret: Buffer } | null;

  /** A URL on the content domain, living min(downloadUrlLifetime, 5 minutes). */
  #contentUrl(key: string, contentType: string, name: string, disposition: string): { url: string; exp: number } {
    const d = this.#delivery!;
    const iat = Date.now();
    const exp = iat + Math.min(seconds(this.settings.downloadUrlLifetime) * 1000, CONTENT_TOKEN_MAX_MS);
    const token = issueContentToken({ p: this.projectId, r: this.region!, key, t: contentType, d: disposition === 'inline' ? 'inline' : 'attachment', n: name, iat, exp }, d.kid, d.secret);
    return { url: contentUrl(d.domain, this.projectId, token), exp };
  }

  constructor(options: CoreOptions) {
    const d = options.database as Partial<ProjectScopedDatabase>;
    this.#scoped = typeof d.run === 'function' && typeof d.projectId === 'string' ? (options.database as ProjectScopedDatabase) : null;
    if (this.#scoped && options.projectId && options.projectId !== this.#scoped.projectId) throw new Error('filelayer: projectId differs from the project the database is scoped to');
    if (this.#scoped && options.migrations !== 'deploy') throw new Error("filelayer: a project-scoped database needs migrations: 'deploy'; its role cannot change the schema");
    this.db = instrument(options.database);
    this.storage = options.storage;
    this.settings = resolveSettings(options.settings);
    this.#publicUrl = (options.publicUrl ?? '').replace(/\/+$/, '');
    this.#allowedOrigins = options.allowedOrigins;
    if (options.fileAccess !== undefined && typeof options.fileAccess !== 'function') throw new FilelayerError('invalid_argument', 'fileAccess is a function from { actor, action, file } to true, false or { allow: false, reason }.', { param: 'fileAccess' });
    const t = options.fileAccessTimeoutMs ?? 2000;
    if (!Number.isInteger(t) || t < 100 || t > 10000) throw new FilelayerError('invalid_argument', 'fileAccessTimeoutMs is a whole number of milliseconds from 100 to 10000.', { param: 'fileAccessTimeoutMs' });
    this.#fileAccess = options.fileAccess ?? null;
    this.#fileAccessTimeoutMs = t;
    this.mount = (options.mount ?? '/api/filelayer').replace(/\/+$/, '');
    this.projectId = this.#scoped?.projectId ?? options.projectId ?? SELF_HOSTED_PROJECT;
    if (options.region !== undefined && !REGION_ID.test(options.region)) throw new Error(`filelayer: region ${JSON.stringify(options.region)} is not a region id (lower-case letters, digits and hyphens)`);
    this.region = options.region ?? null;
    if (options.delivery && !this.region) throw new Error('filelayer: delivery through the content domain needs a region');
    this.#delivery = options.delivery ? checkDelivery(options.delivery) : null;
    this.migrations = options.migrations ?? 'auto';
    ({ keys: this.#secrets, current: this.#kid } = signingKeys(options.signingSecret));
    if (options.auditRetentionCapDays !== undefined && (!Number.isInteger(options.auditRetentionCapDays) || options.auditRetentionCapDays < AUDIT_RETENTION_MIN_DAYS)) throw new Error(`filelayer: auditRetentionCapDays must be a whole number of days, at least ${AUDIT_RETENTION_MIN_DAYS}`);
    this.#auditRetentionCapDays = options.auditRetentionCapDays ?? null;
    this.#noteRetention = options.noteRetention !== false;
  }

  /**
   * The app's public address, for the URLs Filelayer hands out (uploads through the handler, share
   * links, public files). Checked when one is first needed, not at construction, so a framework
   * that loads the setup while it builds (next build) does not need it then. Without it, every
   * operation that needs one fails with config_public_url, a 500; nothing is handed out.
   */
  get publicUrl(): string {
    // Never taken from the request (Host, X-Forwarded-Host, Origin): a forged header must not
    // decide where links point. An http(s) URL with no query or fragment, or nothing is handed out.
    const u = this.#publicUrl;
    if (!u || !URL.canParse(u)) throw new FilelayerError('config_public_url');
    const parsed = new URL(u);
    if (!/^https?:$/.test(parsed.protocol) || parsed.search || parsed.hash || u.includes('?') || u.includes('#')) throw new FilelayerError('config_public_url');
    return u;
  }

  /**
   * The origins whose pages may change things: publicUrl's origin and every allowedOrigins entry,
   * checked on first use like publicUrl (an https origin, or http on localhost, 127.0.0.1 or [::1], with no path, query or fragment, or
   * config_allowed_origins, a 500). null when neither is known (then only Sec-Fetch-Site counts).
   */
  allowedOrigins(): string[] | null {
    let own: string[] = [];
    try { own = [new URL(this.publicUrl).origin]; } catch { /* no publicUrl */ }
    if (this.#allowedOrigins === undefined || this.#allowedOrigins.length === 0) return own.length ? own : null;
    const listed = this.#allowedOrigins.map((raw) => {
      const value = raw.trim().replace(/\/$/, '');
      if (!URL.canParse(value)) throw new FilelayerError('config_allowed_origins');
      const u = new URL(value);
      if (!/^https?:$/.test(u.protocol) || u.pathname !== '/' || u.search || u.hash || value.includes('?') || value.includes('#') || u.username || u.password) throw new FilelayerError('config_allowed_origins');
      // Plain http only for this machine: anywhere else a network in between could forge the page.
      if (u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) throw new FilelayerError('config_allowed_origins');
      return u.origin;
    });
    return [...new Set([...own, ...listed])];
  }

  /** The schema, the project and the default storage location, once. */
  /**
   * Runs fn as one request, with its id on every audit row. With a project-scoped database: one
   * transaction with the project set, and its refusals recorded after it, committed or not.
   */
  async inRequest<T>(fn: () => Promise<T>, requestId?: string): Promise<T> {
    if (!this.#scoped) return requestContext.run({ requestId: requestId ?? null, denials: null }, fn);
    const scoped = this.#scoped;
    const context: RequestContext = { requestId: requestId ?? null, denials: [] };
    try {
      return await requestContext.run(context, () => scoped.run(fn));
    } finally {
      if (context.denials!.length) await this.#recordDenials(context);
    }
  }

  /** The refusals of a request that ended, each once, in a transaction of their own with the project set. */
  async #recordDenials(context: RequestContext): Promise<void> {
    const denials = context.denials!.splice(0);
    try {
      await requestContext.run({ requestId: context.requestId, denials: null }, () => this.#scoped!.run(async () => {
        for (const d of denials) {
          if (d.link) {
            await this.#writeLinkDenial(d.link.workspaceId, d.fileId!, d.grantId!, d.reason, d.at);
            continue;
          }
          if (d.external) {
            await this.#writeExternal(d.action, d.external.fileId, (await this.principal(d.actor)).workspaceId, d.at);
            continue;
          }
          // The request may have created the workspace or the actor, and rolled back: resolve them again.
          const p = await this.principal(d.actor!);
          await this.audit(p, d.action, 'deny', { reason: d.reason, fileId: d.fileId, grantId: d.grantId, uploadId: d.uploadId, at: d.at });
        }
      }));
    } catch (e) {
      // The request's own answer stands; the lost rows are said, never swallowed.
      console.error(`[filelayer] could not record ${denials.length} refusal(s) of request ${context.requestId ?? '(no id)'}: ${(e as Error).message}`);
    }
  }

  /** What the handler awaits before a request's transaction: ready() with a project-scoped database, nothing otherwise. */
  beforeRequest(): Promise<void> {
    return this.#scoped ? this.ready() : Promise.resolve();
  }

  /**
   * With a project-scoped database, ready() runs in a transaction of its own: called first inside
   * a request, a rollback of that request would undo what it wrote while it stays memoized. The
   * handler and jobs.run call it before opening theirs.
   */
  ready(): Promise<void> {
    this.#ready ??= this.inRequest(async () => {
      if (this.#scoped) {
        // Row security binds only a role that neither owns the tables nor bypasses it.
        // Also through membership (R1): a role that can become the owner, a superuser or a
        // BYPASSRLS role is the same as being one.
        const r = (await this.db.query<{ bypass: boolean; owner: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_roles b WHERE (b.rolsuper OR b.rolbypassrls) AND pg_has_role(current_user, b.oid, 'MEMBER')) AS bypass,
                  EXISTS (SELECT 1 FROM pg_tables t WHERE t.schemaname = 'filelayer' AND pg_has_role(current_user, t.tableowner, 'MEMBER')) AS owner
             FROM pg_roles r WHERE r.rolname = current_user`)).rows[0];
        if (!r || r.bypass || r.owner) {
          this.#ready = null;
          throw new Error(`filelayer: a project-scoped database must connect as a role that does not own Filelayer's tables and has neither SUPERUSER nor BYPASSRLS; ${!r ? 'the role was not found' : r.owner ? 'this role owns them' : 'this role bypasses row security'}.`);
        }
      }
      if (this.migrations === 'deploy') {
        // The same version, or a newer one that says it accepts this code (N318): a gradual deploy,
        // or going back, does not stop the processes still on the other side. An older one is refused.
        const v = await schemaVerdict(this.db);
        if (v.kind === 'newer' && !v.compatible) {
          this.#ready = null;
          throw new Error(newerSchemaMessage(v.version, v.minReader));
        }
        if (v.kind === 'none' || v.kind === 'older') {
          this.#ready = null;
          throw new Error(`filelayer: the database schema is at ${v.kind === 'none' ? 'nothing' : v.version} and this version needs ${SCHEMA_VERSION}. With migrations: 'deploy', run migrate(database) at deploy time.`);
        }
      } else {
        try { await migrate(this.db); } catch (e) { this.#ready = null; throw e; }
      }
      if (this.region) {
        // The service creates the project in its region; a core never creates one, or serves one from another region.
        const row = (await this.db.query<{ region: string | null }>('SELECT region FROM filelayer.project WHERE id = $1', [this.projectId])).rows[0];
        if (!row || row.region !== this.region) {
          this.#ready = null;
          throw new Error(`filelayer: project ${this.projectId} is not in region ${this.region} on this database${row ? ` (it is in ${row.region ?? 'no region'})` : ''}.`);
        }
      } else if (this.projectId !== SELF_HOSTED_PROJECT) await this.db.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [this.projectId]);
      // The project's audit key (opaque ids and cursors of audit.list), made once by whichever core comes first.
      await this.db.query('INSERT INTO filelayer.project_secret (project_id, audit_key) VALUES ($1, $2) ON CONFLICT DO NOTHING', [this.projectId, randomBytes(32).toString('base64url')]);
      const key = (await this.db.query<{ audit_key: string }>('SELECT audit_key FROM filelayer.project_secret WHERE project_id = $1', [this.projectId])).rows[0];
      if (!key) throw new Error('filelayer: could not read the project\'s audit key');
      this.#auditKey = Buffer.from(key.audit_key, 'base64url');
      await this.#seeRetention();
      const loc = await this.db.query<{ id: string }>(
        `SELECT id FROM filelayer.storage_location WHERE project_id = $1 AND is_default AND provider = $2`, [this.projectId, this.storage.provider]);
      if (loc.rows[0]) this.#locationId = loc.rows[0].id;
      else {
        this.#locationId = uuidv7();
        await this.db.query(`INSERT INTO filelayer.storage_location (id, project_id, provider, is_default) VALUES ($1, $2, $3, true)`,
          [this.#locationId, this.projectId, this.storage.provider]);
      }
    });
    // A start that failed, for any reason, is not kept: the next request tries again, instead of
    // every request of this process failing until it restarts (06, with N345).
    const starting = this.#ready;
    starting.catch(() => { if (this.#ready === starting) this.#ready = null; });
    return starting;
  }

  // ------------------------------------------------------------------ who is asking

  /** Records what the app asserts about the actor and returns it resolved. */
  async principal(actor: unknown): Promise<Principal> {
    // One code for a missing role, from the SDK as from the handler: the app's answer is incomplete,
    // and assuming a role is exactly what Filelayer never does.
    if (actor && typeof actor === 'object' && !Array.isArray(actor) && (actor as { role?: unknown }).role === undefined) throw new FilelayerError('actor_role_missing');
    checkPart('actor', actor, 'actor');
    await this.ready();
    const a = actor as ActorContext;
    const role: Role | null = a.role;
    // One round trip: find or create the workspace and the actor, and record the asserted role.
    // When the membership is already as asserted, nothing is written and no row is locked: an
    // ON CONFLICT DO UPDATE locks the row it meets even when its WHERE is false, and in a request that
    // is one transaction (projectScoped) that lock lasted to the COMMIT, so the same user's calls at
    // once ran one after another. Here the row is read, inserted only when there is none (DO NOTHING),
    // and updated only when it differs; a plain UPDATE locks only the rows it changes.
    const statement = `
      WITH wi AS (INSERT INTO filelayer.workspace (id, project_id, external_id) VALUES ($1, $3, $4) ON CONFLICT (project_id, external_id) DO NOTHING RETURNING id),
           w AS (SELECT id FROM wi UNION ALL SELECT id FROM filelayer.workspace WHERE project_id = $3 AND external_id = $4 LIMIT 1),
           ai AS (INSERT INTO filelayer.actor (id, project_id, kind, external_id) VALUES ($2, $3, 'user', $5) ON CONFLICT (project_id, kind, external_id) DO NOTHING RETURNING id),
           a AS (SELECT id FROM ai UNION ALL SELECT id FROM filelayer.actor WHERE project_id = $3 AND kind = 'user' AND external_id = $5 LIMIT 1),
           gone AS (DELETE FROM filelayer.membership m USING w, a WHERE $6::text IS NULL AND m.workspace_id = w.id AND m.actor_id = a.id RETURNING 1),
           cur AS (SELECT 1 FROM filelayer.membership m, w, a WHERE m.workspace_id = w.id AND m.actor_id = a.id),
           made AS (INSERT INTO filelayer.membership (workspace_id, actor_id, project_id, role) SELECT w.id, a.id, $3, $6 FROM w, a
                    WHERE $6::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cur) ON CONFLICT (workspace_id, actor_id) DO NOTHING RETURNING 1),
           changed AS (UPDATE filelayer.membership m SET role = $6, source = 'asserted', asserted_at = now() FROM w, a
                    WHERE $6::text IS NOT NULL AND m.workspace_id = w.id AND m.actor_id = a.id AND (m.role IS DISTINCT FROM $6::text OR m.source <> 'asserted') RETURNING 1)
      SELECT w.id AS workspace_id, a.id AS actor_id,
             ($6::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cur) AND NOT EXISTS (SELECT 1 FROM made)) AS lost
      FROM w, a`;
    const params = [uuidv7(), uuidv7(), this.projectId, a.workspace, a.user, role];
    type Row = { workspace_id: string; actor_id: string; lost: boolean };
    let row: Row | undefined = (await this.db.query<Row>(statement, params)).rows[0];
    // Another request created the same workspace, actor or membership between this statement's snapshot
    // and its insert (lost: its membership insert gave way, and its role may differ): once more sees it,
    // and records this role if it is not the one there.
    if (!row || row.lost) row = (await this.db.query<Row>(statement, params)).rows[0];
    if (!row) throw new Error('filelayer: could not record the actor');
    const { workspace_id: workspaceId, actor_id: actorId } = row;
    return { projectId: this.projectId, workspaceId, actorId, user: a.user, workspace: a.workspace, role };
  }

  // N323: before any upload URL is signed or an upload completed (create, signParts, complete), the store is
  // asked whether it copies on an unsigned x-amz-copy-source; on one that does, uploads are refused rather
  // than hand out URLs that read other files. The store keeps the answer (once per store and process); a
  // check without an answer refuses this call and the next asks again. A store that signs and has no such
  // check (one of the app's own) is not asked: the reference says so.
  async #refuseCopyingStore(): Promise<void> {
    const s = this.storage as Partial<{ copiesOnUnsignedHeader(): Promise<boolean> }>;
    if (!signs(this.storage) || typeof s.copiesOnUnsignedHeader !== 'function') return;
    let copies: boolean;
    try {
      copies = await s.copiesOnUnsignedHeader.call(this.storage);
    } catch (e) {
      // A setting that is missing or malformed is a configuration error (a 500, as on any other first use
      // of the store, N25), not a store that did not answer.
      if (e instanceof FilelayerError || e instanceof TypeError) throw e;
      const said = e instanceof Error && e.message ? e.message.slice(0, 400) : 'no answer.';
      throw new FilelayerError('storage_unavailable', `The storage answered the check for unsigned copy headers, but not as a copy or a refusal: ${said}`);
    }
    if (copies) throw new FilelayerError('storage_unsafe');
  }

  async audit(p: Principal | null, action: string, decision: 'allow' | 'deny', ids: { workspaceId?: string | null; fileId?: string | null; grantId?: string | null; uploadId?: string | null; reason?: string | null; at?: Date } = {}): Promise<void> {
    await this.db.query(
      `INSERT INTO filelayer.audit_event (project_id, workspace_id, actor_id, action, decision, reason, file_id, grant_id, upload_id, request_id, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, clock_timestamp()))`,
      [this.projectId, ids.workspaceId ?? p?.workspaceId ?? null, p?.actorId ?? null, action, decision, ids.reason ?? null,
        ids.fileId ?? null, ids.grantId ?? null, ids.uploadId ?? null, requestContext.getStore()?.requestId ?? null, ids.at ?? null]);
  }

  /**
   * A file id not of the asker's workspace: if it is a file of another workspace of the project, that
   * workspace's trail gets the attempt too, as external (no user, no workspace of origin). The same
   * statement runs whether or not the file exists, so the answer and its cost do not tell them apart.
   * The asker's own event is written by #deny as always.
   */
  async #external(p: Principal, action: string, fileId: string): Promise<void> {
    const pending = requestContext.getStore()?.denials;
    if (pending) {
      // Managed: after the request's transaction, with the other refusals.
      pending.push({ actor: { user: p.user, workspace: p.workspace, role: p.role }, action, reason: 'not_found', fileId, grantId: null, uploadId: null, at: new Date(), external: { fileId, workspaceId: p.workspaceId } });
      return;
    }
    await this.#writeExternal(action, fileId, p.workspaceId, null);
  }

  async #writeExternal(action: string, fileId: string, askerWorkspaceId: string, at: Date | null): Promise<void> {
    await this.db.query(
      // No request id either: it would lead back to the asker in the app's logs.
      `INSERT INTO filelayer.audit_event (project_id, workspace_id, actor_id, action, decision, reason, file_id, request_id, occurred_at, external)
       SELECT f.project_id, f.workspace_id, NULL, $2, 'deny', 'not_found', f.id, NULL, COALESCE($3::timestamptz, clock_timestamp()), true
         FROM filelayer.file f WHERE f.project_id = $1 AND f.id = $4 AND f.workspace_id <> $5`,
      [this.projectId, action, at, fileId, askerWorkspaceId]);
  }

  /** Records a refusal and throws it. A refusal outside the asker's workspace is recorded in the asker's own. */
  async #deny(p: Principal, action: string, error: FilelayerError, ids: { fileId?: string | null; grantId?: string | null; uploadId?: string | null } = {}, auditReason?: string): Promise<never> {
    // auditReason: recorded, never sent (D167: the app's reason stays in the trail, the caller gets not_found).
    const reason = auditReason ?? (error.details['reason'] as string | undefined) ?? error.code;
    const pending = requestContext.getStore()?.denials;
    if (pending) {
      // Managed: written once the request's transaction has ended (inRequest).
      pending.push({ actor: { user: p.user, workspace: p.workspace, role: p.role }, action, reason, fileId: ids.fileId ?? null, grantId: ids.grantId ?? null, uploadId: ids.uploadId ?? null, at: new Date() });
      throw error;
    }
    await this.audit(p, action, 'deny', { ...ids, reason });
    throw error;
  }

  #notFound(): FilelayerError {
    return new FilelayerError('not_found');
  }

  #forbidden(reason: 'role_too_low' | 'not_owner'): FilelayerError {
    return new FilelayerError('forbidden', undefined, { details: { reason } });
  }

  // ------------------------------------------------------------------ files

  async #file(fileId: string, workspaceId: string): Promise<FileRow | null> {
    const r = await this.db.query<FileRow>(
      `SELECT f.*, v.size_bytes, v.content_type, v.storage_key, w.external_id AS workspace_ext, o.external_id AS owner_ext,
              CASE WHEN EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type = 'anonymous') THEN 'public'
                   WHEN EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type = 'workspace') THEN 'workspace'
                   ELSE 'private' END AS access
         FROM filelayer.file f
         JOIN filelayer.workspace w ON w.id = f.workspace_id
         LEFT JOIN filelayer.actor o ON o.id = f.owner_id
         LEFT JOIN filelayer.file_version v ON v.id = f.current_version_id
        WHERE f.id = $1 AND f.workspace_id = $2`, [fileId, workspaceId]);
    return r.rows[0] ?? null;
  }

  #sees(p: Principal, f: FileRow): boolean {
    if (p.role === null) return false;
    if (f.owner_id === p.actorId) return true;
    if (f.access !== 'private') return true;
    return ROLE_RANK[p.role] >= ROLE_RANK.admin && this.settings.adminPrivateAccess === 'read';
  }

  /**
   * The file if the actor can see it in the given state and the app's fileAccess allows; otherwise
   * not_found, recorded. fileAccess is asked only once Filelayer's own rules allow, so whoever could not
   * see the file learns nothing from it, not even from how long the answer takes.
   */
  async #visible(p: Principal, action: string, fileParam: unknown, use: FileAccessAction, states: FileRow['state'][] = ['ready']): Promise<FileRow> {
    const fileId = decodeId('file', fileParam, 'fileId');
    const f = await this.#file(fileId, p.workspaceId);
    if (!f) await this.#external(p, action, fileId);
    if (!f || !states.includes(f.state) || !this.#sees(p, f)) return this.#deny(p, action, this.#notFound(), { fileId: f ? fileId : null });
    const refused = await this.#appRule({ user: p.user, workspace: p.workspace, role: p.role }, use, f);
    if (refused) return this.#deny(p, action, this.#notFound(), { fileId }, refused);
    return f;
  }

  /** Whether the app's fileAccess has an opinion on file access at all (D167). */
  get hasFileAccess(): boolean { return this.#fileAccess !== null; }

  /**
   * D167: asks the app's fileAccess. null when it allows (or there is none); otherwise the audit reason:
   * app_rule (false or an answer that is not true), app_rule:<the app's reason, at most 200 characters>,
   * app_rule_error (it threw) or app_rule_timeout. Only === true allows. An answer after the deadline is
   * dropped, and the timer is cleared as soon as the call has its answer.
   */
  async #appRule(actor: FileAccessQuery['actor'], action: FileAccessAction, f: FileRow): Promise<AppRuleRefusal | null> {
    const rule = this.#fileAccess;
    if (!rule) return null;
    const query: FileAccessQuery = {
      actor, action,
      file: { id: encodeId('file', f.id), workspace: f.workspace_ext, uploadedBy: f.owner_ext, access: f.access, name: f.name, contentType: f.content_type ?? 'application/octet-stream', metadata: { ...(f.metadata ?? {}) } },
    };
    const late = Symbol('late');
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not unref'd: the call waits on it, so it must keep the process running until it fires, and finally
    // clears it as soon as the call has its answer.
    const deadline = new Promise<typeof late>((resolve) => { timer = setTimeout(() => resolve(late), this.#fileAccessTimeoutMs); });
    try {
      const answer = await Promise.race([Promise.resolve().then(() => rule(query)), deadline]);
      if (answer === late) return 'app_rule_timeout';
      if (answer === true) return null;
      const why = answer && typeof answer === 'object' && (answer as { allow?: unknown }).allow === false ? (answer as { reason?: unknown }).reason : undefined;
      return typeof why === 'string' && why.trim() ? `app_rule:${why.trim().slice(0, 200)}` : 'app_rule';
    } catch {
      return 'app_rule_error';
    } finally {
      clearTimeout(timer);
    }
  }

  #mayManage(p: Principal, f: FileRow): 'role_too_low' | 'not_owner' | null {
    if (p.role === null || p.role === 'viewer') return 'role_too_low';
    if (f.owner_id === p.actorId || ROLE_RANK[p.role] >= ROLE_RANK.admin) return null;
    return 'not_owner';
  }

  #mayShare(p: Principal, f: FileRow): 'role_too_low' | 'not_owner' | null {
    const manage = this.#mayManage(p, f);
    if (manage !== 'not_owner') return manage;
    return this.settings.linkSharing === 'members' && f.access !== 'private' ? null : 'not_owner';
  }

  #fileObject(f: FileRow): FileObject {
    const o: FileObject = {
      id: encodeId('file', f.id),
      name: f.name,
      size: Number(f.size_bytes ?? 0),
      contentType: f.content_type ?? 'application/octet-stream',
      state: f.state === 'trashed' ? 'trashed' : 'ready',
      access: f.access,
      workspace: f.workspace_ext,
      uploadedBy: f.owner_ext,
      version: 1,
      metadata: f.metadata ?? {},
      createdAt: iso(f.created_at),
      updatedAt: iso(f.updated_at),
    };
    if (f.access === 'public' && f.state === 'ready') o.publicUrl = `${this.publicUrl}${this.mount}/p/${o.id}/${encodeURIComponent(f.name)}`;
    if (f.trashed_at) o.trashedAt = iso(f.trashed_at);
    if (f.purge_after) o.purgeAfter = iso(f.purge_after);
    return o;
  }

  readonly files = {
    list: async (options: unknown): Promise<{ files: FileObject[]; nextCursor: string | null }> => {
      const { actor, ...query } = splitActor(options);
      checkPart('files.list.query', query, 'query');
      const p = await this.principal(actor);
      const q = query as { limit?: number; cursor?: string; uploadedBy?: string; state?: 'ready' | 'trashed' };
      if (p.role === null) return this.#deny(p, ROUTES['files.list'].audit, this.#notFound());
      const limit = q.limit ?? 50;
      let after: string | null = null;
      if (q.cursor !== undefined) {
        try { after = Buffer.from(q.cursor, 'base64url').toString('utf8'); } catch { after = null; }
        if (!after || !/^[0-9a-f-]{36}$/.test(after)) throw new FilelayerError('bad_cursor', undefined, { param: 'cursor' });
      }
      const state = q.state ?? 'ready';
      const adminRead = ROLE_RANK[p.role] >= ROLE_RANK.admin && this.settings.adminPrivateAccess === 'read';
      const mayRestoreOthers = ROLE_RANK[p.role] >= ROLE_RANK.admin;
      const r = await this.db.query<{ id: string }>(
        `SELECT f.id FROM filelayer.file f LEFT JOIN filelayer.actor o ON o.id = f.owner_id
          WHERE f.workspace_id = $1 AND f.state = $2
            -- The trash shows only what restore would accept: past purgeAfter, by the database's
            -- clock as restore reads it, a file waiting for jobs.run is not listed (N320).
            AND ($2 <> 'trashed' OR f.purge_after IS NULL OR f.purge_after > now())
            AND (f.owner_id = $3 OR $4::boolean
                 OR (EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type IN ('workspace', 'anonymous'))
                     AND ($2 = 'ready' OR $5::boolean)))
            AND ($6::text IS NULL OR o.external_id = $6)
            AND ($7::uuid IS NULL OR f.id < $7::uuid)
          ORDER BY f.id DESC LIMIT $8`,
        [p.workspaceId, state, p.actorId, adminRead, mayRestoreOthers, q.uploadedBy ?? null, after, limit + 1]);
      const ids = r.rows.slice(0, limit).map((x) => x.id);
      const read: FileRow[] = [];
      for (const id of ids) {
        const f = await this.#file(id, p.workspaceId);
        if (f) read.push(f);
      }
      // D167: fileAccess is asked for every row at once, so a page waits one deadline at most, and a row
      // it refuses is left out. The cursor is still the last row READ, so the next page neither repeats
      // nor skips: a page may come back short, or empty with a nextCursor.
      const actorOf = { user: p.user, workspace: p.workspace, role: p.role };
      const refusals = await Promise.all(read.map((f) => this.#appRule(actorOf, 'read', f)));
      const rows = read.filter((_, i) => refusals[i] === null).map((f) => this.#fileObject(f));
      await this.audit(p, ROUTES['files.list'].audit, 'allow');
      const last = ids.at(-1);
      return { files: rows, nextCursor: r.rows.length > limit && last ? Buffer.from(last).toString('base64url') : null };
    },

    get: async (fileId: unknown, options: unknown): Promise<FileObject> => {
      const { actor } = splitActor(options, 'files.get');
      const p = await this.principal(actor);
      const f = await this.#visible(p, ROUTES['files.get'].audit, fileId, 'read');
      await this.audit(p, ROUTES['files.get'].audit, 'allow', { fileId: f.id });
      return this.#fileObject(f);
    },

    downloadUrl: async (fileId: unknown, options: unknown): Promise<{ url: string; expiresAt: string }> => {
      const { actor, ...body } = splitActor(options);
      checkPart('files.downloadUrl.body', body, 'body');
      const p = await this.principal(actor);
      const f = await this.#visible(p, ROUTES['files.downloadUrl'].audit, fileId, 'download');
      await this.audit(p, ROUTES['files.downloadUrl'].audit, 'allow', { fileId: f.id });
      const exp = Date.now() + seconds(this.settings.downloadUrlLifetime) * 1000;
      const disposition = (body as { disposition?: string }).disposition ?? 'attachment';
      if (this.#delivery) {
        const c = this.#contentUrl(f.storage_key!, f.content_type!, f.name, disposition);
        return { url: c.url, expiresAt: new Date(c.exp).toISOString() };
      }
      // delivery proxy, or a store that cannot sign: the handler serves the bytes at a token URL of its own.
      if (signs(this.storage) && this.settings.delivery !== 'proxy') {
        const url = this.storage.signGet(f.storage_key!, seconds(this.settings.downloadUrlLifetime), {
          contentType: f.content_type!,
          disposition: `${servesInline(f.content_type!) && disposition === 'inline' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        });
        return { url, expiresAt: new Date(exp).toISOString() };
      }
      const token = this.#sign({ k: 'get', key: f.storage_key, t: f.content_type, n: f.name, d: disposition, e: exp });
      return { url: `${this.publicUrl}${this.mount}/_get/${token}`, expiresAt: new Date(exp).toISOString() };
    },

    /** The bytes for a signed-in browser (files.content). */
    content: async (fileId: unknown, options: unknown, range: string | null): Promise<Delivery> => {
      const { actor, ...query } = splitActor(options);
      checkPart('files.content.query', query, 'query');
      const p = await this.principal(actor);
      const f = await this.#visible(p, ROUTES['files.content'].audit, fileId, 'download');
      await this.audit(p, ROUTES['files.content'].audit, 'allow', { fileId: f.id });
      return this.#deliver(f.storage_key!, Number(f.size_bytes), f.content_type!, f.name, (query as { disposition?: string }).disposition ?? 'attachment', range, 'private, no-store');
    },

    delete: async (fileId: unknown, options: unknown): Promise<void> => {
      const { actor } = splitActor(options, 'files.delete');
      const p = await this.principal(actor);
      const action = ROUTES['files.delete'].audit;
      const f = await this.#visible(p, action, fileId, 'manage');
      const refusal = this.#mayManage(p, f);
      if (refusal) return this.#deny(p, action, this.#forbidden(refusal), { fileId: f.id });
      // purgeAfter is set on the database's clock, the one the trash listing, files.restore and the purge
      // job compare it with: on this server's clock, a server ahead or behind of the database moved the
      // purge by the difference (b2, alpha.7). The length comes from this request's settings, as a
      // parameter, never as SQL text: in Managed, each client's settings differ.
      const retentionSecs = seconds(this.settings.trashRetention);
      // The update decides, not the read above: two deletes at once both read the file as ready. The
      // one whose update finds it already trashed changes nothing and gets the same not_found as a
      // delete sent after it: no second purge job, no second file.trash.
      // The hold is decided in the update, on the database's clock, and only there: a hold set after the
      // read above (the app writes retain_until itself) cannot let the file through, and this server's
      // clock decides nothing (06, 31 Dec 2026). A check of retain_until against Date.now() before it
      // refused, on a server behind the database, deletes the database already allowed (b2, alpha.7).
      const trashed = await inTransaction(this.db, async (tx) => {
        const r = await tx.query(`UPDATE filelayer.file SET state = 'trashed', trashed_at = now(), trashed_by = $2, purge_after = now() + make_interval(secs => $3::double precision), updated_at = now()
                                   WHERE id = $1 AND state = 'ready' AND (retain_until IS NULL OR retain_until <= now()) RETURNING id`, [f.id, p.actorId, retentionSecs]);
        if (r.rows.length === 0) {
          const held = (await tx.query<{ retain_until: Date }>(`SELECT retain_until FROM filelayer.file WHERE id = $1 AND state = 'ready' AND retain_until > now()`, [f.id])).rows[0];
          return held ? held.retain_until : false;
        }
        await tx.query(`UPDATE filelayer."grant" SET revoked_at = now(), revoke_reason = 'file_trashed' WHERE file_id = $1 AND subject_type = 'link' AND revoked_at IS NULL`, [f.id]);
        // run_after is read from the row in SQL, not through a JS Date, which keeps milliseconds only: the job
        // would be due up to 1 ms before the file is.
        await tx.query(`INSERT INTO filelayer.job (id, project_id, workspace_id, kind, file_id, run_after)
                        SELECT $1, $2, $3, 'purge_file', id, purge_after FROM filelayer.file WHERE id = $4`, [uuidv7(), p.projectId, p.workspaceId, f.id]);
        return true;
      });
      if (trashed instanceof Date) return this.#deny(p, action, new FilelayerError('retention_hold', undefined, { details: { retainUntil: iso(trashed) } }), { fileId: f.id });
      if (!trashed) return this.#deny(p, action, this.#notFound(), { fileId: f.id });
      await this.audit(p, action, 'allow', { fileId: f.id });
    },

    restore: async (fileId: unknown, options: unknown): Promise<FileObject> => {
      const { actor } = splitActor(options, 'files.restore');
      const p = await this.principal(actor);
      const action = ROUTES['files.restore'].audit;
      const f = await this.#visible(p, action, fileId, 'manage', ['trashed']);
      // Past purgeAfter by the database's clock, the one the trash listing reads (N320).
      if (f.purge_after && (await this.db.query<{ due: boolean }>('SELECT $1::timestamptz <= now() AS due', [f.purge_after])).rows[0]!.due) return this.#deny(p, action, this.#notFound(), { fileId: f.id });
      const refusal = this.#mayManage(p, f);
      if (refusal) return this.#deny(p, action, this.#forbidden(refusal), { fileId: f.id });
      // The update decides, not the read above: trash.empty or jobs.run may have made the file due,
      // or purged it, since. Then nothing changes and the answer is the same not_found as a file
      // already past purgeAfter: one of the two wins, never half of each.
      const restored = await inTransaction(this.db, async (tx) => {
        const r = await tx.query(`UPDATE filelayer.file SET state = 'ready', trashed_at = NULL, trashed_by = NULL, purge_after = NULL, updated_at = now() WHERE id = $1 AND state = 'trashed' AND (purge_after IS NULL OR purge_after > now()) RETURNING id`, [f.id]);
        if (r.rows.length === 0) return false;
        await tx.query(`DELETE FROM filelayer.job WHERE file_id = $1 AND kind = 'purge_file' AND state = 'queued'`, [f.id]);
        return true;
      });
      if (!restored) return this.#deny(p, action, this.#notFound(), { fileId: f.id });
      await this.audit(p, action, 'allow', { fileId: f.id });
      return this.#fileObject((await this.#file(f.id, p.workspaceId))!);
    },

    setAccess: async (fileId: unknown, options: unknown): Promise<FileObject> => {
      const { actor, ...body } = splitActor(options);
      checkPart('files.setAccess.body', body, 'body');
      const p = await this.principal(actor);
      const action = ROUTES['files.setAccess'].audit;
      const f = await this.#visible(p, action, fileId, 'manage');
      const refusal = this.#mayManage(p, f);
      if (refusal) return this.#deny(p, action, this.#forbidden(refusal), { fileId: f.id });
      const { access, revokeLinks } = body as { access: Access; revokeLinks?: boolean };
      if (access === 'public' && !this.settings.allowPublic) return this.#deny(p, action, new FilelayerError('public_access_disabled'), { fileId: f.id });
      // A change to private from workspace or public revokes the file's links unless revokeLinks is false;
      // revokeLinks: true revokes them on any call, one that changes nothing included. A call that sets
      // private on a file already private leaves its links as they are (08). The file's row is locked first, the row shares.link locks before it writes a
      // link, so a link written by a call that overlaps this one is either seen and revoked here or
      // written after, by a call that checked the new access (D209).
      const openLinks = await inTransaction(this.db, async (tx) => {
        await tx.query('SELECT 1 FROM filelayer.file WHERE id = $1 FOR UPDATE', [f.id]);
        // The access as it is under the lock, not as #visible read it: a setAccess that crossed this one
        // has committed by now, and what this call changes is measured from there (08).
        const was = await this.#accessOf(tx, f.id);
        const revoke = revokeLinks ?? (access === 'private' && was !== 'private');
        if (access !== was) {
          await tx.query(`UPDATE filelayer."grant" SET revoked_at = now(), revoke_reason = 'access_changed' WHERE file_id = $1 AND subject_type IN ('workspace', 'anonymous') AND revoked_at IS NULL`, [f.id]);
          await this.#grantAccess(tx, p, f.id, access);
          await tx.query('UPDATE filelayer.file SET updated_at = now() WHERE id = $1', [f.id]);
        }
        if (revoke) await tx.query(`UPDATE filelayer."grant" SET revoked_at = now(), revoke_reason = 'access_changed' WHERE file_id = $1 AND subject_type = 'link' AND revoked_at IS NULL`, [f.id]);
        const open = await tx.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM filelayer."grant" WHERE file_id = $1 AND subject_type = 'link' AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > now()) AND (max_downloads IS NULL OR download_count < max_downloads)`, [f.id]);
        return open.rows[0]!.n;
      });
      await this.audit(p, action, 'allow', { fileId: f.id, reason: `access:${access}` });
      return { ...this.#fileObject((await this.#file(f.id, p.workspaceId))!), openLinks };
    },
  };

  /** A file's access, from its grants, read on tx: call it after the file's row lock. */
  async #accessOf(tx: Queryable, fileId: string): Promise<Access> {
    return (await tx.query<{ access: Access }>(
      `SELECT CASE WHEN EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = $1 AND g.revoked_at IS NULL AND g.subject_type = 'anonymous') THEN 'public'
                   WHEN EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = $1 AND g.revoked_at IS NULL AND g.subject_type = 'workspace') THEN 'workspace'
                   ELSE 'private' END AS access`, [fileId])).rows[0]!.access;
  }

  async #grantAccess(tx: Queryable, p: Principal, fileId: string, access: Access): Promise<void> {
    if (access === 'private') return;
    await tx.query(
      `INSERT INTO filelayer."grant" (id, project_id, workspace_id, file_id, subject_type, subject_workspace_id, capabilities, created_by)
       VALUES ($1, $2, $3, $4, 'workspace', $3, ARRAY['read'], $5)`, [uuidv7(), p.projectId, p.workspaceId, fileId, p.actorId]);
    if (access === 'public') {
      await tx.query(
        `INSERT INTO filelayer."grant" (id, project_id, workspace_id, file_id, subject_type, capabilities, created_by)
         VALUES ($1, $2, $3, $4, 'anonymous', ARRAY['read'], $5)`, [uuidv7(), p.projectId, p.workspaceId, fileId, p.actorId]);
    }
  }

  // ------------------------------------------------------------------ uploads

  readonly uploads = {
    create: async (options: unknown, meta: Meta = {}): Promise<Upload> => {
      const { actor, ...body } = splitActor(options);
      checkPart('uploads.create.body', body, 'body');
      const p = await this.principal(actor);
      const action = ROUTES['uploads.create'].audit;
      const b = body as { name: string; size: number; contentType?: string; access?: Access; metadata?: Record<string, string | number | boolean> };
      if (Buffer.byteLength(JSON.stringify(b.metadata ?? {})) > 2048) throw new FilelayerError('invalid_argument', 'metadata is larger than 2048 bytes.', { param: 'body.metadata' });
      if (p.role === null) return this.#deny(p, action, this.#notFound());
      if (p.role === 'viewer') return this.#deny(p, action, this.#forbidden('role_too_low'));
      // Bytes through the handler need its public address: without it, nothing is written.
      if (!signs(this.storage)) void this.publicUrl;
      const contentType = normalizeContentType(b.contentType ?? 'application/octet-stream');
      if (!contentType) throw new FilelayerError('invalid_argument', 'contentType must be type/subtype, optionally with "; charset=", and nothing before the type.', { param: 'body.contentType' });
      const access = b.access ?? this.settings.defaultAccess;
      if (access === 'public' && !this.settings.allowPublic) return this.#deny(p, action, new FilelayerError('public_access_disabled'));
      if (b.size > this.settings.maxUploadBytes) return this.#deny(p, action, new FilelayerError('payload_too_large', undefined, { details: { limit: this.settings.maxUploadBytes } }));
      if (!typeAllowed(contentType.split(';')[0]!, this.settings.allowedContentTypes)) return this.#deny(p, action, new FilelayerError('unsupported_media_type', undefined, { details: { allowed: this.settings.allowedContentTypes } }));

      const requestHash = hash(JSON.stringify(b));
      const priorUpload = async (): Promise<Upload | null> => {
        const prior = await this.db.query<{ id: string; request_hash: string }>(
          'SELECT id, request_hash FROM filelayer.upload_session WHERE workspace_id = $1 AND actor_id = $2 AND idempotency_key = $3', [p.workspaceId, p.actorId, meta.idempotencyKey]);
        if (!prior.rows[0]) return null;
        if (prior.rows[0].request_hash !== requestHash) throw new FilelayerError('idempotency_key_reused');
        return this.#uploadView(prior.rows[0].id, p, true);
      };
      if (meta.idempotencyKey) {
        const prior = await priorUpload();
        if (prior) return prior;
      }

      await this.#refuseCopyingStore();
      const fileId = uuidv7();
      const versionId = uuidv7();
      const uploadId = uuidv7();
      const multipart = b.size > this.settings.multipartThresholdBytes;
      const partSize = multipart ? Math.max(PART_SIZE, Math.ceil(b.size / MAX_PARTS)) : null;
      const partCount = partSize ? Math.ceil(b.size / partSize) : null;
      // The upload's lifetime, set on the database's clock in the insert below (b2, alpha.7).
      const lifetimeSecs = (multipart ? MULTIPART_UPLOAD_HOURS : SINGLE_UPLOAD_HOURS) * 3600;
      const key = `${this.#keyPrefix}w/${p.workspaceId}/f/${fileId}/v/${versionId}`;
      // On a signing store even a single PUT is the one part of a multipart upload: completing it
      // ends the store's upload, so the signed URL cannot replace the bytes afterwards.
      const storeUploadId = signs(this.storage) ? await this.storage.createMultipart(key, contentType) : null;
      // One statement, so one round trip and atomic without a transaction; the references between
      // the three rows are checked at its end. If it fails and the session row is not there, the
      // store's upload has nothing behind it: abort it now rather than leave it to the orphan step.
      // An error can also come after the row was written (a lost answer); then the upload stays, and
      // a retry with the same Idempotency-Key gets it. Its key carries this call's new version id,
      // so no later create can reuse it.
      // The session first, and ON CONFLICT DO NOTHING on the Idempotency-Key's index: a call that meets
      // another's row there writes nothing and raises nothing, so the read below works even inside the
      // transaction Managed runs each request in, where a unique violation would have refused every
      // later statement (25P02, 09). The file and its version are written only with the session.
      let wrote = true;
      try {
        const r = await this.db.query(
        `WITH s AS (INSERT INTO filelayer.upload_session (id, file_id, version_id, workspace_id, project_id, actor_id, strategy, declared_size, declared_content_type,
                                               requested_access, part_size, part_count, store_upload_id, state, idempotency_key, request_hash, expires_at)
                    VALUES ($12, $1, $7, $3, $2, $4, $13, $10, $11, $14, $15, $16, $20, 'open', $17, $18, now() + make_interval(secs => $19::double precision))
                    ON CONFLICT (workspace_id, actor_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id),
              f AS (INSERT INTO filelayer.file (id, project_id, workspace_id, owner_id, name, state, metadata) SELECT $1, $2, $3, $4, $5, 'uploading', $6 WHERE EXISTS (SELECT 1 FROM s) RETURNING id),
              v AS (INSERT INTO filelayer.file_version (id, file_id, workspace_id, project_id, number, storage_location_id, storage_key, size_bytes, content_type, state, created_by)
                    SELECT $7, $1, $3, $2, 1, $8, $9, $10, $11, 'pending', $4 WHERE EXISTS (SELECT 1 FROM s) RETURNING id)
         SELECT id FROM s`,
        [fileId, p.projectId, p.workspaceId, p.actorId, b.name, JSON.stringify(b.metadata ?? {}),
          versionId, this.#locationId, key, b.size, contentType,
          uploadId, multipart ? 'multipart' : 'single', access, partSize, partCount, meta.idempotencyKey ?? null, requestHash, lifetimeSecs, storeUploadId]);
        wrote = r.rows.length > 0;
      } catch (e) {
        if (storeUploadId !== null && signs(this.storage)) {
          const signing = this.storage;
          const written = await this.db.query(`SELECT 1 FROM filelayer.upload_session WHERE id = $1 AND project_id = $2`, [uploadId, this.projectId]).then((r) => r.rows.length > 0, () => true);
          // A fresh budget of its own: this undoes the request's own half-made store upload, and it must run even
          // when the request's store budget is already spent, or the store upload is left orphaned (N278).
          if (!written) await withS3CleanupBudget(() => signing.abortMultipart(key, storeUploadId!)).catch(() => {});
        }
        throw e;
      }
      if (!wrote) {
        // Another call with the same Idempotency-Key wrote its upload between our look and our insert:
        // this call made a store upload for nothing, so it aborts it, and answers as a retry would, with
        // that upload or idempotency_key_reused.
        if (storeUploadId !== null && signs(this.storage)) {
          const signing = this.storage;
          await withS3CleanupBudget(() => signing.abortMultipart(key, storeUploadId)).catch(() => {});
        }
        const prior = await priorUpload();
        if (prior) return prior;
        throw new Error('filelayer: an upload with this Idempotency-Key was there at the insert and is not there now');
      }
      await this.audit(p, action, 'allow', { fileId, uploadId });
      return this.#uploadView(uploadId, p, true);
    },

    get: async (uploadId: unknown, options: unknown): Promise<Upload> => {
      const { actor } = splitActor(options, 'uploads.get');
      const p = await this.principal(actor);
      const u = await this.#upload(p, uploadId, null);
      return this.#uploadView(u.id, p);
    },

    signParts: async (uploadId: unknown, options: unknown): Promise<{ parts: Upload['parts'] & object }> => {
      await this.#refuseCopyingStore();
      const { actor, ...body } = splitActor(options);
      checkPart('uploads.signParts.body', body, 'body');
      const p = await this.principal(actor);
      const u = await this.#upload(p, uploadId, null);
      this.#mustBeOpen(u);
      const numbers = (body as { partNumbers: number[] }).partNumbers;
      if (u.strategy !== 'multipart') throw new FilelayerError('invalid_argument', 'This upload is a single PUT; it has no parts.', { param: 'uploadId' });
      for (const n of numbers) if (n > u.part_count!) throw new FilelayerError('invalid_argument', `partNumbers: this upload has ${u.part_count} parts.`, { param: 'body.partNumbers' });
      return { parts: numbers.map((n) => this.#signedPart(u, n)) };
    },

    complete: async (uploadId: unknown, options: unknown): Promise<FileObject> => {
      await this.#refuseCopyingStore();
      const { actor } = splitActor(options, 'uploads.complete');
      const p = await this.principal(actor);
      const action = ROUTES['uploads.complete'].audit;
      const u = await this.#upload(p, uploadId, action);
      if (u.state === 'completed') return this.#fileObject((await this.#file(u.file_id, p.workspaceId))!);
      this.#mustBeOpen(u);
      if (u.lapsed) {
        await this.db.query(`UPDATE filelayer.upload_session SET state = 'expired', closed_at = now() WHERE id = $1`, [u.id]);
        return this.#deny(p, action, new FilelayerError('upload_expired'), { uploadId: u.id, fileId: u.file_id });
      }
      const key = u.storage_key;
      const declared = Number(u.declared_size);
      if (signs(this.storage)) {
        // The store's own record of the parts decides, never what the client says it sent.
        const count = u.part_count ?? 1;
        const want = (n: number) => (n < count ? Number(u.part_size) : declared - Number(u.part_size ?? 0) * (count - 1));
        const listed = await this.#storeParts(u);
        // The store holds no upload under this id, at the listing or at the complete itself. A
        // complete running beside this one may have finished it, or an earlier call whose answer
        // never arrived: the session or the object says so. Otherwise it was removed outside Filelayer.
        let gone = listed === null;
        let goneAtComplete = false;
        if (listed !== null) {
          const stored = new Map(listed.map((part) => [part.partNumber, part]));
          const missing: number[] = [];
          for (let n = 1; n <= count; n++) if (stored.get(n)?.size !== want(n)) missing.push(n);
          if (missing.length) return this.#deny(p, action, new FilelayerError('upload_incomplete', undefined, { details: { missingParts: missing } }), { uploadId: u.id, fileId: u.file_id });
          try {
            await this.storage.completeMultipart(key, u.store_upload_id!, [...stored.values()].filter((x) => x.partNumber <= count).sort((a, b) => a.partNumber - b.partNumber));
          } catch (e) {
            if (!(e instanceof UploadGone)) throw e;
            gone = goneAtComplete = true;
          }
        }
        // upload_lost tells the app to upload the file again, so after a 404 to the complete itself, when
        // the object is not there yet, it is looked for once more after a short wait, as the listing is.
        for (let attempt = 0; gone; attempt++) {
          const now = await this.#sessionState(u.id);
          if (now === 'completed') return this.#fileObject((await this.#file(u.file_id, p.workspaceId))!);
          if (now !== 'open' && now !== 'completing') this.#mustBeOpen({ ...u, state: now });
          if (await this.storage.head(key)) break;
          if (!goneAtComplete || attempt === 1) return this.#deny(p, action, new FilelayerError('upload_lost'), { uploadId: u.id, fileId: u.file_id });
          await new Promise((r) => setTimeout(r, STORE_RETRY_MS));
        }
      } else if (u.strategy === 'multipart') {
        const want = (n: number) => (n < u.part_count! ? Number(u.part_size) : declared - Number(u.part_size) * (u.part_count! - 1));
        const missing: number[] = [];
        {
          for (let n = 1; n <= u.part_count!; n++) {
            const head = await this.storage.head(`${key}.part-${n}`);
            if (!head || head.size !== want(n)) missing.push(n);
          }
          if (missing.length) return this.#deny(p, action, new FilelayerError('upload_incomplete', undefined, { details: { missingParts: missing } }), { uploadId: u.id, fileId: u.file_id });
          await this.storage.write(key, concatParts(this.storage, key, u.part_count!), u.declared_content_type, declared);
          // The parts are deleted after the claim below, not here: a part PUT that lands between this
          // write and the claim finds the upload open, and nothing would delete it after (Codex, area 3).
        }
      }
      // A single PUT may have placed its own object since #upload read the key: head the one the version
      // names now. A PUT that replaces it between this head and the claim below still leaves the version
      // on bytes of the declared size; if it lands before this read is used, the answer is
      // upload_incomplete, and a retry of complete finds the new object.
      const now = u.part_count ? key : ((await this.db.query<{ storage_key: string }>('SELECT storage_key FROM filelayer.file_version WHERE id = $1', [u.version_id])).rows[0]?.storage_key ?? key);
      const head = await this.storage.head(now);
      if (!head) return this.#deny(p, action, new FilelayerError('upload_incomplete', undefined, { details: { missingParts: [1] } }), { uploadId: u.id, fileId: u.file_id });
      if (head.size !== declared) {
        return this.#deny(p, action, new FilelayerError('upload_size_mismatch', undefined, { details: { declared, received: head.size } }), { uploadId: u.id, fileId: u.file_id });
      }
      const claimed = await inTransaction(this.db, async (tx) => {
        const c = await tx.query(`UPDATE filelayer.upload_session SET state = 'completed', closed_at = now() WHERE id = $1 AND state = 'open' RETURNING id`, [u.id]);
        if (!c.rows.length) return false;
        await tx.query(`UPDATE filelayer.file_version SET state = 'ready' WHERE id = $1`, [u.version_id]);
        await tx.query(`UPDATE filelayer.file SET state = 'ready', current_version_id = $2, updated_at = now() WHERE id = $1 AND state = 'uploading'`, [u.file_id, u.version_id]);
        await this.#grantAccess(tx, p, u.file_id, u.requested_access);
        return true;
      });
      if (!claimed) {
        // Another operation closed the session between the checks above and this UPDATE. A second
        // complete finished the same file: idempotent success, so fall through. An abort cancelled
        // it: this call completed nothing, and returning the file would hand back a phantom (size 0,
        // or none at all), so it must fail as a late complete does (N230) -- after deleting any bytes
        // it wrote just before losing, so an aborted upload leaves no orphan in the store (case c).
        const now = await this.#sessionState(u.id);
        if (now !== 'completed') {
          // The upload is gone -- aborted, or expired by the sweep. This complete may have written
          // the assembled object just before it lost, so delete the bytes it wrote, in either store
          // order, rather than leave an orphan for the collector. Then fail as a late complete does.
          await this.storage.delete(u.storage_key);
          // The abort or expiry that won has already deleted the object the version names now, read after its claim; this
          // second delete of it is a safety net, harmless when the object is gone, and no test can tell it apart.
          const placed = (await this.db.query<{ storage_key: string }>('SELECT storage_key FROM filelayer.file_version WHERE id = $1', [u.version_id])).rows[0]?.storage_key;
          if (placed && placed !== u.storage_key) await this.storage.delete(placed);
          if (!signs(this.storage)) for (let n = 1; n <= (u.part_count ?? 0); n++) await this.storage.delete(`${u.storage_key}.part-${n}`);
          this.#mustBeOpen({ ...u, state: now });
        }
      }
      // Assembled and claimed: the parts go now. A part PUT still in flight checks the session again
      // after its write and deletes its own part (receive).
      if (claimed && !signs(this.storage) && u.strategy === 'multipart') for (let n = 1; n <= u.part_count!; n++) await this.storage.delete(`${key}.part-${n}`);
      await this.audit(p, action, 'allow', { uploadId: u.id, fileId: u.file_id });
      return this.#fileObject((await this.#file(u.file_id, p.workspaceId))!);
    },

    abort: async (uploadId: unknown, options: unknown): Promise<void> => {
      const { actor } = splitActor(options, 'uploads.abort');
      const p = await this.principal(actor);
      const action = ROUTES['uploads.abort'].audit;
      const u = await this.#upload(p, uploadId, action, true);
      this.#mustBeOpen(u);
      // Claim the session in the same statement that checks it is still open. A complete that
      // crossed this abort has already set it 'completed' and written the file; then this UPDATE
      // changes no row, and the bytes below are a finished file's and must not be deleted (N219).
      // N329: a new file that only this upload was making is purged in the same statement, its name
      // and people forgotten as a purge forgets them; the bytes below go after, and if the store
      // refuses, jobs.run removes them (a purged file's version not yet purged). A new version of a
      // file that exists leaves the file as it is.
      const claimed = await inTransaction(this.db, async (tx) => {
        const r = await tx.query(
          `WITH c AS (UPDATE filelayer.upload_session SET state = 'aborted', closed_at = now(), ${FORGET_SESSION} WHERE id = $1 AND state = 'open' RETURNING id, file_id),
                f AS (UPDATE filelayer.file SET state = 'purged', updated_at = now(), ${FORGET_FILE} WHERE id IN (SELECT file_id FROM c) AND state = 'uploading' RETURNING id),
                ${forgetPeople('f', false)}
           SELECT id FROM c`, [u.id]);
        if (!r.rows.length) return null;
        // The key is read again after the claim, in a statement of its own: a PUT that placed its object
        // while this call was on its way has committed by now, and none can place one after (06, H1).
        return (await tx.query<{ storage_key: string }>('SELECT storage_key FROM filelayer.file_version WHERE id = $1', [u.version_id])).rows[0]!.storage_key;
      });
      if (claimed === null) {
        // A complete crossed this abort and closed the session first. The bytes below are a
        // finished file's, so they must not be deleted, and this call did not abort anything:
        // answer as a late abort would (upload_closed), without the 'allow' audit (N219).
        this.#mustBeOpen({ ...u, state: await this.#sessionState(u.id) });
        return;
      }
      if (signs(this.storage) && u.store_upload_id) await this.storage.abortMultipart(u.storage_key, u.store_upload_id);
      await this.storage.delete(claimed);
      if (!signs(this.storage)) for (let n = 1; n <= (u.part_count ?? 0); n++) await this.storage.delete(`${u.storage_key}.part-${n}`);
      // The bytes are gone: the purge step has nothing left to remove for this version.
      await this.db.query(`UPDATE filelayer.file_version v SET state = 'purged' FROM filelayer.file f WHERE v.id = $1 AND f.id = v.file_id AND f.state = 'purged'`, [u.version_id]);
      await this.audit(p, action, 'allow', { uploadId: u.id, fileId: u.file_id });
    },
  };

  async #upload(p: Principal, uploadParam: unknown, action: string | null, adminsToo = false): Promise<UploadRow> {
    const id = decodeId('upl', uploadParam, 'uploadId');
    const r = await this.db.query<UploadRow>(
      `SELECT u.*, v.storage_key, u.expires_at <= now() AS lapsed, greatest(0, extract(epoch FROM u.expires_at - now()) * 1000)::float8 AS remaining_ms FROM filelayer.upload_session u JOIN filelayer.file_version v ON v.id = u.version_id WHERE u.id = $1 AND u.workspace_id = $2`, [id, p.workspaceId]);
    const u = r.rows[0];
    const mine = u && p.role !== null && (u.actor_id === p.actorId || (adminsToo && ROLE_RANK[p.role] >= ROLE_RANK.admin));
    if (!u || !mine) {
      if (action) return this.#deny(p, action, this.#notFound(), { uploadId: u ? id : null });
      throw this.#notFound();
    }
    return u;
  }

  /**
   * The parts the store holds for this upload, or null when the store holds no upload under its id.
   * A store can answer late (R2 has): one more try after a short wait before calling it gone.
   */
  async #storeParts(u: UploadRow): Promise<UploadedPart[] | null> {
    if (!signs(this.storage)) return [];
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.storage.listParts(u.storage_key, u.store_upload_id!);
      } catch (e) {
        if (!(e instanceof UploadGone)) throw e;
        if (attempt === 1) return null;
        await new Promise((r) => setTimeout(r, STORE_RETRY_MS));
      }
    }
  }

  /** The session's state as it is now; not_found when its row is gone. */
  async #sessionState(id: string): Promise<UploadRow['state']> {
    const row = (await this.db.query<{ state: UploadRow['state'] }>(`SELECT state FROM filelayer.upload_session WHERE id = $1 AND project_id = $2`, [id, this.projectId])).rows[0];
    if (!row) throw new FilelayerError('not_found');
    return row.state;
  }

  #mustBeOpen(u: UploadRow): void {
    if (u.state === 'completed' || u.state === 'aborted') throw new FilelayerError('upload_closed');
    if (u.state === 'expired' || u.lapsed) throw new FilelayerError('upload_expired');
  }

  async #uploadView(uploadId: string, p: Principal, withParts = false): Promise<Upload> {
    const r = await this.db.query<UploadRow>(
      `SELECT u.*, v.storage_key, u.expires_at <= now() AS lapsed, greatest(0, extract(epoch FROM u.expires_at - now()) * 1000)::float8 AS remaining_ms FROM filelayer.upload_session u JOIN filelayer.file_version v ON v.id = u.version_id WHERE u.id = $1 AND u.workspace_id = $2`, [uploadId, p.workspaceId]);
    const u = r.rows[0]!;
    const state = u.state === 'open' && u.lapsed ? 'expired' : u.state === 'completing' ? 'open' : u.state;
    const view: Upload = {
      id: encodeId('upl', u.id),
      fileId: encodeId('file', u.file_id),
      state,
      strategy: u.strategy,
      size: Number(u.declared_size),
      expiresAt: iso(u.expires_at),
    };
    if (u.strategy === 'single' && state === 'open') view.put = this.#signedPut(u, null);
    if (u.strategy === 'multipart') {
      view.partSize = Number(u.part_size);
      view.partCount = u.part_count!;
      const received: number[] = [];
      if (signs(this.storage)) {
        if (state === 'open') {
          const listed = await this.#storeParts(u);
          if (listed === null) {
            // Gone from the store: closed by a request beside this one, or removed outside Filelayer.
            if ((await this.#sessionState(u.id)) !== u.state) return this.#uploadView(uploadId, p, withParts);
            if (!(await this.storage.head(u.storage_key))) throw new FilelayerError('upload_lost');
            // The store completed it and the session is about to say so: every part arrived.
            for (let n = 1; n <= u.part_count!; n++) received.push(n);
          } else received.push(...listed.map((x) => x.partNumber).filter((n) => n <= u.part_count!).sort((a, b) => a - b));
        }
      } else for (let n = 1; n <= u.part_count!; n++) if (await this.storage.head(`${u.storage_key}.part-${n}`)) received.push(n);
      view.received = received;
      if (state === 'open' && withParts) {
        const todo = [];
        for (let n = 1; n <= u.part_count! && todo.length < FIRST_SIGNED_PARTS; n++) if (!received.includes(n)) todo.push(n);
        view.parts = todo.map((n) => this.#signedPart(u, n));
      }
    }
    return view;
  }

  #signedPut(u: UploadRow, part: number | null): SignedRequest {
    const declared = Number(u.declared_size);
    const size = part === null ? declared : part < u.part_count! ? Number(u.part_size) : declared - Number(u.part_size) * (u.part_count! - 1);
    // The URL is signed and checked on this server's clock, so its end is this clock's now plus what the
    // upload has left by the database's clock (b2, alpha.7), never the upload's expiresAt itself, which
    // is a database time: on a server ahead of the database that was already in the past.
    const exp = Date.now() + Math.min(u.remaining_ms, SIGNED_PART_MINUTES * 60_000);
    if (signs(this.storage)) {
      const seconds = Math.max(1, Math.floor((exp - Date.now()) / 1000));
      const signed = this.storage.signPart(u.storage_key, u.store_upload_id!, part ?? 1, size, seconds) as SignedRequest;
      return part === null ? { ...signed, headers: { ...signed.headers, 'content-type': u.declared_content_type } } : signed;
    }
    const key = part === null ? u.storage_key : `${u.storage_key}.part-${part}`;
    const token = this.#sign({ k: 'put', key, n: size, t: u.declared_content_type, u: u.id, e: exp });
    const headers: Record<string, string> = { 'content-length': String(size) };
    if (part === null) headers['content-type'] = u.declared_content_type;
    return { method: 'PUT', url: `${this.publicUrl}${this.mount}/_put/${token}`, headers, expiresAt: new Date(exp).toISOString() };
  }

  #signedPart(u: UploadRow, n: number): { partNumber: number; size: number; put: SignedRequest } {
    const put = this.#signedPut(u, n);
    return { partNumber: n, size: Number(put.headers['content-length']), put };
  }

  /** The handler's PUT target for stores that cannot sign. The token says what may be written, how big, and until when. */
  async receive(token: string, body: ReadableStream<Uint8Array> | null, contentType: string | null, length: string | null): Promise<void> {
    const t = this.#verify(token, 'put');
    if (!body) throw new FilelayerError('invalid_argument', 'The request has no body.');
    if (t.n !== undefined && length !== null && Number(length) !== t.n) throw new FilelayerError('upload_size_mismatch', undefined, { details: { declared: t.n, received: Number(length) } });
    const open = await this.db.query(`SELECT 1 FROM filelayer.upload_session WHERE id = $1 AND project_id = $2 AND state = 'open' AND expires_at > now()`, [t.u, this.projectId]);
    if (!open.rows.length) throw new FilelayerError('upload_closed');
    if (t.key && !t.key.includes('.part-') && contentType !== null && contentType.split(';')[0]!.trim().toLowerCase() !== String(t.t).split(';')[0]!.toLowerCase()) {
      throw new FilelayerError('unsupported_media_type', 'The content type is not the one the upload declared.');
    }
    // A part of a multipart upload is assembled by uploads.complete into the file's key, so a part that
    // lands late changes no completed bytes; it is deleted if the upload closed meanwhile (below).
    if (t.key!.includes('.part-')) {
      let w: number;
      try {
        w = await this.storage.write(t.key!, body, String(t.t), t.n!);
      } catch (e) {
        if (e instanceof TooLarge) throw new FilelayerError('upload_size_mismatch', undefined, { details: { declared: t.n } });
        throw e;
      }
      if (w !== t.n) {
        // Best-effort, with a fresh budget of its own, so a spent budget neither leaves the wrong-size object nor
        // hides the real error (upload_size_mismatch) behind a storage_unavailable (N278).
        await withS3CleanupBudget(() => this.storage.delete(t.key!)).catch(() => {});
        throw new FilelayerError('upload_size_mismatch', undefined, { details: { declared: t.n, received: w } });
      }
      // The upload may have closed while the part was on its way: complete and abort delete the parts
      // once they have claimed the session, so a part written after that would stay for good (Codex,
      // area 3). Checked again after the write, and the part deleted if the upload is no longer open.
      const still = await this.db.query(`SELECT 1 FROM filelayer.upload_session WHERE id = $1 AND project_id = $2 AND state = 'open' AND expires_at > now()`, [t.u, this.projectId]);
      if (!still.rows.length) {
        await withS3CleanupBudget(() => this.storage.delete(t.key!)).catch(() => {});
        throw new FilelayerError('upload_closed');
      }
      return;
    }
    // The file's bytes: each PUT writes a key of its own, and the version is pointed at it in one
    // statement, only while the upload is open, with the session row locked against uploads.complete.
    // So once complete has answered no PUT changes the completed bytes: a slow PUT that started while
    // the upload was open and ended after complete overwrote them, same size, with a 200 (external
    // review, 29 Dec 2026). The statement is the switch. With a database of its own, no transaction is open
    // around the store calls. With a project-scoped database each request is one transaction, so the store calls
    // of a PUT run inside it (test/jobs-run.test.ts). Managed uses s3(), which signs: its uploads go to the
    // bucket and never reach this.
    const own = `${t.key!}.recv-${randomBytes(12).toString('hex')}`;
    let written: number;
    try {
      written = await this.storage.write(own, body, String(t.t), t.n!);
    } catch (e) {
      await withS3CleanupBudget(() => this.storage.delete(own)).catch(() => {});
      if (e instanceof TooLarge) throw new FilelayerError('upload_size_mismatch', undefined, { details: { declared: t.n } });
      throw e;
    }
    if (written !== t.n) {
      await withS3CleanupBudget(() => this.storage.delete(own)).catch(() => {});
      throw new FilelayerError('upload_size_mismatch', undefined, { details: { declared: t.n, received: written } });
    }
    const placed = await this.db.query<{ old_key: string | null }>(
      `WITH s AS (SELECT version_id FROM filelayer.upload_session WHERE id = $1 AND project_id = $2 AND state = 'open' AND expires_at > now() FOR UPDATE),
            old AS (SELECT v.storage_key FROM filelayer.file_version v JOIN s ON v.id = s.version_id),
            upd AS (UPDATE filelayer.file_version v SET storage_key = $3 FROM s WHERE v.id = s.version_id RETURNING v.id)
       SELECT (SELECT storage_key FROM old) AS old_key FROM upd`,
      [t.u, this.projectId, own]);
    if (!placed.rows.length) {
      await withS3CleanupBudget(() => this.storage.delete(own)).catch(() => {});
      throw new FilelayerError('upload_closed');
    }
    // The object an earlier PUT of this upload placed, now replaced. The token's own key never holds bytes.
    const old = placed.rows[0]!.old_key;
    if (old && old !== t.key && old !== own) await withS3CleanupBudget(() => this.storage.delete(old)).catch(() => {});
  }

  /** The handler's GET target behind files.downloadUrl. */
  async serveSigned(token: string, range: string | null): Promise<Delivery> {
    const t = this.#verify(token, 'get');
    const head = await this.storage.head(t.key!);
    if (!head) throw this.#notFound();
    return this.#deliver(t.key!, head.size, String(t.t), String(t.n), String(t.d), range, 'private, no-store');
  }

  // ------------------------------------------------------------------ shares and links

  readonly shares = {
    link: async (fileId: unknown, options: unknown, meta: Meta = {}): Promise<Share> => {
      const { actor, ...body } = splitActor(options);
      checkPart('shares.link.body', body, 'body');
      const p = await this.principal(actor);
      const action = ROUTES['shares.link'].audit;
      const f = await this.#visible(p, action, fileId, 'share');
      const refusal = this.#mayShare(p, f);
      if (refusal) return this.#deny(p, action, this.#forbidden(refusal), { fileId: f.id });
      const b = body as { expiresIn?: number | string; maxDownloads?: number | null };
      const lifetime = seconds(b.expiresIn ?? this.settings.linkLifetimeDefault);
      if (lifetime > seconds(this.settings.linkLifetimeMax)) {
        throw new FilelayerError('invalid_argument', `expiresIn is longer than linkLifetimeMax (${this.settings.linkLifetimeMax}).`, { param: 'body.expiresIn' });
      }
      const requestHash = hash(JSON.stringify({ f: f.id, b }));
      const priorLink = async (): Promise<Share | null> => {
        const prior = await this.db.query<{ id: string; request_hash: string }>(
          `SELECT id, request_hash FROM filelayer."grant" WHERE workspace_id = $1 AND created_by = $2 AND idempotency_key = $3`, [p.workspaceId, p.actorId, meta.idempotencyKey]);
        if (!prior.rows[0]) return null;
        if (prior.rows[0].request_hash !== requestHash) throw new FilelayerError('idempotency_key_reused');
        return this.#share(prior.rows[0].id, null);
      };
      if (meta.idempotencyKey) {
        const prior = await priorLink();
        if (prior) return prior;
      }
      // The link's address is needed before the grant is written: without it, nothing is written.
      const base = `${this.publicUrl}${this.mount}`;
      const secret = randomBytes(32).toString('base64url');
      const id = uuidv7();
      // Under the file's row lock, the one files.setAccess takes: the access checked above may have
      // changed since, so it is read again here, and a link is never written beside a change that
      // would have revoked it (D209).
      const late = await inTransaction(this.db, async (tx) => {
        const now = (await tx.query<{ state: string }>('SELECT state FROM filelayer.file WHERE id = $1 FOR SHARE', [f.id])).rows[0];
        if (!now || now.state !== 'ready') return 'gone' as const;
        // Access is the file's grants, read in a statement after the lock: a change that held it has
        // committed by now.
        const access = await this.#accessOf(tx, f.id);
        const again = this.#mayShare(p, { ...f, access });
        if (again) return again;
        // ON CONFLICT DO NOTHING on the Idempotency-Key's index, as in uploads.create.
        const r = await tx.query(
          `INSERT INTO filelayer."grant" (id, project_id, workspace_id, file_id, subject_type, capabilities, secret_hash, expires_at, max_downloads, created_by, idempotency_key, request_hash)
           VALUES ($1, $2, $3, $4, 'link', ARRAY['read'], $5, now() + make_interval(secs => $6::double precision), $7, $8, $9, $10)
           ON CONFLICT (workspace_id, created_by, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
          // The expiry is on the database's clock, the one links.resolve compares it with (b2, alpha.7).
          [id, p.projectId, p.workspaceId, f.id, hash(secret), lifetime, b.maxDownloads ?? null, p.actorId, meta.idempotencyKey ?? null, requestHash]);
        return r.rows.length ? null : 'taken' as const;
      });
      if (late === 'gone') return this.#deny(p, action, new FilelayerError('not_found'), { fileId: f.id });
      if (late === 'taken') {
        // Another call with this key wrote its link first: answer as a retry would.
        const prior = await priorLink();
        if (prior) return prior;
        throw new Error('filelayer: a link with this Idempotency-Key was there at the insert and is not there now');
      }
      if (late) return this.#deny(p, action, this.#forbidden(late), { fileId: f.id });
      await this.audit(p, action, 'allow', { fileId: f.id, grantId: id });
      return this.#share(id, `${base}/l/${secret}`);
    },

    list: async (fileId: unknown, options: unknown): Promise<{ shares: Share[] }> => {
      const { actor } = splitActor(options, 'shares.list');
      const p = await this.principal(actor);
      const action = ROUTES['shares.list'].audit;
      const f = await this.#visible(p, action, fileId, 'share');
      const refusal = this.#mayShare(p, f);
      if (refusal) return this.#deny(p, action, this.#forbidden(refusal), { fileId: f.id });
      const r = await this.db.query<{ id: string }>(`SELECT id FROM filelayer."grant" WHERE file_id = $1 AND subject_type = 'link' ORDER BY id DESC`, [f.id]);
      await this.audit(p, action, 'allow', { fileId: f.id });
      return { shares: await Promise.all(r.rows.map((x) => this.#share(x.id, null))) };
    },

    revoke: async (shareId: unknown, options: unknown): Promise<void> => {
      const { actor } = splitActor(options, 'shares.revoke');
      const p = await this.principal(actor);
      const action = ROUTES['shares.revoke'].audit;
      const id = decodeId('shr', shareId, 'shareId');
      const g = (await this.db.query<{ id: string; file_id: string; created_by: string | null; revoked_at: Date | null }>(
        `SELECT id, file_id, created_by, revoked_at FROM filelayer."grant" WHERE id = $1 AND workspace_id = $2 AND subject_type = 'link'`, [id, p.workspaceId])).rows[0];
      const f = g ? await this.#file(g.file_id, p.workspaceId) : null;
      if (!g || !f || f.state !== 'ready' && f.state !== 'trashed' || !this.#sees(p, f)) return this.#deny(p, action, this.#notFound(), { grantId: g ? id : null });
      const allowed = g.created_by === p.actorId || this.#mayManage(p, f) === null;
      if (!allowed) return this.#deny(p, action, this.#forbidden(p.role === 'viewer' ? 'role_too_low' : 'not_owner'), { fileId: f.id, grantId: g.id });
      await this.db.query(`UPDATE filelayer."grant" SET revoked_at = now(), revoke_reason = 'revoked' WHERE id = $1 AND revoked_at IS NULL`, [g.id]);
      await this.audit(p, action, 'allow', { fileId: f.id, grantId: g.id });
    },
  };

  async #share(id: string, url: string | null): Promise<Share> {
    // unexpired on the database's clock, the one links.resolve decides with (b2, alpha.7).
    const g = (await this.db.query<{ id: string; file_id: string; expires_at: Date; max_downloads: number | null; download_count: number; created_by_ext: string | null; created_at: Date; revoked_at: Date | null; file_state: string; unexpired: boolean }>(
      `SELECT g.*, a.external_id AS created_by_ext, f.state AS file_state, g.expires_at > now() AS unexpired FROM filelayer."grant" g
         JOIN filelayer.file f ON f.id = g.file_id LEFT JOIN filelayer.actor a ON a.id = g.created_by WHERE g.id = $1 AND g.project_id = $2`, [id, this.projectId])).rows[0]!;
    const active = !g.revoked_at && g.unexpired && (g.max_downloads === null || g.download_count < g.max_downloads) && g.file_state === 'ready';
    return {
      id: encodeId('shr', g.id),
      kind: 'link',
      fileId: encodeId('file', g.file_id),
      ...(url ? { url } : {}),
      expiresAt: iso(g.expires_at),
      maxDownloads: g.max_downloads,
      downloadCount: g.download_count,
      createdBy: g.created_by_ext,
      createdAt: iso(g.created_at),
      revokedAt: g.revoked_at ? iso(g.revoked_at) : null,
      active,
    };
  }

  readonly links = {
    /** links.content. HEAD does not count as a download; the limit is taken atomically. */
    resolve: async (secret: string, method: 'GET' | 'HEAD', range: string | null): Promise<Delivery> => {
      await this.ready();
      if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) throw this.#notFound();
      // N313: the same one lookup for every secret, live or not. A link that exists and is refused
      // leaves a link.download deny in its file's workspace, with why; an unknown secret leaves
      // nothing, as there is nobody to tell. The visitor gets the same not_found either way.
      const row = await this.#linkRow(secret);
      if (!row) throw this.#notFound();
      const why = linkRefusal(row);
      if (why) return this.#linkDenied(row, why, method);
      // D167: the app's rule, with no actor, BEFORE a download is taken: a refused link spends nothing.
      if (this.#fileAccess) {
        const linked = await this.#file(row.file_id, row.workspace_id);
        const refused = linked ? await this.#appRule(null, 'download', linked) : 'file_purged';
        if (refused) return this.#linkDenied(row, refused, method);
      }
      if (method === 'GET') {
        const taken = await this.db.query(
          `UPDATE filelayer."grant" SET download_count = download_count + 1
            WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_downloads IS NULL OR download_count < max_downloads) RETURNING id`, [row.id]);
        // Refused between the lookup and now: the last download went to another request, most often.
        if (!taken.rows.length) {
          const now = await this.#linkRow(secret);
          return this.#linkDenied(row, (now && linkRefusal(now)) || 'link_used_up', method);
        }
      }
      const f = (await this.#file(row.file_id, row.workspace_id))!;
      if (method === 'GET') await this.audit(null, ROUTES['links.content'].audit, 'allow', { workspaceId: row.workspace_id, fileId: f.id, grantId: row.id });
      return this.#deliver(f.storage_key!, Number(f.size_bytes), f.content_type!, f.name, 'attachment', range, 'private, no-store', method === 'HEAD');
    },
  };

  async #linkRow(secret: string): Promise<LinkRow | undefined> {
    return (await this.db.query<LinkRow>(
      `SELECT g.id, g.workspace_id, g.file_id, g.revoked_at IS NOT NULL AS revoked, g.revoke_reason, g.expires_at <= now() AS expired,
              (g.max_downloads IS NOT NULL AND g.download_count >= g.max_downloads) AS used_up, f.state AS file_state
         FROM filelayer."grant" g JOIN filelayer.file f ON f.id = g.file_id
        WHERE g.secret_hash = $1 AND g.project_id = $2 AND g.subject_type = 'link'`, [hash(secret), this.projectId])).rows[0];
  }

  /**
   * N313: records a refused link and answers not_found. HEAD records nothing, as an allowed HEAD
   * does not: link previews send it. Managed writes it after the request's transaction, with the
   * other refusals.
   */
  async #linkDenied(row: LinkRow, reason: LinkRefusal | AppRuleRefusal, method: 'GET' | 'HEAD'): Promise<never> {
    if (method === 'GET') {
      const pending = requestContext.getStore()?.denials;
      if (pending) pending.push({ actor: null, action: ROUTES['links.content'].audit, reason, fileId: row.file_id, grantId: row.id, uploadId: null, at: new Date(), link: { workspaceId: row.workspace_id } });
      else await this.#writeLinkDenial(row.workspace_id, row.file_id, row.id, reason, null);
    }
    throw this.#notFound();
  }

  /**
   * Anyone holding a dead link can send it again and again, with no session: about one row per link
   * and reason an hour. The check reads the workspace's latest LINK_DENIAL_WINDOW rows, so it costs
   * the same whatever the trail's size (a workspace that records more than that in an hour may get
   * one more). A lock per link and reason in the same statement: whoever does not get it writes
   * nothing, as another attempt is writing. Nothing of the visitor's: no address, no agent, no
   * request id either, which would lead to the app's logs, which have the address.
   */
  async #writeLinkDenial(workspaceId: string, fileId: string, grantId: string, reason: string, at: Date | null): Promise<void> {
    // The lock in a statement of its own, before the insert. In one statement the insert's snapshot is
    // taken before the lock: a call that started while another was writing, and got the lock once that
    // one had committed, did not see its row and wrote a second (02, real PostgreSQL, 31 Dec 2026: 2 of
    // 30 rounds of 12 refused GETs at once). Here the insert starts after the lock, so it sees every
    // row written by whoever held it.
    await inTransaction(this.db, async (tx) => {
      const mine = await tx.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtextextended($1::uuid::text || $2, 0)) AS ok`, [grantId, reason]);
      if (!mine.rows[0]?.ok) return;
      await tx.query(
      `INSERT INTO filelayer.audit_event (project_id, workspace_id, actor_id, action, decision, reason, file_id, grant_id, request_id, occurred_at)
       SELECT $1, $2, NULL, $3, 'deny', $4, $5, $6::uuid, NULL, COALESCE($7::timestamptz, clock_timestamp())
        WHERE NOT EXISTS (
          SELECT 1 FROM (SELECT grant_id, action, decision, reason, recorded_at FROM filelayer.audit_event
                          WHERE workspace_id = $2 ORDER BY id DESC LIMIT ${LINK_DENIAL_WINDOW}) recent
           WHERE recent.grant_id = $6::uuid AND recent.action = $3 AND recent.decision = 'deny' AND recent.reason = $4
             AND recent.recorded_at > now() - interval '1 hour')`,
      [this.projectId, workspaceId, ROUTES['links.content'].audit, reason, fileId, grantId, at]);
    });
  }

  readonly public = {
    /** public.content: the bytes of a public file, to anyone. */
    content: async (fileParam: unknown, range: string | null, method: 'GET' | 'HEAD'): Promise<Delivery> => {
      await this.ready();
      let fileId: string;
      try { fileId = decodeId('file', fileParam, 'fileId'); } catch { throw this.#notFound(); }
      const r = await this.db.query<{ workspace_id: string }>(
        `SELECT f.workspace_id FROM filelayer.file f WHERE f.id = $1 AND f.project_id = $2 AND f.state = 'ready'
            AND EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.subject_type = 'anonymous' AND g.revoked_at IS NULL)`, [fileId, this.projectId]);
      if (!r.rows[0]) throw this.#notFound();
      const f = (await this.#file(fileId, r.rows[0].workspace_id))!;
      if (!this.#fileAccess) return this.#deliver(f.storage_key!, Number(f.size_bytes), f.content_type!, f.name, 'inline', range, 'public, max-age=300', method === 'HEAD');
      // D167: with fileAccess, a public file is asked about on every request, with no actor, and served
      // private, no-store: a rule that refuses later must not be outrun by a shared cache.
      const refused = await this.#appRule(null, 'read', f);
      // Not recorded, as no public read is (public.content: audit null): anyone can send it, endlessly.
      if (refused) throw this.#notFound();
      return this.#deliver(f.storage_key!, Number(f.size_bytes), f.content_type!, f.name, 'inline', range, 'private, no-store', method === 'HEAD');
    },
  };

  // ------------------------------------------------------------------ jobs

  // The clock starts with the instance: a process that lives ten minutes runs them, a short one does not slow its first requests.
  #lastJobs = Date.now();

  // ------------------------------------------------------------------ the audit trail

  /** An event's id as one workspace sees it: keyed per project and workspace, never the counter. */
  #auditListId(workspaceId: string, eventId: string): string {
    const mac = createHmac('sha256', this.#auditKey!).update(`aud-id\0${workspaceId}\0${eventId}`).digest();
    let n = BigInt(`0x${mac.subarray(0, 17).toString('hex')}`);
    let out = '';
    for (let i = 0; i < 26; i++) { out = BASE32[Number(n & 31n)] + out; n >>= 5n; }
    return `aud_${out}`;
  }

  /** A cursor sealed for one workspace and one set of filters: anything else opens as bad_cursor. */
  #sealCursor(scope: string, lastId: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#cursorKey(), iv);
    c.setAAD(Buffer.from(scope));
    const body = Buffer.concat([c.update(lastId, 'utf8'), c.final()]);
    return `c1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
  }

  #openCursor(scope: string, cursor: string): string {
    try {
      if (!cursor.startsWith('c1.')) throw new Error('format');
      const raw = Buffer.from(cursor.slice(3), 'base64url');
      const d = createDecipheriv('aes-256-gcm', this.#cursorKey(), raw.subarray(0, 12));
      d.setAAD(Buffer.from(scope));
      d.setAuthTag(raw.subarray(12, 28));
      const id = Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
      if (!/^[0-9]{1,19}$/.test(id)) throw new Error('id');
      return id;
    } catch {
      throw new FilelayerError('bad_cursor', undefined, { param: 'cursor' });
    }
  }

  #cursorKey(): Buffer {
    return createHmac('sha256', this.#auditKey!).update('aud-cursor').digest();
  }

  /**
   * Records the auditRetention this process runs with (and, when it is not the last one recorded,
   * an audit.retention event), and answers the window in force in days: the longest seen in the last
   * 7 days, so a shorter value waits a week; null when one of them keeps everything.
   */
  async #seeRetention(): Promise<number | null> {
    const value = this.settings.auditRetention ?? 'none';
    const rows = async () => (await this.db.query<{ value: string; recent: boolean; last_seen: Date }>(
      `SELECT value, last_seen > now() - interval '7 days' AS recent, last_seen FROM filelayer.audit_retention_seen WHERE project_id = $1 ORDER BY last_seen DESC`, [this.projectId])).rows;
    const before = await rows();
    // A core that does not note (the service's): the window of what the app's cores recorded, nothing written.
    if (!this.#noteRetention) return this.#retentionWindow(before.filter((r) => r.recent).map((r) => r.value));
    await this.db.query(
      // N345: never back. A request that began before another one that already wrote would set an
      // older last_seen, which the forward-only trigger refuses, failing the whole request with a 500.
      `INSERT INTO filelayer.audit_retention_seen AS seen (project_id, value, last_seen) VALUES ($1, $2, now())
       ON CONFLICT (project_id, value) DO UPDATE SET last_seen = greatest(seen.last_seen, now())`, [this.projectId, value]);
    const after = await rows();
    const windowBefore = this.#retentionWindow(before.filter((r) => r.recent).map((r) => r.value));
    const windowNow = this.#retentionWindow(after.filter((r) => r.recent).map((r) => r.value));
    // An event when the value is new to the project, or the window in force moves (N46): not every
    // start of a process that runs with a value already seen.
    const isNew = !before.some((r) => r.value === value) && !(before.length === 0 && value === 'none');
    if (isNew || (before.length > 0 && windowBefore !== windowNow)) {
      const last = before.find((r) => r.value !== value)?.value;
      await this.audit(null, 'audit.retention', 'allow', { workspaceId: null, reason: `from:${last === undefined || last === 'none' ? 'null' : last} to:${value === 'none' ? 'null' : value}` });
    }
    return windowNow;
  }

  /** The window in force, in days, from the values seen in the last 7 days: the longest, capped by the plan, never under 30; null keeps all. */
  #retentionWindow(recent: string[]): number | null {
    const longest = recent.includes('none') ? Infinity : Math.max(...recent.map((v) => Number(v.slice(0, -1))));
    const window = Math.min(longest, this.#auditRetentionCapDays ?? Infinity);
    return Number.isFinite(window) ? Math.max(window, AUDIT_RETENTION_MIN_DAYS) : null;
  }

  /** What a reader in one workspace may learn of an event. */
  async #listEvent(p: Principal, row: AuditRow): Promise<AuditEvent> {
    let fileId: string | null = null;
    let shareId: string | null = null;
    let uploadId: string | null = null;
    let hidden = false;
    // The file the event is about: from the row, or from its share or upload.
    const fileRow = row.file_id ?? row.grant_file_id ?? row.upload_file_id;
    if (fileRow) {
      const f = (await this.db.query<{ workspace_id: string; owner_id: string | null; state: string; private: boolean }>(
        `SELECT f.workspace_id, f.owner_id, f.state,
                NOT EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type IN ('workspace', 'anonymous')) AS private
           FROM filelayer.file f WHERE f.id = $1`, [fileRow])).rows[0];
      if (f && f.workspace_id === p.workspaceId) {
        // Judged by the file's state now: purged, nothing is known of it; private and not the reader's, hidden.
        hidden = f.state === 'purged' || (f.private && f.owner_id !== p.actorId && this.settings.adminPrivateAccess !== 'read');
        if (!hidden) {
          fileId = row.file_id ? encodeId('file', row.file_id) : null;
          shareId = row.grant_id ? encodeId('shr', row.grant_id) : null;
          uploadId = row.upload_id ? encodeId('upl', row.upload_id) : null;
        }
      } else if (!f) hidden = true;
    }
    return {
      id: this.#auditListId(p.workspaceId, row.id),
      at: iso(row.occurred_at),
      action: row.action as AuditEvent['action'],
      decision: row.decision,
      reason: row.reason,
      actor: row.actor_ext,
      workspace: p.workspace,
      fileId,
      shareId,
      uploadId,
      private: hidden,
      external: row.external === true,
      requestId: row.request_id,
    };
  }

  readonly auditTrail = {
    list: async (options: unknown): Promise<{ events: AuditEvent[]; nextCursor: string | null }> => {
      const { actor, ...query } = splitActor(options);
      checkPart('audit.list.query', query, 'query');
      const p = await this.principal(actor);
      const action = ROUTES['audit.list'].audit;
      if (p.role === null) return this.#deny(p, action, this.#notFound());
      if (ROLE_RANK[p.role] < ROLE_RANK.admin) return this.#deny(p, action, this.#forbidden('role_too_low'));
      const q = query as { limit?: number; cursor?: string; fileId?: string; user?: string; decision?: 'allow' | 'deny'; action?: string; since?: string; until?: string };
      const limit = q.limit ?? 50;
      const { cursor: _c, limit: _l, ...filters } = q;
      const scope = `${p.workspaceId}\0${JSON.stringify(Object.fromEntries(Object.entries(filters).sort(([a], [b]) => (a < b ? -1 : 1))))}`;
      const before = q.cursor !== undefined ? this.#openCursor(scope, q.cursor) : null;
      const empty = async () => { await this.audit(p, action, 'allow'); return { events: [], nextCursor: null }; };
      // Times that do not parse, or a window that closes before it opens: nothing, never an error that tells.
      const since = q.since ? new Date(q.since) : null;
      const until = q.until ? new Date(q.until) : null;
      if ((since && Number.isNaN(since.getTime())) || (until && Number.isNaN(until.getTime()))) throw new FilelayerError('invalid_argument', 'since and until must be RFC 3339 times.', { param: since && Number.isNaN(since.getTime()) ? 'query.since' : 'query.until' });
      if (since && until && until <= since) return empty();
      let fileFilter: string | null = null;
      if (q.fileId !== undefined) {
        // Only a file of this workspace that the reader may see as such: another workspace's, a
        // missing one and one the reader sees as private all give the same empty list.
        fileFilter = decodeId('file', q.fileId, 'query.fileId');
        const f = (await this.db.query<{ owner_id: string | null; state: string; private: boolean }>(
          `SELECT f.owner_id, f.state, NOT EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type IN ('workspace', 'anonymous')) AS private
             FROM filelayer.file f WHERE f.id = $1 AND f.workspace_id = $2`, [fileFilter, p.workspaceId])).rows[0];
        if (!f || f.state === 'purged' || (f.private && f.owner_id !== p.actorId && this.settings.adminPrivateAccess !== 'read')) return empty();
      }
      const r = await this.db.query<AuditRow>(
        `SELECT e.id::text AS id, e.occurred_at, e.action, e.decision, e.reason, e.file_id, e.grant_id, e.upload_id, e.request_id,
                a.external_id AS actor_ext, g.file_id AS grant_file_id, u.file_id AS upload_file_id, e.external
           FROM filelayer.audit_event e
           LEFT JOIN filelayer.actor a ON a.id = e.actor_id
           LEFT JOIN filelayer."grant" g ON g.id = e.grant_id
           LEFT JOIN filelayer.upload_session u ON u.id = e.upload_id
          WHERE e.project_id = $1 AND e.workspace_id = $2
            AND ($3::bigint IS NULL OR e.id < $3::bigint)
            AND ($4::uuid IS NULL OR e.file_id = $4::uuid OR g.file_id = $4::uuid OR u.file_id = $4::uuid)
            AND ($5::text IS NULL OR a.external_id = $5)
            AND ($6::text IS NULL OR e.decision = $6)
            AND ($7::text IS NULL OR e.action = $7)
            AND ($8::timestamptz IS NULL OR e.occurred_at >= $8::timestamptz)
            AND ($9::timestamptz IS NULL OR e.occurred_at < $9::timestamptz)
          ORDER BY e.id DESC LIMIT $10`,
        [this.projectId, p.workspaceId, before, fileFilter, q.user ?? null, q.decision ?? null, q.action ?? null, since, until, limit + 1]);
      const rows = r.rows.slice(0, limit);
      const events: AuditEvent[] = [];
      for (const row of rows) events.push(await this.#listEvent(p, row));
      await this.audit(p, action, 'allow');
      const last = rows.at(-1);
      return { events, nextCursor: r.rows.length > limit && last ? this.#sealCursor(scope, last.id) : null };
    },

    /**
     * The whole project's trail, oldest first, every id, for the app's server (never the handler).
     * An async iterable of events; NDJSON over the API in Managed.
     */
    export: (options: unknown = {}): AsyncIterable<AuditExportEvent> => {
      const self = this;
      return {
        async *[Symbol.asyncIterator]() {
          if (!options || typeof options !== 'object' || Array.isArray(options)) throw new FilelayerError('invalid_argument', 'The options object is required.', { param: 'options' });
          checkPart('audit.export.query', options, 'query');
          const q = options as { after?: string; until?: string; limit?: number };
          await self.ready();
          let after = q.after ? q.after.slice(4) : '0';
          // The pattern lets through numbers no event can have (above int8): a plain refusal, not a database error (N47).
          if (BigInt(after) > 9223372036854775807n) throw new FilelayerError('invalid_argument', 'after is not an event of this project.', { param: 'query.after' });
          let left = q.limit ?? 10_000;
          const until = q.until ? new Date(q.until) : null;
          if (until && Number.isNaN(until.getTime())) throw new FilelayerError('invalid_argument', 'until must be an RFC 3339 time.', { param: 'query.until' });
          await self.inRequest(() => self.audit(null, ROUTES['audit.export'].audit, 'allow', { workspaceId: null }));
          while (left > 0) {
            const batch = Math.min(left, 500);
            const r = await self.inRequest(() => self.db.query<AuditRow & { workspace_ext: string | null }>(
              `SELECT e.id::text AS id, e.occurred_at, e.action, e.decision, e.reason, e.file_id, e.grant_id, e.upload_id, e.request_id,
                      a.external_id AS actor_ext, w.external_id AS workspace_ext, e.external
                 FROM filelayer.audit_event e
                 LEFT JOIN filelayer.actor a ON a.id = e.actor_id
                 LEFT JOIN filelayer.workspace w ON w.id = e.workspace_id
                WHERE e.project_id = $1 AND e.id > $2::bigint AND ($3::timestamptz IS NULL OR e.occurred_at < $3::timestamptz)
                ORDER BY e.id LIMIT $4`, [self.projectId, after, until, batch]));
            for (const row of r.rows) {
              yield {
                id: `aud_${row.id}`, at: iso(row.occurred_at), action: row.action as AuditExportEvent['action'], decision: row.decision, reason: row.reason,
                actor: row.actor_ext, workspace: row.workspace_ext,
                fileId: row.file_id ? encodeId('file', row.file_id) : null,
                shareId: row.grant_id ? encodeId('shr', row.grant_id) : null,
                uploadId: row.upload_id ? encodeId('upl', row.upload_id) : null,
                external: row.external === true,
                requestId: row.request_id,
              };
            }
            left -= r.rows.length;
            if (r.rows.length < batch) break;
            after = r.rows.at(-1)!.id;
          }
        },
      };
    },
  };

  readonly trash = {
    /**
     * Empty the project's trash for good: every file trashed at or before the cutoff becomes due now,
     * so the next jobs.run purges it through its one purge path. The first call fixes the cutoff
     * (the database's now) and returns it as before; the calls that follow pass it back, so a file
     * trashed while they run is not swept up. Each batch is one short transaction that marks its
     * files, moves their purge job and writes a trash.empty event per file. purge_after only moves
     * earlier: a file already due keeps its time and is not counted. A file under retention is
     * counted in held and heldBytes and left alone. Once marked, files.restore refuses the file.
     * The app's server only: the mounted handler never serves it.
     */
    empty: async (options: unknown): Promise<TrashEmptyResult> => {
      const o = trashOptions(options);
      await this.ready();
      const tx = <T>(fn: () => Promise<T>): Promise<T> => this.inRequest(fn);
      const now = (await tx(() => this.db.query<{ now: Date }>('SELECT now() AS now'))).rows[0]!.now;
      // A cutoff in the future would sweep up files trashed after the call: refused, by the database's clock.
      if (o.before && o.before.getTime() > now.getTime()) throw new FilelayerError('invalid_argument', 'before must not be in the future.', { param: 'before' });
      const before = o.before ?? now;
      const r: TrashEmptyResult = { before: before.toISOString(), marked: 0, bytes: 0, held: 0, heldBytes: 0, more: false };
      let left = o.limit;
      while (left > 0) {
        const n = Math.min(left, JOBS_BATCH);
        const row = (await tx(() => this.db.query<{ n: number; bytes: string }>(
          `WITH m AS (
             UPDATE filelayer.file SET purge_after = now(), updated_at = now()
              WHERE id IN (SELECT id FROM filelayer.file
                            WHERE project_id = $2 AND state = 'trashed' AND trashed_at <= $3 AND purge_after > now()
                              AND (retain_until IS NULL OR retain_until <= now())
                            ORDER BY trashed_at, id LIMIT $1 FOR UPDATE SKIP LOCKED)
              RETURNING id, workspace_id, current_version_id),
           j AS (UPDATE filelayer.job SET run_after = now() WHERE file_id IN (SELECT id FROM m) AND kind = 'purge_file' AND state = 'queued'),
           a AS (INSERT INTO filelayer.audit_event (project_id, workspace_id, actor_id, action, decision, file_id, occurred_at)
                 SELECT $2, m.workspace_id, NULL, 'trash.empty', 'allow', m.id, clock_timestamp() FROM m)
           SELECT count(*)::int AS n, coalesce(sum(v.size_bytes), 0)::text AS bytes
             FROM m LEFT JOIN filelayer.file_version v ON v.id = m.current_version_id`,
          [n, this.projectId, before]))).rows[0]!;
        r.marked += row.n;
        r.bytes += Number(row.bytes);
        left -= row.n;
        if (row.n < n) break;
      }
      {
        // Anything left to mark under this cutoff: past the limit, or a row another transaction held
        // (SKIP LOCKED passes over it), which the next call then marks.
        r.more = (await tx(() => this.db.query<{ more: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM filelayer.file WHERE project_id = $1 AND state = 'trashed' AND trashed_at <= $2 AND purge_after > now()
                            AND (retain_until IS NULL OR retain_until <= now())) AS more`, [this.projectId, before]))).rows[0]!.more;
      }
      const held = (await tx(() => this.db.query<{ n: number; bytes: string }>(
        `SELECT count(*)::int AS n, coalesce(sum(v.size_bytes), 0)::text AS bytes
           FROM filelayer.file f LEFT JOIN filelayer.file_version v ON v.id = f.current_version_id
          WHERE f.project_id = $1 AND f.state = 'trashed' AND f.trashed_at <= $2 AND f.retain_until > now()`, [this.projectId, before]))).rows[0]!;
      r.held = held.n;
      r.heldBytes = Number(held.bytes);
      return r;
    },
  };

  readonly jobs = {
    /**
     * The work behind the deletion promises, in short transactions (N252). Each batch claims its rows,
     * changes their state and writes their audit events in ONE statement and commits; the store is
     * called only between transactions, never inside one, so a slow or refusing store holds no
     * database connection. A run can be cut at any point and the next goes on; two at once never do
     * the same work twice (SKIP LOCKED); a store call that fails is counted and its row left for the
     * next run. A row another run holds is passed over and is that run's: it does not make more true.
     * Call it outside a request's transaction: inside one, its transactions would join it.
     */
    run: async (options: unknown = {}): Promise<JobsResult> => {
      const o = jobsOptions(options);
      await this.ready();
      const deadline = o.maxMs === undefined ? Infinity : Date.now() + o.maxMs;
      const timeUp = () => Date.now() >= deadline;
      // One short transaction each in Managed (a top-level inRequest is its own); self-hosted runs
      // each statement on its own, and each claim is one statement, so it is atomic there too.
      const tx = <T>(fn: () => Promise<T>): Promise<T> => this.inRequest(fn);
      const r: JobsResult = { purged: 0, expired: 0, orphans: 0, audit: 0, bytesRemoved: 0, storeFailures: 0, more: false, oldestPendingAt: null };
      let stopped = false;

      if (o.dryRun) {
        // Counts what steps 1 and 2 would do now, up to limit, and writes nothing: not the database,
        // not the store, not the audit trail.
        const c = (await tx(() => this.db.query<{ trashed: number; open: number }>(
          `SELECT (SELECT count(*)::int FROM filelayer.file WHERE project_id = $1 AND state = 'trashed' AND purge_after <= now() AND (retain_until IS NULL OR retain_until <= now())) AS trashed,
                  (SELECT count(*)::int FROM filelayer.upload_session WHERE project_id = $1 AND state = 'open' AND expires_at <= now()) AS open`,
          [this.projectId]))).rows[0]!;
        r.purged = Math.min(c.trashed, o.limit);
        r.expired = Math.min(c.open, o.limit);
        r.more = c.trashed > o.limit || c.open > o.limit;
        r.oldestPendingAt = await this.#oldestPending(tx);
        return r;
      }

      // 1. Trashed files past purgeAfter and not under retention (a file whose retain_until is still
    //    ahead is left alone, here as in trash.empty), a batch per transaction: purged (no route serves it, restore
      //    is refused), grants revoked, the purge job done and the file.purge event, in one statement:
      //    the event's time is the change's, and the two commit together or not at all.
      let left = o.limit;
      while (left > 0 && !timeUp()) {
        const n = Math.min(left, JOBS_BATCH);
        const rows = (await tx(() => this.db.query<{ id: string }>(
          `WITH f AS (
             UPDATE filelayer.file SET state = 'purged', current_version_id = NULL, updated_at = now(), ${FORGET_FILE}
              WHERE id IN (SELECT id FROM filelayer.file WHERE project_id = $2 AND state = 'trashed' AND purge_after <= now() AND (retain_until IS NULL OR retain_until <= now()) ORDER BY purge_after LIMIT $1 FOR UPDATE SKIP LOCKED)
              RETURNING id, workspace_id),
           ${forgetPeople('f')},
           j AS (UPDATE filelayer.job SET state = 'done', finished_at = now() WHERE file_id IN (SELECT id FROM f) AND kind = 'purge_file' AND state = 'queued'),
           a AS (INSERT INTO filelayer.audit_event (project_id, workspace_id, actor_id, action, decision, file_id, occurred_at)
                 SELECT $2, f.workspace_id, NULL, 'file.purge', 'allow', f.id, clock_timestamp() FROM f)
           SELECT id FROM f`, [n, this.projectId]))).rows;
        r.purged += rows.length;
        left -= rows.length;
        if (rows.length < n) break;
      }
      if (left === 0 || timeUp()) stopped = true;

      // The bytes of purged files, including any a previous run could not remove (N315). One
      // statement claims up to limit versions and stamps delete_tried_at before the store is called,
      // so a refused delete, or one that brings the process down, goes to the back of the queue: the
      // order is when each was last tried, or else when its file was purged. Only versions not tried
      // since this call began are taken, so each is tried at most once per call, and two runs at once
      // never take the same one (SKIP LOCKED). The store is called outside any transaction; a removed
      // version is then marked in a transaction of its own.
      if (!timeUp()) {
        const began = (await tx(() => this.db.query<{ t: Date }>('SELECT clock_timestamp() AS t'))).rows[0]!.t;
        const versions = (await tx(() => this.db.query<{ id: string; storage_key: string }>(
          `UPDATE filelayer.file_version SET delete_tried_at = clock_timestamp()
            WHERE id IN (SELECT v.id FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id
                          WHERE f.project_id = $2 AND f.state = 'purged' AND v.state <> 'purged'
                            AND (v.delete_tried_at IS NULL OR v.delete_tried_at < $3)
                          ORDER BY coalesce(v.delete_tried_at, f.updated_at), v.id
                          LIMIT $1 FOR UPDATE OF v SKIP LOCKED)
            RETURNING id, storage_key`, [o.limit, this.projectId, began]))).rows;
        if (versions.length === o.limit) stopped = true;
        for (const v of versions) {
          // Past maxMs, stop: a version claimed and not reached keeps its stamp and waits its turn.
          if (timeUp()) { stopped = true; break; }
          try {
            await this.storage.delete(v.storage_key);
          } catch (e) {
            r.storeFailures += 1;
            console.error('[filelayer] purge: the store refused a delete; the next run retries it', e);
            continue;
          }
          await tx(() => this.db.query(`UPDATE filelayer.file_version SET state = 'purged' WHERE id = $1`, [v.id]));
          r.bytesRemoved += 1;
        }
      }

      // 2. Uploads that expired open, a batch per transaction: closed, their file never appears, and
      //    their upload.expire event, in one statement; then what arrived is removed from the store,
      //    outside it. A claimed batch's store work is finished even past maxMs, so nothing is left
      //    half done: maxMs is checked between batches.
      left = o.limit;
      while (left > 0 && !timeUp()) {
        const n = Math.min(left, JOBS_BATCH);
        const ups = (await tx(() => this.db.query<{ id: string; version_id: string; storage_key: string; store_upload_id: string | null; part_count: number | null }>(
          `WITH closed AS (
             UPDATE filelayer.upload_session SET state = 'expired', closed_at = now(), ${FORGET_SESSION}
              WHERE id IN (SELECT id FROM filelayer.upload_session WHERE project_id = $2 AND state = 'open' AND expires_at <= now() ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED)
              RETURNING id, file_id, version_id, workspace_id, store_upload_id, part_count),
           f AS (UPDATE filelayer.file SET state = 'purged', updated_at = now(), ${FORGET_FILE} WHERE id IN (SELECT file_id FROM closed) AND state = 'uploading' RETURNING id),
           ${forgetPeople('f', false)},
           a AS (INSERT INTO filelayer.audit_event (project_id, workspace_id, actor_id, action, decision, file_id, upload_id, occurred_at)
                 SELECT $2, c.workspace_id, NULL, 'upload.expire', 'allow', c.file_id, c.id, clock_timestamp() FROM closed c)
           SELECT c.id, c.version_id, c.store_upload_id, c.part_count, v.storage_key FROM closed c JOIN filelayer.file_version v ON v.id = c.version_id`,
          [n, this.projectId]))).rows;
        // The keys again, in a statement after the claim: one a PUT placed while the claim was on its way
        // is seen here, and no PUT places one once the session is closed (06, H1).
        if (ups.length) {
          const keys = new Map((await tx(() => this.db.query<{ id: string; storage_key: string }>('SELECT id, storage_key FROM filelayer.file_version WHERE id = ANY($1::uuid[])', [ups.map((x) => x.version_id)]))).rows.map((x) => [x.id, x.storage_key]));
          for (const x of ups) x.storage_key = keys.get(x.version_id) ?? x.storage_key;
        }
        for (const u of ups) {
          try {
            if (signs(this.storage) && u.store_upload_id) await this.storage.abortMultipart(u.storage_key, u.store_upload_id);
            else for (let k = 1; k <= (u.part_count ?? 0); k++) await this.storage.delete(`${u.storage_key}.part-${k}`);
            await this.storage.delete(u.storage_key);
          } catch (e) {
            r.storeFailures += 1;
            console.error('[filelayer] expired upload: the store refused; the orphan step or the next run removes it', e);
            continue;
          }
          await tx(() => this.db.query(`UPDATE filelayer.file_version SET state = 'purged' WHERE id = $1`, [u.version_id]));
        }
        r.expired += ups.length;
        left -= ups.length;
        if (ups.length < n) break;
      }
      if (left === 0 || timeUp()) stopped = true;

      // 2b. N275: files purged before this version still hold their name and people. The same
      //     forgetting as a purge (FORGET_FILE, forgetPeople), after the purges and expiries above so
      //     it never delays them, a batch per transaction up to limit. A file it has cleaned no longer
      //     matches, so each call moves on and the work ends. Only state 'purged'; no audit event.
      let oldLeft = false;
      let forgotten = 0;
      for (let budget = o.limit; budget > 0 && !timeUp();) {
        const n = Math.min(budget, JOBS_BATCH);
        const done = (await tx(() => this.db.query<{ n: number }>(
          `WITH o AS (
             UPDATE filelayer.file SET ${FORGET_FILE}
              WHERE id IN (SELECT id FROM filelayer.file WHERE project_id = $2 AND state = 'purged' AND ${STILL_NAMES}
                            ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
              RETURNING id),
           ${forgetPeople('o')}
           SELECT count(*)::int AS n FROM o`, [n, this.projectId]))).rows[0]!.n;
        forgotten += done;
        budget -= done;
        if (done < n) break;
        if (budget === 0) oldLeft = true;
      }
      // ... and new files left 'uploading' by an upload closed before this version (an abort, or a
      //     complete that found the upload expired): purged and forgotten the same way, so the bytes
      //     step removes what they hold. A file has one upload, made with it: closed means it can
      //     no longer complete (an open or completing upload is never taken).
      for (let budget = o.limit; budget > 0 && !timeUp();) {
        const n = Math.min(budget, JOBS_BATCH);
        const done = (await tx(() => this.db.query<{ n: number }>(
          `WITH o AS (
             UPDATE filelayer.file SET state = 'purged', updated_at = now(), ${FORGET_FILE}
              WHERE id IN (SELECT id FROM filelayer.file WHERE project_id = $2 AND state = 'uploading'
                              AND EXISTS (SELECT 1 FROM filelayer.upload_session u WHERE u.file_id = file.id AND u.state IN ('aborted', 'expired'))
                            ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
              RETURNING id),
           ${forgetPeople('o')}
           SELECT count(*)::int AS n FROM o`, [n, this.projectId]))).rows[0]!.n;
        forgotten += done;
        budget -= done;
        if (done < n) break;
        if (budget === 0) oldLeft = true;
      }
      if (timeUp()) { stopped = true; oldLeft = true; }

      // 3. Uploads open in the store with no open upload behind them (a create that failed after the
      //    store answered, or a store call above that failed). Only those older than the longest an
      //    upload can live plus a day, so an upload that can still complete is never touched.
      //    Only under this project's own prefix (in Managed's shared bucket, p/<project>/), and a key the
      //    store lists outside it is skipped, not trusted: a store that ignored the prefix must not
      //    let one project abort another's uploads. sweepOrphans false skips the step.
      if (signs(this.storage) && o.sweepOrphans && !timeUp()) {
        const age = (o.orphanAgeSeconds ?? ORPHAN_AGE_DEFAULT_SECONDS) * 1000;
        const prefix = `${this.#keyPrefix}w/`;
        // Told apart by key, which is unique to each upload (it carries the new version's id): R2 lists
        // an upload under a different id than the one its create returned.
        const open = new Set((await tx(() => this.db.query<{ storage_key: string }>(
          `SELECT v.storage_key FROM filelayer.upload_session u JOIN filelayer.file_version v ON v.id = u.version_id WHERE u.project_id = $1 AND u.state = 'open'`, [this.projectId]))).rows.map((x) => x.storage_key));
        for (const u of await this.storage.listOpenUploads(prefix)) {
          if (timeUp()) { stopped = true; break; }
          if (!u.key.startsWith(prefix)) continue;
          // A store that does not say when an upload began never has it treated as old.
          const began = u.initiated.getTime();
          if (open.has(u.key) || !Number.isFinite(began) || Date.now() - began < age) continue;
          try {
            await this.storage.abortMultipart(u.key, u.uploadId);
            r.orphans += 1;
          } catch (e) {
            r.storeFailures += 1;
            console.error('[filelayer] orphan upload: the store refused an abort; the next run retries it', e);
          }
        }
      }
      // 4. Audit events recorded (by the database's clock) before the window in force. Not with a
      //    project-scoped database: the app's role may not delete them, the service does it with its own.
      if (!timeUp()) {
        const window = await tx(() => this.#seeRetention());
        if (window !== null && !this.#scoped) {
          const gone = await tx(() => this.db.query<{ id: string }>(
            `DELETE FROM filelayer.audit_event WHERE id IN (
               SELECT id FROM filelayer.audit_event WHERE project_id = $1 AND recorded_at < now() - make_interval(days => $2) ORDER BY id LIMIT $3)
             RETURNING id`,
            [this.projectId, window, o.limit * 100]));
          r.audit = gone.rows.length;
        }
      }

      r.oldestPendingAt = await this.#oldestPending(tx);
      // More to do now: this call moved something forward (a file purged, an upload closed, bytes
      // removed), a step stopped at limit or maxMs, and something overdue is still there. A delete the
      // store keeps refusing shows in storeFailures and oldestPendingAt, never here, so a caller that
      // loops while more is true stops when the store is down (N315).
      const progressed = r.purged + r.expired + r.bytesRemoved > 0;
      r.more = (progressed && stopped && r.oldestPendingAt !== null) || (forgotten > 0 && oldLeft);
      return r;
    },
  };

  /** When the oldest overdue work still there fell due: a trashed file past purgeAfter, an upload past expiresAt, or a purged file's bytes not yet removed. */
  async #oldestPending(tx: <T>(fn: () => Promise<T>) => Promise<T>): Promise<string | null> {
    const row = (await tx(() => this.db.query<{ oldest: Date | null }>(
      `SELECT LEAST(
         (SELECT min(purge_after) FROM filelayer.file WHERE project_id = $1 AND state = 'trashed' AND purge_after <= now() AND (retain_until IS NULL OR retain_until <= now())),
         (SELECT min(expires_at) FROM filelayer.upload_session WHERE project_id = $1 AND state = 'open' AND expires_at <= now()),
         (SELECT min(COALESCE(f.purge_after, f.updated_at)) FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id
           WHERE f.project_id = $1 AND f.state = 'purged' AND v.state <> 'purged')) AS oldest`, [this.projectId]))).rows[0];
    return row?.oldest ? iso(row.oldest) : null;
  }

  /** With migrations auto, the jobs run by themselves at most every ten minutes, after a request. */
  maybeRunJobs(): void {
    if (this.migrations !== 'auto' || Date.now() - this.#lastJobs < 600_000) return;
    this.#lastJobs = Date.now();
    this.jobs.run().catch((e) => console.error('[filelayer] jobs', e));
  }

  // ------------------------------------------------------------------ delivery

  async #deliver(key: string, size: number, contentType: string, name: string, disposition: string, rangeHeader: string | null, cache: string, headOnly = false): Promise<Delivery> {
    const contentDisposition = `${servesInline(contentType) && disposition === 'inline' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`;
    if (this.#delivery && !headOnly) {
      return { status: 302, headers: { location: this.#contentUrl(key, contentType, name, disposition).url, 'cache-control': 'private, no-store' }, body: null };
    }
    // With delivery proxy the handler streams the bytes itself, so a revoke, the trash or a file made
    // private stops the next request, a Range included; a redirect's signed URL cannot be taken back.
    if (signs(this.storage) && this.settings.delivery !== 'proxy' && !headOnly) {
      // The browser follows the redirect to a short-lived signed URL, and sends its Range there.
      // A HEAD is answered here: a URL signed for GET does not take a HEAD.
      const location = this.storage.signGet(key, seconds(this.settings.downloadUrlLifetime), { contentType, disposition: contentDisposition });
      return { status: 302, headers: { location, 'cache-control': 'private, no-store' }, body: null };
    }
    const range = parseRange(rangeHeader, size);
    const headers: Record<string, string> = {
      'content-type': contentType,
      'content-disposition': contentDisposition,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cache-control': cache,
      'accept-ranges': 'bytes',
    };
    if (range) {
      headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['content-length'] = String(range.end - range.start + 1);
    } else headers['content-length'] = String(size);
    const body = headOnly || size === 0 ? null : await this.storage.read(key, range ?? undefined);
    return { status: range ? 206 : 200, headers, body };
  }

  // ------------------------------------------------------------------ tokens

  /** Self-hosted keys stay as they were; a Managed project's keys live under its own prefix in the shared bucket. */
  get #keyPrefix(): string {
    return this.projectId === SELF_HOSTED_PROJECT ? '' : `p/${this.projectId}/`;
  }

  readonly #tokenKeys = new Map<string, Buffer>();
  /** HMAC-SHA256(secret[kid], "filelayer-token\0" + projectId): a key that signs for one project only. */
  #tokenKey(kid: string): Buffer | null {
    const secret = this.#secrets.get(kid);
    if (!secret) return null;
    let key = this.#tokenKeys.get(kid);
    if (!key) this.#tokenKeys.set(kid, key = createHmac('sha256', secret).update(`filelayer-token\0${this.projectId}`).digest());
    return key;
  }

  readonly #sealKeys = new Map<string, Buffer>();
  /** HKDF-SHA256(secret[kid], no salt, "filelayer-token\0f2\0" + projectId): the f2 key of one project. */
  #sealKey(kid: string): Buffer | null {
    const secret = this.#secrets.get(kid);
    if (!secret) return null;
    let key = this.#sealKeys.get(kid);
    if (!key) this.#sealKeys.set(kid, key = sealKey(secret, `filelayer-token\0f2\0${this.projectId}`));
    return key;
  }

  /**
   * f2.A256GCM.<kid>.<iv>.<ct>: the claims sealed with the project's f2 key and AAD
   * "f2.A256GCM.<kid>.<project>", so a /_get or /_put URL shows nothing of the file in a log.
   */
  #sign(payload: Record<string, unknown>): string {
    // Bound to the project: with one bucket and a shared secret, a token made for one project opens in no other.
    const json = JSON.stringify({ ...payload, p: this.projectId, ...(this.region ? { r: this.region } : {}) });
    return `${TOKEN_FORMAT}.A256GCM.${this.#kid}.${seal(this.#sealKey(this.#kid)!, `${TOKEN_FORMAT}.A256GCM.${this.#kid}.${this.projectId}`, json)}`;
  }

  #verify(token: string, kind: 'put' | 'get'): { key?: string; n?: number; t?: string; u?: string; d?: string; e: number } {
    const parts = token.split('.');
    let json: string | null = null;
    if (parts.length === 5 && parts[0] === TOKEN_FORMAT && parts[1] === 'A256GCM') {
      const key = this.#sealKey(parts[2]!);
      json = key ? unseal(key, `${TOKEN_FORMAT}.A256GCM.${parts[2]}.${this.projectId}`, parts[3]!, parts[4]!) : null;
    } else if (parts.length === 4 && parts[0] === TOKEN_FORMAT_ALPHA) {
      // f1, signed but readable: accepted during the alphas for URLs in flight across an upgrade,
      // removed before 1.0. The format of 1.0.0-alpha.0 (body.mac) was accepted through alpha.1.
      const macKey = this.#tokenKey(parts[1]!);
      if (macKey) {
        // Compared as text: base64url decoding ignores the last character's spare bits, so two spellings would pass.
        const expected = Buffer.from(createHmac('sha256', macKey).update(parts.slice(0, 3).join('.')).digest('base64url'));
        const given = Buffer.from(parts[3]!);
        if (given.length === expected.length && timingSafeEqual(given, expected)) json = Buffer.from(parts[2]!, 'base64url').toString('utf8');
      }
    }
    if (json === null) throw this.#notFound();
    let payload: { k: string; e: number; p?: string; r?: string };
    try { payload = JSON.parse(json); } catch { throw this.#notFound(); }
    if (payload.k !== kind || payload.p !== this.projectId || (payload.r ?? null) !== this.region || payload.e <= Date.now()) throw this.#notFound();
    // And only this project's objects, even with a valid signature.
    const key = (payload as { key?: unknown }).key;
    if (typeof key === 'string' && !key.startsWith(this.#keyPrefix)) throw this.#notFound();
    return payload as never;
  }
}

/**
 * What a request carries through the core: its id, for every audit row, and, with a project-scoped
 * database (Managed), the refusals still to record. A refusal ends the request with an error, and
 * the request's transaction rolls back with it; its audit row is written afterwards, in a
 * transaction of its own, so it is kept whatever happens to the request.
 */
interface RequestContext {
  requestId: string | null;
  denials: Array<{ actor: ActorContext | null; action: string; reason: string; fileId: string | null; grantId: string | null; uploadId: string | null; at: Date; external?: { fileId: string; workspaceId: string }; link?: { workspaceId: string } }> | null;
}

/** N313: why a link that exists was refused, as its file's workspace sees it in audit.list. */
export type LinkRefusal = 'link_revoked' | 'file_trashed' | 'file_purged' | 'link_expired' | 'link_used_up';
/** D167: why the app's fileAccess refused, as the trail records it. */
export type AppRuleRefusal = 'app_rule' | 'app_rule_error' | 'app_rule_timeout' | `app_rule:${string}`;
/** How far back a refused link looks for its own row of the last hour. */
const LINK_DENIAL_WINDOW = 500;
interface LinkRow { id: string; workspace_id: string; file_id: string; revoked: boolean; revoke_reason: string | null; expired: boolean; used_up: boolean; file_state: string }
/**
 * null when the link may be used. The cause, not the last state: trashing a file revokes its links
 * for good (file_trashed), so a link of a file restored since still reads as file_trashed.
 */
function linkRefusal(g: LinkRow): LinkRefusal | null {
  if (g.file_state === 'purged' || g.revoke_reason === 'file_purged') return 'file_purged';
  if (g.revoke_reason === 'file_trashed' || g.file_state === 'trashed') return 'file_trashed';
  if (g.revoked || g.file_state !== 'ready') return 'link_revoked';
  if (g.expired) return 'link_expired';
  if (g.used_up) return 'link_used_up';
  return null;
}
const requestContext = new AsyncLocalStorage<RequestContext>();

/** The format of the core's own tokens. A new format gets a new name, and both are accepted while URLs of the old one may be in flight. */
const TOKEN_FORMAT = 'f2';
/** f1, HMAC-signed and readable: still opened during the alphas, never issued; removed before 1.0. */
const TOKEN_FORMAT_ALPHA = 'f1';
const KID = /^[a-z0-9]{1,16}$/;

export type SigningSecret = string | { current: string; keys: Record<string, string> };

/**
 * signingSecret from the environment of a deployment. SIGNING_KEYS, a JSON object of kid to secret,
 * with SIGNING_KID naming the one that signs, rotates without a cut (add a key, switch the kid,
 * drop the old key once its URLs have expired). SIGNING_SECRET alone is one key, kid "0". Neither:
 * undefined, a random key per process. A malformed value is an error that never shows a secret.
 */
export function signingSecretFrom(env: { SIGNING_KEYS?: string | undefined; SIGNING_KID?: string | undefined; SIGNING_SECRET?: string | undefined }): SigningSecret | undefined {
  const { SIGNING_KEYS: keys, SIGNING_KID: kid, SIGNING_SECRET: single } = env;
  if (keys !== undefined && keys !== '') {
    if (single !== undefined && single !== '') throw new Error('filelayer: set SIGNING_KEYS with SIGNING_KID, or SIGNING_SECRET, not both');
    let parsed: unknown;
    try { parsed = JSON.parse(keys); } catch { throw new Error('filelayer: SIGNING_KEYS must be a JSON object of key id to secret'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('filelayer: SIGNING_KEYS must be a JSON object of key id to secret');
    if (!kid) throw new Error('filelayer: SIGNING_KID must name the key in SIGNING_KEYS that signs');
    return { current: kid, keys: parsed as Record<string, string> };
  }
  if (kid) throw new Error('filelayer: SIGNING_KID is set without SIGNING_KEYS');
  return single === undefined ? undefined : single;
}

/** The signing keys by kid, and the one that signs. A plain string is kid "0". */
function signingKeys(secret: SigningSecret | undefined): { keys: Map<string, Buffer>; current: string } {
  if (secret === undefined) return { keys: new Map([['0', randomBytes(32)]]), current: '0' };
  // Set but short (or empty, as an unset variable often reads) is a mistake, not a request for a random key.
  if (typeof secret === 'string') {
    if (secret.length < 16) throw new Error('filelayer: signingSecret must be a string of 16 characters or more; leave it out for a random key per process');
    return { keys: new Map([['0', Buffer.from(secret)]]), current: '0' };
  }
  const keys = new Map<string, Buffer>();
  for (const [kid, value] of Object.entries(secret.keys ?? {})) {
    if (!KID.test(kid)) throw new Error(`filelayer: signingSecret key id ${JSON.stringify(kid)} must be 1 to 16 lower-case letters or digits`);
    if (typeof value !== 'string' || value.length < 16) throw new Error(`filelayer: signingSecret key ${kid} must be a string of 16 characters or more`);
    keys.set(kid, Buffer.from(value));
  }
  if (!keys.has(secret.current)) throw new Error('filelayer: signingSecret.current must name one of signingSecret.keys');
  return { keys, current: secret.current };
}

interface UploadRow {
  id: string;
  file_id: string;
  version_id: string;
  workspace_id: string;
  actor_id: string;
  strategy: 'single' | 'multipart';
  declared_size: string | number;
  declared_content_type: string;
  requested_access: Access;
  part_size: string | number | null;
  part_count: number | null;
  store_upload_id: string | null;
  state: 'open' | 'completing' | 'completed' | 'aborted' | 'expired';
  expires_at: Date;
  storage_key: string;
  /** expires_at has passed, by the database's clock (b2, alpha.7). */
  lapsed: boolean;
  /** What the upload has left, in ms, by the database's clock; 0 once it has lapsed. */
  remaining_ms: number;
}

/** The SDK's options carry the actor beside the operation's own fields. */
function splitActor(options: unknown, op?: keyof typeof ROUTES): { actor: unknown; [k: string]: unknown } {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new FilelayerError('invalid_argument', 'The options object with `actor` is required.', { param: 'actor' });
  }
  const { actor, ...rest } = options as Record<string, unknown>;
  if (op && Object.keys(rest).length) {
    const field = Object.keys(rest)[0]!;
    throw new FilelayerError('invalid_argument', `${field} is not a known field.`, { param: field });
  }
  return { actor, ...rest };
}

function typeAllowed(type: string, allowed: string[] | null): boolean {
  if (!allowed) return true;
  const t = type.toLowerCase();
  return allowed.some((a) => {
    const p = a.toLowerCase();
    return p.endsWith('/*') ? t.startsWith(p.slice(0, -1)) : t === p;
  });
}

function parseRange(header: string | null, size: number): ByteRange | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) throw new FilelayerError('range_not_satisfiable', undefined, { details: { size } });
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) throw new FilelayerError('range_not_satisfiable', undefined, { details: { size } });
  return { start, end };
}

function concatParts(storage: StorageAdapter, key: string, count: number): ReadableStream<Uint8Array> {
  let n = 0;
  let current: ReadableStreamDefaultReader<Uint8Array> | null = null;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (!current) {
          if (n >= count) { controller.close(); return; }
          n += 1;
          current = (await storage.read(`${key}.part-${n}`)).getReader();
        }
        const { value, done } = await current.read();
        if (done) { current = null; continue; }
        controller.enqueue(value);
        return;
      }
    },
  });
}

const hash = (s: string): string => createHash('sha256').update(s).digest('hex');
const iso = (d: Date): string => new Date(d).toISOString();
