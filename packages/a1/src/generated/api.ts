// Generated from spec/filelayer.yaml (sha256 929520f04f3a8494). Do not edit: change the spec and run npm run generate.
// The types of the API, the settings, the errors and the route table.

export type FileId = string;

export type UploadId = string;

export type ShareId = string;

/** An id of the application's own (a user or a workspace). Opaque to Filelayer. */
export type AppId = string;

export type Role = "viewer" | "member" | "admin" | "owner";

/** private (the uploader, and admins if adminPrivateAccess is read), workspace (every member), public (also anyone at the file's publicUrl; needs allowPublic). */
export type Access = "private" | "workspace" | "public";

/** Seconds as an integer, or a number with a unit (s, m, h, d) such as "7d". */
export type Duration = number | string;

export type Timestamp = string;

export type ProjectId = string;

/** The details of plan_limit_reached, the same for every plan limit, so an agent has one error to handle. */
export type PlanLimitDetails = {
  /** units, storage and spend are metered (spend is what the period has cost beyond the plan's price, in cents (the price and taxes never count; 0 while use stays within what the plan includes)); downloadsAfterLimit is the units of download an account keeps each month after it reaches its plan's limit (units on Free, spend on Pro), for files.content and files.downloadUrl with the project's key, never share links or public files: those stop at account.plan's limits.sharedUnits on Free (80% of the month's units) and at the spend limit on Pro; projects (live), testProjects, keys and members are counts. Every limit is of the account except keys, which is of the project (live keys of the project the call named). The same names are the keys of account.plan's limits and usage. */
  limit: "units" | "storage" | "spend" | "downloadsAfterLimit" | "projects" | "testProjects" | "keys" | "members";
  /** Where the account (or, for keys, the project) is now, in the limit's own unit: units, bytes, cents beyond the plan's price, units of download, or a count. */
  used: number;
  /** The limit, in the same unit. */
  max: number;
  /** When a limit that renews by period (units, spend, downloadsAfterLimit) starts again. Absent for the others. */
  periodEnd?: Timestamp;
};

export type RequestId = string;

/** A request as diagnostics.request tells it. Never its body, nor who made it. */
export type RequestRecord = {
  requestId: RequestId;
  /** The operation, such as files.get; null when the request named none. */
  operation: string | null;
  status: number;
  /** The error code it answered, one of this API's error codes, or null for a success. */
  code: string | null;
  region: Region;
  at: Timestamp;
};

export type KeyId = string;

export type SessionId = string;

/** Where a project's files are stored, with their names, metadata, permissions and audit records: eu or us. Some data of every project is stored in the EU. */
export type Region = string;

/** live for production, test for everything else. A test project is a project of its own, with fl_test_ keys; it does not count toward the plan's projects, and an account has up to 20 (limit testProjects). */
export type Environment = "live" | "test";

export type Project = {
  id: ProjectId;
  name: string;
  region: Region;
  environment: Environment;
  createdAt: Timestamp;
};

/** An API key as listed. The key itself is never in it; Filelayer keeps a hash. */
export type ApiKey = {
  id: KeyId;
  projectId: ProjectId;
  name: string | null;
  environment: Environment;
  /** The first 8 of the key's 32 random characters, to tell keys apart in a list. It is not secret: the other 24 (about 143 bits) are never shown again, and visible alone does not authenticate. */
  visible: string;
  createdAt: Timestamp;
  lastUsedAt: Timestamp | null;
  revokedAt: Timestamp | null;
};

/** An API key as keys.create answers it, the only time the whole key is shown. */
export type NewApiKey = {
  id: KeyId;
  projectId: ProjectId;
  name: string | null;
  environment: Environment;
  /** The whole key. Only in the answer to keys.create, and never shown again: Filelayer keeps a hash. After the prefix come 32 random characters and 6 of a CRC32 checksum over everything before them, which catches a key copied wrong; it is not a secret and proves nothing. */
  key: string;
  /** The first 8 of the key's 32 random characters, to tell keys apart in a list. It is not secret: the other 24 (about 143 bits) are never shown again, and visible alone does not authenticate. */
  visible: string;
  createdAt: Timestamp;
  lastUsedAt: Timestamp | null;
  revokedAt: Timestamp | null;
};

export type Session = {
  id: SessionId;
  /** What asked for it, as auth.deviceStart was told. */
  client: string;
  createdAt: Timestamp;
  lastUsedAt: Timestamp;
  /** 30 days after the last use, and never more than 90 after it was approved. */
  expiresAt: Timestamp;
  /** The token making this call. */
  current: boolean;
};

/** An RFC 3339 time, such as 2026-12-14T09:00:00Z. */
export type TimestampInput = string;

export type ActorContext = {
  user: AppId;
  workspace: AppId;
  /** Required: the user's role in this workspace, from the app's own records. Null means "signed in, asking about this workspace, and not a member of it". There is no default: an actor without role is refused with actor_role_missing, from the SDK and from the handler alike. */
  role: Role | null;
};

/** A label, not a path. Two files may share a name. Control characters, slashes and invisible formatting characters that can make a name display as a different one are refused: bidirectional marks and overrides (U+061C, U+200E-U+200F, U+202A-U+202E, U+2066-U+2069), zero-width and invisible characters (U+200B, U+2060-U+2064, U+FEFF), interlinear annotation (U+FFF9-U+FFFB) and tags (U+E0000-U+E007F). Joiners (U+200C, U+200D) and variation selectors are allowed: scripts and emoji need them. */
export type FileName = string;

/** A file's name as stored, in an answer. The same as FileName, except that a file uploaded before 1.0.0-alpha.7 may hold an invisible formatting character FileName now refuses: it is kept and shown as it was, never changed. Escape a name when you display it. */
export type StoredFileName = string;

/** Free key-value data of the application. At most 16 keys and 2048 bytes as JSON. */
export type Metadata = {
  [key: string]: string | number | boolean;
};

export type FileObject = {
  id: FileId;
  name: StoredFileName;
  size: number;
  contentType: string;
  state: "ready" | "trashed";
  access: Access;
  workspace: AppId;
  uploadedBy: AppId | null;
  /** Always 1 in A1. Versions arrive in A2 on the same field. */
  version: number;
  metadata: Metadata;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  /** Present only while access is public. Stable: it does not expire and does not change while the file is public. */
  publicUrl?: string;
  trashedAt?: Timestamp;
  /** When the bytes of a trashed file are removed; restore works until then. */
  purgeAfter?: Timestamp;
  /** Only in the answer to files.setAccess: how many of the file's share links are still open (not revoked, expired or used up). */
  openLinks?: number;
};

/** One HTTP request the client sends as given, with exactly these headers, before expiresAt. */
export type SignedRequest = {
  method: "PUT";
  url: string;
  headers: {
    [key: string]: string;
  };
  expiresAt: Timestamp;
};

export type SignedPart = {
  partNumber: number;
  size: number;
  put: SignedRequest;
};

export type Upload = {
  id: UploadId;
  fileId: FileId;
  state: "open" | "completed" | "aborted" | "expired";
  strategy: "single" | "multipart";
  size: number;
  expiresAt: Timestamp;
  /** Present when strategy is single and the upload is open. */
  put?: SignedRequest;
  /** Multipart only. Every part has this size except the last. */
  partSize?: number;
  partCount?: number;
  /** Multipart only. The part numbers the storage already holds, as the storage reports them. */
  received?: Array<number>;
  /** Multipart, in the answer to uploads.create only. Signed requests for the first parts; ask uploads.signParts for the rest. */
  parts?: Array<SignedPart>;
};

