---
name: filelayer
description: "Add user files to a SaaS app with filelayer: direct uploads, private files per workspace, share links, public assets, trash. Use when an app needs file uploads, downloads or sharing."
---

<!-- Generated from spec/filelayer.yaml (sha256 929520f04f3a8494). Do not edit: change the spec and run npm run generate. -->

# Filelayer

Private user files per workspace: direct uploads, listing, downloads, share links, public assets and trash, with the access check and the audit record built in. It runs in your app, on your Postgres and an S3-compatible bucket. Filelayer Managed runs the database and the storage for you, behind one API key: https://filelayer.dev/pricing says whether sign-ups are open.

## Private files per workspace in three steps

### 1. Set up

Install the package and the Postgres driver, and run init: it writes the setup for your Postgres and S3-compatible bucket. For Managed, run `npx filelayer init --managed --apply` with `--region eu` or `--region us` instead: no database or bucket to set up. https://filelayer.dev/pricing says whether sign-ups are open.

```sh
npm i filelayer@next pg
npx filelayer init
```

### 2. Say who is asking

Your Postgres, your bucket, and one function: take the user and the workspace from your session, never from the request's parameters.

```ts
// filelayer.ts (init writes it for your framework and auth library)
import { filelayer, s3 } from "filelayer";
import { Pool } from "pg";
import { getSession } from "./auth";

export const fl = filelayer({
  database: new Pool({ connectionString: process.env.DATABASE_URL }),
  storage: s3({
    endpoint: process.env.S3_ENDPOINT!,
    bucket: process.env.S3_BUCKET!,
    region: process.env.S3_REGION ?? "auto",
    accessKeyId: process.env.S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  }),
  publicUrl: process.env.FILELAYER_PUBLIC_URL,
  resolveActor: async (request) => {
    const session = await getSession(request);
    return session && { user: session.userId, workspace: session.orgId, role: session.role };
  },
  settings: { maxUploadBytes: 100 * 1024 * 1024, linkLifetimeMax: "7d" },
});
```

### 3. Use it

The browser uploads straight to the bucket when the store signs URLs (s3(), and Filelayer Managed), and through the app's mounted handler when it does not (the r2() binding, disk(), memory()). A new file is private, seen only by its uploader, unless it is uploaded with access "workspace" (every member of the workspace) or the project sets defaultAccess to workspace. The server lists, shares and trashes.

```ts
// browser
import { createClient } from "filelayer/client";
const files = createClient();
const file = await files.upload(input.files[0], { access: "workspace" }); // without access: private

// server
const actor = await fl.actor(request);
const page = await fl.files.list({ actor });
const link = await fl.shares.link(file.id, { actor, expiresIn: "7d", maxDownloads: 3 });
await fl.files.delete(file.id, { actor });   // to the trash, recorded
```

## Rules

- Mount the handler that init wrote. Do not write upload, download or share routes of your own.
- resolveActor reads the user and the workspace from the session. A workspace id taken from the URL, the body or a header is the hole this product exists to close.
- resolveActor returns the user's role in that workspace from your own membership records, or null when they are not a member. Never a default role: an actor without role is refused.
- Avatars, logos and other public assets: set allowPublic and upload with access public; use the file's publicUrl. Everything else stays private or workspace.
- Every limit is a setting: the largest upload, the content types, how long a link may live, who may share, how long the trash keeps a file. Set it; do not check it in your own code in front of the handler.
- On Managed, ask the person whether the project's files go in the EU or the US. It cannot be changed later. Do not choose for them: `--region eu` in the examples is an example.
- This version shares a file by link, with its workspace or publicly. Sharing with specific people is not in this version; do not build it around the API with your own lists.
- A file of another workspace answers 404. A member who may see a file and not act on it answers 403. Do not rewrite either.
- Never read, store or forward the file's bytes in your server. Uploads go to storage; downloads are a signed URL.
- Run `npx filelayer check` after wiring it and `npx filelayer prove_isolation` before shipping. They answer what reading the package's source would.

