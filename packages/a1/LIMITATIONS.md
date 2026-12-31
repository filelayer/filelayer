# What filelayer does not do

This is the list for `filelayer`, the 1.0 line, in its alpha releases. The
0.x library, `@filelayer/core`, has its own list in its own package.

Each entry says what is not there, so you can decide before you depend on it.
An entry goes when the limitation goes, not when the list gets long.

## Know these first

**Workspaces are kept apart by the library, not by the database.** Every call
is checked against the workspace that `resolveActor` returns, and
`npx filelayer prove_isolation` tries every way across with two real sessions.
But there is no row security per workspace. Self-hosted, your app usually
connects as the owner of Filelayer's tables, and a query you write yourself
against them sees every workspace. In Managed, row security keeps each project
to its own rows; workspaces inside a project are still kept apart by the
library. Take the user, the workspace and the role from the session, never from
the URL, the body or a header. Code that reads your Postgres or your bucket
directly skips these checks, and keeping the bucket private is up to you.

**The audit trail has no seal.** There is no hash chain or signature over the
events. In Managed, the app's database role can add events and can never change
them. It can delete events older than the project's audit window, which the app
sets and Managed keeps between 30 and 90 days, so never an event less than 30
days old; a shorter window takes effect within 7 days. Self-hosted, your app usually connects as the owner of
Filelayer's tables, and that role can change or delete audit events; a backup
restored over the database replaces them.

**Admins do not read other members' private files unless you say so.** A
private file is its uploader's: `adminPrivateAccess` is `none` by default, and
admins and owners see someone else's private file only once you set it to
`read`.

**This is a pre-release.** Until 1.0.0, any alpha may change an operation, a
setting, an error code, the schema or a format; CHANGELOG.md says what changed
and what to do. `migrate()` updates the schema in place.

## Sharing

- A file is shared by link, with its workspace, or publicly. Sharing with
  specific people is not in this version.
- A link's download limit counts every GET. A mail or chat service that opens
  links to check them uses a download, and a link with `maxDownloads: 1` can be
  used up before the person opens it. HEAD does not count.
- A signed download URL keeps working for `downloadUrlLifetime` (60 seconds by
  default) after it was issued, even if the file is trashed or the link is
  revoked in that time. Self-hosted with `delivery: "proxy"`, links,
  `files.content` and public files are streamed by the handler and checked on
  every request, so a revoked link stops on the next one, a Range included.
  A public file is the exception: without `fileAccess` it is sent with
  `public, max-age=300`, and a browser or a cache in front of the app can
  serve its copy for up to 5 minutes after it is made private or trashed.
  With proxy the bytes go through your app, and every GET of a link counts as a
  download, each Range request of a video player too. A `files.downloadUrl`
  URL still keeps its lifetime. Managed's content domain does not check
  revocations: its URLs live `downloadUrlLifetime`, at most 5 minutes.
- Changing a file to private from workspace or public revokes its links,
  unless `files.setAccess` is given `revokeLinks: false`. Setting private on a
  file already private, or making a file workspace or public, keeps them,
  unless it is given `revokeLinks: true`. A revoked link is refused from its next request,
  but a download URL already issued through it keeps working for
  `downloadUrlLifetime`, as above (at most 5 minutes in Managed). A link made
  after the file was made private opens: revoking is what that call did, not
  a rule on the file.
- Removing someone from a workspace does not revoke the links they made. Those
  keep opening until they expire, reach their download limit or are revoked.

## Your own rule per file (fileAccess)

- Self-hosted only. With an API key (Managed), `filelayer()` refuses the
  option rather than run without it.
- It only takes access away. It cannot give access that Filelayer's rules do
  not, and it is not a way to share with specific people.
- A signed download URL issued while the rule allowed keeps working for
  `downloadUrlLifetime` (60 seconds by default), even if the rule would refuse
  by then.
- No cache: it is asked on every access, and for every row of every page of
  `files.list`. A page can come back shorter than `limit`, or empty with a
  `nextCursor`; keep going until `nextCursor` is null.
- How long your rule takes shows in the response time, up to
  `fileAccessTimeoutMs`, but only to someone who already passes Filelayer's
  own rules for that file.
- A refusal is recorded for a single file, a share link and a server call. A
  row left out of a listing and a refused public file are not recorded, as no
  listing row and no public read is.