export type Share = {
  id: ShareId;
  /** A1 has links only. Shares with members, roles and agents arrive later as new kinds. */
  kind: "link";
  fileId: FileId;
  /** Only in the answer to shares.link. It carries the secret and is never shown again. */
  url?: string;
  expiresAt: Timestamp;
  maxDownloads: number | null;
  downloadCount: number;
  createdBy: AppId | null;
  createdAt: Timestamp;
  revokedAt: Timestamp | null;
  /** False once revoked, expired, used up, or when its file is in the trash. */
  active: boolean;
};

/** The operation's audit name; upload.expire and file.purge for what jobs.run removes; trash.empty for a trashed file trash.empty made due now; audit.retention for a change of auditRetention. New values may appear within v1, as with every enum (conventions.output). */
export type AuditAction = "upload.create" | "upload.complete" | "upload.abort" | "upload.expire" | "file.list" | "file.get" | "file.download" | "file.trash" | "file.restore" | "file.access" | "file.purge" | "trash.empty" | "share.create" | "share.list" | "share.revoke" | "link.download" | "audit.list" | "audit.export" | "audit.retention" | "settings.register";

/** An event as audit.list shows it, to a reader in one workspace. */
export type AuditEvent = {
  /** Opaque, and different from the event's id in audit.export: it says nothing about other workspaces' events. */
  id: string;
  at: Timestamp;
  action: AuditAction;
  decision: "allow" | "deny";
  /** deny: the error code the caller got (not_found, forbidden's role_too_low or not_owner, payload_too_large ...), except link.download, where the visitor got not_found and reason says why: link_revoked (a person revoked it, or files.setAccess did), file_trashed (trashing a file revokes its links, for good), file_purged, link_expired or link_used_up. When the app's fileAccess refused, the caller got not_found and reason is app_rule, app_rule:<the app's reason>, app_rule_error or app_rule_timeout. allow: null, or for file.access the access it set (access:workspace). */
  reason: string | null;
  /** The app's user id. null for a link or public download, which no signed-in user makes. */
  actor: AppId | null;
  /** The reader's workspace: audit.list shows no other. */
  workspace: AppId;
  /** null when the file is not this workspace's, or private is true. */
  fileId: FileId | null;
  /** null when the share is not on a file of this workspace, or private is true. */
  shareId: ShareId | null;
  /** null when the upload is not this workspace's, or private is true. */
  uploadId: UploadId | null;
  /** True when the event is about another member's private file the reader may not read now (adminPrivateAccess none), judged by the file's current access, or about a file purged since. Then fileId, shareId and uploadId are null. */
  private: boolean;
  /** True for an attempt on this workspace's file by someone of another workspace: actor is null, and nothing of where it came from is shown. The asker got the same not_found as for a file that does not exist; their own workspace's trail has the attempt, without this file's id. Accepted limits: writing this row makes the answer some microseconds slower than for a file that does not exist, so someone who already holds a file id (ids are not guessable) could time it to learn that it exists elsewhere; and each attempt adds one event here, so a known id can fill this trail. Both attempts stay in both trails. */
  external: boolean;
  /** The request's x-request-id, to find it in the app's logs. */
  requestId: string | null;
};

/** An event as audit.export ships it: every workspace, every id. */
export type AuditExportEvent = {
  /** aud_ and a number that grows with every event of the project. after takes it. */
  id: string;
  at: Timestamp;
  action: AuditAction;
  decision: "allow" | "deny";
  /** As in AuditEvent. For audit.retention, the old and new values (from:null to:90d). */
  reason: string | null;
  actor: AppId | null;
  /** null for events of no workspace: audit.export, audit.retention, settings.register. */
  workspace: AppId | null;
  fileId: FileId | null;
  shareId: ShareId | null;
  uploadId: UploadId | null;
  /** As in AuditEvent. The attempt is also an event of the asker's workspace, with the asker and without the file. */
  external: boolean;
  requestId: string | null;
};

/** Project settings, declared in code next to resolveActor and identical in both modes. In managed mode the SDK registers them by content hash (settings.register) and names the hash on each call (Filelayer-Settings-Hash: sha256-<hex>), so the settings in force are always the ones in the deployed code. */
export type Settings = {
  /** Access of a new file when the upload does not say. Never public. */
  defaultAccess?: "private" | "workspace";
  /** Whether files may be made public (a stable URL anyone can open, for avatars, logos and other assets). Off by default. */
  allowPublic?: boolean;
  /** Whether admins and owners see other members' private files. */
  adminPrivateAccess?: "none" | "read";
  /** Who may create a link to a workspace-access file: its uploader and admins, or any member who is not a viewer. */
  linkSharing?: "owner" | "members";
  /** Largest file accepted. Default 5 GiB. The ceiling is the largest object the storage takes (5 TiB less 5 GiB). */
  maxUploadBytes?: number;
  /** If set, uploads declaring another type are refused. Patterns like image/* are allowed. */
  allowedContentTypes?: Array<string> | null;
  /** Uploads larger than this are resumable multipart uploads. Default 16 MiB. */
  multipartThresholdBytes?: number;
  /** Lifetime of a link when the call does not say. */
  linkLifetimeDefault?: Duration;
  /** Longest lifetime a link may ask for. A link never lives forever. */
  linkLifetimeMax?: Duration;
  /** Lifetime of a signed download URL. A URL already issued keeps working for that time even if the file is then trashed, made private or its link revoked. With delivery proxy, links, files.content and public files are streamed by the handler and checked on every request; a files.downloadUrl URL still lives this long, and a public file's cached copy (public, max-age=300 without fileAccess) up to 5 minutes. */
  downloadUrlLifetime?: Duration;
  /** How long a trashed file is kept before its bytes are removed. It can be restored until then. */
  trashRetention?: Duration;
  /** How long audit events are kept, in days, at least 30d. jobs.run removes events recorded before that; null keeps them all. A shorter value than the one in force applies only 7 days after it is first seen, so a changed setting cannot empty the trail at once. A value counts as seen when a process starts with it or runs jobs.run. A value new to the project, or a change of the window in force, is an event (audit.retention) with the old and new values. In Managed, the window in force is the shorter of this and the plan's, never under 30d. Self-hosted, the app owns the tables and this minimum is the only barrier. */
  auditRetention?: string | null;
  /** Self-hosted downloads redirect to a signed storage URL, or stream through the handler, which then checks a link, the file's access and the trash on every request, a Range included; a public file is still sent public, max-age=300 without fileAccess (stores that cannot sign always proxy). Managed serves downloads from its content domain whatever this says. */
  delivery?: "redirect" | "proxy";
};

/** The value of every setting when the project does not set it. */
export const SETTING_DEFAULTS = {
  "defaultAccess": "private",
  "allowPublic": false,
  "adminPrivateAccess": "none",
  "linkSharing": "owner",
  "maxUploadBytes": 5368709120,
  "allowedContentTypes": null,
  "multipartThresholdBytes": 16777216,
  "linkLifetimeDefault": "7d",
  "linkLifetimeMax": "30d",
  "downloadUrlLifetime": "60s",
  "trashRetention": "30d",
  "auditRetention": null,
  "delivery": "redirect"
} as const satisfies Required<Settings>;