## Roles

| Role | read | upload | trash | share | manageShares |
|---|---|---|---|---|---|
| viewer | visible | no | no | no | no |
| member | visible | yes | own | own; visible when linkSharing is members | own |
| admin | visible | yes | visible | visible | visible |
| owner | visible | yes | visible | visible | visible |

"own" is the files the actor uploaded; "visible" the files the actor can read. admin and owner allow the same on files. owner is there for apps whose own roles have one.

Roles from Clerk: `org:admin` is admin, `org:member` is member. The Clerk setup init writes maps Clerk's two default organization roles, org:admin and org:member, to admin and member. It generates no viewer and no owner, because no default Clerk role means either: map a custom Clerk role to them ("org:viewer": "viewer"). A Clerk role that is not in the map gets role null, no access. The Auth.js and custom setups return the role your own records hold, any of the four.

## Operations

- `uploads.create` (`POST /uploads`): Start an upload. The answer carries what the browser sends: put, one PUT, or parts, the requests for the first parts of a multipart upload. With a store that signs URLs (s3(), and Filelayer Managed) they are signed requests to the bucket, and the app's server never receives the bytes; with one that does not (the r2() binding, disk(), memory()) they go to the app's mounted handler, which writes the bytes to the store. Server: `await fl.uploads.create({ actor, name: "contract.pdf", size: 48213, contentType: "application/pdf" })`
- `uploads.get` (`GET /uploads/{uploadId}`): The state of an upload and, for a multipart upload, which parts storage already holds. This is how a client resumes. Server: `await fl.uploads.get("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor })`
- `uploads.signParts` (`POST /uploads/{uploadId}/parts`): Signed requests for parts of a multipart upload. Call it for the parts still missing; signed requests expire after 15 minutes and can be asked for again. Server: `await fl.uploads.signParts("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor, partNumbers: [3] })`
- `uploads.complete` (`POST /uploads/{uploadId}/complete`): Finish an upload. Filelayer asks storage what arrived, checks it against what was declared, and only then makes the file readable. Server: `await fl.uploads.complete("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor })`
- `uploads.abort` (`DELETE /uploads/{uploadId}`): Give up an upload. The parts already sent are removed and the file never appears; its name and who made it are not kept (if the store refuses to delete the parts, jobs.run removes them later). Server: `await fl.uploads.abort("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor })`
- `files.list` (`GET /files`): The files of the actor's workspace that the actor may read, newest first. Filelayer's permission filter is part of the query, never applied afterwards. With fileAccess set, it is asked for every row of the page and a refused row is left out, so a page can be shorter than limit, or empty with a nextCursor; keep going until nextCursor is null. Server: `await fl.files.list({ actor, limit: 2 })`
- `files.get` (`GET /files/{fileId}`): One file's metadata. Server: `await fl.files.get("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })`
- `files.downloadUrl` (`POST /files/{fileId}/download-url`): A short-lived URL that downloads the file. For server code that hands a link to a signed-in user. Server: `await fl.files.downloadUrl("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })`
- `files.content` (`GET /files/{fileId}/content`): The file's bytes, for a browser that is signed in to the app. Answers a redirect to a signed URL, or the bytes themselves when delivery is proxy. Range requests work in both.
- `files.delete` (`DELETE /files/{fileId}`): Move a file to the trash. It stops being listed and readable at once, its links stop working, and its bytes are removed after trashRetention. Server: `await fl.files.delete("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })`
- `files.restore` (`POST /files/{fileId}/restore`): Bring a file back from the trash, as it was, until its purgeAfter time. Server: `await fl.files.restore("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })`
- `files.setAccess` (`PUT /files/{fileId}/access`): Change who may read a file. Making it public needs allowPublic and returns its publicUrl; taking it back stops serving it on the next request. When the handler streams the bytes (delivery proxy, disk(), memory(), the r2() binding), a copy cached as public, max-age=300 (without fileAccess) can still be served for up to 5 minutes; with the default redirect on a store that signs, the handler answers 302 private, no-store, and a signed URL already issued keeps working for downloadUrlLifetime. Changing a file to private from workspace or public revokes its links, unless revokeLinks is false; a file already private keeps its links, and revokeLinks set to true revokes them on any call. A revoked link is refused from its next request, but a download URL already issued through it keeps working for downloadUrlLifetime, at most 5 minutes in Managed. The answer says how many of the file's links are still open (openLinks). Server: `await fl.files.setAccess("file_01jdz3v8k7t5a0q2f8x9z3e4dh", { actor, access: "public" })`
- `public.content` (`GET /p/{fileId}/{name}`): The bytes of a public file, to anyone, at a URL that does not expire. Range works. In managed, by a redirect to a short-lived URL on the project's content domain; self-hosted, by the handler, or by a redirect to a signed URL when the storage signs (S3 or R2).
- `shares.link` (`POST /files/{fileId}/shares`): Create a link that downloads the file without signing in, until it expires, is revoked or reaches its download limit. Server: `await fl.shares.link("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor, expiresIn: "7d", maxDownloads: 3 })`
- `shares.list` (`GET /files/{fileId}/shares`): The shares of a file, without their secrets. Server: `await fl.shares.list("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })`
- `shares.revoke` (`DELETE /shares/{shareId}`): Revoke a share. A link stops working on the very next request. Server: `await fl.shares.revoke("shr_01jdz3v8k6s4z9p1e7w8y2d3cg", { actor })`
- `links.content` (`GET /l/{secret}`): What a share link serves, to anyone holding it. A redirect to a signed URL, or the bytes; Range works. Each GET counts as one download.
- `audit.list` (`GET /audit`): The audit trail of the actor's workspace, newest first: the allowed and refused calls on its files, shares and uploads, as the audit rule says (a refused link about once per link and reason an hour). No file names or contents, only ids. Server: `await fl.audit.list({ actor, fileId: "file_01jdz3v8k5r3y8n0d6v7x1c2bf", decision: "deny", limit: 1 })`
- `audit.export` (`GET /audit/export`): The whole project's audit trail, every workspace, oldest first, as NDJSON (one AuditExportEvent per line). For the app's server: a scheduled job that ships it to a log store such as Datadog or Splunk.
- `diagnostics.request` (`GET /requests/{requestId}`): What happened to one request of this project in the last 7 days, by the requestId of its answer. The operation, status, error code, region and time; never its body nor who made it.
- `auth.deviceStart` (`POST /auth/device`): Start signing in (or signing up) from a terminal or an agent. Show the person verificationUri and userCode; they confirm their email there and approve.
- `auth.deviceToken` (`POST /auth/device/token`): Ask whether the person approved; once they have, get the account token. Call it every interval seconds.
- `auth.logout` (`POST /auth/logout`): Revoke the account token making the call.
- `auth.sessions` (`GET /auth/sessions`): The account tokens alive for this account, with what asked for each and when it was last used.
- `auth.revokeSession` (`DELETE /auth/sessions/{sessionId}`): Revoke one account token, such as one on a lost laptop. It fails on its next call.
- `projects.create` (`POST /projects`): Create a project. A test project (the default) gets fl_test_ keys and does not count toward the plan's projects; an account has up to 20 of them.
- `projects.list` (`GET /projects`): The account's projects.
- `projects.rename` (`PATCH /projects/{projectId}`): Rename a project. Only the name changes; its id, region, environment and keys stay as they are.
- `keys.create` (`POST /projects/{projectId}/keys`): Create an API key for a project. The whole key is in this answer only; put it in FILELAYER_API_KEY. Its prefix is the project's environment.
- `keys.list` (`GET /projects/{projectId}/keys`): The project's keys, without the keys themselves.
- `keys.revoke` (`DELETE /keys/{keyId}`): Revoke an API key. It is refused from the very next request.
- `account.plan` (`GET /account/plan`): The account's plan, its limits and what each project used this period.
- `account.setSpendLimit` (`PUT /account/plan/spend-limit`): Set the account's spend limit, the most a period may cost beyond the plan's price, in cents. At the limit, a call that would cost more is refused with plan_limit_reached, uploads included; listing and deleting files go on; downloads with the project's key (files.content, files.downloadUrl) go on until downloadsAfterLimit is used; share links and public files stop. With a limit of 0, all of this happens at the plan's included units. Nothing is deleted.
- `account.usageHistory` (`GET /account/usage`): The account's use in the periods that have ended, newest first, as units and downloads after the limit. The current period, with its limits and spend, is in account.plan.
- `account.requestDeletion` (`POST /account/deletion`): Ask for the account and its content to be deleted. The request is valid once it is confirmed from the account's email address. Managed mails a link to that address, and only whoever reads that email can confirm, so an agent cannot complete a deletion. The account and its customer content (its projects, their files and their records) are deleted from active systems within 30 calendar days of requestedOn, the day it was confirmed, without waiting for an export period to end. What the law requires Managed to keep, such as invoices, stays for the periods its privacy notice gives. Until it is deleted the account works and its data can be exported, but the deletion can come on any day within those 30, and after it the content can no longer be exported. Asking again before the confirmation mails a new link; after it, the answer is the same and no date moves.

