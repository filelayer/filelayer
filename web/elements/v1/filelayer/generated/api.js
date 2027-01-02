// Generated from spec/filelayer.yaml (sha256 948b2716b2eab360). Do not edit: change the spec and run npm run generate.
// The types of the API, the settings, the errors and the route table.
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
};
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
};
export const GLOBAL_ERRORS = ["invalid_argument", "unauthenticated", "not_found", "settings_not_registered", "rate_limited", "internal", "storage_unavailable", "actor_role_missing", "cross_site_request"];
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
    }
};
export const API_VERSION = "v1";
