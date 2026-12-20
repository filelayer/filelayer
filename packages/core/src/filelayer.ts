/**
 * FILELAYER -- the surface an application developer actually touches.
 *
 * Design rule for this file: every method that touches a file or an org calls
 * into the authorization engine and does nothing before it. There is no
 * "internal" variant that skips the check, because the moment such a variant
 * exists someone will call it from a route handler at 6pm on a Friday.
 *
 * SECOND design rule, added after the security review: this file contains no
 * security LOGIC, only security PLUMBING. Every rule that used to live here as
 * a "patch at the wrong layer" has moved into `authz.ts` or `schema.sql`:
 *
 *   - capability attenuation on share       -> authorizeShare() + a BEFORE
 *                                              INSERT trigger on file_grant
 *   - the 410/409 existence-oracle downgrade
 *     and its `hasStanding()` helper        -> evaluation order in authorize()
 *   - the membership / viewer checks in
 *     upload()                              -> authorizeOrg('create_file')
 *   - the admin check in auditLog()         -> authorizeOrg('read_audit')
 *   - the unaudited early return in redeem()
 *     for unknown secrets                   -> the engine's system chain
 *
 * Errors are thrown as `FilelayerError`, already collapsed through
 * `toPublicError`, so the developer cannot accidentally return our internal
 * deny reason to an attacker. That collapsing is a security-sensitive decision
 * we make once, here, instead of asking the developer to make it per-route.
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  readAuditCheckpoints,
  readAuditLog,
  verifyAuditChain as verifyAuditChainRead,
} from './audit-read.ts';
import {
  auditUnresolvedSecret,
  authorize,
  authorizeList,
  authorizeMembershipChange,
  authorizeOrg,
  authorizeRevoke,
  authorizeShare,
  schemaRefusal,
  toPublicError,
  type Capability,
  type Decision,
  type FileRef,
  type FileVisibility,
  type GrantSubjectType,
  type OrgRole,
  type Principal,
} from './authz.ts';
import {
  CommitThenThrow,
  withTransaction,
  type Queryable,
  type Tx,
} from './db.ts';
import {
  PostgresStore,
  DEFAULT_PROJECT_ID,
  isUuid,
  toCapabilities,
  type AuditFilter,
  type AuditChainResult,
  type AuditCheckpoint,
  type AuditTrimResult,
  type ResolvedAuditRow,
  type JobName,
  type JobRunRecord,
} from './store.ts';
import {
  canList,
  canPresign,
  canPresignPut,
  cappedStream,
  collectStream,
  type ObjectStream,
  type PresignedUpload,
  type PutBody,
  type StorageAdapter,
} from './storage.ts';
import { FilesApi, IdsApi, OrgsApi, SharesApi } from './simple.ts';
import {
  contentDisposition,
  deliveryHeaders,
  isActiveContentType,
  redirectHeaders,
  resolveRedirectConfig,
  safeContentType,
  type Disposition,
  type ProxyDelivery,
  type RangeSpec,
  type RedirectDelivery,
  type RedirectDeliveryConfig,
  type ResolvedRedirectConfig,
  type StreamedDelivery,
} from './delivery.ts';
import { FilelayerError } from './errors.ts';
import { CAPABILITIES, ORG_ROLES, VISIBILITIES, checkExternalId, decodeCursor, encodeCursor, guardInputErrors, listCapability, listLimit, oneOf, refuseLoneSurrogate } from './argument-checks.ts';
import { MEMBERSHIP_BY_EXTERNAL_ID } from './facade-keys.ts';

// Declared in `errors.ts` so that `delivery.ts` can classify errors without
// importing this module (which imports `delivery.ts`). Re-exported here because
// this is where every existing caller imports it from.
export { FilelayerError };

export interface UploadInput {
  name: string;
  contentType: string;
  /**
   * Advisory. The AUTHORITATIVE size is what the adapter reports it actually
   * wrote, and that is what lands in `size_bytes`. A caller-supplied size that
   * disagrees with the object is how a `content-length` ends up truncating a
   * download.
   */
  size?: number;
  /**
   * Bytes, or a stream of bytes.
   *
   * A `Uint8Array` is the convenient form for the small-file case that
   * dominates (avatars, PDFs, attachments) and is kept for exactly that reason.
   * A `ReadableStream` is the form that does not put the whole object on the
   * heap: with the S3 adapter it becomes a multipart upload whose peak memory
   * is one part, whatever the object's size.
   */
  body: PutBody;
  /**
   * Who, inside the owning org, can see this file before anybody shares it.
   *
   *   'private' (DEFAULT) -- owner + org admins/owners only. Everyone else
   *                          needs an explicit grant.
   *   'org'               -- every member of the org may read it.
   *
   * The default is the restrictive one. See schema.sql, `file_visibility`.
   */
  visibility?: FileVisibility;
  /** Seconds until the file itself expires (lifecycle, not a grant). */
  expiresIn?: number;
  /** Seconds of retention floor: deletion is blocked until it passes. */
  retainFor?: number;
  metadata?: Record<string, unknown>;
}

/**
 * WHO a grant is for. A grant's subject is a PRINCIPAL SET (RFC-001):
 *
 *   actor      exactly one person
 *   role       every member of an org at role >= `minRole`
 *   org        every member of an org, at any role
 *   link       whoever holds the secret (bearer, not identity)
 *   anonymous  everyone
 *
 * `org` and `role` may name an org OTHER than the file's own -- that is the
 * point ("the company that posted this job may read this CV") -- but it must be
 * an org in the same PROJECT. Cross-project is unrepresentable, by composite
 * foreign key, and refused here with a 404 before it gets that far.
 *
 * I6: an issuer whose own authority came from a GRANT may only mint `actor` or
 * `link`. See `authorizeShare`.
 */
export type ShareSubject =
  | { type: 'link' }
  | { type: 'anonymous' }
  | { type: 'actor'; actorId: string }
  /** Every member of `orgId`, at any role. */
  | { type: 'org'; orgId: string }
  /** Every member of `orgId` at `minRole` or above. */
  | { type: 'role'; orgId: string; minRole: OrgRole };

export interface ShareInput {
  subject: ShareSubject;
  capabilities?: Capability[];
  expiresIn?: number;
  maxDownloads?: number;
  password?: string;
  /**
   * YOUR OWN NAME FOR ONE ACT OF SHARING, so that retrying it is not a second
   * share.
   *
   * Without it, every call inserts a grant row -- correctly, because two calls
   * carrying `expiresIn` are two legitimately different windows and nothing
   * here can tell those from a double-clicked button. The cost is that one
   * reader ends up holding several grants and `revoke()` on the id you happen
   * to be holding leaves the others live.
   *
   * With it, a repeat of the same key on the same file returns the grant that
   * already exists, including its original `expiresAt` and `maxDownloads` --
   * so a retry does not quietly extend a window either. The uniqueness is
   * enforced by an index, not by a lookup here, so two concurrent retries
   * cannot both insert.
   *
   * Derive it from the REQUEST (a request id, an outbox row id), not from the
   * file or the recipient: the same key arriving for a different subject is
   * refused with `idempotency_key_reused` rather than resolved, because
   * returning the stored grant would report that this subject has access when
   * the row belongs to another one.
   *
   * A key keeps applying after its grant is revoked. Re-sharing after a revoke
   * is a new act and needs a new key.
   */
  idempotencyKey?: string;
}

export interface ShareResult {
  grantId: string;
  /** Returned exactly once. Only its SHA-256 is persisted. */
  secret?: string;
  url?: string;
  /**
   * The EFFECTIVE lifetime and cap, after attenuation against the parent grant.
   * A delegated share can never exceed the authority it came from, so these may
   * be tighter than what was asked for. They are returned rather than silently
   * applied so that the clamp is visible to the caller.
   */
  expiresAt: Date | null;
  maxDownloads: number | null;
  /** Non-null when this grant was delegated from another grant (P4). */
  parentGrantId: string | null;
  /**
   * True when an `idempotencyKey` matched a grant that already existed, so this
   * call returned that grant and inserted nothing.
   *
   * Reported rather than hidden because the two outcomes are not equivalent to
   * a caller: on a replay the `expiresAt` and `maxDownloads` are the ORIGINAL
   * call's, the secret of a link grant is NOT returned again (only its hash was
   * ever stored), and a notification you send on the strength of this result
   * would be a second notification for one act of sharing.
   */
  replayed?: boolean;
}

/**
 * What a revocation actually did, as opposed to what it looked like it did.
 *
 * `revoke()` used to return nothing, and that was the quiet half of the trap
 * LIMITATIONS entry 2 describes. A grant id is not a person's access: the
 * caller revokes the id they are holding, the call succeeds, and the recipient
 * keeps reading through a second grant, an org grant, or their role. Nothing in
 * the answer said so.
 */
export interface RevokeResult {
  grantId: string;
  /** The subject the revoked grant named. */
  subjectType: GrantSubjectType;
  /**
   * CAN THAT PERSON STILL READ THIS FILE? The question a caller meant to ask.
   *
   * Computed by re-running the read decision for that actor on that file after
   * the revoke, inside the same transaction, so it is the real answer and not
   * a count of rows. A count would undercount: a role grant with a `viewer`
   * floor and one with an `editor` floor are different subjects that both
   * authorize an editor, so "no grants left with this subject" can be true
   * while the person still has access.
   *
   * `true` here is not a defect -- owners, admins and org grants are supposed
   * to survive revoking one share. It is information: if you meant to remove
   * somebody, `shares.unshare(fileId, { as, user })` removes every grant naming
   * them, and this field is how you find out that you needed it.
   *
   * `null` when the revoked grant named no single person -- a link, an
   * anonymous grant, an org or a role. There is no "that person" to ask about,
   * and answering `false` would read as "nobody can get in now", which is a
   * different and probably false claim.
   */
  subjectCanStillRead: boolean | null;
}

export interface FileRecord extends FileRef {
  name: string;
  contentType: string;
  sizeBytes: number | null;
  /**
   * WHICH store the bytes are in. This column used to be written as the literal
   * `'memory'` on every insert regardless of the configured adapter, which
   * meant a production deployment recorded every object as living in an
   * in-process Map. It participates in `file_storage_key_idx`
   * (UNIQUE (storage_provider, storage_key)), so it is half of an object's
   * identity, not a label.
   */
  storageProvider: string;
  storageKey: string;
  createdAt: Date;
}

/**
 * A COMMITTED delivery decision, waiting for bytes.
 *
 * The split between this and the bytes is the whole shape of the fix: the
 * decision, the download charge and the audit event commit as one unit, and
 * only then does anything touch the object store -- which can take minutes and
 * must not hold a database connection while it does.
 */
type Reservation =
  | {
      kind: 'proxy';
      file: FileRecord;
      headers: Record<string, string>;
      remainingDownloads: number | null;
      grantId: string | null;
      /**
       * The range this delivery will actually serve, decided at RESERVATION
       * time rather than read from the caller's options at fetch time.
       *
       * It exists because the two are allowed to differ: a request whose range
       * was dropped because a download cap binds must be served whole, and the
       * decision to drop it is made here, next to the cap. Carrying the
       * effective range on the reservation is what stops `#fetchDelivery` from
       * re-reading `opts.range` and quietly honouring a range the reservation
       * already declined.
       */
      range: RangeSpec | null;
    }
  | {
      kind: 'redirect';
      file: FileRecord;
      headers: Record<string, string>;
      remainingDownloads: number | null;
      grantId: string | null;
      url: string;
      expiresAt: Date;
      ttlSeconds: number;
      cacheable: boolean;
    };

export interface GrantSummary {
  id: string;
  fileId: string;
  parentGrantId: string | null;
  subjectType: GrantSubjectType;
  subjectId: string | null;
  /** The org whose members are the subject, for 'org' and 'role' grants. */
  subjectOrgId: string | null;
  /** The role floor, for 'role' grants. Null on 'org' reads as 'viewer'. */
  subjectMinRole: OrgRole | null;
  capabilities: Capability[];
  hasPassword: boolean;
  expiresAt: Date | null;
  maxDownloads: number | null;
  downloadCount: number;
  revokedAt: Date | null;
  /** Recursive liveness: false if this grant OR any ancestor is dead. */
  live: boolean;
  createdBy: string | null;
  createdAt: Date;
}

export interface FilelayerOptions {
  baseUrl?: string;
  /**
   * The customer application this instance speaks for (P8).
   *
   * In a hosted deployment the API layer resolves a project from the request's API
   * key and constructs one of these bound to it. A bound instance cannot see,
   * list, audit or address anything in another project. Omit it and everything
   * lands in the default project, which is the correct behaviour for a
   * single-project deployment. Pass `null` for the control plane.
   */
  projectId?: string | null;

  /**
   * OPT-IN REDIRECT DELIVERY. Absent means every delivery is proxied, which is
   * the only mode with an unqualified "revocation is immediate" guarantee.
   *
   * Read the DELIVERY MODES block at the top of `delivery.ts` before setting
   * this. It will not typecheck without the acknowledgement string, and the
   * acknowledgement string says what you are accepting.
   */
  redirectDelivery?: RedirectDeliveryConfig;

  /**
   * OPT-IN PRE-AUTHORIZED DIRECT UPLOAD. Absent means `createUpload()` refuses,
   * and every byte entering the system goes through `upload()` and therefore
   * through your process.
   *
   * It is opt-in for the same reason `redirectDelivery` is, and the reason is
   * not squeamishness: turning it on GIVES UP A PROPERTY. With direct upload
   * the decision still happens here -- that is what "pre-authorized" means, and
   * it is why this is not a hole -- but the BYTES do not. Filelayer no longer
   * sees them, so it cannot measure them, cannot reject them on content, and
   * learns an upload happened only when something tells it. See
   * `DIRECT_UPLOAD_ACKNOWLEDGEMENT`, which says that out loud.
   */
  directUpload?: DirectUploadConfig;

  /**
   * The largest object `upload()` will accept, in bytes. Defaults to
   * `DEFAULT_MAX_UPLOAD_BYTES`. Pass `null` to accept any size, which is a
   * decision rather than a default.
   *
   * WHY THIS EXISTS, AND WHY IT ARRIVED LATE. Until this option the proxied
   * upload path -- the DEFAULT path, the one whose entire argument is that the
   * bytes go through your process so that you keep control of them -- had no
   * ceiling of any kind, while `createUpload()`, the opt-in path where the
   * bytes bypass you entirely, required `maxUploadBytes` and refused to start
   * without it. The asymmetry was exactly backwards: the route that spends
   * your memory, your bandwidth and your storage bill was the unbounded one,
   * and an authenticated member could hold it open for as long as they had
   * bytes to send. An outside reviewer listed "no upload size limit" among our
   * gaps; they were right, and they were describing the half of the product we
   * tell people to use.
   *
   * WHY A DEFAULT HERE AND NONE THERE. `createUpload()` signs an exact size
   * into a credential, so a bound is a statement about what your application
   * intends and guessing one would be guessing at intent. This is the opposite
   * situation: there is no number to sign, the status quo is infinity, and a
   * finite default is strictly safer than what every existing deployment has
   * today. 512 MiB is the same figure `collectStream` already uses as its
   * buffered-read ceiling, so the two limits in this library agree.
   *
   * A deployment that really does accept larger objects raises it or disables
   * it explicitly -- and on that path, `null` appears in their source, which is
   * the point. The hole this closes is the one nobody chose.
   */
  maxUploadBytes?: number | null;
}

/**
 * 512 MiB. Matches `collectStream`'s buffered-read ceiling so that the two
 * bounds in this library are one number rather than two that drift.
 */
export const DEFAULT_MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

/**
 * How close together two identical shares have to be to count as one click.
 *
 * Short on purpose. This is double-submit protection, not idempotency: the
 * question it answers is "did the button fire twice", and a window measured in
 * minutes would start answering "did you mean to share this with them again",
 * which is not ours to answer.
 */
export const DOUBLE_SUBMIT_WINDOW_SECONDS = 60;

/**
 * The namespace derived keys live in, kept apart from the caller's own.
 *
 * A caller's key and a derived one share a column and a unique index, so they
 * must not be able to collide. A key the caller supplies with this prefix is
 * refused rather than accepted-and-namespaced: silently rewriting somebody's
 * identifier would make a retry under the same key stop matching.
 */
export const AUTO_KEY_PREFIX = 'fl:auto:';

export interface MaintenanceOptions {
  /**
   * Which tenant the audit jobs act on. `null` (the default) is every tenant,
   * matching `sealAuditChain` and `trimAuditChain` called directly.
   */
  orgId?: string | null;
  /**
   * Sticky, and `true` unless you say otherwise -- the same default the two
   * collection jobs have on their own. A wrapper that flipped four dry jobs
   * live would be the opposite of a convenience.
   */
  dryRun?: boolean;
  /** Recorded on the checkpoint. Defaults to `'runMaintenance'`. */
  sealNote?: string;
  uploadReservations?: { graceSeconds?: number; limit?: number };
  storageOrphans?: { prefix?: string; olderThanSeconds?: number; limit?: number };
  /**
   * REQUIRED for the audit log to be trimmed at all. Absent means the job is
   * reported as skipped rather than silently omitted: retention is your policy
   * and often your lawyer's, and there is no default this library is entitled
   * to pick for you.
   */
  auditTrim?: { before?: Date; keepLast?: number; note: string };
}

export type MaintenanceJobOutcome =
  | { job: JobName; status: 'ok'; ms: number; result: unknown }
  | { job: JobName; status: 'failed'; ms: number; error: string }
  | { job: JobName; status: 'skipped'; ms: number; reason: string };

export interface MaintenanceSummary {
  dryRun: boolean;
  /** Every job, in the order it was attempted, including the skipped ones. */
  jobs: MaintenanceJobOutcome[];
  failed: JobName[];
  skipped: JobName[];
}

/**
 * The string you have to type to turn direct upload on.
 *
 * It exists because the thing being accepted is not obvious from the feature's
 * name. "Direct upload" sounds like a performance setting. What it actually
 * changes is that a file row can exist before its bytes do, and that the size
 * and the arrival of those bytes are enforced by the object store rather than
 * by this library.
 */
export const DIRECT_UPLOAD_ACKNOWLEDGEMENT =
  'I accept that upload bytes bypass my application and are enforced by the object store';

/** Our ceiling on how long an upload credential may live. */
export const MAX_UPLOAD_TTL_SECONDS = 3600;
export const DEFAULT_UPLOAD_TTL_SECONDS = 900;

export interface DirectUploadConfig {
  /** Must be exactly `DIRECT_UPLOAD_ACKNOWLEDGEMENT`. Checked at runtime too. */
  acknowledgeBytesBypassApplication: typeof DIRECT_UPLOAD_ACKNOWLEDGEMENT;
  /** Clamped to [60, MAX_UPLOAD_TTL_SECONDS]. */
  ttlSeconds?: number;
  /**
   * The largest `size` `createUpload()` will sign. REQUIRED, and there is no
   * default.
   *
   * A presigned PUT whose `content-length` is signed is pinned to an exact
   * size -- but the caller chooses that size, and the caller is your
   * application acting on a number from a browser. Without a ceiling here,
   * "pinned exactly" means "pinned to whatever the client asked for", and the
   * bill is the same as if nothing had been pinned at all. This is the only
   * place that bound can live, because it is the only place that knows your
   * intent rather than the request's.
   */
  maxUploadBytes: number;
}

export interface ResolvedDirectUploadConfig {
  ttlSeconds: number;
  maxUploadBytes: number;
}

export function resolveDirectUploadConfig(cfg: DirectUploadConfig): ResolvedDirectUploadConfig {
  if (cfg.acknowledgeBytesBypassApplication !== DIRECT_UPLOAD_ACKNOWLEDGEMENT) {
    throw new FilelayerError('direct_upload_not_acknowledged',
      'direct upload requires the verbatim DIRECT_UPLOAD_ACKNOWLEDGEMENT string',
    );
  }
  if (!Number.isSafeInteger(cfg.maxUploadBytes) || cfg.maxUploadBytes < 1) {
    throw new FilelayerError('direct_upload_bad_max',
      'maxUploadBytes must be a positive integer; there is deliberately no default',
    );
  }
  const requested = cfg.ttlSeconds ?? DEFAULT_UPLOAD_TTL_SECONDS;
  if (!Number.isFinite(requested) || requested < 60) {
    throw new FilelayerError('direct_upload_bad_ttl',
      'ttlSeconds must be >= 60: a shorter window fails real uploads on real networks',
    );
  }
  return {
    // Clamped rather than rejected, exactly as the redirect TTL is: a config
    // asking for a week gets an hour and keeps working.
    ttlSeconds: Math.min(Math.floor(requested), MAX_UPLOAD_TTL_SECONDS),
    maxUploadBytes: cfg.maxUploadBytes,
  };
}

export class Filelayer {
  readonly store: PostgresStore;

  private readonly db: Queryable;
  private readonly storage: StorageAdapter;
  private readonly opts: FilelayerOptions;

  private _files?: FilesApi;
  private _orgs?: OrgsApi;
  private _shares?: SharesApi;
  private _ids?: IdsApi;

  /** Null unless redirect delivery was configured AND acknowledged. */
  private readonly redirect: ResolvedRedirectConfig | null;