## Storage (self-hosted)

Self-hosted. Where the bytes are kept. s3(options) for any S3-compatible bucket (R2; AWS S3, which has not been tested with this package: see LIMITATIONS.md; or a self-hosted server that refuses unsigned copy headers: see the caution in storage); r2(binding) for an R2 bucket bound to a Cloudflare Worker; disk(root) for one server's disk.

```ts
import { s3 } from "filelayer";

const storage = s3({
  endpoint: process.env.S3_ENDPOINT!,
  bucket: process.env.S3_BUCKET!,
  region: process.env.S3_REGION ?? "auto",     // "auto" for R2
  accessKeyId: process.env.S3_ACCESS_KEY_ID!,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  pathStyle: true,                             // the default; false for <bucket>.host
});
```

s3() options:

| Option | Required | What it is |
|---|---|---|
| `endpoint` | yes | The service's endpoint: https://<account>.r2.cloudflarestorage.com, https://s3.eu-central-1.amazonaws.com. Never the bucket: the bucket goes in bucket. A path only where the service is served under one, such as Supabase Storage's https://<project>.supabase.co/storage/v1/s3, and then with pathStyle true (the default). |
| `bucket` | yes |  |
| `region` | yes | auto for R2; the bucket's region elsewhere. |
| `accessKeyId` | yes |  |
| `secretAccessKey` | yes |  |
| `sessionToken` | no | For temporary credentials. |
| `pathStyle` | no, default `true` | https://host/<bucket>/<key>, which R2 and MinIO use. false for https://<bucket>.host/<key>. (Named pathStyle, not forcePathStyle as in the AWS SDK.) |
| `provider` | no | What the file's storage location records. Default: r2 for an R2 endpoint, otherwise s3. |
| `prefix` | no | Put every object under this prefix, for a bucket shared with other uses. |