export type ErrorCode =
  | "invalid_argument"
  | "bad_cursor"
  | "unauthenticated"
  | "plan_limit_reached"
  | "public_access_disabled"
  | "cross_site_request"
  | "config_allowed_origins"
  | "forbidden"
  | "not_found"
  | "idempotency_key_reused"
  | "upload_incomplete"
  | "upload_size_mismatch"
  | "upload_closed"
  | "retention_hold"
  | "settings_not_registered"
  | "upload_expired"
  | "upload_lost"
  | "payload_too_large"
  | "unsupported_media_type"
  | "range_not_satisfiable"
  | "authorization_pending"
  | "slow_down"
  | "expired_token"
  | "access_denied"
  | "rate_limited"
  | "internal"
  | "storage_unavailable"
  | "storage_unsafe"
  | "config_api_key"
  | "config_api_url"
  | "config_no_backend"
  | "actor_role_missing"
  | "config_no_resolve_actor"
  | "config_public_url";

/** Every error: its HTTP status (null for configuration errors raised in code), whether to retry, what it means and what fixes it. */
export const ERRORS = {
  "invalid_argument": {
    "status": 400,
    "retry": false,
    "meaning": "An argument is missing, malformed or unknown. `param` names it.",
    "fix": "Send the argument as its type describes. Nothing was stored."
  },
  "bad_cursor": {
    "status": 400,
    "retry": false,
    "meaning": "The cursor is not one this API issued.",
    "fix": "Start the listing again without a cursor."
  },
  "unauthenticated": {
    "status": 401,
    "retry": false,
    "meaning": "No valid API key, or resolveActor returned nothing for this request. A project key on an account operation is this too, with details.reason account_token_required; an account token on any other operation, with project_key_required.",
    "fix": "Managed: set FILELAYER_API_KEY on the server. Mounted handler: make resolveActor return the signed-in user and workspace, or sign the user in."
  },
  "plan_limit_reached": {
    "status": 402,
    "retry": false,
    "meaning": "The account or project is at a limit of its plan, the one error for every plan limit. `details` is a PlanLimitDetails: limit (units, storage, spend, downloadsAfterLimit, projects, keys or members), used, max, and periodEnd for the limits that renew by period (units, spend, downloadsAfterLimit). Too many requests is rate_limited, not this. To a visitor of a share link or a public file it carries no details and no fix: the visitor learns nothing about the account.",
    "fix": "On Free, move to Pro; on Pro, raise the spend limit (account_set_spend_limit), or wait until periodEnd. For projects, keys or members, remove one you no longer use. account_plan shows the plan, its limits and what was used."
  },
  "public_access_disabled": {
    "status": 403,
    "retry": false,
    "meaning": "The file was asked to be public and the project does not allow public files.",
    "fix": "Set allowPublic to true in the settings if this app serves public assets, or use access private or workspace."
  },
  "cross_site_request": {
    "status": 403,
    "retry": false,
    "meaning": "A browser sent this change from a page whose origin is not allowed: the mounted handler takes changes only from the app's own origins. `details.origin` is the origin received; the allowed ones go to the server's log. The mounted handler sends no CORS headers: no Access-Control-Allow-Origin or Access-Control-Allow-Credentials on any answer, OPTIONS included, so a page on another origin cannot read what it answers, with or without credentials. Reads are not refused by origin; a change from a page on another origin is refused with cross_site_request.",
    "fix": "If the page is the app's own (www or without, a preview URL, localhost), add its origin to allowedOrigins (or FILELAYER_ALLOWED_ORIGINS). A server calling the handler sends no Origin header and is not affected."
  },
  "config_allowed_origins": {
    "status": null,
    "retry": false,
    "meaning": "An entry of allowedOrigins is not an https origin (http only for localhost, 127.0.0.1 and [::1]): it has a path, a query or a fragment, or is not a URL.",
    "fix": "List origins only, such as https://www.example.com or http://localhost:3000."
  },
  "forbidden": {
    "status": 403,
    "retry": false,
    "meaning": "The actor can see this and may not do this to it. `details.reason` is role_too_low or not_owner. Managed: trial_account when an account that has not said who accepts its terms, and for which company, asks for a live project or a live key.",
    "fix": "Use an actor whose role allows it, or change linkSharing or adminPrivateAccess if the rule itself is wrong for the app. For trial_account: run npx filelayer login and fill in who accepts and for which company on the sign-in page, or use a test project, which needs neither."
  },
  "not_found": {
    "status": 404,
    "retry": false,
    "meaning": "It does not exist, or this actor may not see it. The two are not told apart.",
    "fix": "Check the id and the actor's workspace. A file of another workspace always answers this."
  },
  "idempotency_key_reused": {
    "status": 409,
    "retry": false,
    "meaning": "This Idempotency-Key was already used with different input.",
    "fix": "Use a new key for a new request."
  },
  "upload_incomplete": {
    "status": 409,
    "retry": true,
    "meaning": "The storage does not hold every byte yet. `details.missingParts` lists the part numbers.",
    "fix": "Send the missing parts (uploads.signParts), then complete again."
  },
  "upload_size_mismatch": {
    "status": 409,
    "retry": false,
    "meaning": "What arrived is not the size that was declared.",
    "fix": "Abort and create the upload again with the real size."
  },
  "upload_closed": {
    "status": 409,
    "retry": false,
    "meaning": "The upload is already completed or aborted.",
    "fix": "Completed: use the file. Aborted: create a new upload."
  },
  "retention_hold": {
    "status": 409,
    "retry": false,
    "meaning": "The file is under retention and cannot be trashed until `details.retainUntil`.",
    "fix": "Wait, or lift the hold."
  },
  "settings_not_registered": {
    "status": 409,
    "retry": false,
    "meaning": "The service holds no settings for this project: it is new, or its settings were not registered after a change. Nothing was done.",
    "fix": "The SDK registers the settings declared in code (settings.register) and repeats the call once, on its own. Calling the API directly: send the settings with PUT /v1/settings/sha256-<hex> first, then repeat the request with that value in Filelayer-Settings-Hash."
  },
  "upload_expired": {
    "status": 410,
    "retry": false,
    "meaning": "The upload was not completed in time and its parts were removed.",
    "fix": "Create a new upload."
  },
  "upload_lost": {
    "status": 410,
    "retry": false,
    "meaning": "Storage no longer holds this upload: it was removed outside Filelayer before it was completed.",
    "fix": "Create a new upload. If it keeps happening, check for a bucket lifecycle rule that aborts incomplete multipart uploads."
  },
  "payload_too_large": {
    "status": 413,
    "retry": false,
    "meaning": "The declared size is over maxUploadBytes. `details.limit` is the limit.",
    "fix": "Raise maxUploadBytes in the settings, or send a smaller file."
  },
  "unsupported_media_type": {
    "status": 415,
    "retry": false,
    "meaning": "The declared content type is not in allowedContentTypes.",
    "fix": "Add the type to allowedContentTypes, or declare a type that is allowed."
  },
  "range_not_satisfiable": {
    "status": 416,
    "retry": false,
    "meaning": "The Range header asks for bytes the file does not have.",
    "fix": "Ask for a range inside the file's size."
  },
  "authorization_pending": {
    "status": 400,
    "retry": true,
    "meaning": "The person has not approved the device yet (RFC 8628).",
    "fix": "Call auth.deviceToken again after interval seconds."
  },
  "slow_down": {
    "status": 400,
    "retry": true,
    "meaning": "Asked before interval had passed (RFC 8628). `details.interval` is the new interval, 5 seconds longer.",
    "fix": "Wait details.interval seconds between calls from now on."
  },
  "expired_token": {
    "status": 400,
    "retry": false,
    "meaning": "The device code expired (10 minutes) or was already used (RFC 8628).",
    "fix": "Start again with auth.deviceStart."
  },
  "access_denied": {
    "status": 400,
    "retry": false,
    "meaning": "The person declined the device on the approval page (RFC 8628).",
    "fix": "Start again with auth.deviceStart if it was a mistake."
  },
  "rate_limited": {
    "status": 429,
    "retry": true,
    "meaning": "Too many requests. Retry-After says when.",
    "fix": "Wait for Retry-After and repeat the same request."
  },
  "internal": {
    "status": 500,
    "retry": true,
    "meaning": "A fault on our side. Nothing about the request is wrong.",
    "fix": "Repeat the request. Report `requestId` if it keeps happening."
  },
  "storage_unavailable": {
    "status": 503,
    "retry": true,
    "meaning": "The storage did not answer.",
    "fix": "Repeat the request. Self-hosted: run `filelayer check` to test the bucket and its credentials."
  },
  "storage_unsafe": {
    "status": 500,
    "retry": false,
    "meaning": "The storage acts on an unsigned x-amz-copy-source header, so an upload URL could be used to copy another file into the upload. No upload is accepted on it.",
    "fix": "Update the storage server to a version that refuses unsigned x-amz-* headers, or put a proxy in front of it that removes them, or that refuses the request with a 403 and an S3 AccessDenied error in XML. `filelayer check` says whether it is still affected."
  },
  "config_api_key": {
    "status": null,
    "retry": false,
    "meaning": "The API key is not a Filelayer key: the prefix, the length or the checksum is wrong. Nothing was sent.",
    "fix": "Copy the whole key again from where you got it, into FILELAYER_API_KEY or apiKey. It starts with fl_live_ or fl_test_ and is 46 characters long."
  },
  "config_api_url": {
    "status": null,
    "retry": false,
    "meaning": "apiUrl (or FILELAYER_API_URL) is not an https URL. The key would travel over it.",
    "fix": "Leave apiUrl unset for https://api.filelayer.dev, or give an https URL. Plain http only for localhost, 127.0.0.1 and [::1]."
  },
  "config_no_backend": {
    "status": null,
    "retry": false,
    "meaning": "Neither an API key nor a database and storage were given.",
    "fix": "Set FILELAYER_API_KEY (managed), or pass `database` and `storage` (self-hosted)."
  },
  "actor_role_missing": {
    "status": 500,
    "retry": false,
    "meaning": "resolveActor answered an actor without role.",
    "fix": "Return role from resolveActor: the user's role in that workspace from your own membership records, or null when they are not a member of it. Never a default value."
  },
  "config_no_resolve_actor": {
    "status": null,
    "retry": false,
    "meaning": "The handler was mounted without resolveActor.",
    "fix": "Pass resolveActor: a function from the request to { user, workspace, role } or null."
  },
  "config_public_url": {
    "status": null,
    "retry": false,
    "meaning": "Share links, public files and uploads through the handler need the public address of the app, and it is missing or not an http(s) URL.",
    "fix": "Set publicUrl (or FILELAYER_PUBLIC_URL) to the http(s) URL people reach the app at, with no query or fragment. It is never taken from the request."
  }
} as const satisfies Record<ErrorCode, { status: number | null; retry: boolean; meaning: string; fix: string }>;