  /** Null unless direct upload was configured AND acknowledged. */
  private readonly directUpload: ResolvedDirectUploadConfig | null;

  /** The `upload()` ceiling. Null only when a caller explicitly disabled it. */
  private readonly maxUploadBytes: number | null;

  /** Set only by `quickstart()`, which owns the database it created. */
  #closeOwned: (() => Promise<void>) | null = null;
  /**
   * N323: before an upload URL is minted (createUpload) or an upload completed (completeUpload), the store
   * is asked whether it copies on an unsigned x-amz-copy-source; on one that does, both refuse rather than
   * hand out URLs that read other objects. The adapter keeps the answer, once per store and process; a check
   * without an answer refuses this call (storage_unavailable, with the store's status and code) and the next
   * asks again. An adapter of the app's own that has no such check is not asked.
   */
  async #refuseCopyingStore(storage: unknown): Promise<void> {
    const probe = (storage as Partial<{ copiesOnUnsignedHeader(): Promise<boolean> }>).copiesOnUnsignedHeader;
    if (typeof probe !== 'function') return;
    let copies: boolean;
    try {
      copies = await probe.call(storage);
    } catch (e) {
      if (e instanceof FilelayerError) throw e;
      const said = e instanceof Error && e.message ? e.message.slice(0, 400) : 'no answer';
      throw new FilelayerError('storage_unavailable', `The storage answered the check for unsigned copy headers, but not as a copy or a refusal: ${said}`);
    }
    if (copies) throw new FilelayerError('storage_unsafe', 'storage_copies_unsigned_copy_source');
  }

  constructor(db: Queryable, storage: StorageAdapter, opts: FilelayerOptions = {}) {
    checkConstructorArguments(db, storage, opts);
    this.db = db;
    this.storage = storage;
    this.opts = opts;
    // A provider name is half of an object's primary identity (see the UNIQUE
    // index). An adapter that does not supply one is a configuration error, not
    // a default to guess at -- guessing is how it became 'memory' in the first
    // place.
    if (typeof storage.provider !== 'string' || storage.provider.length === 0) {
      throw new Error('storage adapter must declare a non-empty `provider`');
    }
    // A project id that is not a uuid made every later call fail with Postgres
    // 22P02, which the input guard (0.37.1) would report as the CALLER's bad
    // argument, on every call, for a mistake in the server's configuration.
    // Refused here, once, as what it is.
    if (opts.projectId !== undefined && opts.projectId !== null && !isUuid(opts.projectId)) {
      throw new Error('projectId must be a project id (a uuid, as createProject() returns), or omitted for the default project');
    }
    this.store = new PostgresStore(db, {
      ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}),
    });
    this.redirect = opts.redirectDelivery ? resolveRedirectConfig(opts.redirectDelivery) : null;
    this.directUpload = opts.directUpload ? resolveDirectUploadConfig(opts.directUpload) : null;
    // `undefined` means "not stated" and takes the default; `null` means the
    // caller wrote down that they want no ceiling. Those are different answers
    // and `??` would collapse them into one.
    if (opts.maxUploadBytes === undefined) {
      this.maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES;
    } else if (opts.maxUploadBytes === null) {
      this.maxUploadBytes = null;
    } else {
      if (!Number.isSafeInteger(opts.maxUploadBytes) || opts.maxUploadBytes < 1) {
        throw new FilelayerError('invalid_argument',
          'maxUploadBytes must be a positive integer, or null to disable the ceiling',
        );
      }
      this.maxUploadBytes = opts.maxUploadBytes;
    }
  }

  /**
   * Run a unit of work in one transaction, on one connection.
   *
   * `fn` receives a store bound to the transaction, so the audit events the
   * engine writes and the mutation they describe commit together -- and so
   * `audit_append()`'s advisory lock, which is a `pg_advisory_XACT_lock`, is
   * held across the whole unit rather than across one autocommit statement.
   *
   * THE ONE SUBTLETY, AND IT IS THE IMPORTANT ONE.
   *
   * A DENIAL writes an audit event and then throws. If a throw always rolled
   * back we would lose exactly the events P5 exists to keep, silently, while
   * the caller still saw their 403 -- an audit log that omits refusals is worse
   * than no audit log, because it looks complete.
   *
   * So `FilelayerError` -- and ONLY `FilelayerError` -- is treated as a DECIDED
   * outcome: commit, then throw. Every `FilelayerError` this library raises is
   * a decision or a lookup miss, never a half-applied mutation; the one place
   * that could have been (the schema attenuation backstop in `share()`) uses a
   * SAVEPOINT so the failed INSERT is undone before the deny event is written.
   * Anything else -- a driver error, an unanticipated constraint, a bug --
   * rolls the whole unit back.
   */
  /**
   * See `lockOrgForMembershipChange` at the foot of this file.
   */
  #transaction<T>(fn: (tx: Tx, store: PostgresStore) => Promise<T>): Promise<T> {
    return withTransaction(this.db, async (tx) => {
      try {
        return await fn(tx, this.store.withDb(tx));
      } catch (err) {
        if (err instanceof FilelayerError) throw new CommitThenThrow(err);
        throw err;
      }
    });
  }

  /**
   * A throwaway, in-process instance: PGlite + in-memory bytes.
   *
   * For a five-minute first run and for tests. **Everything is lost when the
   * process exits** -- there is no file on disk and no bucket. Production is
   * `new Filelayer(pgPool, new S3Storage({...}), { baseUrl })`; see
   * docs/QUICKSTART.md, which does not hide the three configuration steps.
   */
  static async quickstart(opts: { baseUrl?: string } = {}): Promise<Filelayer> {
    const { createTestDb } = await import('./db.ts');
    const { MemoryStorage } = await import('./storage.ts');
    const { db } = await createTestDb();
    const fl = new Filelayer(db, new MemoryStorage(), {
      baseUrl: opts.baseUrl ?? 'http://localhost:3000',
    });
    fl.#closeOwned = () => db.close();
    return fl;
  }

  /**
   * Release what this instance owns, so a script can exit when it is done.
   *
   * For an instance from `quickstart()` this closes the in-process PGlite it
   * created. That matters on PGlite 0.5.x: after any write it keeps a timer of
   * about ten seconds pending, so a script that never closed it sat for ten
   * seconds after its last line before the process exited (measured
   * 2026-11-15: 13 s against 2 s on 0.3.x). Added in 0.36.0.
   *
   * For an instance you constructed with your own `pg.Pool` it does nothing:
   * the pool is yours, and other code may still be using it. End it yourself
   * with `pool.end()`. Calling `close()` twice is harmless; using the instance
   * after closing a quickstart database is not.
   */
  async close(): Promise<void> {
    const close = this.#closeOwned;
    this.#closeOwned = null;
    if (close) await close();
  }

  /** Where public URLs are rooted. Read-only; set once at construction. */
  get baseUrl(): string | undefined {
    return this.opts.baseUrl;
  }

  /** The project this instance is bound to. Null means unscoped. */
  get projectId(): string | null {
    return this.store.projectId;
  }

  // ---------------------------------------------------------------------------
  // The tiered surface (see src/simple.ts). Purely additive: every method below
  // this line is unchanged, and the facade calls into it rather than around it.
  // ---------------------------------------------------------------------------

  get files(): FilesApi {
    return (this._files ??= new FilesApi(this));
  }

  get orgs(): OrgsApi {
    return (this._orgs ??= new OrgsApi(this));
  }

  get shares(): SharesApi {
    return (this._shares ??= new SharesApi(this));
  }

  /**
   * Your identifiers to internal ones. See `IdsApi` for why it is public and
   * why you probably do not need it.
   */
  get ids(): IdsApi {
    return (this._ids ??= new IdsApi(this));
  }

  // ---------------------------------------------------------------------------
  // Tenancy
  // ---------------------------------------------------------------------------

  /**
   * Create an organization, optionally with its first owner.
   *
   * Creating a tenant is a control-plane operation: there is no principal
   * inside the system yet who could be authorized to do it, and pretending
   * otherwise would be theatre. Passing `ownerActorId` closes the bootstrap
   * gap that would otherwise exist -- an org is never memberless, so there is
   * never a "the org has no members yet, let anyone in" path for an attacker to
   * find. Every subsequent membership change is authorized (see `addMember`).
   */
  async createOrg(
    externalId: string,
    name?: string,
    opts: { ownerActorId?: string } = {},
  ): Promise<{ id: string }> {
    if (typeof externalId === 'string') refuseLoneSurrogate('externalId', externalId);
    // THE THREE STATEMENTS BELOW USED TO BE THREE TRANSACTIONS.
    //
    // The org INSERT committed on its own. If the membership INSERT then failed
    // -- and a well-formed but unregistered `ownerActorId` is enough, because
    // the membership foreign key rejects it -- the result was an org row that
    // had committed with NO owner. That state is not merely untidy, it is
    // TERMINAL: nobody holds `manage_members`, so no principal can create the
    // first membership; `createOrg` again hits the unique constraint on
    // (project_id, external_id); and the 0.6.0 `created` gate in `simple.ts`
    // correctly refuses to bootstrap an owner into an org that already exists.
    // The external id was burned and the tenant was permanently unadministrable
    // short of raw SQL.
    //
    // The audit statement had the same problem from the other end: it could
    // fail after the owner had been granted, leaving an owner nobody could see
    // in the chain -- the one thing `#transaction` exists to prevent everywhere
    // else in this file.
    return this.#transaction(async (tx, store) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO org (project_id, external_id, name)
         VALUES (coalesce($3::uuid, '${DEFAULT_PROJECT_ID}'::uuid), $1, $2) RETURNING id`,
        [externalId, name ?? null, this.projectId],
      );
      const id = rows[0]!.id;

      if (opts.ownerActorId) {
        await tx.query(
          `INSERT INTO membership (org_id, actor_id, role) VALUES ($1,$2,'owner')`,
          [id, opts.ownerActorId],
        );
        await store.audit({
          orgId: id,
          action: 'member.bootstrap',
          decision: 'allow',
          actorId: opts.ownerActorId,
          fileId: null,
          context: { targetActorId: opts.ownerActorId, toRole: 'owner', via: 'org.create' },
        });
      }
      return { id };
    });
  }

  async createActor(externalId: string): Promise<{ id: string }> {
    if (typeof externalId === 'string') refuseLoneSurrogate('externalId', externalId);
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO actor (project_id, external_id)
       VALUES (coalesce($2::uuid, '${DEFAULT_PROJECT_ID}'::uuid), $1) RETURNING id`,
      [externalId, this.projectId],
    );
    return { id: rows[0]!.id };
  }

  /**
   * Register a customer application. Control plane; see the note on the
   * lifecycle methods below for why these three take no principal.
   */
  async createProject(key: string, name?: string): Promise<{ id: string }> {
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO project (key, name) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET key = EXCLUDED.key
       RETURNING id`,
      [key, name ?? null],
    );
    return { id: rows[0]!.id };
  }

  // ---------------------------------------------------------------------------
  // Lifecycle: soft delete and restore (P7)
  // ---------------------------------------------------------------------------
  //
  // WHY THESE ARE CONTROL-PLANE OPERATIONS AND TAKE NO `Principal`.
  //
  // It is tempting to require `owner` in the org to delete it. That design has
  // a trap in it: deleting an org kills membership-derived access (that is the
  // whole point), so the moment it succeeds NOBODY holds a role in that org and
  // therefore nobody can ever restore it. An authorization rule that makes its
  // own inverse unreachable is not a rule, it is a one-way door.
  //
  // So org and actor lifecycle sits where org and actor CREATION already sits:
  // the control plane, authenticated by the customer's project credential at
  // the API boundary rather than by an end-user principal inside the model.
  // That boundary sits above the engine and is the same one that
  // authenticates every other request. This is stated as an explicit
  // operational requirement in SEMANTICS.md rather than left implicit.
  //
  // Every one of them is audited to the affected tenant's chain, so a
  // control-plane action is as visible in the compliance record as a user one.

  /**
   * Soft-delete a tenant. Every grant on every file in it is dead on the next
   * request; every membership stops conferring anything. Nothing is erased and
   * no row a retention hold protects is touched, so this cannot be used to
   * defeat retention -- see SEMANTICS.md.
   */
  async softDeleteOrg(orgId: string): Promise<void> {
    await this.#setOrgDeleted(orgId, true);
  }

  /** Exactly reverses `softDeleteOrg`. Liveness is derived, so nothing is lost. */
  async restoreOrg(orgId: string): Promise<void> {
    await this.#setOrgDeleted(orgId, false);
  }

  async #setOrgDeleted(orgId: string, deleted: boolean): Promise<void> {
    if (!isUuid(orgId)) throw new FilelayerError('not_found');
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE org SET deleted_at = ${deleted ? 'now()' : 'NULL'}
        WHERE id = $1 AND ($2::uuid IS NULL OR project_id = $2::uuid)
        RETURNING id`,
      [orgId, this.projectId],
    );
    if (!rows[0]) throw new FilelayerError('not_found');
    await this.store.audit({
      orgId,
      action: deleted ? 'org.delete' : 'org.restore',
      decision: 'allow',
      actorId: null,
      fileId: null,
      context: { via: 'control_plane' },
    });
  }

  /**
   * Soft-delete an identity.
   *
   * Three things die at once, and all three are derived rather than written:
   * their role-derived access, every grant issued TO them, and every grant they
   * ISSUED. The third is the judgement call; the reasoning is in schema.sql at
   * `grant_scope_is_live` and in SEMANTICS.md. It is loud on purpose: deleting
   * a prolific sharer revokes a lot of links, and that is the correct reading of
   * P4, not a side effect.
   */
  async softDeleteActor(actorId: string): Promise<void> {
    await this.#setActorDeleted(actorId, true);
  }

  async restoreActor(actorId: string): Promise<void> {
    await this.#setActorDeleted(actorId, false);
  }

  async #setActorDeleted(actorId: string, deleted: boolean): Promise<void> {
    if (!isUuid(actorId)) throw new FilelayerError('not_found');
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE actor SET deleted_at = ${deleted ? 'now()' : 'NULL'}
        WHERE id = $1 AND ($2::uuid IS NULL OR project_id = $2::uuid)
        RETURNING id`,
      [actorId, this.projectId],
    );
    if (!rows[0]) throw new FilelayerError('not_found');
    // Attributed to every org the identity is a member of: "who lost access
    // here, and when" must be answerable from each affected tenant's own chain.
    const { rows: orgs } = await this.db.query<{ org_id: string }>(
      `SELECT org_id FROM membership WHERE actor_id = $1`,
      [actorId],
    );
    for (const o of orgs) {
      await this.store.audit({
        orgId: o.org_id,
        action: deleted ? 'actor.delete' : 'actor.restore',
        decision: 'allow',
        actorId,
        fileId: null,
        context: { via: 'control_plane', targetActorId: actorId },
      });
    }
    // A FAN-OUT OVER AN EMPTY SET WROTE NOTHING AT ALL.
    //
    // The loop above is the whole audit for this operation, so an actor who
    // belongs to no org -- registered, never added anywhere, or removed from
    // their last org -- could be deleted and restored with zero events on any
    // chain, tenant or system. The docstring 90 lines up says "every one of them
    // is audited to the affected tenant's chain", and with no tenants affected
    // that sentence quietly evaluated to nothing.
    //
    // The system chain is exactly the right home for it: it is where this file
    // already sends events that have no tenant to charge (see `#setProjectDeleted`),
    // and it is chained and verifiable like any other.
    if (orgs.length === 0) {
      await this.store.audit({
        orgId: null,
        action: deleted ? 'actor.delete' : 'actor.restore',
        decision: 'allow',
        actorId,
        fileId: null,
        context: { chain: 'system', via: 'control_plane', targetActorId: actorId, orgs: 0 },
      });
    }
  }

  /**
   * Soft-delete a customer application: every org, every file and every grant
   * inside it stops working immediately. This is the "we terminated that
   * customer" operation and it is the widest blast radius in the system.
   */
  async softDeleteProject(projectId: string): Promise<void> {
    await this.#setProjectDeleted(projectId, true);
  }

  async restoreProject(projectId: string): Promise<void> {
    await this.#setProjectDeleted(projectId, false);
  }

  async #setProjectDeleted(projectId: string, deleted: boolean): Promise<void> {
    if (!isUuid(projectId)) throw new FilelayerError('not_found');
    // THE PROJECT FILTER ITS TWO NEIGHBOURS ALREADY CARRIED.
    //
    // `#setOrgDeleted` and `#setActorDeleted`, twelve lines above, both end with
    // `AND ($2::uuid IS NULL OR project_id = $2::uuid)`. This one did not, so a
    // project-bound instance could soft-delete -- and, worse, RESTORE -- another
    // customer's entire project. Deleting took every tenant in it dark;
    // restoring silently re-armed every share link an operator believed revoked
    // when they terminated that customer.
    //
    // This method's own docstring calls project deletion "the widest blast
    // radius in the system", which is exactly why it was the one that had to be
    // bounded. Found 2026-10-02 by adversarial review.
    //
    // An unbound instance (`projectId` null) is the control plane and may still
    // act on any project; that is what unbound means.
    const { rows } = await this.db.query<{ id: string }>(
      `UPDATE project SET deleted_at = ${deleted ? 'now()' : 'NULL'}
        WHERE id = $1 AND ($2::uuid IS NULL OR id = $2::uuid) RETURNING id`,
      [projectId, this.store.projectId],
    );
    if (!rows[0]) throw new FilelayerError('not_found');
    // The system chain: a project is above every tenant, so there is no single
    // tenant to charge the event to, and writing it to all of them would let a
    // control-plane action inflate an arbitrary number of customer chains.
    await this.store.audit({
      orgId: null,
      action: deleted ? 'project.delete' : 'project.restore',
      decision: 'allow',
      actorId: null,
      fileId: null,
      context: { chain: 'system', projectId, via: 'control_plane' },
    });
  }

  /**
   * Add a member, or change an existing member's role.
   *
   * This used to take no principal at all. Anyone who could reach it could
   * make anyone an owner of any org, and nothing was written to the audit log.
   * Membership is the privilege that confers every other privilege, so it is
   * now authorized by the same engine as everything else and audited on every
   * outcome.
   */
  async addMember(
    principal: Principal,
    orgId: string,
    actorId: string,
    role: OrgRole,
  ): Promise<void> {
    oneOf('role', role, ORG_ROLES);
    // IN A TRANSACTION, for the same reason `revoke()` is.
    //
    // This used to authorize (which WRITES the audit event) and then INSERT, as
    // two independent statements. When the INSERT failed -- a well-formed but
    // unregistered actor id is enough, the foreign key rejects it -- the call
    // threw and the audit log kept an `allow` for a membership change that never
    // happened. A log that records privilege grants which did not occur is worse
    // than a log with a gap: the gap is visible.
    //
    // Found by audit, 2026-09-29. `test/persistence.test.ts` already asserted
    // this property under the name *"the mutation and the audit event that
    // records it commit together"* -- for uploads and revocations. Membership,
    // which is the privilege that confers every other privilege, was the one
    // mutation not covered by it.
    //
    // LOCK ORDERING holds: `authorizeMembershipChange` takes the chain lock via
    // its audit write, before the INSERT takes any row lock. See `revoke()`.
    await this.#transaction(async (tx, store) => {
      await lockOrgForMembershipChange(tx, orgId);
      const decision = await authorizeMembershipChange(store, principal, orgId, actorId, role);
      this.#raise(decision);
      await tx.query(
        `INSERT INTO membership (org_id, actor_id, role) VALUES ($1,$2,$3)
         ON CONFLICT (org_id, actor_id) DO UPDATE SET role = EXCLUDED.role`,
        [orgId, actorId, role],
      );
    });
  }

  async removeMember(principal: Principal, orgId: string, actorId: string): Promise<void> {
    // See `addMember`: the decision and the change are one transaction.
    await this.#transaction(async (tx, store) => {
      await lockOrgForMembershipChange(tx, orgId);
      const decision = await authorizeMembershipChange(store, principal, orgId, actorId, null);
      this.#raise(decision);
      await tx.query(`DELETE FROM membership WHERE org_id = $1 AND actor_id = $2`, [
        orgId,
        actorId,
      ]);
    });
  }

  /**
   * `addMember` / `removeMember` by the target's EXTERNAL id, for the facade.
   * See `MEMBERSHIP_BY_EXTERNAL_ID` for why: the target is registered only
   * once the change is authorized, inside the same transaction, so a refused
   * call leaves no trace that differs between an org that exists and one that
   * does not. A target not seen before is authorized under the id it will get
   * (generated here), so the audit event names the row that is then created.
   */
  async [MEMBERSHIP_BY_EXTERNAL_ID](
    principal: Principal,
    orgId: string,
    externalId: string,
    role: OrgRole | null,
  ): Promise<void> {
    if (role !== null) oneOf('role', role, ORG_ROLES);
    checkExternalId('user', externalId);
    // Twice at most. The first attempt can lose a race: the target, unseen when
    // it was looked up, is registered by somebody else before our INSERT. The
    // audit event already names the id we generated, so going on with the
    // other row would leave an event naming a row that never exists. The
    // attempt is abandoned instead (rolled back, audit included) and run again,
    // and the second one finds the row the other caller made.
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#membershipByExternalId(principal, orgId, externalId, role);
        return;
      } catch (err) {
        if (!(err instanceof LostRegistrationRace) || attempt > 0) throw err;
      }
    }
  }

  async #membershipByExternalId(
    principal: Principal,
    orgId: string,
    externalId: string,
    role: OrgRole | null,
  ): Promise<void> {
    await this.#transaction(async (tx, store) => {
      await lockOrgForMembershipChange(tx, orgId);
      const found = await tx.query<{ id: string; deleted_at: string | null }>(
        `SELECT id, deleted_at FROM actor
          WHERE external_id = $1 AND project_id = coalesce($2::uuid, '${DEFAULT_PROJECT_ID}'::uuid)`,
        [externalId, this.projectId],
      );
      const existing = found.rows[0];
      if (existing?.deleted_at) throw new FilelayerError('not_found', 'deleted_actor');
      const actorId = existing?.id ?? randomUUID();
      const decision = await authorizeMembershipChange(store, principal, orgId, actorId, role);
      this.#raise(decision);
      if (!existing) {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO actor (id, project_id, external_id)
           VALUES ($1, coalesce($3::uuid, '${DEFAULT_PROJECT_ID}'::uuid), $2)
           ON CONFLICT (project_id, external_id) DO NOTHING
           RETURNING id`,
          [actorId, externalId, this.projectId],
        );
        // Not a FilelayerError, so #transaction rolls back rather than commits.
        if (rows.length === 0) throw new LostRegistrationRace();
      }
      if (role !== null) {
        await tx.query(
          `INSERT INTO membership (org_id, actor_id, role) VALUES ($1,$2,$3)
           ON CONFLICT (org_id, actor_id) DO UPDATE SET role = EXCLUDED.role`,
          [orgId, actorId, role],
        );
      } else {
        await tx.query(`DELETE FROM membership WHERE org_id = $1 AND actor_id = $2`, [orgId, actorId]);
      }
    });
  }


  // ---------------------------------------------------------------------------
  // Files
  // ---------------------------------------------------------------------------

  /**
   * Creation is the one file operation with no file to authorize against, so
   * the question is org-scoped: does this actor hold `create_file` in this org?
   * That is now asked of the engine rather than answered here.
   *
   * SIGNATURE CHANGE. This used to take a bare
   * `actorId: string` while every other method took a `Principal`. That
   * inconsistency was itself the defect: at the one call site in the example the
   * developer passed `b.uploaderId` -- a value out of the REQUEST BODY -- rather
   * than the authenticated actor, because the parameter's type did not tell them
   * which one it wanted. Files are private-by-default AND owner-readable, so
   * forging `owner_id` hands the wrong person permanent read access to the
   * document, silently. A `Principal` is not confusable with a request field.
   */
  async upload(principal: Principal, orgId: string, input: UploadInput): Promise<FileRecord> {
    const actorId = principal.actorId;
    // DELIBERATELY OUTSIDE THE TRANSACTION, and the reason is the storage write
    // that has to happen between this and the INSERT.
    //
    // With `emitAllow: false` this call writes AT MOST ONE STATEMENT: an audit
    // event on the deny path, which `audit_append()` already makes atomic on its
    // own. There is no mutation for it to be atomic *with*. Wrapping it would
    // mean either holding a database connection open across the whole object
    // upload -- minutes, for a large file, on a pooled connection -- or opening a
    // second transaction anyway. The allow event is emitted below, inside the
    // transaction, carrying the file id.
    const decision = await authorizeOrg(this.store, principal, orgId, 'create_file', {
      action: 'file.create',
      emitAllow: false, // the allow event is emitted below, with the file id on it
    });
    this.#raise(decision);
    // `authorizeOrg` denies an anonymous principal before we get here, so the
    // uploader is known. The engine is the thing that established that, which
    // is the point: ownership is derived from the authorized identity and can
    // no longer be supplied alongside it.
    const uploaderId = actorId!;

    const id = randomUUID();
    const storageKey = `${orgId}/${id}`;
    const now = Date.now();
    const expiresAt = secondsFromNow(input.expiresIn, now, 'expiresIn');
    const retainUntil = secondsFromNow(input.retainFor, now, 'retainFor');

    // VALIDATED HERE, WHICH IS BEFORE THE BYTES GO OUT.
    //
    // `secondsFromNow` validates each field on its own; nothing compared them.
    // `retainFor` greater than `expiresIn` violates `file_retention_before_expiry`
    // in schema.sql, and the constraint fired on the INSERT -- which happens
    // AFTER `storage.put()`. So the caller got a raw SQLSTATE 23514 instead of a
    // 400 (an HTTP layer that maps `FilelayerError` and rethrows the rest turns
    // that into a 500), and every rejected attempt left an orphaned object
    // behind. A member could loop on it and run up an unbounded storage bill
    // with no row, no audit event and no rate limit to show for it.
    //
    // Moving the check above `storage.put()` fixes both halves at once: the
    // status code and the orphan. The combination is nonsense on its face --
    // "keep this past the moment it stops being readable" -- so refusing it is
    // not a policy choice.
    if (expiresAt && retainUntil && retainUntil > expiresAt) {
      throw new FilelayerError('invalid_argument', 'retain_for_exceeds_expires_in');
    }
    const visibility: FileVisibility = oneOf('visibility', input.visibility ?? 'private', VISIBILITIES);

    // THE UPLOAD CEILING, enforced at the only three points where it can be.
    // See `FilelayerOptions.maxUploadBytes` for why this path had none while
    // the opt-in direct path required one.
    //
    //   1. HERE, for free, when the size is already known: a `Uint8Array`
    //      states its length, and a declared `size` states the caller's
    //      intent. Refusing now costs nothing and writes nothing.
    //   2. DURING the write, by counting bytes as they pass (`cappedStream`).
    //      This is the one that actually binds, because the declared size is
    //      advisory and a stream need not announce its length at all.
    //   3. AFTER the write, against what the adapter says it stored. An
    //      adapter that buffers internally, or any path the wrapper does not
    //      cover, lands here. It cannot prevent the bytes -- only refuse the
    //      row and delete the object -- but a backstop that catches what the
    //      other two miss is the difference between a bounded bill and an
    //      unbounded one.
    const cap = this.maxUploadBytes;
    if (cap !== null) {
      const known =
        input.body instanceof Uint8Array ? input.body.byteLength
        : typeof input.size === 'number' ? input.size
        : null;
      if (known !== null && known > cap) {
        throw new FilelayerError('payload_too_large', `size:${known}>max:${cap}`);
      }
    }

    // ORDERING: BYTES FIRST, METADATA SECOND. See the long note in db.ts.
    //
    // The storage write cannot join the transaction, so one of the two possible
    // orderings has to lose. Committing metadata first and crashing would leave
    // a 'ready' file whose object does not exist -- permanent, customer-visible
    // data loss on a row the customer can see in a listing. Writing bytes first
    // and crashing leaves an object no row points at: unreachable (the key is a
    // fresh UUID, never reissued, and every read path starts from a `file` row)
    // and therefore purely a storage cost. That is the cheaper failure and it is
    // the one we take. `collectStorageOrphans()` cleans up; running it is a
    // required operational job, not an optional one.
    //
    // It also means the adapter, not the caller, reports how many bytes exist.
    const body =
      cap !== null && !(input.body instanceof Uint8Array)
        ? cappedStream(input.body, cap, (seen) =>
            new FilelayerError('payload_too_large', `streamed:>${seen}>max:${cap}`))
        : input.body;

    // A REFUSAL MID-STREAM STILL LEAVES BYTES BEHIND, because the adapter has
    // already sent some of them. The delete is best-effort and deliberately
    // does not mask the original error: if it fails too, the key is an orphan
    // of exactly the kind `collectStorageOrphans()` exists to reclaim, and the
    // caller still gets the reason they were refused rather than the reason
    // the cleanup failed.
    let put;
    try {
      put = await this.storage.put(storageKey, body, input.contentType, {
        ...(input.size !== undefined ? { contentLength: input.size } : {}),
      });
    } catch (err) {
      await this.storage.delete(storageKey).catch(() => {});
      throw err;
    }

    // Point 3: what the adapter says it actually wrote.
    if (cap !== null && put.bytes > cap) {
      await this.storage.delete(storageKey).catch(() => {});
      throw new FilelayerError('payload_too_large', `stored:${put.bytes}>max:${cap}`);
    }

    return this.#transaction(async (tx, store) => {
      const { rows } = await tx.query<Record<string, unknown>>(
        `INSERT INTO file
           (id, org_id, owner_id, name, content_type, size_bytes, storage_provider,
            storage_key, state, visibility, expires_at, retain_until, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ready',$9,$10,$11,$12::jsonb)
         RETURNING id, org_id, owner_id, name, content_type, size_bytes,
                   storage_provider, storage_key, state, visibility, expires_at,
                   retain_until, created_at`,
        [
          id,
          orgId,
          uploaderId,
          input.name,
          input.contentType,
          // What was actually written, not what the caller claimed.
          put.bytes,
          // THE FIX. This was the literal 'memory'.
          this.storage.provider,
          storageKey,
          visibility,
          expiresAt?.toISOString() ?? null,
          retainUntil?.toISOString() ?? null,
          JSON.stringify(input.metadata ?? {}),
        ],
      );

      // Same transaction as the INSERT it describes. Before this, a failure
      // between the two produced a file with no audit record -- in a product
      // whose headline is a tamper-evident audit trail, an intact chain that
      // simply does not mention the upload.
      await store.audit({
        orgId,
        action: 'file.create',
        decision: 'allow',
        actorId: uploaderId,
        fileId: id,
        context: { visibility, storageProvider: this.storage.provider },
      });
      await store.recordUsage(orgId, 'write', put.bytes);
      // Metering counts distinct FILE-OWNING USERS as well as bytes, because
      // authorization load tracks people rather than volume. The write path is
      // the only place a new owner can appear, so it is the only place this can
      // be recorded.
      await store.recordFileOwner(orgId, uploaderId);
      return toFileRecord(rows[0]!);
    });
  }

  /**
   * RESERVE a file, and hand back a credential the browser can upload to
   * directly.
   *
   * This is the other half of `upload()` and it runs the ordering BACKWARDS, on
   * purpose. `upload()` writes bytes and then commits a row, because a crash
   * between them should leave an unreferenced object (recoverable, costs money)
   * rather than a row pointing at nothing (not recoverable, user-visible). It
   * cannot do that here: the bytes arrive later, from someone else, so the row
   * has to exist first.
   *
   * WHAT MAKES THAT SAFE IS `pending`, and it was already in the schema before
   * this method existed. `lifecycleDenial()` refuses `read` on a pending file
   * with `file_not_ready`, so a row whose bytes never arrived is not a broken
   * file anybody can see -- it is invisible. The failure mode `upload()` works
   * so hard to avoid is the one state this feature cannot produce. A
   * reservation that is never redeemed is a row nothing can read and
   * `collectUploadReservations()` reclaims.
   *
   * WHAT IS AUTHORIZED, AND WHEN. The decision happens HERE, before any
   * credential exists -- that is what "pre-authorized" means. `create_file` in
   * this org, asked of the engine, exactly as `upload()` asks it. The returned
   * URL is not authority over Filelayer; it is authority over ONE object key
   * that no row yet references, for one size, for one content type, for a
   * bounded time. Nothing about the file's visibility, ownership or grants can
   * be influenced by whoever holds it.
   *
   * WHAT THE CALLER CANNOT GET WRONG, because it is not a parameter:
   *
   *  - the object key. Derived here as `${orgId}/${randomUUID()}`, same as
   *    `upload()`. A client that could choose it could aim an upload at another
   *    tenant's key, so it is not an input.
   *  - the owner. Taken from the authorized principal, never from the request.
   *    This is the defect `upload()`'s signature change fixed, and repeating
   *    that signature here is why it cannot come back.
   *  - the stored content type. Signed into the credential, so an uploader
   *    cannot store `text/html` under a key your app will later serve.
   *
   * WHAT THE CALLER MUST GET RIGHT: `size`, which is signed. It is required and
   * exact. The browser knows it (`file.size`), and `maxUploadBytes` from the
   * instance config bounds it -- because "pinned to exactly what the client
   * asked for" is not a bound.
   */
  async createUpload(
    principal: Principal,
    orgId: string,
    input: {
      name: string;
      contentType: string;
      /** REQUIRED and EXACT. Signed into the credential; the store enforces it. */
      size: number;
      visibility?: FileVisibility;
      expiresIn?: number;
      retainFor?: number;
      metadata?: Record<string, unknown>;
    },
  ): Promise<{ file: FileRecord; upload: PresignedUpload & { expiresAt: Date } }> {
    const cfg = this.directUpload;
    if (cfg === null) {
      throw new FilelayerError('direct_upload_not_enabled',
        'set `directUpload` with DIRECT_UPLOAD_ACKNOWLEDGEMENT to enable this',
      );
    }
    const storage = this.storage;
    if (!canPresignPut(storage)) {
      // Structurally unavailable rather than faked. The adapter says it cannot
      // mint an upload credential by not having the method, and the honest
      // answer is to say so with the provider named -- a 501 with no detail
      // sends the reader to the wrong layer.
      throw new FilelayerError('direct_upload_unsupported',
        `storage_provider:${storage.provider}`,
      );
    }
    await this.#refuseCopyingStore(storage);

    // VALIDATED BEFORE THE DECISION IS ASKED FOR, because a 400 must not cost
    // an audit event that claims someone tried to create a file.
    if (!Number.isSafeInteger(input.size) || input.size < 0) {
      throw new FilelayerError('invalid_argument', 'size_must_be_a_non_negative_integer');
    }
    if (input.size > cfg.maxUploadBytes) {
      throw new FilelayerError('payload_too_large',
        `size:${input.size}>max:${cfg.maxUploadBytes}`,
      );
    }

    const decision = await authorizeOrg(this.store, principal, orgId, 'create_file', {
      action: 'file.create',
      emitAllow: false, // emitted below, with the file id on it
    });
    this.#raise(decision);
    const uploaderId = principal.actorId!;

    const id = randomUUID();
    const storageKey = `${orgId}/${id}`;
    const now = Date.now();
    const expiresAt = secondsFromNow(input.expiresIn, now, 'expiresIn');
    const retainUntil = secondsFromNow(input.retainFor, now, 'retainFor');
    // The same cross-field check `upload()` makes, and for the same reason: the
    // constraint fires on the INSERT, which here is before any credential is
    // minted, so a caller would otherwise get a raw SQLSTATE instead of a 400.
    if (expiresAt && retainUntil && retainUntil > expiresAt) {
      throw new FilelayerError('invalid_argument', 'retain_for_exceeds_expires_in');
    }
    const uploadExpiresAt = new Date(now + cfg.ttlSeconds * 1000);
    const visibility: FileVisibility = oneOf('visibility', input.visibility ?? 'private', VISIBILITIES);

    // THE ROW IS COMMITTED BEFORE THE CREDENTIAL IS MINTED.
    //
    // The other order is tempting and wrong. Minting first and crashing before
    // the INSERT leaves a signed, live upload URL for a key no row references:
    // somebody can put bytes in your bucket that nothing will ever reclaim,
    // because `collectStorageOrphans()` works from rows and there is no row.
    // Committing first means the worst case is a reservation nobody redeems,
    // which has a deadline and a collector.
    const file = await this.#transaction(async (tx, store) => {
      const { rows } = await tx.query<Record<string, unknown>>(
        `INSERT INTO file
           (id, org_id, owner_id, name, content_type, size_bytes, storage_provider,
            storage_key, state, visibility, expires_at, retain_until, metadata,
            upload_expires_at, upload_expected_bytes)
         VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,'pending',$8,$9,$10,$11::jsonb,$12,$13)
         RETURNING id, org_id, owner_id, name, content_type, size_bytes,
                   storage_provider, storage_key, state, visibility, expires_at,
                   retain_until, created_at`,
        [
          id,
          orgId,
          uploaderId,
          input.name,
          input.contentType,
          this.storage.provider,
          storageKey,
          visibility,
          expiresAt?.toISOString() ?? null,
          retainUntil?.toISOString() ?? null,
          JSON.stringify(input.metadata ?? {}),
          uploadExpiresAt.toISOString(),
          input.size,
        ],
      );
      // `size_bytes` is deliberately NULL on a reservation. The claimed size
      // lives in `upload_expected_bytes`, where it is labelled as a claim.
      // Putting it in `size_bytes` would have saved a column and made that
      // column mean "measured" on one path and "asserted by a browser" on
      // another -- the precise shape of defect `maxDownloads` already was.
      await store.audit({
        orgId,
        action: 'file.create',
        decision: 'allow',
        actorId: uploaderId,
        fileId: id,
        context: {
          visibility,
          storageProvider: this.storage.provider,
          method: 'direct',
          expectedBytes: input.size,
          uploadExpiresAt: uploadExpiresAt.toISOString(),
        },
      });
      await store.recordFileOwner(orgId, uploaderId);
      return toFileRecord(rows[0]!);
    });

    // Minted outside the transaction: it is local HMAC for the S3 adapter, but
    // an adapter for which it is not must not hold a pooled connection open,
    // and a mint that fails must not roll back a reservation the caller can
    // simply ask for again.
    const upload = await storage.presignPut(storageKey, {
      expiresInSeconds: cfg.ttlSeconds,
      contentLength: input.size,
      contentType: input.contentType,
    });

    return { file, upload: { ...upload, expiresAt: uploadExpiresAt } };
  }

  /**
   * Turn a redeemed reservation into a readable file: `pending` -> `ready`.
   *
   * THE CLIENT'S WORD IS NOT EVIDENCE. This method does not take a size, an
   * etag or a "success" flag, and it would be wrong to: the only thing that
   * knows whether bytes arrived is the object store, so it is asked. The size
   * written to `size_bytes` is the one the store reports, exactly as it is on
   * the `upload()` path where the adapter -- not the caller -- reports what it
   * wrote.
   *
   * IDEMPOTENT, because the network makes it so whether we like it or not. A
   * client that uploads, calls this, and loses the response will call it again.
   * The second call returns the same record rather than a 409, since "it is
   * ready" is the true answer to "please make it ready".
   *
   * `authorize(..., 'write')` is the gate, and `pending` does not block
   * `write` -- `lifecycleDenial()` scopes the pending gate to `read` alone.
   * That scoping predates this method and is what makes it expressible.
   */
  async completeUpload(principal: Principal, fileId: string): Promise<FileRecord> {
    await this.#refuseCopyingStore(this.storage);
    const existing = await this.#transaction(async (tx, store) => {
      const decision = await authorize(store, principal, fileId, 'write');
      this.#raise(decision);
      const f = await getFileRecord(tx, this.projectId, fileId);
      if (!f) throw new FilelayerError('not_found');
      return f;
    });

    // Already done. See the note on idempotency above.
    if (existing.state === 'ready') return existing;
    if (existing.state !== 'pending') throw new FilelayerError('not_found', 'file_deleted');

    // ASKED OF THE STORE, OUTSIDE THE TRANSACTION. A HEAD against a remote
    // store is network I/O; holding a connection open across it is how a pool
    // dies, and the same reasoning keeps `#fetchDelivery` outside too.
    const head = await this.storage.head(existing.storageKey);
    if (!head) {
      // The reservation is intact and the deadline still applies, so this is
      // retryable rather than terminal: the client may still upload and call
      // again. 409 rather than 404 precisely because the file DOES exist -- it
      // is the bytes that do not, and collapsing the two would send the caller
      // looking for a lost id.
      throw new FilelayerError('upload_not_received', `storage_key:${existing.storageKey}`);
    }

    return this.#transaction(async (tx, store) => {
      // THE REDUNDANT CHECK THAT IS NOT REDUNDANT.
      //
      // On AWS and R2 this cannot fire: `content-length` is in the signed
      // headers, so a body of the wrong size never got a 200 in the first
      // place. It is here for the case where that assumption is false -- an
      // S3-compatible store that verifies the signature but not the headers it
      // covers. Without this, such a store would silently convert "the size is
      // enforced by the object store" into "the size is whatever arrived", and
      // the acknowledgement string tells the operator we rely on that
      // enforcement. An assertion whose only job is to catch a broken
      // dependency earns its keep the first time the dependency breaks.
      const { rows: claim } = await tx.query<{
        upload_expected_bytes: string | null;
        expired: boolean;
      }>(
        `SELECT upload_expected_bytes,
                (upload_expires_at IS NOT NULL AND upload_expires_at <= now()) AS expired
           FROM file WHERE id = $1`,
        [fileId],
      );
      // THE DEADLINE BINDS, and it is what makes
      // `collectUploadReservations()` safe to run at all. If a completion could
      // succeed after the deadline, the collector could delete the bytes of a
      // file that had just become `ready` -- a readable row with nothing behind
      // it, which is the one failure this library is arranged to never produce.
      // Refusing here is what turns "the collector races the client" into "the
      // collector cannot lose".
      //
      // Evaluated by POSTGRES, against the same clock that wrote
      // `upload_expires_at`. It is NOT the same clock the collector computes
      // its cutoff with -- that one is the job's -- and the collector's grace
      // period, floored at 60 seconds, is precisely what covers the difference.
      // Two clocks are fine as long as the gap between them is smaller than the
      // window, which is why the floor is not configurable to zero.
      if (claim[0]?.expired === true) {
        throw new FilelayerError('upload_reservation_expired',
          'the upload window closed; reserve again',
        );
      }
      const expected = claim[0]?.upload_expected_bytes;
      if (expected != null && Number(expected) !== head.size) {
        await store.audit({
          orgId: existing.orgId,
          action: 'file.upload_complete',
          decision: 'deny',
          reason: 'upload_size_mismatch',
          actorId: principal.actorId,
          fileId,
          context: { expectedBytes: Number(expected), actualBytes: head.size },
        });
        throw new FilelayerError('upload_size_mismatch',
          `expected:${expected} actual:${head.size}`,
        );
      }

      // `state = 'pending'` in the WHERE is the concurrency guard. Two
      // completions racing: one updates a row, the other matches nothing and
      // falls through to re-reading a row that is already ready. Under READ
      // COMMITTED the second statement re-evaluates the predicate after the
      // first commits, so it sees 'ready' and matches zero rows -- which is the
      // answer we want, not an error.
      const { rows } = await tx.query<Record<string, unknown>>(
        `UPDATE file
            SET state = 'ready', size_bytes = $2, updated_at = now()
          WHERE id = $1 AND state = 'pending'
         RETURNING id, org_id, owner_id, name, content_type, size_bytes,
                   storage_provider, storage_key, state, visibility, expires_at,
                   retain_until, created_at`,
        [fileId, head.size],
      );
      if (rows.length === 0) {
        const again = await getFileRecord(tx, this.projectId, fileId);
        if (!again) throw new FilelayerError('not_found');
        return again;
      }

      await store.audit({
        orgId: existing.orgId,
        action: 'file.upload_complete',
        decision: 'allow',
        actorId: principal.actorId,
        fileId,
        context: { bytes: head.size, storageProvider: this.storage.provider },
      });
      // Metered HERE and not at reservation, because this is the first moment
      // anything knows how many bytes exist. A reservation that is never
      // redeemed is never billed, which is correct: nothing was stored.
      await store.recordUsage(existing.orgId, 'write', head.size);
      return toFileRecord(rows[0]!);
    });
  }

  /**
   * Read a file's bytes, WITH the headers required to serve them safely.
   *
   * The `headers` field closes a header-handling defect. Before it, this method returned a
   * `Uint8Array` and the application decided what `Content-Type`,
   * `Content-Disposition`, `X-Content-Type-Options` and `Cache-Control` to put
   * on the response -- three security-sensitive decisions the library was
   * handing back to the developer while claiming to have removed them, and
   * which the example got wrong. They are computed here now, from the file
   * record, with no option to disable them. See `delivery.ts`.
   *
   * This path now CHARGES the download cap. See `deliver()` below for the
   * semantics and the reasoning.
   */
  async read(
    principal: Principal,
    fileId: string,
    opts: { disposition?: Disposition } = {},
  ): Promise<{
    file: FileRecord;
    body: Uint8Array;
    headers: Record<string, string>;
    grantId?: string;
    /** Null when no cap binds this delivery (a role-derived read, or no cap). */
    remainingDownloads: number | null;
  }> {
    // The buffered convenience form. It is `readStream()` plus a collect, so
    // there is exactly one authorization path, one reservation and one audit
    // event whichever form a caller uses. It FORCES proxy mode: a buffered read
    // of a redirect is a contradiction, and silently fetching the presigned URL
    // ourselves would spend the redirect's egress budget AND the proxy's.
    const d = await this.readStream(principal, fileId, { ...opts, mode: 'proxy' });
    if (d.mode !== 'proxy') throw new FilelayerError('internal', 'unexpected_redirect');
    const body = await collectStream(d.body);
    return {
      file: d.file,
      body,
      headers: d.headers,
      ...(d.grantId ? { grantId: d.grantId } : {}),
      remainingDownloads: d.remainingDownloads,
    };
  }

  /**
   * The streaming read. Same decision, same charge, same audit -- no buffer.
   *
   * Returns either a `ProxyDelivery` (bytes, as a stream) or, when redirect
   * delivery is configured AND this delivery is eligible, a `RedirectDelivery`
   * (a 302 to a short-lived presigned URL). The mode is on the returned object
   * and in the audit log; nothing about it is implicit.
   */
  async readStream(
    principal: Principal,
    fileId: string,
    /**
     * `mode` defaults to 'auto', which means "apply this instance's redirect
     * policy". On an instance that has not configured `redirectDelivery` -- the
     * default -- that policy is "never redirect", so 'auto' and 'proxy' are the
     * same thing and nothing becomes cacheable that was not before. Pass
     * 'proxy' to force proxying on an instance that HAS opted in.
     */
    opts: { disposition?: Disposition; mode?: 'proxy' | 'auto'; range?: RangeSpec } = {},
  ): Promise<StreamedDelivery & { file: FileRecord; grantId?: string; remainingDownloads: number | null }> {
    // THE DECISION AND THE CHARGE, IN ONE TRANSACTION.
    //
    // `authorize()` writes the access event and `consumeDownload()` spends the
    // cap. Those two were separate autocommit statements, so a crash between
    // them left an allow event for a delivery that was never charged, or -- on
    // the redeem path -- a charge with no event. They now commit together.
    const reserved = await this.#transaction(async (tx, store) => {
      const decision = await authorize(store, principal, fileId, 'read');
      this.#raise(decision);
      return this.#reserve(tx, store, fileId, decision, principal, opts);
    });

    return this.#fetchDelivery(reserved);
  }

  /**
   * Metadata without bytes, authorized exactly like `read`.
   *
   * This exists because `getFileRecord()` used to be public and took no
   * principal -- see the note on it below. Callers that wanted a file's
   * metadata had an unauthorized way to get it; now they have an authorized one.
   *
   * It does NOT charge the download cap, and that asymmetry is the whole point
   * of the delivery-cap rule: the cap counts BYTES LEAVING, and `stat` delivers
   * none.
   */
  async stat(principal: Principal, fileId: string): Promise<FileRecord> {
    return this.#transaction(async (tx, store) => {
      const decision = await authorize(store, principal, fileId, 'read');
      this.#raise(decision);
      const file = await getFileRecord(tx, this.projectId, fileId);
      if (!file) throw new FilelayerError('not_found');
      return file;
    });
  }

  /**
   * THE ONE PLACE BYTES LEAVE THE SYSTEM -- and therefore the one place the
   * download cap is charged (P6).
   *
   * THE DEFECT. `max_downloads` was charged only by `redeem()`, the share-link
   * path. An ACTOR grant carrying `maxDownloads: 3` permitted unlimited direct
   * `read()` calls, because nothing on that path touched the counter. So the
   * field meant "link redemptions" on one path and "nothing at all" on another,
   * while being named, documented and billed as a download cap. In practice the
   * direct path is the COMMON one -- the SDK calls `read()` --
   * so the dimension was a lie on the path most customers use.
   *
   * THE DECISION, of the three that were on the table:
   *
   *   (a) rename it `maxRedemptions`. Rejected: it would still be settable on
   *       an actor grant, where it would then mean nothing, so the ambiguity
   *       moves rather than closes.
   *   (b) refuse `maxDownloads` on non-link grants. Rejected: "you may read
   *       this three times" is a thing customers legitimately want to say about
   *       a named person, and refusing it removes a capability to avoid
   *       defining one.
   *   (c) CHARGE ON EVERY DELIVERY. Chosen. A cap of 3 means the bytes leave at
   *       most 3 times, through any path, by any principal, at any delegation
   *       depth. It is the reading a customer already has, it is the only one
   *       that is true on every path, and it makes the cap enforceable rather
   *       than advisory.
   *
   * THE RULE, precisely: a delivery is charged when, and only when, the
   * authorization decision was reached VIA A GRANT. Authority from an org role
   * is not a metered credential and is not charged -- an admin doing their job
   * must not silently burn a contractor's link budget. `authorize()` alone does
   * not charge (it is a decision, not a delivery) and neither does `stat()`.
   *
   * ORDERING: reserve BEFORE fetching bytes, exactly as `redeem()` does. The
   * reservation is the write (P6), so two concurrent deliveries against a cap
   * of 1 yield one delivery; doing it the other way round would let both read
   * the object and only then discover one of them was over budget. A storage
   * failure after a successful reservation therefore still spends a download.
   * That is the fail-closed direction and it is deliberate.
   *
   * KNOWN COST, recorded rather than hidden. `consume_download` runs even
   * when no grant in the chain carries a cap, because `download_count` is also
   * the answer to "how many times has this link been downloaded", which
   * `listGrants` reports and a compliance screen asks for. That makes every
   * grant-authorized delivery a row UPDATE holding a row lock -- and for a
   * TIER-1 PUBLIC ASSET, where one anonymous grant row serves every request,
   * that single row is PREDICTED to become a write hotspot under load.
   *
   * PREDICTED, AND NOT YET REPRODUCED. This paragraph used to assert the
   * hotspot as a property. It was argued rather than measured, and the first
   * measurement did not find it: `benchmark/load/RESULTS.md` H3 drives every
   * request through one anonymous grant row and sees it scale the same way the
   * actor-grant path does, up to concurrency 64. Lock contention on a single
   * row needs far more concurrent writers than that to show a knee, so the
   * honest state is "unconfirmed at 64", not "false".
   *
   * It is a scalability concern, not a correctness one, and the fix (skip the
   * write when no ancestor has a cap, and meter deliveries elsewhere) trades
   * away the per-grant download count. Not taken here because that count is a
   * shipped feature; flagged so the trade is made deliberately when a
   * measurement, rather than an argument, forces it.
   */
  async #reserve(
    tx: Tx,
    store: PostgresStore,
    fileId: string,
    decision: Extract<Decision, { allow: true }>,
    principal: Principal,
    opts: {
      disposition?: Disposition;
      mode?: 'proxy' | 'auto';
      /**
       * Carried so `#redirectEligible` can refuse to redirect a ranged read,
       * and so the cap rule below can decide whether the range survives at all.
       */
      range?: RangeSpec;
    },
  ): Promise<Reservation> {
    const grantId = decision.grantId ?? null;
    let remainingDownloads: number | null = null;

    if (grantId !== null) {
      const consumed = await store.consumeDownload(grantId);
      if (!consumed.granted) {
        // Reachable only when the cap is hit between the decision and the
        // reservation. The engine records the ordinary case; this records the
        // race, so the two cannot silently become one.
        const file = await getFileRecord(tx, this.projectId, fileId);
        await store.audit({
          orgId: file?.orgId ?? null,
          action: 'file.read',
          decision: 'deny',
          reason: 'grant_exhausted',
          actorId: principal.actorId,
          fileId,
          grantId,
          ...(principal.ip !== undefined ? { ip: principal.ip } : {}),
          context: { race: true, ...(file ? {} : { chain: 'system' }) },
        });
        throw new FilelayerError('not_found', 'grant_exhausted');
      }
      remainingDownloads = consumed.remaining;
    }

    const file = await getFileRecord(tx, this.projectId, fileId);
    if (!file) throw new FilelayerError('not_found');

    // A DOWNLOAD CAP AND BYTE RANGES ARE INCOMPATIBLE SEMANTICS, so one of them
    // has to give, and it is not the cap.
    //
    // The cap means what `deliver()` above says it means: "the bytes leave at
    // most N times, through any path". A ranged delivery makes that
    // unquantifiable. A video player seeking through a 2 GB file issues dozens
    // of ranged requests, so charging each one turns `maxDownloads: 3` into
    // "three seeks" -- a cap that is enforced and does not mean what it says,
    // which is the exact failure this codebase refused for `maxDownloads` in
    // the first place. Not charging them is worse: ranges then bypass the cap
    // entirely, and a recipient reassembles the whole object for free.
    //
    // So when a cap binds, the RANGE gives. RFC 9110 permits a server to ignore
    // `Range` and answer 200 with the whole representation, and that is the one
    // option here with no downside for the client: the player gets a complete,
    // working file instead of an error, the cap keeps its exact meaning, and
    // there is no new failure mode to document. `#fetchDelivery` withholds
    // `Accept-Ranges` on this response, so a well-behaved client learns not to
    // ask again rather than retrying into the same silent drop.
    //
    // `remainingDownloads` is non-null if and only if some grant in the chain
    // carries `max_downloads` (see `consume_download` in schema.sql, which
    // takes the `min` over the chain), so it is already the answer to "does a
    // cap bind" -- no extra query.
    const capBinds = remainingDownloads !== null;
    const effectiveRange = capBinds ? null : (opts.range ?? null);

    const headers = deliveryHeaders(file, opts);
    const mode = this.#redirectEligible(decision, opts.mode ?? 'auto', {
      ...(effectiveRange ? { range: effectiveRange } : {}),
    });

    if (mode === 'proxy') {
      return { kind: 'proxy', file, headers, remainingDownloads, grantId, range: effectiveRange };
    }

    // The presigned URL is minted INSIDE the transaction, before the audit
    // event that records it. `presignGet` for the S3 adapter is local HMAC with
    // no I/O; an adapter for which that is not true must still keep it cheap,
    // because it sits inside an open transaction. Minting first means we never
    // audit a redirect we then failed to produce.
    const redirect = this.redirect!;
    const url = await (this.storage as Required<Pick<StorageAdapter, 'presignGet'>>).presignGet(
      file.storageKey,
      {
        expiresInSeconds: redirect.ttlSeconds,
        // Pin the SAME neutralised type and disposition the proxied path would
        // have sent, so a redirect cannot be a way to lose them.
        responseContentType: headers['content-type']!,
        responseContentDisposition: headers['content-disposition']!,
      },
    );
    const expiresAt = new Date(Date.now() + redirect.ttlSeconds * 1000);

    // THE EVENT THAT MAKES THE MODE AUDITABLE. Written only for redirects, in
    // the same transaction as the reservation. A compliance auditor asking "which
    // deliveries left our control?" filters `action = 'file.deliver'`; every
    // other delivery was proxied.
    await store.audit({
      orgId: file.orgId,
      action: 'file.deliver',
      decision: 'allow',
      actorId: principal.actorId,
      fileId,
      grantId,
      ...(principal.ip !== undefined ? { ip: principal.ip } : {}),
      ...(principal.userAgent !== undefined ? { userAgent: principal.userAgent } : {}),
      context: {
        mode: 'redirect',
        via: decision.via,
        ttlSeconds: redirect.ttlSeconds,
        // The number a compliance document quotes. Spelled out rather than
        // derived, so it survives a change to how the TTL is computed.
        revocationWindowSeconds: redirect.ttlSeconds,
        expiresAt: expiresAt.toISOString(),
        cacheable: decision.via === 'grant:anonymous',
      },
    });

    return {
      kind: 'redirect',
      file,
      headers,
      remainingDownloads,
      grantId,
      url,
      expiresAt,
      ttlSeconds: redirect.ttlSeconds,
      cacheable: decision.via === 'grant:anonymous',
    };
  }

  /**
   * Is this delivery allowed to be a redirect?
   *
   * Four conditions, all required, and the default answer is no:
   *   1. the caller asked for 'auto' (routes default to 'proxy');
   *   2. redirect delivery is configured -- which required the acknowledgement;
   *   3. the adapter can actually mint a presigned URL;
   *   4. the authority came from an ANONYMOUS grant, unless the scope was
   *      explicitly widened to 'all-grants'.
   *
   * Condition 4 is the one that matters. `via` is the engine's own account of
   * where the authority came from, so "public" here means "the customer
   * published this file", not "the request looked public".
   */
  #redirectEligible(
    decision: Extract<Decision, { allow: true }>,
    requested: 'proxy' | 'auto',
    opts: { range?: RangeSpec } = {},
  ): 'proxy' | 'redirect' {
    if (requested !== 'auto') return 'proxy';
    if (this.redirect === null) return 'proxy';
    if (!canPresign(this.storage)) return 'proxy';
    // A RANGE CANNOT SURVIVE A REDIRECT, so a request that asked for one is
    // proxied instead of being answered with a URL for the whole object.
    //
    // The redirect arm of `#fetchDelivery` never read `opts.range` -- it could
    // not, since the range was not even carried that far -- so a caller asking
    // for six bytes received a 302 to all of them, with no `Content-Range`, no
    // `Accept-Ranges`, and nothing in the response to tell them their range had
    // been discarded. Silently widening what a caller asked for is the one
    // outcome they cannot detect, which is what makes this worth a branch
    // rather than a note in the docs.
    if (opts.range) return 'proxy';
    // 'all-grants' MEANS ALL GRANTS, which is why this is not the same check as
    // the one below.
    //
    // The scope option is documented as widening redirects from anonymous
    // grants to "link and actor grants too". But the only test was on
    // `'anonymous-grants-only'`, so under `'all-grants'` nothing looked at
    // `via` at all and an OWNER read of a private file -- a delivery that came
    // from no grant whatsoever -- was redirected. `grantId === null` is exactly
    // how the rest of this class already distinguishes the two: it is why
    // `#reserve` does not charge an owner read against a download cap.
    if ((decision.grantId ?? null) === null) return 'proxy';
    if (this.redirect.scope === 'anonymous-grants-only' && decision.via !== 'grant:anonymous') {
      return 'proxy';
    }
    return 'redirect';
  }

  /**
   * Turn a committed reservation into bytes (or a 302).
   *
   * Deliberately OUTSIDE the transaction. Fetching an object can take minutes;
   * holding a database connection open for that is how a pool dies. It also
   * preserves the documented P6 property that a storage failure after a
   * successful reservation still spends a download -- the reservation is
   * already committed, so nothing can give it back.
   */
  async #fetchDelivery(
    r: Reservation,
  ): Promise<StreamedDelivery & { file: FileRecord; grantId?: string; remainingDownloads: number | null }> {
    if (r.kind === 'redirect') {
      const d: RedirectDelivery & {
        file: FileRecord;
        grantId?: string;
        remainingDownloads: number | null;
      } = {
        mode: 'redirect',
        file: r.file,
        status: 302,
        url: r.url,
        expiresAt: r.expiresAt,
        revocationWindowSeconds: r.ttlSeconds,
        headers: redirectHeaders(r.url, { ttlSeconds: r.ttlSeconds, cacheable: r.cacheable }),
        remainingDownloads: r.remainingDownloads,
        ...(r.grantId ? { grantId: r.grantId } : {}),
      };
      return d;
    }

    // THE EFFECTIVE RANGE, from the reservation rather than from `opts`. See
    // the note on `Reservation.range`: the reservation may have dropped a range
    // the caller asked for, and re-reading `opts` here would undo that.
    let range: { start: number; end?: number } | undefined;
    if (r.range) {
      if ('suffix' in r.range) {
        // "The last N bytes" is not a byte range until something knows how long
        // the object is, and RESOLVING IT AGAINST `size_bytes` WOULD BE WRONG:
        // this file distrusts that column on the two lines below, for the same
        // reason it would matter more here. A column that disagrees with the
        // object by one byte truncates a `content-length`; here it would serve
        // the WRONG BYTES, offset by the difference, under a 206 that says they
        // are the last N. The object store is the only authority on its size.
        //
        // The cost is one HEAD, and only on the suffix form. `bytes=-N` is what
        // a PDF reader sends to find the cross-reference table at the end of a
        // document -- once per document, before it switches to explicit ranges
        // it can compute itself -- so this is not a per-chunk tax.
        const h = await this.storage.head(r.file.storageKey);
        if (!h) throw new FilelayerError('not_found');
        if (h.size === 0) {
          // No byte in an empty object can satisfy "the last N", and there is
          // no satisfiable extent to name. `bytes * /0` is what RFC 9110 asks
          // for in exactly this case.
          throw new FilelayerError('range_not_satisfiable', 'suffix_on_empty_object', {
            'content-range': 'bytes */0',
          });
        }
        // A suffix longer than the object is satisfiable and means "all of it",
        // which is what the clamp at 0 produces.
        range = { start: Math.max(0, h.size - r.range.suffix), end: h.size - 1 };
      } else {
        range = r.range;
      }
    }

    const obj: ObjectStream | null = await this.storage.stream(r.file.storageKey, {
      ...(range ? { range } : {}),
    });
    if (!obj) {
      // A NULL MEANS TWO DIFFERENT THINGS AND THEY NEED DIFFERENT STATUS CODES.
      //
      // Every adapter returns null both for "no such object" and for a range
      // that starts past the end (FsStorage and MemoryStorage return null when
      // `start > end`; S3Storage maps a 416 from the store to null). The
      // delivery layer turned all of it into 404, which is wrong twice: RFC
      // 9110 reserves 416 for a well-formed range this object cannot satisfy,
      // and telling a caller who IS authorized to read the file that it does
      // not exist inverts the whole point of the uniform 404 -- that one is for
      // hiding existence from people without standing, not from the owner.
      //
      // Disambiguated with a HEAD, on the error path only, so the ordinary
      // delivery costs nothing extra. `head` is mandatory on `StorageAdapter`,
      // so this needs no capability check and no change to the adapter
      // interface third parties implement.
      if (range) {
        const h = await this.storage.head(r.file.storageKey);
        if (h) {
          throw new FilelayerError('range_not_satisfiable', `range_start:${range.start}`, {
            // The satisfiable extent. A client that asked past the end asked
            // precisely because it did not know the size; this is the only
            // field that tells it.
            'content-range': `bytes */${h.size}`,
          });
        }
      }
      throw new FilelayerError('not_found');
    }

    // Metering is deliberately outside the transaction and best-effort: it is
    // not a decision, and a metering failure must not fail a delivery the
    // system already authorized, charged and audited.
    const bytes = obj.size ?? r.file.sizeBytes ?? 0;
    await this.store.recordUsage(r.file.orgId, 'read', bytes).catch(() => {});

    const headers = { ...r.headers };
    // Trust the store's length over the column: a `size_bytes` that disagrees
    // with the object truncates or hangs the response.
    if (obj.size !== null) headers['content-length'] = String(obj.size);
    else delete headers['content-length'];
    // ADVERTISED ON EVERY PROXIED RESPONSE, not just on the ranged ones.
    //
    // `Accept-Ranges` was previously set only when a range had already been
    // served, which is the one moment the client no longer needs to be told. A
    // client discovers range support from the UNRANGED 200 -- that is the
    // response a video player, a PDF reader or a resuming downloader looks at
    // before deciding whether it can seek -- so advertising it only on 206 is
    // the same as not advertising it.
    //
    // `none` when a download cap binds, because `#reserve` drops ranges on
    // those deliveries. Saying so is what keeps the drop from being silent: a
    // client that is told `none` serves the whole file and does not retry,
    // which is the outcome that rule was chosen for.
    headers['accept-ranges'] = r.remainingDownloads === null ? 'bytes' : 'none';
    if (obj.range) {
      headers['content-range'] = `bytes ${obj.range.start}-${obj.range.end}/${obj.range.total}`;
    }

    const d: ProxyDelivery & {
      file: FileRecord;
      grantId?: string;
      remainingDownloads: number | null;
    } = {
      mode: 'proxy',
      file: r.file,
      headers,
      body: obj.body,
      bytes: obj.size,
      remainingDownloads: r.remainingDownloads,
      ...(r.grantId ? { grantId: r.grantId } : {}),
    };
    return d;
  }

  // ---------------------------------------------------------------------------
  // Listing -- the authorized query surface
  // ---------------------------------------------------------------------------

  /**
   * Which files in this org may this principal `capability`?
   *
   * This is the primitive that was missing, and its absence was
   * the reason the "0 authorization lines" claim survived: the example simply
   * did not have a listing screen, and building one meant hand-rolling the org
   * filter, the visibility rule, the owner check, the role check and the union
   * over `file_grant` in application SQL.
   *
   * WHY IT CANNOT BE GOT WRONG.
   *
   *  - There is no filter parameter. The signature takes a principal, an org,
   *    a capability, a page size and an opaque cursor. There is nothing here to
   *    forget to pass and nothing that widens the result set.
   *  - The predicate is generated from the same role table and the same
   *    lifecycle gate `authorize()` uses (see `listPredicate` in authz.ts), so
   *    the two cannot drift by editing one of them.
   *  - `test/listing.test.ts` asserts set equality against `authorize()` over a
   *    randomized corpus, on every capability, on every run.
   *
   * WHAT IT COSTS. One SQL query and one audit event, independent of page size.
   * A per-file `authorize()` loop would be 4 round trips x N.
   *
   * The empty page is a valid answer: a caller with no standing sees nothing,
   * and so does a caller naming an org that does not exist. Neither is an error,
   * because distinguishing them would rebuild the existence oracle.
   */
  async listFiles(
    principal: Principal,
    orgId: string,
    opts: ListFilesOptions = {},
  ): Promise<FileListPage> {
    // A link secret is a bearer credential for exactly one file. Refused rather
    // than ignored: a silently-dropped credential is how a caller ends up
    // believing they listed something they did not.
    if (principal.linkSecret !== undefined) {
      throw new FilelayerError('link_principal_cannot_list', 'link_principal_cannot_list');
    }
    const capability = listCapability(opts.capability);
    const limit = listLimit(opts.limit);

    const { files, hasMore } = await authorizeList(this.store, principal, orgId, {
      capability,
      limit,
      cursor: decodeCursor(opts.cursor),
    });

    const last = files[files.length - 1];
    return {
      // `ListedFile` and `FileRecord` are the same shape; the store returns the
      // columns `getFileRecord` returns, so nothing is re-fetched per row.
      files: files as FileRecord[],
      nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
    };
  }

  /**
   * ORDERING, and it is the mirror image of `upload()`.
   *
   * The metadata delete COMMITS FIRST -- the decision, the audit event the
   * engine wrote for it, and the state change, all in one transaction -- and
   * only then are the bytes removed. A crash in between leaves an object no row
   * points at, which is an orphan and therefore a garbage-collection problem.
   * The other ordering would leave a live, listable, authorizable `file` row
   * whose object is gone, which is data loss.
   *
   * The bytes are removed OUTSIDE the transaction for the same reason they are
   * written outside it: object storage cannot roll back, so including it would
   * mean a rolled-back transaction had already destroyed the object.
   */
  async delete(principal: Principal, fileId: string): Promise<void> {
    const file = await this.#transaction(async (tx, store) => {
      const decision = await authorize(store, principal, fileId, 'delete');
      this.#raise(decision);

      const f = await getFileRecord(tx, this.projectId, fileId);
      if (!f) throw new FilelayerError('not_found');
      await tx.query(
        `UPDATE file SET state = 'deleted', deleted_at = now(), updated_at = now()
          WHERE id = $1`,
        [fileId],
      );
      return f;
    });
    await this.storage.delete(file.storageKey);
  }

  /**
   * COLLECT ORPHANED OBJECTS. A REQUIRED OPERATIONAL JOB.
   *
   * An orphan is an object in the store with no `file` row pointing at
   * (provider, key). Two things produce them, both of them by design:
   *
   *   - a crash between `storage.put()` and the metadata commit in `upload()`;
   *   - a crash between the metadata commit and `storage.delete()` in
   *     `delete()`.
   *
   * Neither is a correctness problem -- an orphan is unreachable, because every
   * read path in the system starts from a `file` row, and keys are fresh UUIDs
   * that are never reissued -- but both cost money, and an uncollected orphan
   * from a delete is a compliance problem: the customer was told the bytes were
   * gone.
   *
   * WHAT MAKES THIS SAFE. Two things, and they are both load-bearing:
   *
   *  1. `olderThanSeconds` (default 1 hour, minimum 60s). An object written
   *     seconds ago may belong to an upload whose transaction has not committed
   *     yet. Deleting it would turn a successful upload into permanent data
   *     loss -- the exact failure this whole ordering exists to avoid. The grace
   *     period must exceed the longest plausible upload-plus-commit.
   *  2. The `file` lookup is by (storage_provider, storage_key), the pair the
   *     UNIQUE index is on, and it is NOT project-scoped and NOT filtered on
   *     `deleted_at`. A soft-deleted file whose bytes were never removed still
   *     has a row; this job must not race the delete path into removing bytes a
   *     retention hold is protecting. It only removes what NOTHING references.
   *
   * Control plane: it takes no principal for the same reason the other
   * lifecycle operations do not (see above). `dryRun` is the default.
   */
  /**
   * Reclaim upload reservations whose deadline passed without the bytes
   * arriving. A job you schedule, exactly like `collectStorageOrphans()`.
   *
   * Without it, `createUpload()` ships a slow leak: a `pending` row per
   * abandoned upload, invisible to every read path and therefore to anybody
   * who might notice.
   *
   * THE ORDERING, AND THE RACE THAT DECIDES IT.
   *
   * The dangerous interleaving is: the deadline passes, this job selects the
   * reservation, the client completes it at the last moment, and the job then
   * deletes the object. The result is a `ready` file with no bytes --
   * permanent, customer-visible data loss, and the exact failure every other
   * ordering decision in this library is arranged to avoid.
   *
   * So the ROW DELETION IS THE CLAIM, and it is atomic. One statement deletes
   * the row only if it is still `pending` and still past the cutoff, and
   * returns the key. The object is deleted only for a row this job actually
   * removed, so a reservation that completed first keeps its bytes and simply
   * is not collected. A crash between the two leaves an unreferenced object,
   * which `collectStorageOrphans()` reclaims -- the recoverable direction.
   *
   * The grace period is the second half. `completeUpload()` refuses a
   * reservation past its deadline, so a completion that succeeded happened
   * before it; waiting a further `graceSeconds` puts real separation between
   * the two rather than relying on two clocks agreeing. Floored at 60 seconds
   * for the same reason the orphan collector's is.
   *
   * SOFT DELETION WOULD BE WRONG HERE, and it is worth saying why: a row with
   * `deleted_at` set still references its key, so `collectStorageOrphans()`
   * skips it forever. Any bytes that did arrive late would be stranded and
   * billed indefinitely. This is the one place in the schema where a hard
   * delete is the correct answer -- the row describes a file that never
   * existed, and `audit_event.file_id` carries no foreign key precisely so
   * that the record of it survives the row.
   */
  /**
   * Run a maintenance job and leave a row saying it happened, either way.
   *
   * THE FAILURE PATH IS THE REASON THIS EXISTS. A job that threw and left no
   * trace is indistinguishable from a job that never ran, and an operator
   * whose cron has been failing for six weeks has no signal until the storage
   * bill arrives. So the record is written and the original error is then
   * rethrown, unwrapped -- the caller gets exactly the exception the job
   * raised, and the row says `failed` with its message.
   *
   * If the RECORD write fails, that is also reported rather than swallowed, and
   * it is the one case where this method throws something the job did not.
   * `recordUsage()` swallows its errors because the alternative is failing a
   * delivery the engine already authorized; here the caller is a scheduler and
   * the whole product is that it finds out. A silent failure to record would
   * put us back where we started.
   */
  async #recordedJob<T>(
    job: JobName,
    orgId: string | null,
    run: () => Promise<T>,
    describe: (result: T) => { mode?: 'dry' | 'live'; scanned?: number; acted?: number; detail?: Record<string, unknown> },
  ): Promise<T> {
    const startedAt = new Date();
    let result: T;
    try {
      result = await run();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.store
        .recordJobRun({
          job,
          orgId,
          startedAt,
          outcome: 'failed',
          // A run that threw before deciding anything is recorded as `live`:
          // claiming it changed nothing would be a guess, and the counts are
          // null precisely because we do not know what it got through.
          mode: 'live',
          error: message.slice(0, 2000),
        })
        .catch((recordErr: unknown) => {
          // BOTH failed, and both have to be said: "the job failed" and "we
          // could not record that the job failed" are different problems for
          // whoever is on call, and reporting one loses the other. The job's
          // own message goes in the reason because an unrecorded failure is
          // exactly the state this table exists to make impossible, so it must
          // not arrive as a bare `internal`.
          const r = recordErr instanceof Error ? recordErr.message : String(recordErr);
          throw new FilelayerError(
            'internal',
            `job_failed_and_unrecorded:${job}:${message.slice(0, 200)}:${r.slice(0, 200)}`,
          );
        });
      throw err;
    }

    const d = describe(result);
    await this.store.recordJobRun({
      job,
      orgId,
      startedAt,
      outcome: 'ok',
      mode: d.mode ?? 'live',
      scanned: d.scanned ?? 0,
      acted: d.acted ?? 0,
      ...(d.detail ? { detail: d.detail } : {}),
    });
    return result;
  }

  /**
   * WHAT RAN, WHAT IT FOUND, AND WHAT HAS NOT RUN AT ALL.
   *
   * The last entry is the one worth having. `lastRun: null` means the job has
   * never executed against this database -- not "nothing to report", which is
   * what silence looks like and what an operator has had to infer until now.
   *
   * **No cadence is assumed.** Pass `staleAfter` in seconds, per job, and each
   * one comes back with `stale: true | false`; omit it and `stale` is `null`.
   * The library will not invent a schedule for the same reason `share()` will
   * not invent an idempotency key: choosing how often your orphan sweep should
   * run is a policy decision about your bucket and your bill, and a default
   * here would be a number we made up appearing in somebody's alerting.
   *
   * A FAILED run is still a run. `outcome: 'failed'` with an age of five
   * minutes and `outcome: 'ok'` with an age of six weeks are different
   * problems, and both are different from never.
   *
   * DEPLOYMENT-WIDE, AND IT TOOK AN `orgId` IN ITS FIRST DRAFT. The suite
   * refused it: "every public method that names a resource also names a
   * principal", and a method taking a tenant id with no principal is a
   * cross-tenant read of that tenant's operational history. The guard was
   * right and the parameter is gone rather than exempted.
   *
   * The reader here is whoever runs the cron, and their question is "is the
   * sweep running at all" -- which is about the deployment. A tenant-scoped
   * question ("when was MY chain sealed?") already has an authorized home in
   * `auditReader(db).checkpoints()`, which enforces `read_audit`, and routing
   * it through an unauthenticated accessor would have been a hole opened by a
   * convenience.
   */
  async jobStatus(
    opts: { staleAfter?: Partial<Record<JobName, number>> } = {},
  ): Promise<
    Array<{
      job: JobName;
      lastRun: JobRunRecord | null;
      ageSeconds: number | null;
      stale: boolean | null;
    }>
  > {
    const latest = await this.store.latestJobRuns(null);
    const now = Date.now();
    return [...latest.entries()].map(([job, lastRun]) => {
      const ageSeconds =
        lastRun === null ? null : Math.max(0, Math.floor((now - lastRun.finishedAt.getTime()) / 1000));
      const limit = opts.staleAfter?.[job];
      return {
        job,
        lastRun,
        ageSeconds,
        // A job that has NEVER run is stale the moment you declare that it
        // should have run by now. Reporting `null` there would hide the worst
        // case behind the absence of data, which is the whole defect.
        stale: limit === undefined ? null : ageSeconds === null || ageSeconds > limit,
      };
    });
  }

  async collectUploadReservations(
    opts: { graceSeconds?: number; limit?: number; dryRun?: boolean } = {},
  ): Promise<{ scanned: number; collected: number; dryRun: boolean }> {
    return this.#recordedJob(
      'upload_reservations',
      null,
      () => this.#collectUploadReservationsInner(opts),
      (r) => ({ mode: r.dryRun ? ('dry' as const) : ('live' as const), scanned: r.scanned, acted: r.collected }),
    );
  }

  async #collectUploadReservationsInner(
    opts: { graceSeconds?: number; limit?: number; dryRun?: boolean } = {},
  ): Promise<{ scanned: number; collected: number; dryRun: boolean }> {
    const dryRun = opts.dryRun ?? true;
    const grace = Math.max(60, Math.floor(opts.graceSeconds ?? 3600));
    const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? 100), 1000));
    const cutoff = new Date(Date.now() - grace * 1000);

    const { rows: candidates } = await this.db.query<{ id: string; org_id: string; storage_key: string }>(
      `SELECT id, org_id, storage_key
         FROM file
        WHERE state = 'pending'
          -- Redundant against the comparison below, which already excludes
          -- NULL by three-valued logic, and kept for the reader rather than for
          -- the planner: it is what says "a reservation" instead of "any
          -- pending row". Recorded as redundant because a mutation removing it
          -- survives the suite, and a guard no test can kill is a guard whose
          -- real job is documentation.
          AND upload_expires_at IS NOT NULL
          AND upload_expires_at < $1::timestamptz
          AND ($3::uuid IS NULL OR project_id = $3::uuid)
        ORDER BY upload_expires_at ASC
        LIMIT $2`,
      [cutoff.toISOString(), limit, this.projectId],
    );

    if (dryRun) return { scanned: candidates.length, collected: 0, dryRun: true };

    let collected = 0;
    for (const c of candidates) {
      // THE ATOMIC CLAIM. The predicates are repeated here rather than trusted
      // from the SELECT: between the two statements a client may have
      // completed, and this is the only place that can notice.
      const claimed = await this.#transaction(async (tx, store) => {
        const { rows } = await tx.query<{ storage_key: string }>(
          `DELETE FROM file
             WHERE id = $1
               AND state = 'pending'
               AND upload_expires_at IS NOT NULL
               AND upload_expires_at < $2::timestamptz
           RETURNING storage_key`,
          [c.id, cutoff.toISOString()],
        );
        if (rows.length === 0) return null;
        await store.audit({
          orgId: c.org_id,
          action: 'file.upload_abandoned',
          decision: 'allow',
          actorId: null,
          fileId: c.id,
          context: { storageKey: c.storage_key, collector: true },
        });
        return rows[0]!.storage_key;
      });
      if (claimed === null) continue;

      // Only now, and only for a row we removed. A failure here is an orphan,
      // not a loss: the row is already gone, so nothing points at these bytes.
      await this.storage.delete(claimed).catch(() => {});
      collected++;
    }
    return { scanned: candidates.length, collected, dryRun: false };
  }

  async collectStorageOrphans(
    opts: {
      prefix?: string;
      olderThanSeconds?: number;
      limit?: number;
      dryRun?: boolean;
    } = {},
  ): Promise<{ scanned: number; orphans: string[]; deleted: number; truncated: boolean }> {
    return this.#recordedJob(
      'storage_orphans',
      null,
      () => this.#collectStorageOrphansInner(opts),
      (r) => ({
        // `dryRun` DEFAULTS to TRUE on this job, so the record carries the
        // effective value and not the argument -- a caller who passes nothing
        // has done a dry run, and six weeks of those must not read as six
        // weeks of sweeping.
        mode: (opts.dryRun ?? true) ? ('dry' as const) : ('live' as const),
        scanned: r.scanned,
        acted: r.deleted,
        // `truncated` means the sweep hit its limit and did NOT finish, which
        // an operator reading "scanned 1000, deleted 3" would otherwise take
        // for a complete pass.
        detail: { orphansFound: r.orphans.length, truncated: r.truncated },
      }),
    );
  }

  async #collectStorageOrphansInner(
    opts: {
      prefix?: string;
      olderThanSeconds?: number;
      limit?: number;
      dryRun?: boolean;
    } = {},
  ): Promise<{ scanned: number; orphans: string[]; deleted: number; truncated: boolean }> {
    if (!canList(this.storage)) {
      throw new FilelayerError('storage_cannot_list',
        'orphan collection needs a storage adapter that implements list()',
      );
    }
    // THE FLOOR IS NOT THE GUARD. `Math.max(60, x)` clamps every finite number,
    // including 0 and -Infinity -- that part worked. But `Math.max(60, NaN)` is
    // `NaN`, `cutoff` becomes `NaN`, and `e.lastModified.getTime() > NaN` is
    // false for every object, so the skip below never fires and the grace period
    // disappears entirely. The collector then deletes objects written
    // milliseconds ago -- which is byte-for-byte the state of an upload in
    // flight, since `upload()` writes no reservation row before `storage.put()`.
    // The result is a committed, listable, authorizable file whose object does
    // not exist: the precise data loss the byte-first ordering exists to prevent.
    //
    // `Number(process.env.GC_GRACE)` on a misspelled variable is `NaN`, and
    // TypeScript does not survive the process boundary, so this is reachable by
    // a correct caller with a typo in a deployment config.
    const requestedGrace = opts.olderThanSeconds ?? 3600;
    if (!Number.isFinite(requestedGrace)) {
      throw new FilelayerError('invalid_argument', 'older_than_seconds_not_finite');
    }
    const grace = Math.max(60, requestedGrace) * 1000;
    const limit = Math.max(1, Math.min(opts.limit ?? 1000, 10_000));
    const cutoff = Date.now() - grace;
    const dryRun = opts.dryRun ?? true;

    let cursor: string | null = null;
    let scanned = 0;
    const orphans: string[] = [];
    let truncated = false;

    do {
      const page: { entries: Array<{ key: string; lastModified: Date | null }>; cursor: string | null } =
        await this.storage.list(opts.prefix ?? '', {
          limit: Math.min(1000, limit),
          cursor,
        });
      cursor = page.cursor;
      for (const e of page.entries) {
        scanned++;
        // No timestamp means we cannot prove it is old. Fail closed: skip it.
        if (e.lastModified === null || e.lastModified.getTime() > cutoff) continue;
        // A SOFT-DELETED ROW NO LONGER SHIELDS ITS OWN BYTES.
        //
        // The lookup used to match any row at all. That made the tombstone left
        // by `delete()` permanently protective: when `delete()` committed the
        // soft delete and then its `storage.delete()` threw -- a transient S3
        // error is enough -- the bytes survived, the row survived, and because
        // the row survived no GC run could ever reach them. There is no retry,
        // no queue and no reconciler, and `delete()` is a 404 the second time.
        // The customer had been told the bytes were gone and nothing would ever
        // make that true.
        //
        // Collecting them is not a race against the delete path, it is the same
        // operation finishing: a file row has no undelete, so `state =
        // 'deleted'` is terminal and those bytes are garbage by definition.
        //
        // The retention clause is belt and braces. `lifecycleDenial` already
        // refuses to delete a file under an active hold, so no soft-deleted row
        // can have `retain_until` in the future -- but stating it here makes the
        // invariant local instead of inferred from another file, and the next
        // person to add a deletion path does not have to rediscover it.
        const { rows } = await this.db.query(
          `SELECT 1 FROM file
            WHERE storage_provider = $1 AND storage_key = $2
              AND (deleted_at IS NULL OR (retain_until IS NOT NULL AND retain_until > now()))`,
          [this.storage.provider, e.key],
        );
        if (rows.length > 0) continue;
        orphans.push(e.key);
        if (orphans.length >= limit) {
          truncated = true;
          break;
        }
      }
    } while (cursor !== null && !truncated);

    let deleted = 0;
    if (!dryRun) {
      // THE AUDIT WRITE IS IN A `finally`, AND IT CARRIES THE KEYS.
      //
      // Two defects, one shape. The event used to be written after the loop, so
      // a `storage.delete()` that threw on the third of three orphans destroyed
      // the first two and recorded NOTHING -- bytes gone, log silent. And on the
      // happy path it recorded only counts, so even a successful run could not
      // answer "which objects did you destroy?". For a library whose claim is a
      // trail you can hand to a compliance auditor, an unreconstructable destructive job
      // is the wrong default.
      //
      // The keys are bounded by `limit` (<= 10,000) and are storage keys, not
      // user content.
      const destroyed: string[] = [];
      try {
        for (const key of orphans) {
          await this.storage.delete(key);
          destroyed.push(key);
          deleted++;
        }
      } finally {
        await this.store.audit({
          orgId: null,
          action: 'storage.gc',
          decision: 'allow',
          actorId: null,
          fileId: null,
          context: {
            chain: 'system',
            provider: this.storage.provider,
            scanned,
            deleted,
            keys: destroyed,
            complete: destroyed.length === orphans.length,
            via: 'control_plane',
          },
        });
      }
    }
    return { scanned, orphans, deleted, truncated };
  }

  // ---------------------------------------------------------------------------
  // Grants
  // ---------------------------------------------------------------------------

  async share(principal: Principal, fileId: string, input: ShareInput): Promise<ShareResult> {
    const capabilities = input.capabilities ?? (['read'] as Capability[]);
    if (!Array.isArray(capabilities) || capabilities.length === 0) {
      throw new FilelayerError('invalid_argument',
        `capabilities must be a non-empty array of ${CAPABILITIES.join(', ')}.`,
      );
    }
    for (const c of capabilities) oneOf('capabilities', c, CAPABILITIES);

    // TRIMMED HERE AND REFUSED IF EMPTY, rather than passed through for the
    // schema CHECK to reject. Two reasons: the CHECK requires a trimmed value,
    // so passing one through would turn a caller's stray space into a
    // constraint violation whose message is about SQL; and trimming makes `" k"`
    // and `"k"` ONE key, which is what a retry needs. The schema keeps the rule
    // anyway, for writers that are not this engine.
    const idempotencyKey = idempotencyKeyOrNull(input.idempotencyKey);
    if (idempotencyKey !== null && idempotencyKey.startsWith(AUTO_KEY_PREFIX)) {
      throw new FilelayerError('invalid_argument',
        `idempotency_key_reserved_prefix:${AUTO_KEY_PREFIX}`,
      );
    }

    // ONE TRANSACTION: the decision, the grant row, and the audit event that
    // records both. Previously these were three autocommit statements, so a
    // failure in the middle could leave a live grant that the audit log has no
    // record of anyone creating -- a grant with no provenance, which for a
    // capability system is the worst possible row to be missing.
    return this.#transaction(async (tx, store) => {
    // One call, two questions: may you share, and is what you are handing out a
    // subset of what you hold? Both are answered by the engine. The
    // engine also tells us which grant your authority came from, which becomes
    // this grant's parent and is what makes revocation transitive.
    // The subject type is part of the authorization question, not a detail of
    // the row: I6 says a grant-derived issuer may not widen the population.
    // Passing it here is what lets the ENGINE refuse -- with a reason and an
    // audit event -- rather than leaving the trigger to raise at INSERT time.
    // A password is only meaningful on a link, because the link path is the only
    // one that has anything to prompt. Accepting it anywhere else stored a hash
    // that NO read path ever consulted: `share({ subject: { type: 'anonymous' },
    // password })` published the file to the world while looking, at the call
    // site, exactly like publishing it behind a password. Silent, and the worst
    // direction to be silent in. Refusing is the whole fix -- there is no
    // sensible thing to do with a password on a subject that is never asked for
    // one. `grant_password_only_on_link` in schema.sql refuses the row as well,
    // so this cannot be reintroduced by a second writer.
    if (input.password !== undefined && input.subject.type !== 'link') {
      throw new FilelayerError('password_requires_link_subject');
    }

    // A LINK CARRIES `read` AND NOTHING ELSE, and this is where you find that
    // out. `grant_link_read_only` in schema.sql has refused the row since
    // 0.5.1, which is the right place for the rule to live -- but the only
    // path to it was the INSERT, so `shares.create(id, { as, capabilities:
    // ['read', 'delete'] })` surfaced as a raw SQLSTATE 23514 with the
    // constraint name in it. Two costs, both measured in the starter: there is
    // no status on it, so an HTTP layer that maps `FilelayerError.status`
    // returned 500 for what is a 400; and a pg error carries `detail` with the
    // failing row, which for `file_grant` includes `secret_hash`, so a server
    // that logged the error logged a credential. The check belongs in front of
    // the database as well as in it.
    if (input.subject.type === 'link') {
      const extra = capabilities.filter((c) => c !== 'read');
      if (extra.length > 0) {
        throw new FilelayerError('link_is_read_only',
          `link_capabilities:${extra.join(',')}`,
        );
      }
    }

    const decision = await authorizeShare(store, principal, fileId, capabilities, {
      subjectType: input.subject.type,
    });
    if (!decision.allow) {
      const pub = toPublicError(decision.reason);
      throw new FilelayerError(pub.code, decision.reason);
    }

    const file = await getFileRecord(tx, this.projectId, fileId);
    if (!file) throw new FilelayerError('not_found');

    const expiresAt = secondsFromNow(input.expiresIn, Date.now(), 'expiresIn');

    // `?? null` does not catch 0, and `max_downloads integer CHECK (> 0)` in
    // schema.sql does -- on the INSERT, as a raw SQLSTATE 23514. Since 23514 is
    // not one of the named `grant_*` triggers in `SCHEMA_REFUSAL`, the error was
    // rethrown unmapped AND the deny-audit branch never fired, so a caller
    // hammering this left no grant row and no trace of having tried.
    //
    // Three more values reached the driver raw for the same reason: -1 (23514),
    // 1.5 (22P02, invalid integer syntax) and 2^31 (22003, out of range). All
    // four are caller-supplied, all four are a 400.
    //
    // 0 deserves naming on its own. It reads as "nobody may download this",
    // which is a coherent thing to want -- and it is spelled by not creating the
    // grant. Letting it mean "unlimited", which is what `?? null` would have
    // done had the constraint not caught it, is the `expiresIn: 0` mistake again:
    // the most restrictive value anyone can ask for producing the least
    // restrictive outcome.
    if (input.maxDownloads !== undefined && input.maxDownloads !== null) {
      const n = input.maxDownloads;
      if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647) {
        throw new FilelayerError('invalid_argument',
          'max_downloads_must_be_a_positive_integer',
        );
      }
    }

    let secret: string | undefined;
    let secretHash: string | null = null;
    let subjectId: string | null = null;
    let subjectOrgId: string | null = null;
    let subjectMinRole: OrgRole | null = null;

    if (input.subject.type === 'link') {
      // 256 bits from the CSPRNG. Base64url so it survives a URL path segment.
      secret = randomBytes(32).toString('base64url');
      secretHash = await this.store.hashSecret(secret);
    } else if (input.subject.type === 'actor') {
      subjectId = input.subject.actorId;
    } else if (input.subject.type === 'org' || input.subject.type === 'role') {
      // I1/P8. The composite FK already makes a cross-PROJECT subject org
      // unrepresentable; this resolves it first so the caller gets the same
      // uniform 404 they get for any other id they may not name, instead of a
      // foreign-key violation that would confirm the id exists somewhere. An
      // org in another project, an org that does not exist, and a malformed id
      // are one answer -- the same symmetry the file paths keep.
      // The role first, before the org is resolved, so a bad one is the same
      // `invalid_argument` whether the org exists or not (0.37.0).
      if (input.subject.type === 'role') oneOf('minRole', input.subject.minRole, ORG_ROLES);
      subjectOrgId = await this.#resolveSubjectOrg(tx, input.subject.orgId);
      if (input.subject.type === 'role') subjectMinRole = input.subject.minRole;
    }

    if (input.password !== undefined && typeof input.password !== 'string') {
      throw new FilelayerError('invalid_argument', 'password must be a string.');
    }
    const passwordHash = input.password ? await this.store.hashPassword(input.password) : null;

    // DOUBLE-SUBMIT PROTECTION, and it is deliberately not called idempotency.
    //
    // `idempotencyKey` is idempotency: you name one act of sharing and a retry
    // of it is the same act, for as long as you keep using the name. It was
    // disclosed as the fix for a double-clicked share button for thirty
    // releases and people kept walking into the trap anyway, because the thing
    // that needs the fix is a button, and whoever wires a button up is not
    // reading limitation entry 2.
    //
    // So the common case gets a default. It is a narrower promise than
    // idempotency and the boundaries are the design:
    //
    // 1. NEVER FOR `link`. A link grant carries a `secret_hash` -- the grant
    //    IS a URL. Two "identical" link shares are two secrets, very likely
    //    headed for two different people. Collapsing them would hand the
    //    second recipient the first one's URL and make one revoke silently cut
    //    off both. That is a worse defect than the one this fixes, so links
    //    keep inserting every time and `idempotencyKey` remains the only way
    //    to make a link share idempotent.
    // 2. BOUNDED IN TIME. The key carries a bucket, so "the same share again"
    //    means within seconds, not forever. Sharing with the same person again
    //    next week is a new act and must not resolve to a grant that has since
    //    expired or been revoked.
    // 3. THE INDEX ARBITRATES, as it does for an explicit key. A SELECT before
    //    the INSERT has a window between the two statements and a
    //    double-clicked button is exactly the traffic that finds it.
    //
    // THE BOUNDARY, named rather than left for someone to discover: two clicks
    // either side of a bucket edge hash differently and would both insert. So
    // the PREVIOUS bucket is looked up first, and only that lookup is a
    // check-then-insert. Its race is harmless -- two simultaneous clicks land
    // in one bucket and meet at the index, which is case 3 -- so the
    // approximate check covers only the straddle, which the exact one cannot.
    let autoKey: string | null = null;
    if (idempotencyKey === null && input.subject.type !== 'link') {
      const shape = JSON.stringify([
        input.subject,
        capabilities,
        input.expiresIn ?? null,
        input.maxDownloads ?? null,
      ]);
      const digest = createHash('sha256').update(shape).digest('base64url').slice(0, 32);
      const bucket = Math.floor(Date.now() / (DOUBLE_SUBMIT_WINDOW_SECONDS * 1000));
      autoKey = `${AUTO_KEY_PREFIX}${digest}:${bucket}`;

      // THE KEY MUST STEP AROUND A DEAD GRANT.
      //
      // A revoked row keeps its key -- the unique index is "for all time,
      // revoked or not", deliberately, so that an explicit key cannot be
      // reused after a revoke. For a DERIVED key that rule is wrong: share,
      // revoke, share again inside one window would hit the index, replay, and
      // hand back the revoked grant. The caller would be told the share
      // succeeded and nobody would have been given anything. The first version
      // of this did exactly that and the test for it is the one that caught
      // it.
      //
      // So a dead row at a key moves the next share to a key derived from that
      // row's id: deterministic, so a double click after the revoke still
      // collapses with its own twin, and bounded, because each level costs a
      // revoke inside the same window. The loop stops rather than recursing;
      // past the bound the share simply inserts, which is the old behaviour
      // and is safe.
      for (let level = 0; level < 4; level++) {
        const existing = await this.#grantStateForKey(tx, fileId, autoKey);
        if (existing === null || existing.live) break;
        autoKey = `${autoKey}:${existing.id.slice(0, 8)}`;
      }

      const previous = await this.#liveGrantForKey(tx, fileId, `${AUTO_KEY_PREFIX}${digest}:${bucket - 1}`);
      if (previous !== null) {
        await store.audit({
          orgId: file.orgId,
          action: 'grant.create',
          decision: 'allow',
          actorId: principal.actorId,
          fileId,
          grantId: previous.grantId,
          context: {
            subjectType: input.subject.type,
            capabilities,
            replayed: true,
            doubleSubmit: true,
          },
        });
        return previous;
      }
    }
    const storedKey = idempotencyKey ?? autoKey;

    // org_id is taken from the FILE, never from the caller. The composite FK
    // (file_id, org_id) -> file(id, org_id) makes a mismatch unrepresentable,
    // but taking it from the caller at all would be an invitation.
    //
    // The RETURNING clause reads back expires_at and max_downloads because the
    // attenuation trigger may have tightened them against the parent grant. We
    // report what was actually stored, not what was asked for.
    //
    // THE SAVEPOINT IS NOT OPTIONAL. A statement that RAISES inside a Postgres
    // transaction aborts the whole transaction: every subsequent statement
    // fails with "current transaction is aborted". The attenuation trigger
    // raising is precisely the case where we must keep going, because the
    // refusal has to be AUDITED. Without the savepoint the audit write below
    // would itself fail and the refusal would vanish -- the transaction work
    // would have silently deleted a security event.
    let rows: Array<{ id: string; expires_at: string | null; max_downloads: number | null }>;
    try {
      ({ rows } = await tx.savepoint(() => tx.query<{
        id: string;
        expires_at: string | null;
        max_downloads: number | null;
      }>(
        `INSERT INTO file_grant
           (file_id, org_id, parent_grant_id, subject_type, subject_id, subject_org_id,
            subject_min_role, capabilities,
            secret_hash, password_hash, expires_at, max_downloads, created_by,
            idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::grant_capability[],$9,$10,$11,$12,$13,$14)
         RETURNING id, expires_at, max_downloads`,
        [
          fileId,
          file.orgId,
          decision.parentGrantId,
          input.subject.type,
          subjectId,
          subjectOrgId,
          subjectMinRole,
          pgArrayLiteral(capabilities),
          secretHash,
          passwordHash,
          expiresAt?.toISOString() ?? null,
          input.maxDownloads ?? null,
          principal.actorId,
          storedKey,
        ],
      )));
    } catch (err) {
      // THE IDEMPOTENCY KEY IS ALREADY ON THIS FILE, and the unique index is
      // what said so. Checked before `schemaRefusal` because this is not a
      // refusal: it is the mechanism working.
      //
      // Resolved by RE-READING rather than by a SELECT before the insert. A
      // check-then-insert has a window between the two statements, and a
      // double-clicked button is precisely the traffic that finds it. Letting
      // the index arbitrate means the loser of the race reads the winner's row,
      // which is the answer either way.
      if (storedKey !== null && isIdempotencyConflict(err)) {
        const replay = await this.#replayShare(
          tx,
          fileId,
          storedKey,
          input,
          subjectId,
          subjectOrgId,
          subjectMinRole,
          capabilities,
        );
        await store.audit({
          orgId: file.orgId,
          action: 'grant.create',
          decision: 'allow',
          actorId: principal.actorId,
          fileId,
          grantId: replay.grantId,
          // The event says a share was AUTHORIZED and no grant was created. P5
          // wants every decision recorded, and "the same request arrived twice"
          // is a decision; recording it as a second `grant.create` would make
          // the trail claim a grant that does not exist.
          context: {
            subjectType: input.subject.type,
            capabilities,
            // The caller's own key, or nothing. A derived key is an internal
            // mechanism and putting it in the trail would read as something
            // the caller chose.
            ...(idempotencyKey !== null ? { idempotencyKey } : { doubleSubmit: true }),
            replayed: true,
          },
        });
        return replay;
      }

      // The schema is the backstop for attenuation; if it fires, it has caught
      // something the engine let through.
      const refusal = schemaRefusal(err);
      if (!refusal) throw err;
      await store.audit({
        orgId: file.orgId,
        action: 'grant.create',
        decision: 'deny',
        reason: refusal,
        actorId: principal.actorId,
        fileId,
        grantId: decision.parentGrantId,
        context: { capabilities, subjectType: input.subject.type },
      });
      throw new FilelayerError('forbidden', refusal);
    }


    const grantId = rows[0]!.id;
    const effectiveExpiry = rows[0]!.expires_at ? new Date(rows[0]!.expires_at) : null;
    const effectiveCap = rows[0]!.max_downloads ?? null;

    await store.audit({
      orgId: file.orgId,
      action: 'grant.create',
      decision: 'allow',
      actorId: principal.actorId,
      fileId,
      grantId,
      context: {
        subjectType: input.subject.type,
        ...(subjectOrgId ? { subjectOrgId } : {}),
        ...(subjectMinRole ? { subjectMinRole } : {}),
        capabilities,
        parentGrantId: decision.parentGrantId,
        expiresAt: effectiveExpiry?.toISOString() ?? null,
        maxDownloads: effectiveCap,
      },
    });

    return {
      grantId,
      ...(secret ? { secret } : {}),
      ...(secret && this.opts.baseUrl ? { url: `${this.opts.baseUrl}/d/${secret}` } : {}),
      expiresAt: effectiveExpiry,
      maxDownloads: effectiveCap,
      parentGrantId: decision.parentGrantId,
    };
    });
  }

  /**
   * Resolve the org named by an `org` / `role` grant subject (RFC-001, I1).
   *
   * Three things have to be true and only one of them is about convenience:
   *
   *  - the org must EXIST and not be soft-deleted (a grant naming a dead tenant
   *    would be born non-live anyway -- see `grant_scope_is_live` -- so minting
   *    one is a caller error worth reporting);
   *  - it must be in THIS instance's project. That is the P8 boundary, and it
   *    is the thing that makes a cross-project group grant unrepresentable. The
   *    composite foreign key enforces it regardless; this exists so the answer
   *    is a clean 404 rather than a constraint violation whose message would
   *    itself confirm the id resolves to a row somewhere in the database.
   *  - it need NOT be the file's own org. Cross-ORG group grants inside one
   *    project are the whole point of the feature.
   */
  /**
   * The grant an `idempotencyKey` already names on this file.
   *
   * Reached only from the unique-violation path, so the row is known to exist.
   * What is NOT known is that it is the same share: a key reused for a
   * different recipient is the dangerous case, and the only safe answer to it
   * is to refuse. Returning the stored grant because the key matched would tell
   * the caller that this subject has access when the row belongs to another
   * one -- a confused deputy built out of a convenience feature.
   *
   * Capabilities are compared as a SET, not as an array: `['read','share']` and
   * `['share','read']` are the same authority, and a caller whose code builds
   * the list in a different order on the retry has not asked for anything
   * different.
   *
   * The secret of a link grant is deliberately NOT returned on a replay. Only
   * its SHA-256 was ever stored, so there is nothing to return -- and that is
   * the honest behaviour rather than a gap: a replay that handed back a working
   * link would mean the secret existed somewhere twice.
   */
  /**
   * A grant under `key` on this file that is STILL LIVE, or null.
   *
   * Only the derived-key path uses this, and liveness is the whole reason it
   * exists separately from `#replayShare`. An explicit `idempotencyKey` keeps
   * applying after its grant is revoked, deliberately: the caller named an act
   * and a retry of that act is the same act, so resolving it to the revoked
   * grant is the honest answer and re-sharing is a new key.
   *
   * A derived key cannot work that way. The caller named nothing, so resolving
   * a second click to a grant that has since been revoked or expired would
   * report access that does not exist -- the share would look like it worked
   * and nobody would have been given anything. Revoked or expired here means
   * there is nothing to return, and the INSERT proceeds.
   */
  /** Whether a grant sits at `key` on this file, and whether it is still live. */
  async #grantStateForKey(
    tx: Tx,
    fileId: string,
    key: string,
  ): Promise<{ id: string; live: boolean } | null> {
    const { rows } = await tx.query<{ id: string; live: boolean }>(
      `SELECT id,
              (revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())) AS live
         FROM file_grant
        WHERE file_id = $1 AND idempotency_key = $2`,
      [fileId, key],
    );
    return rows[0] ?? null;
  }

  async #liveGrantForKey(tx: Tx, fileId: string, key: string): Promise<ShareResult | null> {
    const { rows } = await tx.query<{
      id: string;
      expires_at: string | null;
      max_downloads: number | null;
      parent_grant_id: string | null;
    }>(
      `SELECT id, expires_at, max_downloads, parent_grant_id
         FROM file_grant
        WHERE file_id = $1
          AND idempotency_key = $2
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())`,
      [fileId, key],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      grantId: row.id,
      expiresAt: row.expires_at === null ? null : new Date(row.expires_at),
      maxDownloads: row.max_downloads,
      parentGrantId: row.parent_grant_id,
      replayed: true,
    };
  }

  async #replayShare(
    tx: Tx,
    fileId: string,
    idempotencyKey: string,
    input: ShareInput,
    subjectId: string | null,
    subjectOrgId: string | null,
    subjectMinRole: string | null,
    capabilities: Capability[],
  ): Promise<ShareResult> {
    const { rows } = await tx.query<{
      id: string;
      subject_type: string;
      subject_id: string | null;
      subject_org_id: string | null;
      subject_min_role: string | null;
      capabilities: string[] | string;
      expires_at: string | null;
      max_downloads: number | null;
      parent_grant_id: string | null;
    }>(
      `SELECT id, subject_type, subject_id, subject_org_id, subject_min_role,
              capabilities, expires_at, max_downloads, parent_grant_id
         FROM file_grant
        WHERE file_id = $1 AND idempotency_key = $2`,
      [fileId, idempotencyKey],
    );

    const row = rows[0];
    if (!row) {
      // The index said this key exists and the read says it does not. That is
      // not a caller error and must not be reported as one.
      throw new FilelayerError('internal', 'idempotency_row_vanished');
    }

    const storedCaps = Array.isArray(row.capabilities)
      ? row.capabilities
      : String(row.capabilities).replace(/^\{|\}$/g, '').split(',').filter(Boolean);
    const sameCaps =
      storedCaps.length === capabilities.length &&
      [...storedCaps].sort().join(',') === [...capabilities].sort().join(',');

    const sameSubject =
      row.subject_type === input.subject.type &&
      (row.subject_id ?? null) === subjectId &&
      (row.subject_org_id ?? null) === subjectOrgId &&
      (row.subject_min_role ?? null) === subjectMinRole;

    if (!sameSubject || !sameCaps) {
      throw new FilelayerError('idempotency_key_reused', 'idempotency_key_reused');
    }

    return {
      grantId: row.id,
      expiresAt: row.expires_at ? new Date(row.expires_at) : null,
      maxDownloads: row.max_downloads ?? null,
      parentGrantId: row.parent_grant_id ?? null,
      replayed: true,
    };
  }

  async #resolveSubjectOrg(tx: Tx, orgId: string): Promise<string> {
    if (!isUuid(orgId)) throw new FilelayerError('not_found', 'unknown_subject_org');
    const { rows } = await tx.query<{ id: string }>(
      `SELECT o.id FROM org o
         JOIN project p ON p.id = o.project_id
        WHERE o.id = $1
          AND o.deleted_at IS NULL
          AND p.deleted_at IS NULL
          AND ($2::uuid IS NULL OR o.project_id = $2::uuid)`,
      [orgId, this.projectId],
    );
    if (!rows[0]) throw new FilelayerError('not_found', 'unknown_subject_org');
    return rows[0].id;
  }

  /**
   * Revoke a grant.
   *
   * Nothing cascades, and nothing needs to: liveness is evaluated over the
   * ancestor chain, so every grant ever delegated from this one dies in the
   * same instant, at any depth, with no second write to get wrong (P4).
   */
  /**
   * REVOKE EVERY LIVE GRANT ON THIS FILE WHOSE SUBJECT IS THIS ONE. The
   * operation a developer actually means by "stop sharing this with Bob", and
   * it did not exist until a measurement found out what its absence cost.
   *
   * -------------------------------------------------------------------------
   * THE DEFECT THIS METHOD CLOSES
   * -------------------------------------------------------------------------
   *
   * `share()` is not idempotent: every call inserts a grant row. Nothing in the
   * schema or the API prevented two live grants with the same subject on the
   * same file, and `revoke(grantId)` revokes exactly one row -- correctly, and
   * uselessly, because the developer's model is "Bob's access" and the API's
   * unit is "a grant".
   *
   * So the natural implementation of a share endpoint -- keep the `grantId` the
   * last call returned, revoke that when asked to unshare -- SILENTLY LEAVES
   * THE EARLIER GRANT LIVE. The owner is told the revocation succeeded. The
   * recipient keeps reading. Reproduced against the published `0.10.0`:
   *
   *     share(file, {withUser: 'bob'})   -> grant A
   *     share(file, {withUser: 'bob'})   -> grant B        (two live rows)
   *     revoke(B)                        -> success
   *     read(file, as: 'bob')            -> 200
   *
   * Two `share()` calls also doubled an effective `maxDownloads: 3` to six
   * deliveries, for the same reason.
   *
   * Reachable by pressing a Share button twice, by a retry after a timeout, or
   * by any endpoint that does not deduplicate. "Revocation is immediate" is the
   * property this library is sold on, and the headline example in the README
   * taught the pattern that loses it.
   *
   * -------------------------------------------------------------------------
   * IT IS NOT A NEW IDEA, WHICH IS THE EMBARRASSING PART
   * -------------------------------------------------------------------------
   *
   * `unpublish()` has always done exactly this for anonymous grants: list,
   * revoke every live one, return a count. The plural was understood and solved
   * for the one subject type where the API has no id to hand back. For a named
   * user, where there IS an id, the id became the interface and the plural
   * stopped being considered. `unpublish()` now delegates here, so there is one
   * implementation rather than two.
   *
   * ALL-OR-NOTHING, in one transaction. A partial unshare is the defect in a
   * smaller form: the caller would be told how many of N succeeded and have no
   * way to find the rest.
   */
  async revokeFor(
    principal: Principal,
    fileId: string,
    subject:
      | { type: 'actor'; actorId: string }
      | { type: 'anonymous' }
      | { type: 'org'; orgId: string }
      | { type: 'role'; orgId: string; minRole: OrgRole },
  ): Promise<{ revoked: string[] }> {
    const grants = await this.listGrants(principal, fileId);
    const matches = grants.filter((g) => {
      if (!g.live) return false;
      switch (subject.type) {
        case 'actor':
          return g.subjectType === 'actor' && g.subjectId === subject.actorId;
        case 'anonymous':
          return g.subjectType === 'anonymous';
        case 'org':
          return g.subjectType === 'org' && g.subjectOrgId === subject.orgId;
        case 'role':
          return (
            g.subjectType === 'role' &&
            g.subjectOrgId === subject.orgId &&
            g.subjectMinRole === subject.minRole
          );
      }
    });
    // Nothing to do is success, not an error. "Make sure Bob cannot read this"
    // is satisfied by Bob already not being able to, and a caller retrying an
    // unshare must not get a failure for having already succeeded.
    if (matches.length === 0) return { revoked: [] };

    // Revoking a CHILD grant cascades liveness to its descendants anyway, but
    // the order is still oldest-first so that a crash midway leaves the
    // longest-lived authority gone rather than the newest.
    const ordered = [...matches].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    await this.#transaction(async (tx, store) => {
      for (const g of ordered) {
        await this.#revokeOne(tx, store, principal, g.id);
      }
    });
    return { revoked: ordered.map((g) => g.id) };
  }

  async revoke(principal: Principal, grantId: string): Promise<RevokeResult> {
    if (!isUuid(grantId)) throw new FilelayerError('not_found');
    // Revocation is the operation the product is sold on, so the state change
    // and the event proving it happened must not be separable. Both are in this
    // transaction.
    //
    // LOCK ORDERING, and it is not decorative. Because `audit_append()` takes a
    // `pg_advisory_XACT_lock` on the org's chain, a transaction now holds that
    // lock from its FIRST audit write until commit -- which it did not before,
    // when every statement was its own transaction. Two transactions that take
    // the chain lock and a `file_grant` row lock in OPPOSITE orders deadlock.
    // The rule, followed by every method here, is:
    //
    //     THE AUDIT CHAIN LOCK IS ALWAYS TAKEN BEFORE ANY ROW LOCK.
    //
    // `authorizeRevoke` emits its allow event (chain lock) before the UPDATE
    // below (row lock), and the delivery path likewise audits in `authorize()`
    // before `consume_download()` touches the grant row. This SELECT therefore
    // deliberately does NOT take `FOR UPDATE`: that would grab the row lock
    // first and invert the order against every other path. Nothing is lost --
    // the UPDATE is `WHERE revoked_at IS NULL`, so a concurrent revoke is
    // idempotent rather than a lost update.
    return this.#transaction(async (tx, store) => {
      return this.#revokeOne(tx, store, principal, grantId);
    });
  }

  /**
   * One revocation, inside a caller-supplied transaction.
   *
   * Extracted from `revoke()` so that `revokeFor()` can revoke several grants
   * ATOMICALLY rather than by calling `revoke()` in a loop. A loop would open
   * one transaction per grant, and a failure partway would leave some of a
   * person's access removed and the rest live -- the same defect `revokeFor`
   * exists to fix, in a smaller form and harder to notice.
   */
  async #revokeOne(
    tx: Tx,
    store: PostgresStore,
    principal: Principal,
    grantId: string,
  ): Promise<RevokeResult> {
    const { rows } = await tx.query<{
      file_id: string;
      org_id: string;
      subject_type: GrantSubjectType;
      subject_id: string | null;
    }>(
      `SELECT file_id, org_id, subject_type, subject_id FROM file_grant WHERE id = $1`,
      [grantId],
    );
    const g = rows[0];
    // Unknown grant and "not yours" are the same answer, for the same reason
    // file ids are: otherwise this endpoint is a grant-id oracle.
    if (!g) throw new FilelayerError('not_found');

    const decision = await authorizeRevoke(store, principal, {
      id: grantId,
      fileId: g.file_id,
      orgId: g.org_id,
    });
    this.#raise(decision);

    await tx.query(
      `UPDATE file_grant SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
      [grantId],
    );
    await store.audit({
      orgId: g.org_id,
      action: 'grant.revoke',
      decision: 'allow',
      actorId: principal.actorId,
      fileId: g.file_id,
      grantId,
    });

    // DID THAT ACTUALLY REMOVE THEIR ACCESS? Asked after the UPDATE and inside
    // the same transaction, so the answer accounts for the revoke that just
    // happened and cannot be raced by a concurrent one.
    //
    // THE STORE IS HANDED TO IT WITH NO CHAIN TO WRITE TO, and that is not a
    // detail. `authorize()` is pure on an ALLOW -- the audit is the caller's --
    // but on a DENY it calls `deny()`, which emits the event itself. A revoked
    // subject is precisely the deny case, so the obvious version of this probe
    // put a `file.read` DENY on the chain attributed to a person who had asked
    // for nothing: an invented security signal, which is worse than the
    // missing convenience it was buying. The first draft of this did exactly
    // that, on the strength of reading `authorize()` and not `decideFile`
    // underneath it; the test below is what caught it.
    //
    // Fixed by withholding the capability rather than by adding a path that
    // skips it. `Object.create` keeps the store's prototype methods, so this is
    // the same store with `audit` overridden -- no second decision function to
    // drift from the real one, and nothing here can be reused to serve bytes
    // without a trail, because it returns a boolean and no grant.
    let subjectCanStillRead: boolean | null = null;
    if (g.subject_type === 'actor' && g.subject_id) {
      const unlogged: PostgresStore = Object.create(store);
      (unlogged as { audit: (e: unknown) => Promise<void> }).audit = async () => {};
      const probe = await authorize(unlogged, { actorId: g.subject_id }, g.file_id, 'read');
      subjectCanStillRead = probe.allow;
    }

    return {
      grantId,
      subjectType: g.subject_type,
      subjectCanStillRead,
    };
  }

  async listGrants(principal: Principal, fileId: string): Promise<GrantSummary[]> {
    const decision = await authorize(this.store, principal, fileId, 'share');
    this.#raise(decision);

    const { rows } = await this.db.query<Record<string, unknown>>(
      `SELECT id, file_id, parent_grant_id, subject_type, subject_id,
              subject_org_id, subject_min_role, capabilities,
              (password_hash IS NOT NULL) AS has_password,
              expires_at, max_downloads, download_count, revoked_at,
              grant_is_live(id) AS live,
              created_by, created_at
         FROM file_grant WHERE file_id = $1 ORDER BY created_at ASC`,
      [fileId],
    );
    // Note what is NOT selected: secret_hash and password_hash. A "list what
    // we've shared" screen is exactly where a hash would leak into a log.
    return rows.map((r) => ({
      id: r['id'] as string,
      fileId: r['file_id'] as string,
      parentGrantId: (r['parent_grant_id'] as string | null) ?? null,
      subjectType: r['subject_type'] as GrantSubjectType,
      subjectId: (r['subject_id'] as string | null) ?? null,
      subjectOrgId: (r['subject_org_id'] as string | null) ?? null,
      subjectMinRole: (r['subject_min_role'] as OrgRole | null) ?? null,
      capabilities: toCapabilities(r['capabilities'] as Capability[] | string),
      hasPassword: Boolean(r['has_password']),
      expiresAt: r['expires_at'] ? new Date(r['expires_at'] as string) : null,
      maxDownloads: (r['max_downloads'] as number | null) ?? null,
      downloadCount: Number(r['download_count']),
      revokedAt: r['revoked_at'] ? new Date(r['revoked_at'] as string) : null,
      live: Boolean(r['live']),
      createdBy: (r['created_by'] as string | null) ?? null,
      createdAt: new Date(r['created_at'] as string),
    }));
  }

  /**
   * The share-link download path.
   *
   * Order matters: authorize FIRST (which re-validates the grant and its whole
   * ancestor chain against `live_grant` -- P4, revocation beats a live URL),
   * then consume the counter atomically (P6). Consuming before authorizing
   * would let a revoked link burn a download; authorizing without consuming
   * would make the cap a suggestion.
   */
  async redeem(
    linkSecret: string,
    opts: {
      password?: string;
      ip?: string;
      userAgent?: string;
      disposition?: Disposition;
    } = {},
  ): Promise<{
    file: FileRecord;
    body: Uint8Array;
    headers: Record<string, string>;
    remainingDownloads: number | null;
  }> {
    // Buffered convenience form of `redeemStream()`, exactly as `read()` is of
    // `readStream()`. Forces proxy mode for the same reason.
    const d = await this.redeemStream(linkSecret, { ...opts, mode: 'proxy' });
    if (d.mode !== 'proxy') throw new FilelayerError('internal', 'unexpected_redirect');
    return {
      file: d.file,
      body: await collectStream(d.body),
      headers: d.headers,
      remainingDownloads: d.remainingDownloads,
    };
  }

  /** The streaming share-link path. See `redeem()` for the ordering rationale. */
  async redeemStream(
    linkSecret: string,
    opts: {
      password?: string;
      ip?: string;
      userAgent?: string;
      disposition?: Disposition;
      mode?: 'proxy' | 'auto';
      range?: RangeSpec;
    } = {},
  ): Promise<StreamedDelivery & { file: FileRecord; remainingDownloads: number | null }> {
    // Types checked here, not left to the hash: a non-string reached
    // `createHash().update()` and came back as a TypeError (0.37.1).
    if (typeof linkSecret !== 'string') throw new FilelayerError('invalid_argument', 'link secret must be a string.');
    if (opts.password !== undefined && typeof opts.password !== 'string') {
      throw new FilelayerError('invalid_argument', 'password must be a string.');
    }
    const principal: Principal = {
      actorId: null,
      linkSecret,
      ...(opts.password !== undefined ? { password: opts.password } : {}),
      ...(opts.ip !== undefined ? { ip: opts.ip } : {}),
      ...(opts.userAgent !== undefined ? { userAgent: opts.userAgent } : {}),
    };

    const hash = await this.store.hashSecret(linkSecret);

    const reserved = await this.#transaction(async (tx, store) => {
      // Resolve the secret to a FILE, not to an authorization. This
      // deliberately reads through the non-live lookup: a revoked, expired or
      // exhausted link must still reach the engine so that the denial is
      // attributed to the right tenant and recorded with the right reason.
      // Nothing here grants anything -- `authorize` below re-resolves through
      // `live_grant`.
      const grant = await store.findGrantBySecret(hash);
      if (!grant) {
        // No file and no tenant: the system chain exists precisely so that a
        // brute-force sweep against the credential itself is not invisible.
        // In the transaction, so the sweep cannot be made invisible by a
        // failure on the way out either.
        await auditUnresolvedSecret(store, principal, hash);
        throw new FilelayerError('not_found', 'bad_link_secret');
      }

      const decision = await authorize(store, principal, grant.fileId, 'read');
      this.#raise(decision);

      // Same reservation path as `readStream()`: one place charges the cap, one
      // place decides the mode, one place computes the headers. `no-store` on
      // the proxied response is not cosmetic here -- immediate revocation is the
      // product's headline property, and a cacheable share response makes a
      // revoked link replayable from the recipient's disk cache or from any
      // intermediary.
      return this.#reserve(tx, store, grant.fileId, decision, principal, opts);
    });

    return this.#fetchDelivery(reserved);
  }

  // ---------------------------------------------------------------------------
  // Audit
  // ---------------------------------------------------------------------------

  /**
   * "Who touched this?", answered in the words the caller used.
   *
   * Requires `read_audit` in the org, which is admin+. Asked of the engine.
   *
   * Each row is a `ResolvedAuditRow`: the stored `actorId`, `fileId` and
   * `orgId` are present and unchanged, and alongside them are `.actor`,
   * `.file` and `.org`, carrying the external ids the caller supplied, plus a
   * `.summary` line that prints as an answer:
   *
   * ```text
   * 2026-09-06T10:12:41.002Z marco file.read deny:grant_revoked contract.pdf @acme
   * ```
   *
   * Resolution is a join on the same statement, so this remains one query.
   * `.actor.label` is `'anonymous'` for a link redemption, `.org.label` is
   * `'system'` on the system chain, and an id that resolves to nothing in this
   * project (a probe) keeps the uuid as its label with `resolution:
   * 'unresolved'` -- there is no null to interpret and nothing is invented.
   */
  async auditLog(
    principal: Principal,
    orgId: string,
    filter: AuditFilter = {},
  ): Promise<ResolvedAuditRow[]> {
    // THE IMPLEMENTATION MOVED TO `audit-read.ts`, and the reasoning with it.
    // Reading the trail needs a database and no storage, so it is reachable
    // without constructing a file engine -- see `auditReader` there. This stays
    // as the door a `Filelayer` holder already has, delegating, so there is one
    // authorization path and one place the `audit.read` event is written.
    return readAuditLog(this.store, principal, orgId, filter);
  }

  /**
   * Verify the tamper-evidence chain for an org.
   *
   * Authorized, because `checked` is a count of everything that has ever
   * happened in the org and an unauthenticated caller should not be able to
   * measure another tenant's activity.
   */
  async verifyAuditChain(principal: Principal, orgId: string): Promise<AuditChainResult> {
    return verifyAuditChainRead(this.store, principal, orgId);
  }

  /**
   * Every checkpoint on a chain: the trims that removed history, and the seals
   * that recorded where it had reached.
   *
   * Authorized like reading the log, and for the same reason: the number and
   * timing of a tenant's retention runs is information about that tenant.
   */
  async auditCheckpoints(principal: Principal, orgId: string): Promise<AuditCheckpoint[]> {
    return readAuditCheckpoints(this.store, principal, orgId);
  }

  // ---------------------------------------------------------------------------
  // Operator jobs: retention
  // ---------------------------------------------------------------------------
  //
  // THESE TWO TAKE NO PRINCIPAL, and that is a decision rather than an
  // oversight. They sit beside `collectStorageOrphans()` and
  // `collectUploadReservations()` for the same reason: retention policy is set
  // by whoever runs the application, not by a tenant's own administrator, and
  // an erasure request arrives at the operator rather than through a customer
  // UI. The alternative was a fourth `OrgCapability`, and that vocabulary is
  // deliberately tiny -- "an unbounded permission vocabulary is an
  // authorization model nobody can audit", as `authz.ts` puts it.
  //
  // THE COST, stated rather than hidden: any code holding a `Filelayer` can
  // call these, exactly as any code holding one can call the collectors or
  // reach `fl.store.db`. Gating them is the application's job. If you mount
  // them on an HTTP route, that route needs its own authorization, and it is
  // not the same route your tenants reach.

  /**
   * Remove old audit events, leaving a checkpoint that records what went.
   *
   * `{ before }` applies a time-based retention policy; `{ keepLast }` keeps a
   * fixed number of the most recent events. The chain stays verifiable either
   * way: `verifyAuditChain()` meets the gap, finds the checkpoint that accounts
   * for it, and reports an attested gap rather than tampering.
   *
   * To honour an erasure request for a tenant, trim with `{ keepLast: 0 }` and
   * then delete the org row. The checkpoint survives and holds an org id, two
   * hashes, a count and a time window: no personal data, and a record that the
   * erasure happened.
   */
  async trimAuditChain(
    orgId: string | null,
    opts: { before?: Date; keepLast?: number; note: string },
  ): Promise<AuditTrimResult> {
    return this.#recordedJob(
      'audit_trim',
      orgId,
      () => this.store.trimAuditChain(orgId, opts),
      (r) => ({ scanned: r.removed, acted: r.removed, detail: { note: opts.note } }),
    );
  }

  /**
   * Erase one actor's events from a chain, attesting every hole it makes.
   *
   * This is the audit half of an erasure request, and until it existed there
   * was no honest answer to one: `trimAuditChain()` removes a prefix, so
   * "erase this person" meant removing a date range that contained their
   * events and everyone else's in it. `LIMITATIONS.md` said so, and this
   * replaces that entry rather than softening it.
   *
   * Their events are scattered, so this makes SEVERAL holes and writes one
   * checkpoint per contiguous run. `verifyAuditChain()` then returns
   * `valid: true` with `attestedGaps` equal to the number of holes -- which
   * must not be zero, because the chain's history really is shorter than what
   * happened, by a recorded amount, for a recorded reason.
   *
   * IT ERASES NOTHING ELSE. Files, grants, memberships and your own tables are
   * yours, and the bytes in your bucket are a separate job. What this removes
   * is the record of the access.
   *
   * NO PRINCIPAL, for the same reason `trimAuditChain` takes none: an erasure
   * is performed by whoever runs the deployment, on a request that arrives
   * outside the application. **Which means it must never be reachable from a
   * request handler** -- a route that passes a tenant-supplied actor id here
   * is a way for one tenant to erase another's history.
   *
   * AND IT IS NOT AUDITED, which is not an oversight: the event recording it
   * would name the person we were asked to remove. The `note` is the record,
   * and it is required for that reason.
   */
  async eraseActorFromAuditChain(
    orgId: string | null,
    actorId: string,
    opts: { note: string },
  ): Promise<{ removed: number; checkpoints: AuditCheckpoint[] }> {
    return this.store.eraseActorFromAuditChain(orgId, actorId, opts);
  }

  /**
   * Record where a chain has reached, without removing anything.
   *
   * Schedule it, and the removal of recent events stops being invisible: a head
   * that is behind a recorded seal is a chain that lost what came after it.
   * `verifyAuditChain()` reports that as `truncated_past_seal`.
   *
   * Read `AuditChainResult.lastHash` before relying on this. A seal lives in
   * the same database as the events it describes, so it raises the cost of a
   * silent truncation without making one impossible. Pinning the head hash
   * somewhere outside this database is still the only thing that does.
   */
  async sealAuditChain(orgId: string | null, note: string): Promise<AuditCheckpoint | null> {
    return this.#recordedJob(
      'audit_seal',
      orgId,
      () => this.store.sealAuditChain(orgId, note),
      (r) => ({
        scanned: 0,
        // A seal that returns null sealed NOTHING -- there was no chain to
        // seal. Recorded as acted: 0 rather than as a failure, because an empty
        // tenant is not an error, and an operator comparing runs needs to see
        // which ones actually wrote a checkpoint.
        acted: r ? 1 : 0,
        detail: { sealed: r !== null, note },
      }),
    );
  }

  /**
   * Run the maintenance jobs, in one call, so that an operator schedules ONE
   * thing instead of four.
   *
   * -------------------------------------------------------------------------
   * WHY THIS EXISTS
   * -------------------------------------------------------------------------
   *
   * "Schedule four background jobs yourself" is a real cost and it is the
   * first thing an outside reviewer listed under operational burden. Four
   * entries in a crontab is four chances to add three; the job most likely to
   * be the missing one is `storage_orphans`, whose absence is invisible and
   * bills monthly.
   *
   * -------------------------------------------------------------------------
   * WHAT THIS DOES NOT DO, AND WHY THAT IS THE DESIGN
   * -------------------------------------------------------------------------
   *
   * It does not make the four jobs safe to run blindly, because they are not
   * one kind of thing:
   *
   *   `audit_seal`          purely additive. Always runs.
   *   `upload_reservations` destructive. DRY unless you say otherwise.
   *   `storage_orphans`     destructive. DRY unless you say otherwise.
   *   `audit_trim`          destructive AND has no defensible default: how
   *                         long you keep an audit trail is a retention
   *                         policy, frequently a legal one, and this library
   *                         does not have an opinion it is entitled to hold on
   *                         your behalf. It runs only if you pass `auditTrim`,
   *                         and is reported as SKIPPED with a reason if you do
   *                         not.
   *
   * So `dryRun` stays sticky and defaults to true, exactly as on the
   * individual methods. A convenience wrapper that quietly turned four dry
   * jobs into four live ones would be a footgun wearing the costume of
   * ergonomics.
   *
   * SKIPPED IS REPORTED, NOT OMITTED. A job that did not run appears in the
   * result with the reason it did not, for the same reason `job_run` exists:
   * the dangerous state is not a job that failed, it is a job nobody noticed
   * was absent.
   *
   * -------------------------------------------------------------------------
   * FAILURE
   * -------------------------------------------------------------------------
   *
   * Every job runs even if an earlier one failed -- stopping at the first
   * would let one broken job mask three healthy ones, and each is independent.
   * Each failure is recorded in `job_run` by the method itself, exactly as it
   * would be called directly.
   *
   * Then, if anything failed, this THROWS, with the whole summary attached as
   * `.summary`. A maintenance script invoked from cron is judged by its exit
   * status, and a runner that returns quietly after three of four jobs failed
   * is the silence this library spent a release removing.
   */
  async runMaintenance(opts: MaintenanceOptions = {}): Promise<MaintenanceSummary> {
    const dryRun = opts.dryRun ?? true;
    const jobs: MaintenanceJobOutcome[] = [];

    const attempt = async (job: JobName, run: () => Promise<unknown>) => {
      const startedAt = Date.now();
      try {
        const result = await run();
        jobs.push({ job, status: 'ok', ms: Date.now() - startedAt, result });
      } catch (err) {
        jobs.push({
          job,
          status: 'failed',
          ms: Date.now() - startedAt,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

    // Additive first: if a later job throws, the chain has still been sealed,
    // and a seal is the thing that makes a subsequent trim attestable.
    await attempt('audit_seal', () =>
      this.sealAuditChain(opts.orgId ?? null, opts.sealNote ?? 'runMaintenance'),
    );
    await attempt('upload_reservations', () =>
      this.collectUploadReservations({ ...(opts.uploadReservations ?? {}), dryRun }),
    );
    await attempt('storage_orphans', () =>
      this.collectStorageOrphans({ ...(opts.storageOrphans ?? {}), dryRun }),
    );

    if (opts.auditTrim) {
      await attempt('audit_trim', () => this.trimAuditChain(opts.orgId ?? null, opts.auditTrim!));
    } else {
      jobs.push({
        job: 'audit_trim',
        status: 'skipped',
        ms: 0,
        reason:
          'no `auditTrim` retention policy was given. How long an audit trail is kept is ' +
          'your decision, not this library\'s, so it is never trimmed by default. Pass ' +
          '`auditTrim: { before | keepLast, note }` to include it.',
      });
    }

    const summary: MaintenanceSummary = {
      dryRun,
      jobs,
      failed: jobs.filter((j) => j.status === 'failed').map((j) => j.job),
      skipped: jobs.filter((j) => j.status === 'skipped').map((j) => j.job),
    };

    if (summary.failed.length > 0) {
      const detail = jobs
        .filter((j): j is MaintenanceJobOutcome & { error: string } => j.status === 'failed')
        .map((j) => `${j.job}: ${j.error}`)
        .join('; ');
      const err = new FilelayerError('internal', `maintenance_failed:${detail}`.slice(0, 2000));
      (err as FilelayerError & { summary?: MaintenanceSummary }).summary = summary;
      throw err;
    }
    return summary;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  /**
   * Turn a denial into an HTTP-shaped error.
   *
   * That is all it does now. It used to additionally re-run the whole
   * authorization question in order to downgrade 410/409 to 404 for callers
   * with no standing, because `authorize()` evaluated lifecycle gates before
   * establishing standing and therefore leaked existence. The engine
   * evaluates standing first now, so there is nothing left to compensate for --
   * and, not incidentally, one fewer place for a second entry point to forget.
   */
  #raise(decision: Decision): asserts decision is Extract<Decision, { allow: true }> {
    if (decision.allow) return;
    const pub = toPublicError(decision.reason);
    throw new FilelayerError(pub.code, decision.reason);
  }
}

// Every public async method: a database error caused by the input leaves as
// `invalid_argument` (see `inputError`). The one async static, `quickstart`,
// takes no value that reaches a query, so it is not wrapped.
guardInputErrors(Filelayer.prototype);

/**
 * A file's full record from its id, with NO principal.
 *
 * IT IS A MODULE-LEVEL FUNCTION, NOT A PRIVATE METHOD, AND THAT IS THE POINT.
 *
 * This was once a PUBLIC method taking a file id and no principal, returning
 * name, content type, size, storage key, owner and org for any file in the
 * database. It sat under an `// Internals` comment, which binds nobody:
 * `fl.getFileRecord(anyUuid)` was a complete cross-tenant metadata read with no
 * decision, no denial and no audit event. A resource id without a principal is
 * not a question the system is allowed to answer.
 *
 * Making it `private` fixed the TYPE and not the RUNTIME. TypeScript's `private`
 * is erased at compile time: `(fl as any).getFileRecord(id)` still worked, and
 * so did `fl['getFileRecord'](id)` from plain JavaScript -- which is what an SDK
 * consumer actually holds. A test in test/persistence.test.ts caught exactly
 * that. Module scope is the only privacy JavaScript actually enforces, so the
 * function lives out here, where nothing outside this file can name it.
 *
 * Every caller inside the class reaches it only AFTER `authorize()` has
 * returned allow for the same file; the authorized replacement for external
 * callers is `stat()`. It is project-scoped, so even an internal caller cannot
 * read across a project boundary.
 */
async function getFileRecord(
  db: Queryable,
  projectId: string | null,
  fileId: string,
): Promise<FileRecord | null> {
  if (!isUuid(fileId)) return null;
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT id, org_id, owner_id, name, content_type, size_bytes,
            storage_provider, storage_key,
            state, visibility, expires_at, retain_until, created_at, deleted_at
       FROM file WHERE id = $1 AND ($2::uuid IS NULL OR project_id = $2::uuid)`,
    [fileId, projectId],
  );
  return rows[0] ? toFileRecord(rows[0]) : null;
}

/**
 * Listing options.
 *
 * Note what is absent: any way to express a WHERE clause, a raw filter, an
 * "include everything" flag, or a way to name another org. Everything here
 * NARROWS the authorized set; nothing widens it. That is what "fail-closed by
 * construction" has to mean for a query API -- not that the default is safe,
 * but that the unsafe result is not expressible.
 */
export interface ListFilesOptions {
  /** Which capability the caller must hold. Default `read`. */
  capability?: Capability;
  /** Page size. Clamped to [1, 200]. */
  limit?: number;
  /** Opaque keyset cursor from a previous page's `nextCursor`. */
  cursor?: string | null;
}

export interface FileListPage {
  files: FileRecord[];
  /** Null when this is the last page. */
  nextCursor: string | null;
}

/**
 * Keyset pagination over (created_at, id).
 *
 * Keyset, not OFFSET: with OFFSET a row inserted or deleted between pages
 * shifts the window and a file silently skips a page, which on a compliance
 * listing screen is a file the reviewer never saw.
 *
 * The cursor is opaque but not authenticated, and it does not need to be: it
 * carries only a position, it is applied AFTER the authorization predicate, and
 * it is confined to the org named in the call. A forged cursor can move you
 * within your own authorized set and nowhere else. It is validated on the way
 * in so that a malformed one is a 400 rather than a silently-ignored filter.
 */
/** See `[MEMBERSHIP_BY_EXTERNAL_ID]`: the attempt that lost the race is retried once. */
class LostRegistrationRace extends Error {}

/**
 * Seconds-from-now, where asking for a bound and getting none is an ERROR.
 *
 * THE DEFECT THIS EXISTS TO PREVENT. Both call sites were
 * `input.expiresIn ? new Date(now + input.expiresIn * 1000) : null`, so the two
 * falsy numbers meant "never expires":
 *
 *     expiresIn: 0    -> expires_at = null -> the link redeems forever
 *     expiresIn: NaN  -> expires_at = null -> the link redeems forever
 *     expiresIn: -1   -> already expired   -> refused
 *
 * `NaN` is what `Number(req.body.ttl)` gives you when the field is missing, and
 * `0` is what a caller writes when they mean "immediately". The handling was
 * also non-monotonic: the most restrictive value anyone could ask for produced
 * the least restrictive outcome, while a nonsensical one failed closed.
 *
 * This is the same shape as the password that was accepted and never enforced
 * in 0.5.0 -- an option taken, not honoured, and silent about it -- on the
 * option that bounds how long a share link lives. Found 2026-10-02 by
 * adversarial review.
 *
 * `undefined` still means "no bound", because that is the absence of a request
 * rather than a request for nothing.
 */
/**
 * Serialize every membership decision for one org, BEFORE the decision reads
 * anything.
 *
 * `authorizeMembershipChange` is a check-then-act: it counts the owners and
 * then writes. Both halves were already inside one transaction, so the defect
 * was never atomicity -- it was LOCK ORDER. The only lock the unit took was the
 * audit chain lock, acquired inside `audit_append`, which is reached from the
 * *settle* step, i.e. after the count. Two backends demoting two different
 * owners of a three-owner org therefore both read the pre-state, both passed
 * the `last_owner` guard on a count that was already stale, and both committed.
 * Under READ COMMITTED -- the default -- that leaves an org with no owner.
 *
 * Taking the same per-org key the chain already uses, as the first statement of
 * the unit, makes the whole decide-and-write sequence mutually exclusive per
 * org. It also PRESERVES the documented global ordering (SEMANTICS.md: the
 * audit chain lock is taken before any row lock), which is the reason this is
 * an advisory lock on the existing key rather than `SELECT ... FOR UPDATE` on
 * `membership` -- a row lock here would invert that order and reintroduce the
 * deadlock the ordering rule exists to prevent.
 *
 * `pg_advisory_xact_lock` is re-entrant for the same key in the same
 * transaction, so the later `audit_append` on this chain is a no-op acquisition
 * rather than a self-deadlock.
 *
 * NOT PROVEN UNDER CONTENTION. The test engine is PGlite, which has a single
 * backend and cannot interleave two transactions, so this is argued from
 * Postgres semantics and verified only in statement order. That limitation is
 * already disclosed in TRUST.md and this does not change it.
 */
async function lockOrgForMembershipChange(tx: Tx, orgId: string): Promise<void> {
  if (!isUuid(orgId)) return;
  await tx.query(`SELECT pg_advisory_xact_lock(audit_chain_lock_key($1::uuid))`, [orgId]);
}

/**
 * The idempotency key as it will be stored, or null when none was supplied.
 *
 * The bounds match the schema CHECK rather than being decided here, so a key
 * this accepts cannot be one the database rejects. 200 characters is room for a
 * uuid, a prefixed outbox id, or a hash; it is not room for a payload, and a
 * key long enough to be a payload is a sign the caller is using it as storage.
 */
function idempotencyKeyOrNull(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new FilelayerError('invalid_argument', 'idempotency_key_not_a_string');
  }
  const key = raw.trim();
  if (key.length === 0) {
    // Not silently treated as "no key". A caller who computed a key and got an
    // empty string has a bug, and answering as though they had passed nothing
    // would hide it behind the duplicate grants this exists to prevent.
    throw new FilelayerError('invalid_argument', 'idempotency_key_empty');
  }
  if (key.length > 200) {
    throw new FilelayerError('invalid_argument', 'idempotency_key_too_long');
  }
  return key;
}

/**
 * Is this error the unique index on `(file_id, idempotency_key)` firing?
 *
 * Narrow on purpose: the SQLSTATE for a unique violation is `23505` for every
 * unique index on the table, and treating any of them as a replay would turn an
 * unrelated collision into "here is your existing grant". The constraint name
 * is what makes it specific. Postgres reports the INDEX name for a unique
 * index, which is why this looks for `grant_idempotency_idx` and not for a
 * constraint we never declared.
 */
function isIdempotencyConflict(err: unknown): boolean {
  const e = err as { code?: unknown; constraint?: unknown; message?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  if (e.code !== '23505') return false;
  if (e.constraint === 'grant_idempotency_idx') return true;
  // PGlite surfaces the same violation with the constraint name only inside the
  // message on some versions, so the message is a fallback rather than the test.
  return typeof e.message === 'string' && e.message.includes('grant_idempotency_idx');
}

function secondsFromNow(seconds: number | undefined, now: number, field: string): Date | null {
  if (seconds === undefined) return null;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    throw new FilelayerError('invalid_argument', `${field}_not_finite`);
  }
  if (seconds <= 0) {
    throw new FilelayerError('invalid_argument', `${field}_not_positive`);
  }
  const at = new Date(now + seconds * 1000);
  // `expiresIn: 1e20` is finite and positive and still not a date: it used to
  // surface later as `RangeError: Invalid time value` (0.37.1).
  if (Number.isNaN(at.getTime())) throw new FilelayerError('invalid_argument', `${field}_out_of_range`);
  return at;
}

/**
 * Postgres array literal. The driver will not serialize a JS array into an
 * enum[] parameter, and a silent misencoding here would either error loudly
 * (fine) or store a single bogus capability (not fine), so the encoding is
 * explicit. Enum labels are a closed set of [a-z]+ and cannot contain a
 * separator, so no quoting is required -- but we assert that rather than
 * assume it.
 */
export function pgArrayLiteral(values: readonly string[]): string {
  for (const v of values) {
    if (!/^[a-z_]+$/.test(v)) throw new Error(`unexpected capability literal: ${v}`);
  }
  return `{${values.join(',')}}`;
}

function toFileRecord(r: Record<string, unknown>): FileRecord {
  return {
    id: r['id'] as string,
    orgId: r['org_id'] as string,
    ownerId: (r['owner_id'] as string | null) ?? null,
    name: r['name'] as string,
    contentType: r['content_type'] as string,
    sizeBytes: r['size_bytes'] == null ? null : Number(r['size_bytes']),
    storageProvider: r['storage_provider'] as string,
    storageKey: r['storage_key'] as string,
    state: r['deleted_at'] ? 'deleted' : (r['state'] as 'pending' | 'ready' | 'deleted'),
    visibility: r['visibility'] as FileVisibility,
    expiresAt: r['expires_at'] ? new Date(r['expires_at'] as string) : null,
    retainUntil: r['retain_until'] ? new Date(r['retain_until'] as string) : null,
    createdAt: new Date(r['created_at'] as string),
  };
}


// -----------------------------------------------------------------------------
// Constructor arguments
// -----------------------------------------------------------------------------

/** Every key `FilelayerOptions` has. An unknown key is refused, not ignored. */
const OPTION_KEYS = ['baseUrl', 'projectId', 'redirectDelivery', 'directUpload', 'maxUploadBytes'] as const;

/**
 * THE MISTAKES A FIRST USER MAKES, NAMED BEFORE THEY BECOME A RAW TYPEERROR.
 *
 * Found 2026-11-11 by a cold first-user run against 0.35.2: `new Filelayer()`
 * with no arguments, a connection string where the pool goes, and `baseUrl`
 * without a scheme each failed later with a JavaScript error that named none of
 * them, and a misspelled option (`baseURL`) was silently ignored, so links came
 * back without a URL. Each is now `invalid_argument` at construction, and
 * `reason` names the argument and the fix. Since 0.36.0.
 */
function checkConstructorArguments(db: unknown, storage: unknown, opts: unknown): void {
  const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'an array' : typeof v);
  if (typeof db === 'string') {
    throw new FilelayerError('invalid_argument',
      'db is a string. Pass a pg.Pool, not a connection string: ' +
        'new Filelayer(new pg.Pool({ connectionString }), storage, opts)',
    );
  }
  if (db === null || typeof db !== 'object' || typeof (db as { query?: unknown }).query !== 'function') {
    throw new FilelayerError('invalid_argument',
      `db must be a pg.Pool (anything with query()), got ${kind(db)}. ` +
        'new Filelayer(pool, storage, opts), or Filelayer.quickstart() for a throwaway instance.',
    );
  }
  // Present and an object; the adapter's own shape (`provider`, its methods)
  // is checked where it is used, as it was before.
  if (storage === null || typeof storage !== 'object') {
    throw new FilelayerError('invalid_argument',
      `storage must be a storage adapter (new FsStorage(dir), new S3Storage({...}) or ` +
        `new MemoryStorage()), got ${kind(storage)}.`,
    );
  }
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
    throw new FilelayerError('invalid_argument', `opts must be an object, got ${kind(opts)}.`);
  }
  for (const key of Object.keys(opts)) {
    if ((OPTION_KEYS as readonly string[]).includes(key)) continue;
    const near = OPTION_KEYS.find((k) => k.toLowerCase() === key.toLowerCase());
    throw new FilelayerError('invalid_argument',
      `unknown option "${key}"` + (near ? `; did you mean "${near}"?` : '') +
        ` The options are ${OPTION_KEYS.join(', ')}.`,
    );
  }
  const baseUrl = (opts as { baseUrl?: unknown }).baseUrl;
  if (baseUrl !== undefined) {
    let ok = false;
    if (typeof baseUrl === 'string' && /^https?:\/\//i.test(baseUrl)) {
      try {
        new URL(baseUrl);
        ok = true;
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      throw new FilelayerError('invalid_argument',
        `baseUrl must be an absolute http(s) URL such as "https://app.example.com", got ` +
          `${typeof baseUrl === 'string' ? JSON.stringify(baseUrl.slice(0, 80)) : kind(baseUrl)}.`,
      );
    }
  }
}


// -----------------------------------------------------------------------------
// Enumerated arguments
// -----------------------------------------------------------------------------