**Some S3-compatible servers are refused.** With `s3()`, the browser sends the bytes straight to
the storage. On a server with the flaw known as
[PickBucket](https://act.security/resources/pickbucket-s3-vulnerability), an upload URL can be
used to copy any object your key can read. Filelayer tests the storage before the first upload,
with two objects under `filelayer-probe/` that it removes, and answers `storage_unsafe` on such
a server. Only `x-amz-copy-source` is tested, and only with `s3()`: an adapter of your own is
not, unless it has `copiesOnUnsignedHeader()`. Fix the server, or put a proxy in front that
removes any `x-amz-*` header that is not signed, or refuses the request with a 403 and an S3
error body whose code is `AccessDenied`. Give Filelayer a key that can reach only its own
bucket. `disk()` and `r2()` are not affected.

`s3()` signs every request and every presigned URL with AWS Signature Version 4
(AWS4-HMAC-SHA256); there is no Signature Version 2 path.

## When something fails

Errors are `{ error: { code, message, fix } }`. Branch on `code` only. `npx filelayer explain_error <code>` says what to change.

| Code | Status | Retry | Meaning | Fix |
|---|---|---|---|---|
| `invalid_argument` | 400 | no | An argument is missing, malformed or unknown. `param` names it. | Send the argument as its type describes. Nothing was stored. |
| `bad_cursor` | 400 | no | The cursor is not one this API issued. | Start the listing again without a cursor. |
| `unauthenticated` | 401 | no | No valid API key, or resolveActor returned nothing for this request. A project key on an account operation is this too, with details.reason account_token_required; an account token on any other operation, with project_key_required. | Managed: set FILELAYER_API_KEY on the server. Mounted handler: make resolveActor return the signed-in user and workspace, or sign the user in. |
| `plan_limit_reached` | 402 | no | The account or project is at a limit of its plan, the one error for every plan limit. `details` is a PlanLimitDetails: limit (units, storage, spend, downloadsAfterLimit, projects, keys or members), used, max, and periodEnd for the limits that renew by period (units, spend, downloadsAfterLimit). Too many requests is rate_limited, not this. To a visitor of a share link or a public file it carries no details and no fix: the visitor learns nothing about the account. | On Free, move to Pro; on Pro, raise the spend limit (account_set_spend_limit), or wait until periodEnd. For projects, keys or members, remove one you no longer use. account_plan shows the plan, its limits and what was used. |
| `public_access_disabled` | 403 | no | The file was asked to be public and the project does not allow public files. | Set allowPublic to true in the settings if this app serves public assets, or use access private or workspace. |
| `cross_site_request` | 403 | no | A browser sent this change from a page whose origin is not allowed: the mounted handler takes changes only from the app's own origins. `details.origin` is the origin received; the allowed ones go to the server's log. The mounted handler sends no CORS headers: no Access-Control-Allow-Origin or Access-Control-Allow-Credentials on any answer, OPTIONS included, so a page on another origin cannot read what it answers, with or without credentials. Reads are not refused by origin; a change from a page on another origin is refused with cross_site_request. | If the page is the app's own (www or without, a preview URL, localhost), add its origin to allowedOrigins (or FILELAYER_ALLOWED_ORIGINS). A server calling the handler sends no Origin header and is not affected. |
| `config_allowed_origins` | at startup | no | An entry of allowedOrigins is not an https origin (http only for localhost, 127.0.0.1 and [::1]): it has a path, a query or a fragment, or is not a URL. | List origins only, such as https://www.example.com or http://localhost:3000. |
| `forbidden` | 403 | no | The actor can see this and may not do this to it. `details.reason` is role_too_low or not_owner. Managed: trial_account when an account that has not said who accepts its terms, and for which company, asks for a live project or a live key. | Use an actor whose role allows it, or change linkSharing or adminPrivateAccess if the rule itself is wrong for the app. For trial_account: run npx filelayer login and fill in who accepts and for which company on the sign-in page, or use a test project, which needs neither. |
| `not_found` | 404 | no | It does not exist, or this actor may not see it. The two are not told apart. | Check the id and the actor's workspace. A file of another workspace always answers this. |
| `idempotency_key_reused` | 409 | no | This Idempotency-Key was already used with different input. | Use a new key for a new request. |
| `upload_incomplete` | 409 | yes | The storage does not hold every byte yet. `details.missingParts` lists the part numbers. | Send the missing parts (uploads.signParts), then complete again. |
| `upload_size_mismatch` | 409 | no | What arrived is not the size that was declared. | Abort and create the upload again with the real size. |
| `upload_closed` | 409 | no | The upload is already completed or aborted. | Completed: use the file. Aborted: create a new upload. |
| `retention_hold` | 409 | no | The file is under retention and cannot be trashed until `details.retainUntil`. | Wait, or lift the hold. |
| `settings_not_registered` | 409 | no | The service holds no settings for this project: it is new, or its settings were not registered after a change. Nothing was done. | The SDK registers the settings declared in code (settings.register) and repeats the call once, on its own. Calling the API directly: send the settings with PUT /v1/settings/sha256-<hex> first, then repeat the request with that value in Filelayer-Settings-Hash. |
| `upload_expired` | 410 | no | The upload was not completed in time and its parts were removed. | Create a new upload. |
| `upload_lost` | 410 | no | Storage no longer holds this upload: it was removed outside Filelayer before it was completed. | Create a new upload. If it keeps happening, check for a bucket lifecycle rule that aborts incomplete multipart uploads. |
| `payload_too_large` | 413 | no | The declared size is over maxUploadBytes. `details.limit` is the limit. | Raise maxUploadBytes in the settings, or send a smaller file. |
| `unsupported_media_type` | 415 | no | The declared content type is not in allowedContentTypes. | Add the type to allowedContentTypes, or declare a type that is allowed. |
| `range_not_satisfiable` | 416 | no | The Range header asks for bytes the file does not have. | Ask for a range inside the file's size. |
| `authorization_pending` | 400 | yes | The person has not approved the device yet (RFC 8628). | Call auth.deviceToken again after interval seconds. |
| `slow_down` | 400 | yes | Asked before interval had passed (RFC 8628). `details.interval` is the new interval, 5 seconds longer. | Wait details.interval seconds between calls from now on. |
| `expired_token` | 400 | no | The device code expired (10 minutes) or was already used (RFC 8628). | Start again with auth.deviceStart. |
| `access_denied` | 400 | no | The person declined the device on the approval page (RFC 8628). | Start again with auth.deviceStart if it was a mistake. |
| `rate_limited` | 429 | yes | Too many requests. Retry-After says when. | Wait for Retry-After and repeat the same request. |
| `internal` | 500 | yes | A fault on our side. Nothing about the request is wrong. | Repeat the request. Report `requestId` if it keeps happening. |
| `storage_unavailable` | 503 | yes | The storage did not answer. | Repeat the request. Self-hosted: run `filelayer check` to test the bucket and its credentials. |
| `storage_unsafe` | 500 | no | The storage acts on an unsigned x-amz-copy-source header, so an upload URL could be used to copy another file into the upload. No upload is accepted on it. | Update the storage server to a version that refuses unsigned x-amz-* headers, or put a proxy in front of it that removes them, or that refuses the request with a 403 and an S3 AccessDenied error in XML. `filelayer check` says whether it is still affected. |
| `config_api_key` | on each call | no | The API key is not a Filelayer key: the prefix, the length or the checksum is wrong. Nothing was sent. | Copy the whole key again from where you got it, into FILELAYER_API_KEY or apiKey. It starts with fl_live_ or fl_test_ and is 46 characters long. |
| `config_api_url` | on each call | no | apiUrl (or FILELAYER_API_URL) is not an https URL. The key would travel over it. | Leave apiUrl unset for https://api.filelayer.dev, or give an https URL. Plain http only for localhost, 127.0.0.1 and [::1]. |
| `config_no_backend` | on each call | no | Neither an API key nor a database and storage were given. | Set FILELAYER_API_KEY (managed), or pass `database` and `storage` (self-hosted). |
| `actor_role_missing` | 500 | no | resolveActor answered an actor without role. | Return role from resolveActor: the user's role in that workspace from your own membership records, or null when they are not a member of it. Never a default value. |
| `config_no_resolve_actor` | at startup | no | The handler was mounted without resolveActor. | Pass resolveActor: a function from the request to { user, workspace, role } or null. |
| `config_public_url` | at startup | no | Share links, public files and uploads through the handler need the public address of the app, and it is missing or not an http(s) URL. | Set publicUrl (or FILELAYER_PUBLIC_URL) to the http(s) URL people reach the app at, with no query or fragment. It is never taken from the request. |