export const GLOBAL_ERRORS = ["invalid_argument","unauthenticated","not_found","settings_not_registered","rate_limited","internal","storage_unavailable","actor_role_missing","cross_site_request"] as const satisfies readonly ErrorCode[];

export type OperationName =
  | "uploads.create"
  | "uploads.get"
  | "uploads.signParts"
  | "uploads.complete"
  | "uploads.abort"
  | "files.list"
  | "files.get"
  | "files.downloadUrl"
  | "files.content"
  | "files.delete"
  | "files.restore"
  | "files.setAccess"
  | "public.content"
  | "shares.link"
  | "shares.list"
  | "shares.revoke"
  | "links.content"
  | "audit.list"
  | "audit.export"
  | "settings.register"
  | "diagnostics.request"
  | "auth.deviceStart"
  | "auth.deviceToken"
  | "auth.logout"
  | "auth.sessions"
  | "auth.revokeSession"
  | "projects.create"
  | "projects.list"
  | "projects.rename"
  | "keys.create"
  | "keys.list"
  | "keys.revoke"
  | "account.plan"
  | "account.setSpendLimit"
  | "account.usageHistory"
  | "account.requestDeletion";

/** Start an upload. The answer carries what the browser sends: put, one PUT, or parts, the requests for the first parts of a multipart upload. With a store that signs URLs (s3(), and Filelayer Managed) they are signed requests to the bucket, and the app's server never receives the bytes; with one that does not (the r2() binding, disk(), memory()) they go to the app's mounted handler, which writes the bytes to the store. */

export type UploadsCreatePath = Record<string, unknown>;
export type UploadsCreateOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  name: FileName;
  size: number;
  contentType?: string;
  /** Default: the defaultAccess setting. public needs allowPublic. */
  access?: Access;
  metadata?: Metadata;
};
export type UploadsCreateResult = Upload;

/** The state of an upload and, for a multipart upload, which parts storage already holds. This is how a client resumes. */

export type UploadsGetPath = {
  uploadId: UploadId;
};
export type UploadsGetOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type UploadsGetResult = Upload;

/** Signed requests for parts of a multipart upload. Call it for the parts still missing; signed requests expire after 15 minutes and can be asked for again. */

export type UploadsSignPartsPath = {
  uploadId: UploadId;
};
export type UploadsSignPartsOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  partNumbers: Array<number>;
};
export type UploadsSignPartsResult = {
  parts: Array<SignedPart>;
};

/** Finish an upload. Filelayer asks storage what arrived, checks it against what was declared, and only then makes the file readable. */

export type UploadsCompletePath = {
  uploadId: UploadId;
};
export type UploadsCompleteOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type UploadsCompleteResult = FileObject;

/** Give up an upload. The parts already sent are removed and the file never appears; its name and who made it are not kept (if the store refuses to delete the parts, jobs.run removes them later). */

export type UploadsAbortPath = {
  uploadId: UploadId;
};
export type UploadsAbortOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type UploadsAbortResult = void;

/** The files of the actor's workspace that the actor may read, newest first. Filelayer's permission filter is part of the query, never applied afterwards. With fileAccess set, it is asked for every row of the page and a refused row is left out, so a page can be shorter than limit, or empty with a nextCursor; keep going until nextCursor is null. */

export type FilesListPath = Record<string, unknown>;
export type FilesListOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  limit?: number;
  cursor?: string;
  /** Only files this user uploaded. */
  uploadedBy?: AppId;
  /** trashed lists the trash: the files this actor may restore. A file past its purgeAfter is not listed, as restore refuses it, though its bytes stay stored and counted until jobs.run removes them; jobs.run({ dryRun: true }) counts those files. */
  state?: "ready" | "trashed";
};
export type FilesListResult = {
  files: Array<FileObject>;
  nextCursor: string | null;
};

/** One file's metadata. */

export type FilesGetPath = {
  fileId: FileId;
};
export type FilesGetOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type FilesGetResult = FileObject;

/** A short-lived URL that downloads the file. For server code that hands a link to a signed-in user. */

export type FilesDownloadUrlPath = {
  fileId: FileId;
};
export type FilesDownloadUrlOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  /** Inline only for PNG, JPEG, GIF, WebP and AVIF images, video, audio, PDF and UTF-8 plain text; every other type is sent as attachment. */
  disposition?: "attachment" | "inline";
};
export type FilesDownloadUrlResult = {
  url: string;
  expiresAt: Timestamp;
};

