// Generated from spec/filelayer.yaml (sha256 a6c9a532283c3f75). Do not edit: change the spec and run npm run generate.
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

/** An RFC 3339 time, such as 2026-12-14T09:00:00Z. */
export type TimestampInput = string;

export type ActorContext = {
  user: AppId;
  workspace: AppId;
  /** Required: the user's role in this workspace, from the app's own records. Null means "signed in, asking about this workspace, and not a member of it". There is no default: an actor without role is refused with actor_role_missing, from the SDK and from the handler alike. */
  role: Role | null;
};

/** A label, not a path. Two files may share a name. */
export type FileName = string;

/** Free key-value data of the application. At most 16 keys and 2048 bytes as JSON. */
export type Metadata = {
  [key: string]: string | number | boolean;
};

export type FileObject = {
  id: FileId;
  name: FileName;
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

/** The operation's audit name; upload.expire and file.purge for what jobs.run removes; audit.retention for a change of auditRetention. New values may appear within v1, as with every enum (conventions.output). */
export type AuditAction = "upload.create" | "upload.complete" | "upload.abort" | "upload.expire" | "file.list" | "file.get" | "file.download" | "file.trash" | "file.restore" | "file.access" | "file.purge" | "share.create" | "share.list" | "share.revoke" | "link.download" | "audit.list" | "audit.export" | "audit.retention" | "settings.register";

/** An event as audit.list shows it, to a reader in one workspace. */
export type AuditEvent = {
  /** Opaque, and different from the event's id in audit.export: it says nothing about other workspaces' events. */
  id: string;
  at: Timestamp;
  action: AuditAction;
  decision: "allow" | "deny";
  /** deny: the error code the caller got (not_found, forbidden's role_too_low or not_owner, payload_too_large ...). allow: null, or for file.access the access it set (access:workspace). */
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
  /** Lifetime of a signed download URL. A URL already issued keeps working for that time even if the file is then trashed, made private or its link revoked. */
  downloadUrlLifetime?: Duration;
  /** How long a trashed file is kept before its bytes are removed. It can be restored until then. */
  trashRetention?: Duration;
  /** How long audit events are kept, in days, at least 30d. jobs.run removes events recorded before that; null keeps them all. A shorter value than the one in force applies only 7 days after it is first seen, so a changed setting cannot empty the trail at once. A value counts as seen when a process starts with it or runs jobs.run. A value new to the project, or a change of the window in force, is an event (audit.retention) with the old and new values. In Managed, the window in force is the shorter of this and the plan's, never under 30d. Self-hosted, the app owns the tables and this minimum is the only barrier. */
  auditRetention?: string | null;
  /** Downloads redirect to a signed storage URL, or stream through the handler (self-hosted stores that cannot sign always proxy). */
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
  | "rate_limited"
  | "internal"
  | "storage_unavailable"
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
    "meaning": "No valid API key, or resolveActor returned nothing for this request.",
    "fix": "Managed: set FILELAYER_API_KEY on the server. Mounted handler: make resolveActor return the signed-in user and workspace, or sign the user in."
  },
  "plan_limit_reached": {
    "status": 402,
    "retry": false,
    "meaning": "The project is at a limit of its plan. `details` names the limit and the usage.",
    "fix": "Free space, or change plan in the dashboard."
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
    "meaning": "A browser sent this change from a page whose origin is not allowed: the mounted handler takes changes only from the app's own origins. `details.origin` is the origin received; the allowed ones go to the server's log.",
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
    "meaning": "The actor can see this and may not do this to it. `details.reason` is role_too_low or not_owner.",
    "fix": "Use an actor whose role allows it, or change linkSharing or adminPrivateAccess if the rule itself is wrong for the app."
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
  | "settings.register";

/** Start an upload. The answer carries what the browser sends straight to storage: put, one signed PUT, or parts, the signed requests for the first parts of a multipart upload. The app's server never receives the bytes. */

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

/** Give up an upload. The parts already sent are removed and the file never appears. */

export type UploadsAbortPath = {
  uploadId: UploadId;
};
export type UploadsAbortOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
};
export type UploadsAbortResult = void;

/** The files of the actor's workspace that the actor may read, newest first. The permission filter is part of the query, never applied afterwards. */

export type FilesListPath = Record<string, unknown>;
export type FilesListOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  limit?: number;
  cursor?: string;
  /** Only files this user uploaded. */
  uploadedBy?: AppId;
  /** trashed lists the trash: the files this actor may restore. */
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

/** Change who may read a file. Making it public needs allowPublic and returns its publicUrl; taking it back stops serving it on the next request. */

export type FilesSetAccessPath = {
  fileId: FileId;
};
export type FilesSetAccessOptions = {
  /** Who is asking, as the application knows them. */
  actor: ActorContext;
  access: Access;
};
export type FilesSetAccessResult = FileObject;

/** The bytes of a public file, to anyone, at a URL that does not expire. Range works. In managed it is served from the CDN; self-hosted, by the handler, or by a redirect to a signed URL when the storage signs (S3, R2, B2). */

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

/** The audit trail of the actor's workspace, newest first: every allowed and refused call on its files, shares and uploads. No file names or contents, only ids. */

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
    "audit": "upload.create",
    "errors": [
      "forbidden",
      "public_access_disabled",
      "payload_too_large",
      "unsupported_media_type",
      "plan_limit_reached",
      "idempotency_key_reused"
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
    "audit": null,
    "errors": [
      "not_found",
      "upload_closed",
      "upload_expired"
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
    "audit": "upload.complete",
    "errors": [
      "not_found",
      "upload_incomplete",
      "upload_size_mismatch",
      "upload_closed",
      "upload_expired",
      "upload_lost"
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
    "audit": "file.download",
    "errors": [
      "not_found"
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
    "audit": "file.download",
    "errors": [
      "not_found",
      "range_not_satisfiable"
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
    "audit": null,
    "errors": [
      "not_found",
      "range_not_satisfiable"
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
    "audit": "link.download",
    "errors": [
      "not_found",
      "range_not_satisfiable"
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
    "audit": "settings.register",
    "errors": [],
    "idempotent": false,
    "bytes": false,
    "internal": true,
    "handler": false
  }
} as const satisfies Record<OperationName, unknown>;

/** Detect the framework and the auth library, and show the Filelayer setup file, the route that mounts the handler and the environment variables to set. Writes the files only with apply true; by default it writes nothing and returns what it would write. */

export type InitInput = {
  /** Default: selfHosted, unless FILELAYER_API_KEY has a value in the environment or in the project's .env, .env.local or .env.development.local, or managed is true. Managed is not open yet. */
  mode?: "managed" | "selfHosted";
  /** Same as mode managed. */
  managed?: boolean;
  framework?: "auto" | "next" | "express";
  auth?: "auto" | "clerk" | "authjs" | "custom";
  /** Write the files. Without it nothing is written. */
  apply?: boolean;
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

/** The working code for one task (setup is the whole self-hosted quickstart; setupManaged the same on Managed, not open yet) for a given framework and auth library. Generated from guides.examples. */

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

export const API_VERSION = "v1";