- Uploads, an upload's status, revoking a link and the audit trail do not ask
  it: there is no file yet, or the call only takes access away, or it shows
  events and never a file's bytes or name.

## Files

- Uploads are not scanned for malware.
- A file name is a label, kept as the uploader sent it. Uploads refuse
  invisible formatting characters that make a name display as another (the
  list is in the reference, FileName), but a name can still hold characters
  that look like others (homoglyphs) and characters that most screens do not
  show and that can make two names look the same: the joiners (U+200C,
  U+200D), the soft hyphen (U+00AD), U+180E, U+2065 and the variation
  selectors. Escape a name when you display it, and decide nothing from how
  it looks. A file uploaded before 1.0.0-alpha.7 keeps the name it was given,
  which may hold one of the characters refused now, and its downloads carry
  that name as stored.
- The FileName pattern in `openapi.yaml` and the spec names the tag
  characters as `\u{e0000}-\u{e007f}`, which only a Unicode-aware regular
  expression engine (the `u` flag in JavaScript) reads. A client generated
  from `openapi.yaml` by a tool that compiles patterns without it may fail to
  compile this one or check it wrongly; the package itself always uses `u`.
- The content type is the one the uploader declares. `allowedContentTypes`
  checks that declaration, not the bytes. Downloads served by the handler
  (delivery `"proxy"`, disk storage and the `r2()` binding) are sent with
  `X-Content-Type-Options: nosniff` and a sandbox policy, and so are downloads
  from Managed's content domain. Self-hosted with `delivery: "redirect"`, the
  default when the storage signs, the bucket serves the bytes at a signed URL,
  and S3 cannot be asked to add that header (Supabase Storage included,
  measured 29 December 2026): the signature fixes the content type and the
  disposition, not nosniff. Use `delivery: "proxy"` if you need
  it, or add the header at a CDN in front of the bucket.
- The mounted handler sends no CORS headers, so a page on another origin
  cannot read what it answers. A CORS layer the app puts in front of the
  handler can undo this: one that echoes any origin with credentials lets
  every site read every answer. Filelayer does not detect it.
- Without CORS headers a page on another origin cannot read an answer, but it
  can still make the browser ask for a file's content URL: in an image, which
  loads without the user doing anything, or in a link the user follows.
  Whether the user's cookies go with it depends on the app's session cookie.
  With `SameSite=None` they go with both: the other site can show the user
  their own image and tell whether it loaded, so whether the file exists and
  the user may see it. With `SameSite=Lax` they go only with
  a link the user follows, which opens the file as that user, as any link to
  the app does. With `SameSite=Strict` they go with neither. In no case can
  the other site read the bytes. Set the attribute explicitly: not every
  browser treats a cookie that does not say as `Lax`.
- Filelayer keeps no backup copy of the files, self-hosted or in Managed. Keep
  your own copy of any file you cannot afford to lose.
- Self-hosted, purges, expiries and orphan cleanup happen only when `jobs.run`
  runs: by itself after requests at most every ten minutes, or, with
  `migrations: 'deploy'`, when you call it. A short-lived process, such as a
  serverless function, may never run them: call `jobs.run` on a schedule. A backup of your database keeps the
  names of files purged after it was taken.