/** The file's bytes, for a browser that is signed in to the app. Answers a redirect to a signed URL, or the bytes themselves when delivery is proxy. Range requests work in both. */

export type FilesContentPath = {
  fileId: FileId;
};
export type FilesContentOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  disposition?: "attachment" | "inline";
};
export type FilesContentResult = Response;

/** Move a file to the trash. It stops being listed and readable at once, its links stop working, and its bytes are removed after trashRetention. */

export type FilesDeletePath = {
  fileId: FileId;
};
export type FilesDeleteOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type FilesDeleteResult = void;

/** Bring a file back from the trash, as it was, until its purgeAfter time. */

export type FilesRestorePath = {
  fileId: FileId;
};
export type FilesRestoreOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type FilesRestoreResult = FileObject;

/** Change who may read a file. Making it public needs allowPublic and returns its publicUrl; taking it back stops serving it on the next request. When the handler streams the bytes (delivery proxy, disk(), memory(), the r2() binding), a copy cached as public, max-age=300 (without fileAccess) can still be served for up to 5 minutes; with the default redirect on a store that signs, the handler answers 302 private, no-store, and a signed URL already issued keeps working for downloadUrlLifetime. Changing a file to private from workspace or public revokes its links, unless revokeLinks is false; a file already private keeps its links, and revokeLinks set to true revokes them on any call. A revoked link is refused from its next request, but a download URL already issued through it keeps working for downloadUrlLifetime, at most 5 minutes in Managed. The answer says how many of the file's links are still open (openLinks). */

export type FilesSetAccessPath = {
  fileId: FileId;
};
export type FilesSetAccessOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  access: Access;
  /** Revoke the file's share links. Default: true when the call changes the file to private from workspace or public, false otherwise, a file already private included. */
  revokeLinks?: boolean;
};
export type FilesSetAccessResult = FileObject;

/** The bytes of a public file, to anyone, at a URL that does not expire. Range works. In managed, by a redirect to a short-lived URL on the project's content domain; self-hosted, by the handler, or by a redirect to a signed URL when the storage signs (S3 or R2). */

export type PublicContentPath = {
  fileId: FileId;
  name: string;
};
export type PublicContentOptions = Record<string, unknown>;
export type PublicContentResult = Response;

/** Create a link that downloads the file without signing in, until it expires, is revoked or reaches its download limit. */

export type SharesLinkPath = {
  fileId: FileId;
};
export type SharesLinkOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  expiresIn?: Duration;
  maxDownloads?: number | null;
};
export type SharesLinkResult = Share;

/** The shares of a file, without their secrets. */

export type SharesListPath = {
  fileId: FileId;
};
export type SharesListOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type SharesListResult = {
  shares: Array<Share>;
};

/** Revoke a share. A link stops working on the very next request. */

export type SharesRevokePath = {
  shareId: ShareId;
};
export type SharesRevokeOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type SharesRevokeResult = void;

/** What a share link serves, to anyone holding it. A redirect to a signed URL, or the bytes; Range works. Each GET counts as one download. */

export type LinksContentPath = {
  secret: string;
};
export type LinksContentOptions = Record<string, unknown>;
export type LinksContentResult = Response;

/** The audit trail of the actor's workspace, newest first: the allowed and refused calls on its files, shares and uploads, as the audit rule says (a refused link about once per link and reason an hour). No file names or contents, only ids. */

export type AuditListPath = Record<string, unknown>;
export type AuditListOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  limit?: number;
  cursor?: string;
  /** Only events about this file, including after it was trashed or purged. Events the reader sees as private are not found by it. */
  fileId?: FileId;
  /** Only events of this user. */
  user?: AppId;
  decision?: "allow" | "deny";
  action?: AuditAction;
  /** Only events at or after this time. */
  since?: TimestampInput;
  /** Only events before this time. */
  until?: TimestampInput;
};
export type AuditListResult = {
  events: Array<AuditEvent>;
  nextCursor: string | null;
};

/** The whole project's audit trail, every workspace, oldest first, as NDJSON (one AuditExportEvent per line). For the app's server: a scheduled job that ships it to a log store such as Datadog or Splunk. */

export type AuditExportPath = Record<string, unknown>;
export type AuditExportOptions = {
  /** Only events after this one. Without it, from the oldest kept. */
  after?: string;
  /** Only events before this time. */
  until?: TimestampInput;
  /** At most this many events in one call. */
  limit?: number;
};
export type AuditExportResult = string;

/** Register the project settings declared in code. Called by the SDK, not by applications. */

export type SettingsRegisterPath = {
  /** sha256- and the hex SHA-256 of the JSON {publicBase, settings} with sorted keys. Every other call names it in Filelayer-Settings-Hash. */
  hash: string;
};
export type SettingsRegisterOptions = Record<string, unknown>;
export type SettingsRegisterResult = void;

/** What happened to one request of this project in the last 7 days, by the requestId of its answer. The operation, status, error code, region and time; never its body nor who made it. */

export type DiagnosticsRequestPath = {
  requestId: RequestId;
};
export type DiagnosticsRequestOptions = Record<string, unknown>;
export type DiagnosticsRequestResult = RequestRecord;

/** Start signing in (or signing up) from a terminal or an agent. Show the person verificationUri and userCode; they confirm their email there and approve. */

export type AuthDeviceStartPath = Record<string, unknown>;
export type AuthDeviceStartOptions = {
  /** What is asking, shown on the approval page: 1 to 60 letters, digits, spaces and . _ ( ) + / -, such as filelayer-cli/1.0.0 (darwin). */
  client: string;
};
export type AuthDeviceStartResult = {
  /** Secret. Only for auth.deviceToken; never shown to the person. */
  deviceCode: string;
  /** What the person checks on the page. */
  userCode: string;
  verificationUri: string;
  /** verificationUri with the userCode already filled in. */
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
};

/** Ask whether the person approved; once they have, get the account token. Call it every interval seconds. */

export type AuthDeviceTokenPath = Record<string, unknown>;
export type AuthDeviceTokenOptions = {
  deviceCode: string;
};
export type AuthDeviceTokenResult = {
  /** Secret. Reaches the account operations only, never files. Kept by the CLI in ~/.config/filelayer/credentials with mode 600. */
  accountToken: string;
  expiresAt: Timestamp;
  account: {
    id: string;
    email: string;
  };
};

/** Revoke the account token making the call. */

export type AuthLogoutPath = Record<string, unknown>;
export type AuthLogoutOptions = Record<string, unknown>;
export type AuthLogoutResult = void;

/** The account tokens alive for this account, with what asked for each and when it was last used. */

export type AuthSessionsPath = Record<string, unknown>;
export type AuthSessionsOptions = Record<string, unknown>;
export type AuthSessionsResult = {
  sessions: Array<Session>;
};

/** Revoke one account token, such as one on a lost laptop. It fails on its next call. */

export type AuthRevokeSessionPath = {
  sessionId: SessionId;
};
export type AuthRevokeSessionOptions = Record<string, unknown>;
export type AuthRevokeSessionResult = void;

/** Create a project. A test project (the default) gets fl_test_ keys and does not count toward the plan's projects; an account has up to 20 of them. */

export type ProjectsCreatePath = Record<string, unknown>;
export type ProjectsCreateOptions = {
  name: string;
  /** Where the project's files, with their names, metadata, permissions and audit records, are stored: eu or us. Some data of every project is stored in the EU (https://filelayer.dev/managed/dpa, clause 6). Required: there is no default, and it cannot be changed later. The choice is the customer's: an agent asks the person. */
  region: Region;
  environment?: Environment;
};
export type ProjectsCreateResult = Project;

/** The account's projects. */

export type ProjectsListPath = Record<string, unknown>;
export type ProjectsListOptions = Record<string, unknown>;
export type ProjectsListResult = {
  projects: Array<Project>;
};

/** Rename a project. Only the name changes; its id, region, environment and keys stay as they are. */

export type ProjectsRenamePath = {
  projectId: ProjectId;
};
export type ProjectsRenameOptions = {
  name: string;
};
export type ProjectsRenameResult = Project;

/** Create an API key for a project. The whole key is in this answer only; put it in FILELAYER_API_KEY. Its prefix is the project's environment. */

export type KeysCreatePath = {
  projectId: ProjectId;
};
export type KeysCreateOptions = {
  name?: string;
};
export type KeysCreateResult = NewApiKey;

/** The project's keys, without the keys themselves. */

export type KeysListPath = {
  projectId: ProjectId;
};
export type KeysListOptions = Record<string, unknown>;
export type KeysListResult = {
  keys: Array<ApiKey>;
};

/** Revoke an API key. It is refused from the very next request. */

export type KeysRevokePath = {
  keyId: KeyId;
};
export type KeysRevokeOptions = Record<string, unknown>;
export type KeysRevokeResult = void;

/** The account's plan, its limits and what each project used this period. */

export type AccountPlanPath = Record<string, unknown>;
export type AccountPlanOptions = Record<string, unknown>;
export type AccountPlanResult = {
  /** free or pro. */
  plan: string;
  periodStart: Timestamp;
  periodEnd: Timestamp;
  /** Each limit of the plan, by the names of PlanLimitDetails.limit, in the same units (spend in cents, storage in bytes); null is no limit. spend is the most a period may cost beyond the plan's price, in cents, as set with account.setSpendLimit. One more key, sharedUnits: the month's units at which share links and public files stop opening (on Free, 80% of units); null on Pro, where they stop at the spend limit, and at the included units when the spend limit is 0. Compare it with usage.units. */
  limits: {
    [key: string]: number | null;
  };
  /** The account's use this period, by the same names and in the same units: spend is what the period has cost beyond the plan's price, in cents (the price and taxes never count; 0 while use stays within what the plan includes), downloadsAfterLimit the units of download used after the plan's limit was reached. */
  usage: {
    [key: string]: number;
  };
  projects: Array<{
    id: ProjectId;
    /** Use this period, by the names of limits. */
    usage: {
      [key: string]: number;
    };
  }>;
};

/** Set the account's spend limit, the most a period may cost beyond the plan's price, in cents. At the limit, a call that would cost more is refused with plan_limit_reached, uploads included; listing and deleting files go on; downloads with the project's key (files.content, files.downloadUrl) go on until downloadsAfterLimit is used; share links and public files stop. With a limit of 0, all of this happens at the plan's included units. Nothing is deleted. */

export type AccountSetSpendLimitPath = Record<string, unknown>;
export type AccountSetSpendLimitOptions = {
  /** The most a period may cost beyond the plan's price, in cents; the price and taxes never count. 0 is never more than the plan's price. Lower than what the period has already cost beyond the price: that stays, and nothing more is charged. Higher: it counts from now. */
  cents: number;
};
export type AccountSetSpendLimitResult = {
  /** The limit now, in cents. */
  spend: number;
  /** What this period has cost beyond the plan's price, in cents, on the same base as spend. */
  spent: number;
  periodEnd: Timestamp;
};

/** The account's use in the periods that have ended, newest first, as units and downloads after the limit. The current period, with its limits and spend, is in account.plan. */

export type AccountUsageHistoryPath = Record<string, unknown>;
export type AccountUsageHistoryOptions = {
  limit?: number;
  cursor?: string;
};
export type AccountUsageHistoryResult = {
  periods: Array<{
    /** The account's plan at the last use recorded in that period: free or pro. null for a period before Managed recorded it. */
    plan: string | null;
    periodStart: Timestamp;
    periodEnd: Timestamp;
    /** The account's use in that period, in the units of account.plan's usage. A past period shows no spend and no storage. */
    usage: {
      units: number;
      downloadsAfterLimit: number;
    };
  }>;
  nextCursor: string | null;
};

/** Ask for the account and its content to be deleted. The request is valid once it is confirmed from the account's email address. Managed mails a link to that address, and only whoever reads that email can confirm, so an agent cannot complete a deletion. The account and its customer content (its projects, their files and their records) are deleted from active systems within 30 calendar days of requestedOn, the day it was confirmed, without waiting for an export period to end. What the law requires Managed to keep, such as invoices, stays for the periods its privacy notice gives. Until it is deleted the account works and its data can be exported, but the deletion can come on any day within those 30, and after it the content can no longer be exported. Asking again before the confirmation mails a new link; after it, the answer is the same and no date moves. */

export type AccountRequestDeletionPath = Record<string, unknown>;
export type AccountRequestDeletionOptions = {
  /** The account's email address, typed by the person who asks, compared without regard to case or surrounding spaces. It guards against asking by mistake and does not confirm anything: the link mailed to that address does. Anything else is invalid_argument with param confirm and nothing is mailed. An agent asks the person for it and never fills it in itself. */
  confirm: string;
};
export type AccountRequestDeletionResult = {
  /** confirmation_sent (202): a link was mailed to the account's email address and nothing will be deleted until it is confirmed from there. confirmed (200): the request is valid. */
  status: "confirmation_sent" | "confirmed";
  /** The day the request was confirmed, at 00:00 UTC: the 30 calendar days count from it. null while status is confirmation_sent. */
  requestedOn: Timestamp | null;
};