- Two clocks decide time. The database's decides when a link, an upload,
  the trash and a retention hold end. The clock of the server that signs them
  decides when a signed URL (a download, an upload's PUT) and the handler's
  own tokens stop working: keep that server's clock synchronized.

## Storage

- `s3()` is tested once a day against a real Cloudflare R2 bucket, since 18
  December 2026. It has not been tested against AWS S3 or Backblaze B2 in this
  package. Supabase Storage (its S3 endpoint, `/storage/v1/s3`) has been tried
  only against a local `supabase start` (24 December 2026, the conformance
  tests passed), not against a hosted Supabase project.
- Some self-hosted S3-compatible servers (MinIO and some of its forks) accept
  an unsigned copy header on an upload URL, which lets an uploader copy another
  object into their own upload. Filelayer tests the storage before the first
  upload in each process and refuses uploads to a store that copies
  (`storage_unsafe`); `npx filelayer check` tells you if yours is one.
- `npx filelayer check` warns of a bucket that serves or lists objects to a
  request with no credentials, a CORS rule that lets any origin do more than
  a signed upload needs, an AWS
  public access block that is off, and versions kept with no rule that
  expires them. It reads only what the app's own keys and no keys can read:
  it does not see an R2 bucket's r2.dev URL or custom domain, the AWS
  account's own public access block, or a bucket policy that opens part of
  the bucket. A setting the keys may not read is reported as not checked.
  It finds a wildcard among a CORS rule's allowed headers by asking for one
  header made up for the check, `x-amz-meta-filelayer-check`: a wildcard that
  header does not match, such as `x-app-*`, is not seen. Which CORS rules it
  reports as information and which as a warning has been tested against a
  stand-in that answers as the S3 documentation describes, not against AWS S3
  or R2. One possible difference, a service that sends
  `access-control-allow-credentials` for a rule open to every origin, would
  make the upload-only rule a warning instead of information: one warning too
  many, not one too few.
- Uploads skip your server only with a store that signs URLs (`s3()`, and
  Filelayer Managed). With `r2()` (the Worker binding), `disk()` or `memory()`
  the browser sends every upload's bytes to your mounted handler, which writes
  them to the store, so they count against your server's or Worker's
  bandwidth, time and request-size limits. Until 1.0.0-alpha.6 the README,
  llms.txt and the reference stated the signing store's case as if it held for
  every store.
- With a store that cannot sign (`disk()`, `r2()`), each upload PUT writes an
  object of its own and then records it. A PUT stopped between the two, for
  example by the process ending, leaves an object named like the file's key
  followed by `.recv-` and 24 hexadecimal characters, which nothing removes:
  `jobs.run` does not look for them. One is safe to delete once its upload has
  completed, been aborted or expired, unless `filelayer.file_version.storage_key`
  names it.
- With `s3()`, moving a file's bytes has no time limit: the upload's bytes
  that the app sends on to the store, and a download's bytes read from it.
  Every other call to the store is limited to 10 seconds (completing an
  upload from your own code, to 120), and in a request to the mounted
  handler all of them together to 20. So through the handler, completing an
  upload has what is left of the 20 seconds, not 120: a store slower than that
  makes it `storage_unavailable`, and repeating the call completes the upload,
  whether or not the store had finished it. A store that stalls in the
  middle of a file's bytes holds that request, and the connection it reads
  or writes on, until the store or the client gives up. A limit on a transfer that stops making progress is
  not built yet. `r2()`, the Worker binding, sets no time limit of its own on
  any call.

## Setting up (`npx filelayer init`)

- In an Express app, init edits the file that calls `express()` only when it
  is TypeScript (`.ts` or `.mts`), is not CommonJS, creates the app with a
  plain `const app = express()`, sets up any session middleware on single
  lines and, with Clerk, already uses `clerkMiddleware()`. Otherwise, a
  JavaScript entry included, it changes nothing there and prints the import
  and the `app.use(fl.options.mount, fl.handlers.express)` line to add after
  the session middleware.

## Leaving (`npx filelayer export`)

- Self-hosted only. On Managed it does not run; Managed's export is not
  built.
- CLI only. It is not an MCP tool, and `npx filelayer mcp` refuses it even
  when it is named, because it writes the files and data of every user to
  disk.
- Not incremental and not resumable: an export cut short is run again, into
  a new folder. It writes only to a folder that does not exist or is empty.
- It copies every object, so it needs room for all of them on the machine
  that runs it, and it reads them one at a time.
- It exports each file's current version only, and only ready files unless
  `--includeTrashed`; older versions and purged files are not exported.
- No link secret is exported, so a share link cannot be moved to another
  system: the export lists the links (expiry, download count, revoked), not
  a way to open them.
- It deletes nothing. What to delete afterwards (the schema, the objects
  under `w/` and `filelayer-probe/`, unfinished multipart uploads) is in its
  answer, and only once every object was exported.

## Managed

- A project's region (`eu` or `us`) is chosen when it is created and cannot be
  changed later. The project's files, with their names, metadata, permissions
  and audit records, are stored there; some data of every project is stored in
  the EU (https://filelayer.dev/managed/dpa, clause 6).
- https://filelayer.dev/pricing says whether sign-ups are open.
- `npx filelayer dashboard` only reads. Creating and revoking keys and the
  spend limit stay in the CLI and in MCP. Its page opens with a link the
  terminal prints, which works once and within 60 seconds; reloading the page
  ends its session, and Enter in the terminal prints a new link. It closes
  after an hour without use.