/** Method, path, success status, whether an actor is needed, the audit event and the errors of each operation. */
export const ROUTES = {
  "uploads.create": {
    "method": "POST",
    "path": "/uploads",
    "managedPath": "/uploads",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 201,
    "actor": "required",
    "credential": "projectKey",
    "audit": "upload.create",
    "errors": [
      "forbidden",
      "public_access_disabled",
      "payload_too_large",
      "unsupported_media_type",
      "plan_limit_reached",
      "idempotency_key_reused",
      "storage_unsafe",
      "storage_unavailable"
    ],
    "idempotent": true,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "uploads.get": {
    "method": "GET",
    "path": "/uploads/{uploadId}",
    "managedPath": "/uploads/{uploadId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": null,
    "errors": [
      "not_found",
      "upload_lost"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "uploads.signParts": {
    "method": "POST",
    "path": "/uploads/{uploadId}/parts",
    "managedPath": "/uploads/{uploadId}/parts",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": null,
    "errors": [
      "not_found",
      "upload_closed",
      "upload_expired",
      "storage_unsafe",
      "storage_unavailable"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "uploads.complete": {
    "method": "POST",
    "path": "/uploads/{uploadId}/complete",
    "managedPath": "/uploads/{uploadId}/complete",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "upload.complete",
    "errors": [
      "not_found",
      "upload_incomplete",
      "upload_size_mismatch",
      "upload_closed",
      "upload_expired",
      "upload_lost",
      "plan_limit_reached",
      "storage_unsafe",
      "storage_unavailable"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "uploads.abort": {
    "method": "DELETE",
    "path": "/uploads/{uploadId}",
    "managedPath": "/uploads/{uploadId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "required",
    "credential": "projectKey",
    "audit": "upload.abort",
    "errors": [
      "not_found",
      "upload_closed"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "files.list": {
    "method": "GET",
    "path": "/files",
    "managedPath": "/files",
    "managedHeaders": {},
    "managedQueryHeaders": {
      "uploadedBy": "filelayer-query-uploaded-by"
    },
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.list",
    "errors": [
      "bad_cursor"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "files.get": {
    "method": "GET",
    "path": "/files/{fileId}",
    "managedPath": "/files/{fileId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.get",
    "errors": [
      "not_found"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "files.downloadUrl": {
    "method": "POST",
    "path": "/files/{fileId}/download-url",
    "managedPath": "/files/{fileId}/download-url",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.download",
    "errors": [
      "not_found",
      "plan_limit_reached"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "files.content": {
    "method": "GET",
    "path": "/files/{fileId}/content",
    "managedPath": "/files/{fileId}/content",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": [
      302,
      200,
      206
    ],
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.download",
    "errors": [
      "not_found",
      "range_not_satisfiable",
      "plan_limit_reached"
    ],
    "idempotent": false,
    "bytes": true,
    "internal": false,
    "handler": true
  },
  "files.delete": {
    "method": "DELETE",
    "path": "/files/{fileId}",
    "managedPath": "/files/{fileId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.trash",
    "errors": [
      "not_found",
      "forbidden",
      "retention_hold"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "files.restore": {
    "method": "POST",
    "path": "/files/{fileId}/restore",
    "managedPath": "/files/{fileId}/restore",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.restore",
    "errors": [
      "not_found",
      "forbidden"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "files.setAccess": {
    "method": "PUT",
    "path": "/files/{fileId}/access",
    "managedPath": "/files/{fileId}/access",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "file.access",
    "errors": [
      "not_found",
      "forbidden",
      "public_access_disabled"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "public.content": {
    "method": "GET",
    "path": "/p/{fileId}/{name}",
    "managedPath": "/p/{fileId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": [
      200,
      206,
      302
    ],
    "actor": "none",
    "credential": "projectKey",
    "audit": null,
    "errors": [
      "not_found",
      "range_not_satisfiable",
      "plan_limit_reached"
    ],
    "idempotent": false,
    "bytes": true,
    "internal": false,
    "handler": true
  },
  "shares.link": {
    "method": "POST",
    "path": "/files/{fileId}/shares",
    "managedPath": "/files/{fileId}/shares",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 201,
    "actor": "required",
    "credential": "projectKey",
    "audit": "share.create",
    "errors": [
      "not_found",
      "forbidden",
      "idempotency_key_reused"
    ],
    "idempotent": true,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "shares.list": {
    "method": "GET",
    "path": "/files/{fileId}/shares",
    "managedPath": "/files/{fileId}/shares",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "share.list",
    "errors": [
      "not_found",
      "forbidden"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "shares.revoke": {
    "method": "DELETE",
    "path": "/shares/{shareId}",
    "managedPath": "/shares/{shareId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "required",
    "credential": "projectKey",
    "audit": "share.revoke",
    "errors": [
      "not_found",
      "forbidden"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "links.content": {
    "method": "GET",
    "path": "/l/{secret}",
    "managedPath": "/l",
    "managedHeaders": {
      "secret": "filelayer-link-secret"
    },
    "managedQueryHeaders": {},
    "success": [
      302,
      200,
      206
    ],
    "actor": "none",
    "credential": "projectKey",
    "audit": "link.download",
    "errors": [
      "not_found",
      "range_not_satisfiable",
      "plan_limit_reached"
    ],
    "idempotent": false,
    "bytes": true,
    "internal": false,
    "handler": true
  },
  "audit.list": {
    "method": "GET",
    "path": "/audit",
    "managedPath": "/audit",
    "managedHeaders": {},
    "managedQueryHeaders": {
      "user": "filelayer-query-user"
    },
    "success": 200,
    "actor": "required",
    "credential": "projectKey",
    "audit": "audit.list",
    "errors": [
      "bad_cursor",
      "forbidden"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": true
  },
  "audit.export": {
    "method": "GET",
    "path": "/audit/export",
    "managedPath": "/audit/export",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "projectKey",
    "audit": "audit.export",
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "settings.register": {
    "method": "PUT",
    "path": "/settings/{hash}",
    "managedPath": "/settings/{hash}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "none",
    "credential": "projectKey",
    "audit": "settings.register",
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": true,
    "handler": false
  },
  "diagnostics.request": {
    "method": "GET",
    "path": "/requests/{requestId}",
    "managedPath": "/requests/{requestId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "projectKey",
    "audit": null,
    "errors": [
      "not_found"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "auth.deviceStart": {
    "method": "POST",
    "path": "/auth/device",
    "managedPath": "/auth/device",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "none",
    "audit": null,
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "auth.deviceToken": {
    "method": "POST",
    "path": "/auth/device/token",
    "managedPath": "/auth/device/token",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "none",
    "audit": null,
    "errors": [
      "authorization_pending",
      "slow_down",
      "expired_token",
      "access_denied"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "auth.logout": {
    "method": "POST",
    "path": "/auth/logout",
    "managedPath": "/auth/logout",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "auth.sessions": {
    "method": "GET",
    "path": "/auth/sessions",
    "managedPath": "/auth/sessions",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "auth.revokeSession": {
    "method": "DELETE",
    "path": "/auth/sessions/{sessionId}",
    "managedPath": "/auth/sessions/{sessionId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "not_found"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "projects.create": {
    "method": "POST",
    "path": "/projects",
    "managedPath": "/projects",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 201,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "forbidden",
      "plan_limit_reached"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "projects.list": {
    "method": "GET",
    "path": "/projects",
    "managedPath": "/projects",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "projects.rename": {
    "method": "PATCH",
    "path": "/projects/{projectId}",
    "managedPath": "/projects/{projectId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "not_found"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "keys.create": {
    "method": "POST",
    "path": "/projects/{projectId}/keys",
    "managedPath": "/projects/{projectId}/keys",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 201,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "not_found",
      "forbidden",
      "plan_limit_reached"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "keys.list": {
    "method": "GET",
    "path": "/projects/{projectId}/keys",
    "managedPath": "/projects/{projectId}/keys",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "not_found"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "keys.revoke": {
    "method": "DELETE",
    "path": "/keys/{keyId}",
    "managedPath": "/keys/{keyId}",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 204,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "not_found"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "account.plan": {
    "method": "GET",
    "path": "/account/plan",
    "managedPath": "/account/plan",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "account.setSpendLimit": {
    "method": "PUT",
    "path": "/account/plan/spend-limit",
    "managedPath": "/account/plan/spend-limit",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "account.usageHistory": {
    "method": "GET",
    "path": "/account/usage",
    "managedPath": "/account/usage",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": 200,
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "bad_cursor"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  },
  "account.requestDeletion": {
    "method": "POST",
    "path": "/account/deletion",
    "managedPath": "/account/deletion",
    "managedHeaders": {},
    "managedQueryHeaders": {},
    "success": [
      202,
      200
    ],
    "actor": "none",
    "credential": "accountToken",
    "audit": null,
    "errors": [
      "invalid_argument"
    ],
    "idempotent": false,
    "bytes": false,
    "internal": false,
    "handler": false
  }
} as const satisfies Record<OperationName, unknown>;

/** Detect the framework and the auth library, and show the Filelayer setup file, the route that mounts the handler (in Express, the edit to the file that calls express(), or the two lines to add when init cannot edit it) and the environment variables to set. Writes the files only with apply true; by default it writes nothing and returns what it would write. */

export type InitInput = {
  /** Default: selfHosted, unless FILELAYER_API_KEY has a value in the environment or in the project's .env, .env.local or .env.development.local, or managed is true. */
  mode?: "managed" | "selfHosted";
  /** Same as mode managed. */
  managed?: boolean;
  framework?: "auto" | "next" | "express";
  auth?: "auto" | "clerk" | "authjs" | "custom";
  /** Write the files. Without it nothing is written. */
  apply?: boolean;
  /** Managed, with apply and no key yet: where the files of the project init creates are stored, eu or us. Required then, and it cannot be changed later; init stops before creating anything without it. An agent asks the person which one. */
  region?: string;
  /** Managed: the name of the project init creates. Default: the app's package name, else its folder. */
  name?: string;
  /** Managed: create a live project instead of a test one. */
  live?: boolean;
};
export type InitResult = {
  /** Whether the files were written. */
  applied: boolean;
  files: Array<{
    path: string;
    action: "create" | "modify";
    diff?: string;
  }>;
  env: Array<string>;
  next: Array<string>;
};

/** Verify the integration and say exactly what to fix. Checks that the settings load, the handler is mounted and answers, resolveActor returns a user and a workspace and takes neither from the request's own parameters, and that the backend is reachable (the API key's format and checksum in managed; the database schema, a signed read of the bucket with the app's keys, and its CORS in self-hosted). It reads the process environment over the project's .env, .env.local and .env.development.local. ok is false whenever something could not be checked, and config_missing then lists what and why. */

export type CheckInput = {
  /** Where the app is running. Default http://localhost:<PORT>, or port 3000 when PORT is not set. */
  baseUrl?: string;
};
export type CheckResult = {
  ok: boolean;
  /** typescript: resolveActor was read with the TypeScript parser of the project, following variables inside it. limited: the project has no typescript, so it was read line by line: a workspace read on one line and used on another, or a role fallback split over several lines, can be missed. */
  analysis: "typescript" | "limited";
  findings: Array<{
    id: string;
    severity: "error" | "warning";
    file?: string;
    line?: number;
    message: string;
    fix: string;
  }>;
};

/** Run the isolation suite against the running app, signed in as two real users of two different workspaces, and report each check with the request and the answer that proves it. */

export type ProveIsolationInput = {
  baseUrl?: string;
  /** Where the handler is mounted, when it is not the default. */
  mount?: string;
  a: {
    headers: {
      [key: string]: string;
    };
  };
  b: {
    headers: {
      [key: string]: string;
    };
  };
};
export type ProveIsolationResult = {
  passed: boolean;
  /** What the run leaves in A's workspace, also when it stops half way: the test file in the trash until it is purged, its links revoked, A's open upload aborted, and audit events with B's refusals. */
  leaves: Array<string>;
  checks: Array<{
    id: string;
    name: string;
    pass: boolean;
    request?: string;
    response?: string;
  }>;
};

/** What an error code means, what causes it and the change that fixes it. Generated from `errors`. */

export type ExplainErrorInput = {
  code: string;
};
export type ExplainErrorResult = {
  code: string;
  status?: number | null;
  meaning: string;
  fix: string;
  retry?: boolean;
};

/** The working code for one task (setup is the whole self-hosted quickstart; setupManaged the same on Managed) for a given framework and auth library. Generated from guides.examples. */

export type ExampleInput = {
  task?: "setup" | "setupManaged" | "upload" | "list" | "share" | "publicAsset" | "deploy";
  framework?: "next" | "express";
  auth?: "clerk" | "authjs" | "custom";
};
export type ExampleResult = {
  files: Array<{
    path: string;
    code: string;
  }>;
};

/** Managed: sign in, or sign up, from a terminal or an agent. Shows a page and a code; the person opens the page, types their email, enters the code it gets and approves. The session is saved in ~/.config/filelayer/credentials, readable by this user only, and is never printed or returned. */

export type LoginInput = {
  /** What to show on the approval page: 1 to 60 letters, digits, spaces and . _ ( ) + / -. Default: filelayer-cli and the platform. */
  client?: string;
};
export type LoginResult = {
  /** The account's email. */
  signedIn?: string;
  expiresAt?: string;
  /** The file the session is in. */
  credentials?: string;
  /** The API the session is for. The account commands use a session only with that API. */
  api?: string;
  /** MCP only: the person has not approved yet. */
  status?: "waiting";
  page?: string;
  userCode?: string;
};

/** Managed: end the session of login, here and at the API. */

export type LogoutInput = Record<string, never>;
export type LogoutResult = {
  loggedOut: boolean;
  credentials: string;
};

/** Managed: create an API key for a project and write it to the app's .env (FILELAYER_API_KEY), after listing .env in .gitignore. The key itself is never returned: it goes from the API to the file. */

export type KeysCreateToolInput = {
  projectId: string;
  name?: string;
  /** Where to write it, relative to the app's folder. It is listed in .gitignore first. */
  envFile?: string;
};
export type KeysCreateToolResult = {
  id: string;
  projectId: string;
  environment: "live" | "test";
  /** The first 8 random characters, to tell it apart in keys_list. */
  visible: string;
  /** The file the key is in, as FILELAYER_API_KEY. */
  written: string;
  /** CLI only, when projectId was left out: the account's only project, which was used (id, name, region, environment). */
  project?: Record<string, unknown>;
  /** The API the key is for: the one of the session of login. */
  api: string;
  /** Only when the app's SDK will call another API (FILELAYER_API_URL from the app's .env files in the order next dev reads them, else the default), which will refuse this key. A value set only in this shell is named in it. */
  warning?: string;
};

/** Find why a call failed, without a ticket: what the error means and its fix, what in this setup causes it (key, API URL, session, .env and .gitignore), and, with a requestId on Managed, what the service recorded about that request. */

export type DiagnoseInput = {
  code?: string;
  message?: string;
  requestId?: string;
  details?: Record<string, unknown>;
};
export type DiagnoseResult = {
  code?: string | null;
  meaning?: string | null;
  fix?: string | null;
  /** To quote to support if the findings do not settle it. */
  requestId?: string | null;
  /** What the service recorded about requestId (diagnostics.request): operation, status, code, region and at. Null when it could not be asked. */
  request?: Record<string, unknown> | null;
  findings: Array<{
    id: string;
    severity: "error" | "warning" | "ok";
    message: string;
    fix: string;
  }>;
};

/** Self-hosted: write to a folder, in standard formats, what an app needs to leave Filelayer: the record and the bytes of each file's current version (ready files, and those in the trash with --includeTrashed), its access, the share links without their secrets, and the audit trail, as JSONL (files also as CSV), with a manifest of the sha256 of each. Read only; deletes nothing. */

export type ExportInput = {
  /** The folder to write; it must not exist or be empty. */
  out?: string;
  /** The bucket is this folder (disk()), instead of the S3_* variables. */
  disk?: string;
  /** Also export files in the trash. */
  includeTrashed?: boolean;
};
export type ExportResult = {
  ok: boolean;
  out: string;
  counts: {
    files?: number;
    links?: number;
    auditEvents?: number;
    objects?: number;
  };
  errors: Array<{
    fileId: string;
    error: string;
  }>;
  /** What to delete to remove Filelayer, once every object is exported: the schema, the objects under w/ and filelayer-probe/ (under the prefix), and unfinished multipart uploads under those two. */
  next: Array<string>;
};

export const API_VERSION = "v1";
