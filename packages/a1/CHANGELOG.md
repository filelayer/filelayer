# Changelog

From 1.0.0, `filelayer` follows semantic versioning: a change that breaks
what 1.0.0 gives comes only in 2.0.0. The README's Stability section says what
that covers. The 1.0.0 alphas before it, published under the `next` dist-tag,
could change an operation, a setting, an error code or a format; their entries
below say what to change.

## 1.0.0 (3 January 2027)

Filelayer is an open source TypeScript library for the files your users upload to a SaaS app. It runs inside your app, on the Postgres you already use and an S3 compatible bucket, or on Filelayer Managed, the hosted version with the same API. Every file belongs to a workspace and a file from another workspace answers 404, share links can expire, have a download limit and be revoked one by one, and it keeps an audit trail. 1.0.0 is the first stable release: from this version the API follows semantic versioning, so a change that breaks it means 2.0.0.

Since 1.0.0-alpha.6:

- Breaking: a signed download URL lives 10 seconds by default, down from 60,
  so a URL handed out just before a link is revoked or a file is trashed
  stops sooner. `downloadUrlLifetime` still sets it. The handler checks its
  own URLs when a request arrives: a download that started inside the
  lifetime runs to its end, however long it takes, and a request that
  arrives after it answers 404, a Range request to resume included. What to
  change: nothing for a link or a button that opens the URL at once; for a
  video or audio player that seeks with Range requests, or anything that
  stores the URL and opens it later, set `downloadUrlLifetime` longer. In
  Filelayer Managed the new default applies only once the Managed server is
  updated to this version; until then a download URL there lives 60 seconds,
  unless the app sets `downloadUrlLifetime`.
- Breaking: a `/_get/` or `/_put/` URL in format f1, the signed but readable
  format that the alphas up to 1.0.0-alpha.3.1 issued, answers 404. The
  alphas still opened one, for URLs in flight across an upgrade; no release
  has issued one since 1.0.0-alpha.4, which issues f2. What to change: ask
  for a new URL.
- Breaking: `uploads.create` refuses a `name` with an invisible formatting
  character, with the same `400 invalid_argument` (`param: "body.name"`) as a
  slash or a control character. Refused: bidirectional marks and overrides
  (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069), zero-width and
  invisible characters (U+200B, U+2060-U+2064, U+FEFF), interlinear
  annotation (U+FFF9-U+FFFB) and tags (U+E0000-U+E007F). A name such as
  `invoice` + U+202E + `fdp.exe` displayed as `invoiceexe.pdf`. Joiners
  (U+200C, U+200D) and variation selectors are allowed: Persian, Indic
  scripts and emoji need them. What to change: remove those characters from a
  name before the upload, or show the user the error.
- Breaking: `prove_isolation` called by an agent, through MCP, sends the two
  sessions only to this machine (`localhost`, a name under `.localhost`,
  `127.0.0.0/8`, `[::1]`) or to an origin named in `FILELAYER_PROVE_ORIGINS`
  in the MCP server's environment, and answers `invalid_argument`
  (`param: "baseUrl"`) for any other, before sending anything. No call can
  name the origin itself. At the CLI and through MCP, every request that
  carries a session goes to `baseUrl`'s origin: `mount` is a path that starts
  with one `/`, and one such as `@evil.example` is `invalid_argument`
  (`param: "mount"`). The upload of the test file's bytes goes to the URL the
  app answers, with no session. In
  1.0.0-alpha.6 an instruction injected into the agent could change `baseUrl`,
  or set `mount` to `@` and a host, and send two users' sessions to a host of
  its own. What to change: to run it from an agent against a deployed app, add
  that origin to `FILELAYER_PROVE_ORIGINS` in the MCP client's settings for
  the server. `npx filelayer prove_isolation` in a terminal still sends them
  to any `--baseUrl`.
- `npx filelayer init --apply` writes only inside the project's folder. In
  1.0.0-alpha.6, a `package.json` whose `main` was `../outside.ts` or an
  absolute path made it edit that file, outside the project, if it called
  `express()`; a link inside the project that led out of it (the entry, a
  folder such as `src`, or a dangling link) was followed too. init now skips
  such an entry, and says of any file it would have written through such a
  path that it did not write it. Nothing to change.
- `keys create` and `init --managed --apply` tighten an existing `.env` (or
  the `envFile` given) to the owner's read and write bits when they write the
  key into it, and the answer's new `permissions` field says from what to
  what, such as `0644` to `0600`; `init` also prints it first. In
  1.0.0-alpha.6 an existing file kept its mode, so a `.env` others could read
  held the key readable by them. A file it creates was already `0600`.
  Nothing to change.
- With a store that cannot sign (`memory()`, `disk()`, `r2()`), a part of a
  multipart upload that arrives after the upload was completed or aborted is
  `409 upload_closed` and leaves nothing in the store. In 1.0.0-alpha.6 such a
  part answered 200 and its `.part-N` object stayed for good, and so did one
  that landed while `uploads.complete` was between deleting the parts and
  marking the upload completed: complete now deletes them after. The
  completed file's bytes were never affected. Nothing to change.
- Breaking: `COPY_PROBE_PREFIX` is no longer exported from `filelayer`. It
  was the folder name `filelayer check` and the S3 store use for their probe,
  and not meant as API; it stays `filelayer-probe/` in the bucket. What to
  change: write the string if you need it.
- An error code the SDK does not know, because a later version of the API
  added it, keeps the answer's HTTP status. The error is still `internal` by
  code, now with `status` the answer's (it was always 500), `unknownCode` the
  code it carried, and `retry` true for a 5xx (as before) and, for a 4xx, only
  when every code with that status is retried. The mounted handler passes such
  a code on to the browser as it came, with its status. Against Managed, the
  server SDK used to name such a code after its status when that status has
  one code only (a 404 became `not_found`, a 503 `storage_unavailable`); it
  is `internal` now, as in the browser client. An answer with no code, such
  as a HEAD's, is still named after its status. So code that branches on `status` handles a newer server's codes,
  which is what makes a new error code with a status an operation already
  gives a minor change from 1.0.
- Files already stored keep their names. Answers now describe a name with
  `StoredFileName`, which is `FileName` without the new refusals, so a file
  uploaded before this release still lists, reads and downloads.
- Links, uploads and the trash expire by the database's clock. In
  1.0.0-alpha.6 and earlier, a trashed file's `purgeAfter`, a link's
  `expiresAt` and an upload's `expiresAt` were set from the app server's
  clock, and a link's `active` in `shares.list` and an upload's `expired`
  state were read against it, while the purge, the trash listing,
  `files.restore` and opening a link compared them with the database's. A
  server whose clock was off moved each by the difference: on one two days
  behind the database, a link of seven days lasted five, and one of a day had
  expired before it was made. Signed URLs and the handler's tokens still use
  the clock of the server that signs them (LIMITATIONS.md). Nothing to change.
- `files.delete` checks a retention hold on the database's clock, only in
  the statement that moves the file to the trash. In 1.0.0-alpha.6 and
  earlier it compared `retain_until` with the app server's clock, before
  that statement, so a hold your app set while a delete was on its way, or a
  server clock ahead of the database's, could let a held file into the
  trash. Nothing to change.
- A refused share link writes about one denial an hour per link and reason
  to the audit trail, as the reference says. In 1.0.0-alpha.6 and earlier,
  refusals of the same link arriving at once could write more than one. Nothing to
  change.
- `npx filelayer dashboard`: a read-only page of the Managed account, on
  127.0.0.1, with the CLI's own session. It shows the plan, this period's use,
  the projects, their keys (the visible part only, never a whole key) and the
  sessions. The terminal prints a link that works once, within 60 seconds; the
  page keeps its session in memory and sets no cookie, because Chrome sends
  a cookie for 127.0.0.1 to every port of 127.0.0.1. It refuses any Host but
  127.0.0.1 and its port, answers GET and HEAD only, and closes after an hour
  without use.
- `npx filelayer init` in a JavaScript app no longer prints Node's
  `ExperimentalWarning: stripTypeScriptTypes is an experimental feature`, on
  Node 22 and 26. In 1.0.0-alpha.6 it was the first line init printed there.
  Nothing to change.
- The browser client, run from Node 26 (a script, a test), no longer prints
  `ExperimentalWarning: localStorage is not available` when it resumes or
  starts an upload. Nothing to change.
- The README, `LIMITATIONS.md` and the `init` operation's description now say
  that in an Express app `init` mounts the handler itself only in a TypeScript
  entry with a plain `const app = express()`, and otherwise prints the two
  lines to add. The README said it wrote the route that mounts the handler,
  which an Express app with a JavaScript entry does not get.

## 1.0.0-alpha.6 (29 December 2026)

Filelayer is a TypeScript library that stores the files your app's users upload, in your own bucket or in Filelayer Managed, and decides who may open each one. This release lets a self-hosted app add its own rule for each file, adds `npx filelayer export` to copy an app's files and records out of Filelayer, and describes Managed's Pro plan: the spend limit, the account's usage, and what stops at a plan limit. It also changes a default: making a file private now revokes its links, unless `files.setAccess` is called with `revokeLinks: false`.

- Your own rule per file, self-hosted: the `fileAccess` option,
  `({ actor, action, file }) => true | false | { allow: false, reason }`, sync
  or async, with `fileAccessTimeoutMs` (100 to 10000, default 2000). It is
  asked after Filelayer's own rules allow, on every way to a file: the
  handler, the server calls, each row of `files.list`, share links and public
  files (with `actor` null). Only `true` allows. Anything else, a throw or no
  answer in time denies, with the same `not_found` as a file that does not
  exist, so it can take access away and never give it. A refusal is recorded
  in the audit trail as `app_rule`, `app_rule:<reason>`, `app_rule_error` or
  `app_rule_timeout`; the caller never sees the reason. A row left out of
  `files.list` and a refused public file are not recorded. With the option
  set, public files are served `private, no-store`. With an API key
  (Managed), `filelayer()` refuses the option. Nothing changes if you do not
  set it. `LIMITATIONS.md` says what it does not cover.

- `npx filelayer export --out <dir>`, self-hosted: writes to a folder each
  ready file's current version (`--includeTrashed` adds those in the trash):
  its record as `files.jsonl` and `files.csv`, its access, the share links
  without their secrets and the audit trail as JSONL, the bytes of each file
  at `objects/<fileId>`, and `manifest.json` with the sha256 of every file
  written, each read back. The database part is one read-only transaction at
  repeatable read. It deletes nothing; once every object is exported, its
  answer names what to delete to remove Filelayer. It is CLI only: it is not
  an MCP tool, and `npx filelayer mcp` refuses it. It does not run on
  Managed. `LIMITATIONS.md` has a section on what it does not do.

- `s3()` accepts an endpoint with the service's base path, such as Supabase
  Storage's `https://<project>.supabase.co/storage/v1/s3`: the path goes in
  front of every object's and is signed with it. Until now any path was
  refused. Only with path-style addressing (the default). A path that ends in
  the bucket's name, or any path on a Cloudflare R2 or AWS host, is still
  refused, with the endpoint to use instead: that is the bucket's URL pasted as
  the endpoint. Supabase Storage has been tried only against a local
  `supabase start` (LIMITATIONS.md).

- `account.plan` names its `limits` as `PlanLimitDetails.limit` does, in
  the same units: `units`, `storage` (bytes), `spend` (cents),
  `downloadsAfterLimit`, `projects`, `testProjects`, `keys` and `members`,
  plus one more key, `sharedUnits`: the month's units at which share links
  and public files stop (null on Pro). Code that read the names of the
  earlier example (`apiCalls`, `storageBytes`) reads `units` and `storage`. A new required
  field, `usage`, gives the account's use this period by the same names.
  `spend` is what a period costs beyond the plan's price; the price and taxes
  never count.

- A download with `Range` and `If-Range` gets the whole file (200), as RFC
  9110 says when the validator does not match: Filelayer sends no `ETag` nor
  `Last-Modified` when it serves the bytes itself, so none can. It answered
  206 with the range, which a client resuming a file that changed could join
  to the wrong bytes. A download that redirects to a signed URL is not changed
  by this.

- With an API key (Managed), a share link, a public file or a byte URL served
  from a Next.js app no longer hangs. Next's patched `fetch` returns responses
  whose `body.cancel()` never resolves, and the SDK waited for it after each
  redirect, so the visitor got no answer at all (next dev and next start,
  Node 22 and 26). The SDK still cancels the body but no longer waits for it;
  `createClient()` does the same when it waits out a 429. No change to make.

- Two `files.delete` calls for the same file at the same time, self-hosted,
  both answered 204, and the second left a second purge job and a second
  `file.trash` in the audit trail. The one that finds the file already in the
  trash now answers `not_found`, as a delete sent after it always did, and
  changes nothing.

- The README, llms.txt, llms-full.txt, the reference, the skill, the OpenAPI
  file and the shadcn uploader said the browser uploads straight to storage and
  the app's server never receives the bytes. That holds only with a store that
  signs URLs (`s3()`, and Filelayer Managed). With the `r2()` binding,
  `disk()` or `memory()` the browser sends the bytes to your mounted handler,
  which writes them to the store; they now say so. No change to make.

- A visitor of a share link, a public file or a byte URL the mounted handler
  serves gets an error with no `details` and no `fix`, whatever its code;
  both are written for the app's developer. A 402 `plan_limit_reached` says
  only "This file is not available right now." In front of Managed, the
  handler sent the catalog's `fix` for that 402 ("On Free, move to Pro ..."),
  which could tell anyone holding a link that the account had reached a limit
  of its plan. Signed-in requests keep `fix` and `details` as before. This affects 1.0.0-alpha.5 and earlier with
  the handler mounted in front of Managed: since 24 December 2026, when a Free
  account's share links and public files stop at 80% of its units, a visitor
  of such a link could see that advice. Managed sends a visitor no `details`,
  so no figures of the account were shown. Upgrade to this version.

- `account.setSpendLimit` (`PUT /account/plan/spend-limit`, with the account
  token; MCP tool `account_set_spend_limit`) sets the most a period may cost
  beyond the plan's price, in whole cents. On the free plan it answers
  `invalid_argument` with `param` `cents`. Managed's Pro plan cannot be
  bought yet.

- `plan_limit_reached` is now declared on `files.content`,
  `files.downloadUrl`, share links, public files and `uploads.complete`, and
  `PlanLimitDetails.limit` gains `downloadsAfterLimit`. Share links and public
  files stop first: on Free at `sharedUnits` (80% of the month's units), on
  Pro at the spend limit, or at the included units when the spend limit is 0. To the visitor of a link or a public file the 402
  carries no details and no fix, so nobody holding a link learns the
  account's figures.

- `fl.handlers.fetch` refuses a request whose body something read first (a
  Hono or Next middleware calling `request.json()`), with the fix, as the
  Express adapter already did: the error goes to the app's error handler and
  log. It answered 500 `internal`, which says nothing about the request is
  wrong.

- The CLI and MCP error output carries `param`, as the API answers it. It
  was dropped, so an `invalid_argument` did not say which argument.

- `npx filelayer keys create` and `keys list` without a project id use the
  account's only project when it has exactly one, and `keys create` names it
  in its answer (`project`: id, name, region, environment). With none or
  several they answer `invalid_argument` on `projectId`, saying to run
  `keys create <projectId>` and how to find the id, before anything is
  created. Until now `keys create` sent the request with an empty id, and the
  error spoke of project keys and account tokens. `keys revoke` without an id
  names `keyId` the same way. Through MCP the id is still always given.
- The account commands say which API they talk to. `login` answers `api`,
  the API its session is for, and every account command prints `API: ...` on
  stderr. `keys create` answers the `api` the key is for and a `warning` when
  the app's SDK will call another API (`FILELAYER_API_URL` from the app's
  `.env` files in the order `next dev` reads them, else
  `https://api.filelayer.dev`), which would refuse the key as
  `unauthenticated`. The `.env.production` files that `next start` reads are
  not looked at. A value set only in this shell is named in the warning,
  since an app started elsewhere does not have it. `diagnose` reports the
  same mismatch as `session_api`, and also the session's API matching the
  app's `.env` files, or the default when none sets it, while this shell sets
  another: an app started from this shell keeps the shell's value. A user name and password in
  the API's URL are left out of what is printed. A session for one API used to make keys that the app's SDK,
  calling another, refused on its first request with nothing saying why.
- `npx filelayer init` on Next.js writes imports in the project's own form:
  the alias its tsconfig gives the app's root (`~/` in create-t3-app), or a
  relative path when there is no such alias or no tsconfig it can read, and
  `auth` from the file that exports it (`src/server/auth` in create-t3-app).
  It wrote `@/auth` and `@/lib/...` whatever the project used, and in a
  create-t3-app project that did not typecheck. When no file exports `auth`,
  init says which files it looked in.

- `delivery: "proxy"` works with a store that signs (S3, R2 through
  `s3()`). The setting was documented and nothing read it: every download
  redirected to a signed storage URL whatever the app declared, so the
  advice to use it for `X-Content-Type-Options: nosniff` did nothing. Now
  links, `files.content` and public files are streamed by the handler and
  checked on every request. A revoked link or a trashed file stops on the
  next request, a Range included, and so does `files.content` for someone the
  file is no longer open to, instead of a signed URL working for
  `downloadUrlLifetime`. A public file is still sent with
  `public, max-age=300` when `fileAccess` is not set, so a browser or a cache
  in front of the app can keep serving its copy for up to 5 minutes after it
  is made private or trashed. `files.downloadUrl` answers a URL of the
  handler. Nothing changes with the default, `redirect`.

- `forbidden` now documents `details.reason` `trial_account`, which Managed
  answers when an account that has not said who accepts its terms asks
  `projects.create` or `keys.create` for a live project or key, and its fix
  says what to do: run `npx filelayer login` and fill them in, or use a test
  project. Before, the CLI showed the fix for a role that is too low, which
  does not apply. Both operations now list `forbidden` among their errors.

- The CLI refuses a flag its tool does not take, before anything runs or is
  sent: `npx filelayer keys create --project prj_...` used to send no project
  id and answer the API's `unauthenticated` (`project_key_required`), which
  named neither the flag nor the fix. It now answers `invalid_argument` with
  `param` set to the flag, the flag it most likely meant (`--projectId`) and
  the ones the tool takes, and exits 1. Every tool is covered, `export`
  included: `export --outt dir` used to write to `./filelayer-export`. A word
  a tool does not take on its own is refused the same way:
  `npx filelayer check http://localhost:3000` used to run without its
  `--baseUrl`. `npx filelayer <tool> --help` (or `-h`) prints that tool's
  description and each flag with its description, or the values it takes and
  its default, and runs nothing; before, it ran the tool. A script that passed
  a flag or a word the tool ignored now fails: drop it.

- Making a file private now revokes its links. Until now a link was a grant
  of its own and kept opening after `files.setAccess` made its file private.
  `files.setAccess` takes `revokeLinks`: by default true when the call changes
  the file to private from workspace or public, and false otherwise,
  including a call that sets private on a file already private. So
  `revokeLinks: false` keeps the links of a file made private, and
  `revokeLinks: true` revokes them on any call. Its answer carries `openLinks`, how many of the file's links
  are still open. The browser client's `files.setAccess` takes the option
  too. A revoked link is refused from its next request; a download URL
  already issued through it keeps working for `downloadUrlLifetime` (at most
  5 minutes in Managed). A `shares.link` that crosses the change, by a member
  who may link a workspace file but not a private one, is either written
  first and revoked with the others, or refused: it reads the file's access
  again under the row lock `files.setAccess` takes. Before, it could leave an
  open link on the private file; on a real Postgres 17 that happened in five
  rounds out of five without the lock.
- With a store that cannot sign (`memory()`, `disk()`, `r2()`), an upload PUT
  that started while the upload was open and ended after `uploads.complete`
  replaced the completed file's bytes with its own, if it had the same size,
  and answered 200. It needed the upload's URL. Now the PUT writes to a key
  of its own and its bytes reach the file only if the upload is still open,
  checked with the upload locked against `uploads.complete`; a PUT that ends
  after complete answers `upload_closed` and leaves the file as it was, and a
  PUT that replaces an earlier one removes the earlier object. `uploads.abort`,
  a `complete` that loses to an abort, and the expiry step of `jobs.run` read
  the file's key after closing the upload, so a PUT that crosses them leaves
  nothing behind. A PUT stopped between writing and recording its object
  leaves it in the store; LIMITATIONS says how to recognise one. `s3()` was
  not affected.
- Calls made at the same time with the same `Idempotency-Key` to
  `uploads.create` or `shares.link` could fail with Postgres's unique
  violation (`23505`) instead of answering as a retry: three at once gave one
  success and two errors. Each now answers as a retry does: with the upload
  the first one made, or with its link but without the link's `url`, which
  only the first answer carries; or `idempotency_key_reused` when its request
  differs. The insert now gives way at the key's index (`ON CONFLICT DO
  NOTHING`) instead of failing, so this also holds inside the transaction
  Managed runs each request in, where a failed insert refused every later
  statement of the request (`25P02`). On S3 or R2 the calls that lose abort
  the store uploads they began.

- With `s3()` on Node 22, a store that sent a response's headers and then
  stalled its body could hold the request until the connection gave up
  (about 300 seconds when it was reported) instead of the call's time limit.
  The store's calls were made with fetch's `redirect: 'error'`, and on Node
  22 such a fetch stops acting on its time limit once the garbage collector
  has run while the body is read. They now use `redirect: 'manual'`, which
  still follows no redirect: a 301 from the bucket fails the call with its
  status, as `npx filelayer check` already reported it. Reading a control
  call's body also has a time limit of its own, so a stall there is
  `storage_unavailable` at the limit, and the connection is closed then
  rather than left open. Node 24 and Node 26 were not affected when tested.

- Two `uploads.complete` calls for one upload at the same time, with a store
  that signs (S3, R2): both could list the parts before either completed,
  and the store then answered the second's complete with 404
  `NoSuchUpload`, as R2 did when measured. That call failed with `internal`
  (500) instead of returning the file, as a second complete does with a
  store that does not sign. That answer now means the store may already
  have finished the upload: Filelayer checks the session and the object, as
  it does when the store lists no upload, and returns the file. Only when
  the object is still not there after one more look, a short wait later,
  is the answer `upload_lost`.

- With a project-scoped database (`projectScoped`, where each request is one
  transaction, as in Managed), the calls of one user in one workspace made
  at the same time ran one after another: each call records the role the app
  asserts, and that write locked the user's membership row until the
  request's transaction ended, even when the role had not changed, so a call
  waited for every earlier one, storage calls included. An unchanged role now
  writes nothing and locks nothing; a changed role is still written, and of
  two first assertions at once the one that ends last is recorded. Measured
  on PostgreSQL 17. With an ordinary database each statement commits on its
  own, so the lock ended with the statement.

## 1.0.0-alpha.5 (24 December 2026)

Filelayer is a TypeScript library that stores the files your app's users upload, in your own bucket or in Filelayer Managed, and decides who may open each one. This release corrects what the package says about the audit trail in Managed.

- `LIMITATIONS.md`, the README and the audit rule of the specification said
  that in Managed the app's database role can never change or remove audit
  events. Managed now deletes events past the project's audit window with
  that role, so the role can delete events older than the window, which
  Managed keeps between 30 and 90 days, and never one less than 30 days old.
  It still cannot change an event. Nothing in the library changed.

## 1.0.0-alpha.4 (22 December 2026)

Filelayer is a TypeScript library that stores the files your app's users upload, in your own bucket or in Filelayer Managed, and decides who may open each one. This release makes a Managed project's region a choice you must make, records refused share links in the audit trail, forgets a purged file's name and people, stops error answers from carrying Server-Timing, and says what the package does not do.

- The package says what it does not do: `LIMITATIONS.md`, in the tarball,
  and a "Know these first" section in the README. The audit rule no longer
  says the app's database role can never change or remove events: that holds
  in Managed; self-hosted, whoever has write access to the tables can.

- Responses no longer say, through the number of database queries in
  `Server-Timing`, whether an id you cannot see exists. Before this version, a
  member of the same workspace who knew the exact id of a private file or a
  link could tell that it existed. Nothing of another workspace was ever told,
  and no content or name. No error answer carries `Server-Timing` any more;
  answers that succeed keep it, except a link's.

- With Managed, a HEAD on a dead link answers 404 through the mounted
  handler, as the API does, not 500. A HEAD's answer has no body to read the
  error from, so the code now comes from the status when it names only one.

- A refused shared link is in the audit trail. A GET on a link that exists
  and is refused writes a `link.download` deny in its file's workspace, with
  the reason: `link_revoked` (a person revoked it), `file_trashed`
  (trashing a file revokes its links for good, so this stays after a
  restore), `file_purged`, `link_expired` or `link_used_up`. Anyone holding a
  dead link can send it with no session, so it is recorded about once per
  link and reason an hour, with no user, no request id and nothing of the
  visitor's. A HEAD and a secret that matches no link write nothing. The
  visitor still gets `not_found`, and a link's answer no longer carries
  `Server-Timing`: its number of queries would tell a refused link from a
  secret that matches no link. Until now a refused link wrote nothing,
  which the audit rule did not say.

- A purge now forgets the file's name and the people who touched it. When
  `jobs.run` purges a trashed file, or an upload that expired unfinished, the
  file's name becomes `purged`, its metadata is emptied, and its owner, who
  trashed it, who made each version and who made or holds each share are
  removed, and its upload sessions lose the idempotency key and request hash
  they kept (they stay, so `uploads.get` still answers `expired`). Until this version a purged file kept
  its name and these references in the database after its bytes were gone.
  The id stays, so a link to the file still answers that it is gone, and audit
  events, which hold ids only, are kept for `auditRetention`. Files purged
  before this version are cleaned the same way by `jobs.run`, in batches up to
  its `limit`, after its purges and expiries; updating the package and running
  `migrate()` changes nothing by itself, so until `jobs.run` has gone through
  them they keep their names. Backups of your database taken before then keep
  them too. The person's actor row stays while anything of theirs uses it.
- The package no longer says that Managed is not open: it says what Managed
  is and that https://filelayer.dev/pricing says whether sign-ups are open,
  which stays true on both sides of the opening. For Managed, `npx filelayer
  init --managed --apply --region eu` (or `us`) takes the place of setting up
  a database and a bucket. The reference
  for `public.content` said a public file is served from a CDN in Managed; it
  is not: it goes by a redirect to a short-lived URL on the project's content
  domain, and is not kept in a cache. B2 is no longer named as a bucket
  `s3()` works with: it has not been tested.
- A Managed project needs a region: `projects.create` takes `region` (`eu`
  or `us`) as required, with no default, and `npx filelayer projects create`
  and `npx filelayer init --managed --apply` stop before signing in or
  creating anything when it is missing. Where a project's files are stored is the
  customer's choice, so Filelayer does not make it.
- An upload given up with `uploads.abort` no longer leaves its file behind.
  Until this version the file stayed in the database with its name and owner, never
  shown and never removed; an upload a complete found expired left it the same
  way. Now abort purges the file in the same statement that closes the upload,
  with its name and people forgotten as above, and `jobs.run` does the same for
  files such uploads left before this version. If the store refuses to delete
  the parts during the abort, `jobs.run` removes them later.
- Schema 7: `migrate()` adds two columns that may be null. With
  `migrations: "deploy"`, a process now accepts a database at a newer version
  when that version says it can work with this code, so a gradual deploy, or
  going back to the previous version, does not stop the processes still on the
  other side. A database at an older version is refused, as before. Code never
  runs its SQL on a database newer than itself. Limit: this starts with
  1.0.0-alpha.4, so it does not cover the upgrade to it. Once the database is at
  7, a process on an earlier 1.0.0 alpha that starts with `migrations: "deploy"` refuses
  it, and one with `migrations: "auto"` runs its own SQL again on it. Stop the
  processes on the earlier version before you migrate, and start the new ones
  after.
- The trash (`files.list` with `state: "trashed"`) no longer lists a file
  past its `purgeAfter`, so it shows only what restore accepts. Restore
  already answered `not_found` for such a file; it now goes by the database's
  clock, not the app server's. Its bytes stay stored, and counted, until `jobs.run`
  removes them; `jobs.run({ dryRun: true })` counts those files. If you host
  Filelayer yourself and never run `jobs.run`, they leave the trash listing
  without leaving the store.
- `jobs.run` works in short transactions and never calls the store while one
  is open: each batch takes its rows, changes their state and writes their
  audit events in one statement, and the store is called between batches. Before,
  with a project-scoped database the whole run was one transaction, so a slow
  store held a database connection for all of it. A purge and its `file.purge`
  event now commit together, with one time. New options: `maxMs` (a time cap,
  checked between batches) and `dryRun` (count what the purge and expiry steps
  would do, write nothing). New in the result: `storeFailures`, `bytesRemoved`
  (purged files whose bytes this call removed from the store), `more` and
  `oldestPendingAt`. `more` is true only when the call moved something forward
  and stopped at `limit` or `maxMs` with overdue work left, so a store that
  refuses every delete never keeps a loop going. A loop that runs while `more`
  is true can stop with some bytes still waiting behind refused ones; the next
  scheduled run removes them, and `oldestPendingAt` shows them until then. With
  `dryRun`, it says whether more than `limit` is due. A delete the store refuses goes
  to the back of the queue rather than keeping the others waiting. A trashed file
  under retention is left alone, even once its purge time has passed.
  `sweepOrphans: false` leaves out the step that
  aborts orphaned store uploads, and that step now skips any key the store lists
  outside the deployment's own prefix rather than trusting the store to have
  filtered it. Unknown or malformed options are refused with
  `invalid_argument`; before, they were ignored. Nothing to change if you call
  `jobs.run()` and read `purged`, `expired`, `orphans` or `audit`.
- New: `fl.trash.empty({ scope: "project" })` empties the project's trash for
  good, from the app's server only; the mounted handler does not serve it. Every
  file trashed at or before the cutoff becomes due now and the next `jobs.run`
  purges it. The first call fixes the cutoff and returns it as `before`; pass it
  back while `more` is true, so a file trashed meanwhile is kept; a cutoff in
  the future is refused with `invalid_argument`. The result
  counts what was marked (`marked`, `bytes`) and what retention holds back
  (`held`, `heldBytes`), which is left alone. A marked file cannot be restored:
  a restore that loses the race answers `not_found` and changes nothing. In
  Managed the service empties the trash, and the call is refused with
  `forbidden`.
- A call to S3-compatible storage that does not answer now fails with
  `storage_unavailable` (503, retryable) instead of holding the request open.
  Each control call (start, list or abort an upload; head; delete) has a
  ten-second limit, and all the store calls of one request share a twenty-second
  budget, so a stalled bucket cannot pin a request -- in Managed, the database
  connection it is using -- open without end. The budget counts only time spent
  inside store calls, so a slow database does not spend it and is not blamed on
  the store. A byte transfer (the upload PUT, a download) is exempt from the
  fixed limit, since its length is the file's, not the store's slowness.
  Completing a multipart upload has a larger limit of its own (the store
  assembles the parts), bounded by what is left of the request's budget --
  through the mounted handler that is still the twenty seconds, so the two
  minutes apply only to a call from the app's own server code;
  completing is idempotent, so a `storage_unavailable` while completing is safe
  to repeat. Self-hosted only; Managed uploads and downloads go straight to the
  store over signed URLs.
- Managed: an id with an unpaired surrogate in an id filter, such as
  `uploadedBy`, is refused with `invalid_argument` naming the field, before
  anything is sent. 1.0.0-alpha.3 already refused one in `actor.user` and
  `actor.workspace`.
- A `rate_limited` (429) is now waited out rather than thrown straight away. A
  429 means the request was not processed, so repeating it is safe; the SDK and
  the browser client wait what the response's `Retry-After` asks (plus a little
  jitter above it, so callers handed the same value do not all return together),
  for a bounded number of tries and no longer than ten seconds in all -- past
  that the `rate_limited` is returned at once rather than holding the call. The
  retry happens in one layer: a request proxied through the mounted handler is
  retried by the browser client, not by the handler as well.
- Managed: actor and id-filter ids cross percent-encoded, and the SDK now says
  so with a `Filelayer-Actor-Encoding: percent` header on every call that
  carries an actor. The service decodes each id exactly once and refuses a call
  that carries an actor without the header, so a non-ASCII id (an accented or
  Japanese username, an email) survives the hop intact and a mismatched SDK is
  caught rather than silently misread. Self-hosted is unaffected.
- Managed: no share link secret and no file name in a path the service is
  asked at. The SDK asks for a share link at `GET /v1/l` with the secret in
  the `Filelayer-Link-Secret` header, and for a public file at
  `GET /v1/p/{fileId}`, without the name; the disposition comes from the
  stored name. The URLs your app's handler serves do not change
  (`<mount>/l/<secret>`, `<mount>/p/<id>/<name>`), and self-hosted behaves as
  before. An SDK from an earlier 1.0.0 alpha asks at the old paths, which
  Managed refuses: update before using Managed.
- Signed URLs show nothing of the file. The handler's upload and download
  URLs (`/_put/`, `/_get/`) carry their claims encrypted: format `f2`,
  `f2.A256GCM.<kid>.<iv>.<ct>`, AES-256-GCM with a key per project derived
  (HKDF-SHA256) from `signingSecret`. Before, format `f1` was signed but
  readable: the file's name, type and storage key (with its workspace and
  file ids) were in every URL, and so in the app's access logs. `f1` URLs
  are still accepted during the alphas, for URLs in flight across an
  upgrade, and not after 1.0.
- Managed: the content domain's URL is
  `https://<project>.filelayercontent.com/<token>`, without the file's name
  (it goes in Content-Disposition), and the token is contract v2,
  `2.A256GCM.<kid>.<iv>.<ct>`, with its claims encrypted the same way. The
  content Worker accepts both versions while the issuer changes.
- The audit trail can be read. `audit.list` (`fl.audit.list`, `client.audit.list`,
  `GET /audit`) gives admins and owners their workspace's events, newest
  first, filtered by file, user, decision, action and time. Its ids and
  cursor are opaque to that workspace. An event about another member's private
  file the reader may not read shows who, what and when, with `private: true`
  and no ids. Ids of another workspace's files, shares and uploads are null, and
  a filter by one finds nothing, as does a filter by an id that does not exist.
- An attempt on a workspace's file by someone of another workspace is also
  in that workspace's trail, `external: true`, with no actor, no request id
  and nothing of where it came from. The asker's answer does not change (the
  same `not_found` as for a file that does not exist, after the same
  queries), and the asker's own workspace keeps its event without the file.
  Accepted limits, written in the spec: writing the row makes that answer a
  few microseconds slower, so someone who already holds a file id could
  time it to learn the file exists elsewhere, and a known id can add events
  to the other workspace's trail, one per attempt.
- `audit.export` (`fl.audit.export`) streams the whole project's trail, oldest
  first, for the app's server, to ship to a log store. Resume with `after`. The
  mounted handler never serves it, self-hosted or Managed.
- `auditRetention` (in days, at least `30d`; default null, keep everything):
  `jobs.run` removes events recorded before the window, by the database's
  clock. A shorter value applies only once no longer one was seen for 7
  days (a value is seen when a process starts with it or runs `jobs.run`).
  A value new to the project, or a change of the window in force, is an
  `audit.retention` event. With a
  project-scoped database (Managed) the app's role removes nothing: the
  service does, with its own role. `jobs.run` also answers `audit`, the
  number removed.
- Schema 6: `audit_event.recorded_at`, and two tables, `audit_retention_seen`
  and `project_secret` (the key the opaque ids are derived from).
  With a project-scoped database (Managed) the app's role may add to those two
  tables but not remove or rewrite them. In every installation, a trigger lets
  `last_seen` move only forward, so a shorter window cannot skip its week.
- `init` names only what the project does not have yet. With `filelayer`
  already in package.json (it is, when `npx filelayer init` runs from it),
  the self-hosted step is `npm i pg && npm i -D @types/pg`; with everything
  installed there is no install step. A dry run says it first, "Install
  first", because the setup file it writes imports `pg`.
- The dry run of `npx filelayer init` ends with "Run npx filelayer init
  --apply". The `init` tool of the MCP server still says `apply: true`.
- The upload examples upload with `access: "workspace"` and say why: without
  it a file is `"private"` (the `defaultAccess` setting), seen only by its
  uploader. The quickstart says the same.
- Roles: REFERENCE.md and SKILL.md show what each role may do on files, that
  admin and owner allow the same there, and which roles the Clerk setup
  generates: `org:admin` is admin and `org:member` is member, and no default
  Clerk role is viewer or owner, so a custom role is mapped to give one. The
  map in the Clerk setups is typed with all four roles and says so.

## 1.0.0-alpha.3.1 (20 December 2026)

Filelayer is a TypeScript library that stores the files your app's users upload, in your own bucket, and decides on your own Postgres who may open each one. This release fixes a security problem for apps whose storage is a self-hosted S3-compatible server with the flaw known as PickBucket, such as the last open-source MinIO release. There, a user who could upload a file could get a copy of any object your storage key can read. If you use such a server, upgrade Filelayer **and** fix the server: after you upgrade, uploads are refused until the server is fixed. Cloudflare R2 refused the request in our tests. Backblaze B2 is untested. If a store you trust is refused with `storage_unavailable`, open an issue with the status and code. There is no schema change.

- **Security:** an upload goes straight from the browser to the bucket with a signed URL. Some S3-compatible servers act on an `x-amz-copy-source` header added to that request, although it is not signed, and fill the upload with a copy of another object: another customer's file, an object Filelayer did not store, or one in another bucket. Every 1.0.0 alpha before this one has the problem, with `s3()`. `disk()` and `r2()` do not.
- Before the first upload in each process, Filelayer now tests the storage with two small objects under `filelayer-probe/` and removes them. If the storage copies, every upload is refused with the new error `storage_unsafe` (500, do not retry). If the check gets no clear answer, the upload is refused with `storage_unavailable` (503), with the status and code the storage gave, and the next one tests again. Uploads that were open before you upgraded are checked as well.
- The storage key needs permission to write, read and delete under `filelayer-probe/`. `npx filelayer check` runs the same test and reports `storage_unsafe` or `bucket_copy_check_failed`.
- Only `x-amz-copy-source` is tested. A storage adapter you wrote yourself is not tested unless it has the method `copiesOnUnsignedHeader()`.
- Upgrading does not find or remove copies already made: they look like any other upload. The [security advisory](https://github.com/filelayer/filelayer/security/advisories/GHSA-42rm-gr8p-fwh8) says what to look for in your storage logs.
- The reference no longer names MinIO as a compatible server. We had written a warning about this on 19 December, and 1.0.0-alpha.3 was published without it.

## 1.0.0-alpha.3 (20 December 2026)

This release fixes a security bug with a narrow condition: if your app passes
Filelayer ids that contain malformed text, two different users could be
treated as one, and one could read, share and delete the other's private files. Ids from an auth
provider, UUIDs and ordinary names, emoji included, are not affected.
Self-hosted apps on alpha.0, alpha.1 and alpha.2 should upgrade.

- **Security:** an id with half of an emoji in it (an unpaired UTF-16
  surrogate, which JavaScript's `slice()` can leave when it cuts a name) is now
  refused with `invalid_argument`, in `actor.user` and `actor.workspace`. Every
  such half is stored as the same character, U+FFFD, so two ids that differed
  only there became one. Two users became one user, private files included;
  two workspaces became one workspace, whose members saw each other's
  workspace files.
- File names and other text with an unpaired surrogate are refused in the
  same way. The error names the field and does not repeat the value.
- Upgrading does not separate ids that were already stored as one. To find
  them:

  ```sql
  SELECT id, external_id FROM filelayer.actor     WHERE position(chr(65533) in external_id) > 0;
  SELECT id, external_id FROM filelayer.workspace WHERE position(chr(65533) in external_id) > 0;
  ```

  No rows means nothing to do. A row means an id with that character was
  stored: check which of your users or workspaces used it, and whose files
  they are.

- The README no longer calls `@filelayer/core` (0.x) the stable library: it
  is an alpha too. The README inside the 1.0.0-alpha.2 tarball still says
  "stable".

## 1.0.0-alpha.2 (11 December 2026)

Limits of this version: integrated cold by three coding agents from the
staged tarball, without credentials, so this was not tried.
- `npx filelayer prove_isolation` with two real Clerk sessions.

- Upload and download URLs in the format of 1.0.0-alpha.0 (two parts, no
  key id) are refused, as announced in 1.0.0-alpha.1. Those URLs live
  minutes; one issued by alpha.0 before an upgrade straight to alpha.2
  answers 404 and is signed again by the next request.
- Managed: a refused call now stays in the audit trail. The refusal ended
  the request with an error, and the request's transaction rolled back with
  its audit row; the row is now written after that transaction, in one of
  its own. Self-hosted already kept it.
- Every audit row carries the id of the request it came from (the
  `x-request-id` of the answer); a call from server code has none. Schema 5
  adds the column; `migrate()` upgrades a schema 4 database.
- Managed only: the app's database role can add audit rows but not change
  or remove them. Self-hosted grants are unchanged.
- `check` no longer passes when it could not look. Self-hosted, it connects
  to `DATABASE_URL` with the app's own `pg` and reads the schema version
  (`database_unreachable`, `schema_missing`, `schema_behind`, and
  `schema_ahead` for a database a newer version migrated), and it
  probes the bucket. When either cannot be checked, because a setting is
  missing or `pg` is not installed, it fails with `config_missing`, which
  lists what it could not check and why. Before, it answered `ok: true`
  with only warnings.
- `check` calls the bucket with the app's own keys: a signed, read-only
  request (the listing of open multipart uploads, which the app itself
  makes). Wrong keys or region give `bucket_access_denied`, a missing bucket
  `bucket_not_found`, and a redirect (the endpoint or region is not the
  bucket's) `bucket_wrong_region`, with the store's status and code and
  never a key. A 401, which some S3-compatible services answer to a bad
  signature, is `bucket_access_denied` too.
  Before, only an anonymous CORS preflight was sent, which passed with a
  wrong secret.
- Managed: `check` reads `FILELAYER_API_KEY`'s format and checksum, offline,
  and reports a key copied incompletely as `api_key_invalid`. A key of a
  later format is left to the service.
- `check` reads the project's `.env`, `.env.local` and
  `.env.development.local`, with the process environment over them, so it
  sees the settings `npm run dev` sees. No value is printed.
- `init` (self-hosted, Next.js) writes the migration as
  `scripts/filelayer-migrate.mts` at the project's root, also when the app
  is under `src/`. It also modifies package.json: it adds
  `"migrate": "node --env-file-if-exists=.env.local scripts/filelayer-migrate.mts"`
  to its scripts, so locally the migration reads `DATABASE_URL` from
  `.env.local` and in a deploy from the environment (a `migrate` script of
  the app's own is left as it is, and said so). Node 22.18 or later runs
  the `.mts` script. When the app already has a `migrate` script, the
  build command `init` prints runs Filelayer's migration by its full
  command, not `npm run migrate`. Before, with `src/app`, it wrote
  `src/scripts/filelayer-migrate.ts` while its text said
  `scripts/filelayer-migrate.ts`. The `.mts` extension also ends Node's
  `MODULE_TYPELESS_PACKAGE_JSON` warning in a project without `"type"`.
  The build command it prints is `npm run migrate && next build`.
- `npx filelayer init` prints a short summary: the files it writes or would
  write, the environment variables and the next steps. Its JSON, with every
  file in full, is about 40 KB and was cut off in a terminal or an agent's
  tool output; it is printed with `--json`. The other commands, and the
  `init` tool of the MCP server, still answer JSON.
- `init` in a TypeScript project prints `npm i -D @types/pg` with the
  self-hosted install line.
- `check` without `baseUrl` tries `PORT` (3000 when it is not set), and
  `app_not_running` says which port it tried and how to name another.
- The `setup` example (the `example` tool, llms-full.txt, the MCP build
  server) is now the self-hosted setup, exactly what `init` writes: `pg`
  on the install line, a Postgres pool and an `s3()` bucket in the setup
  file. It was the Managed setup, which cannot run until Managed opens.
  That one is the new `setupManaged` task. The quickstart's setup code is
  self-hosted too.
- REFERENCE.md and SKILL.md show the server call of each operation with its
  example's values, the form that was guessed wrong: path parameters first,
  then one object with `actor` and the fields, as in
  `fl.uploads.create({ actor, name, size, contentType })` and
  `fl.uploads.complete(uploadId, { actor })`. A test runs every one of them.
- `uploads.create` says where its answer carries the signed requests:
  `put` (one PUT) or `parts` (multipart).
- A storage section lists the options of `s3()`, with an example:
  `pathStyle` (default `true`; not `forcePathStyle`), `region` (`"auto"`
  for R2), `prefix`, `sessionToken`, `provider`. The `storage` option no
  longer names a `b2()` adapter, which does not exist: B2 is `s3()`.
- Managed: every call names the settings it runs with in the
  `Filelayer-Settings-Hash` header, and the registration path takes the same
  value, `sha256-` and the hex SHA-256 of the settings and the public base.
  The service keeps settings by project and hash, so two deployments of one
  project with different settings each keep their own. `settingsHash()`
  returns that value.
- `signingSecretFrom(env)`: `signingSecret` from a deployment's environment.
  `SIGNING_KEYS` (a JSON object of key id to secret) with `SIGNING_KID`
  rotates without a cut; `SIGNING_SECRET` alone is one key, as before.

## 1.0.0-alpha.1 (9 December 2026)

Limits of this version: integrated cold by three coding agents from the
published tarball, without credentials, so these were not tried.
- `npx filelayer prove_isolation` with two real Clerk sessions.
- CORS and signed requests against a real bucket.
- The upload UI in a browser.


- `npx filelayer init` writes the self-hosted setup by default (your Postgres
  and an S3-compatible bucket): Managed is not open yet. It writes the
  Managed setup with `--managed` or `--mode managed`, or when
  `FILELAYER_API_KEY` already has a value in the environment or in the
  project's `.env`, `.env.local` or `.env.development.local`.
- The README published with the package is written for people who install
  it.
- Every install line (README, `llms.txt`, `llms-full.txt`, the Agent Skill,
  the MCP examples and the output of `npx filelayer init`) installs
  `filelayer@next` while 1.0 is a pre-release. Without `@next`, npm installs
  the `latest` dist-tag, not this version.
- `npx filelayer init` with Next.js and Clerk: when the middleware protects
  every route except a list of public ones, init adds `/api/filelayer/(.*)`
  (and, self-hosted, the cleanup route) to that list. When the list has
  `/api/filelayer(.*)`, which also makes routes such as `/api/filelayer-admin`
  public, init replaces it with `/api/filelayer/(.*)`. When the middleware is
  written another way, init prints the change instead. The handler checks the
  session itself, and share links and public files must work signed out.
- `npx filelayer check` reports `handler_behind_auth_middleware`, with the
  change to make, when an auth middleware answers for the handler (Clerk's
  headers, a redirect to sign-in, or a protecting Clerk middleware), instead
  of `handler_not_mounted`. A 404 with the route file present now names a
  middleware as the likely cause.
- `filelayer()` no longer throws `config_no_backend`, `config_api_key` or
  `config_api_url` when the setup file is imported. Each operation and each
  request to the handler fails with that error, and its fix, on the first
  call and every call after it. A build such as `next build` no longer needs
  a valid `FILELAYER_API_KEY`. A missing `resolveActor` or a setting of the
  wrong type still fails at once.
- The fix of `config_api_key` no longer names `npx filelayer keys create`,
  which the CLI does not have.
- `npx filelayer init --apply` lists the variables the setup reads in
  `.env.example` (`FILELAYER_API_KEY` in Managed), with empty values,
  creating the file if there is none and leaving the variables already
  there as they are.
- `fl.actor()` takes the request as optional and passes it to
  `resolveActor` as given. In a Next.js Server Component with Clerk or
  Auth.js, `await fl.actor()` is enough. New example task `list`
  (`npx filelayer example --task list`): the workspace's files read in a
  Server Component, or in an Express route.
- The request validators no longer import ajv's runtime: the one helper they
  use is written into the generated file. Run under tsx or esbuild, the
  import resolved differently and every request failed with
  "func1 is not a function". `filelayer` now installs with no dependencies.
- `npx filelayer prove_isolation` reads each session's headers as JSON or
  as `Name: value` lines, as DevTools copies them; its error names both
  forms. New guide `docs/PROVE-ISOLATION.md`: two sessions copied from the
  browser.
- `signingSecret` as a string needs 16 characters or more. An empty or
  shorter one is a configuration error; before, an empty one gave a random
  key per process without a word. Left out, it is still a random key per
  process.
- The upload and download URLs the handler signs carry the format and the
  key that made them: `f1.<kid>.<body>.<mac>`. `signingSecret` also takes
  `{ current, keys }`, to rotate the key without breaking the URLs in
  flight. A plain string works as before (key id `0`). Until 1.0.0-alpha.2,
  URLs in the format of 1.0.0-alpha.0 are still accepted.
- API keys: `fl_live_` and `fl_test_` are format 1. The SDK sends a key in a
  later format (`fl2_...`) to the service instead of refusing it, so an
  older SDK keeps working with keys issued later. A format 1 key copied
  wrong still fails with `config_api_key`, before any request.
- New error code `settings_not_registered` (409, Managed): the service holds
  no settings for the project. The SDK registers them and repeats the call
  once; if the service still has none, the call now fails with this code
  instead of `internal`.

## 1.0.0-alpha.0 (9 December 2026)

First pre-release of the 1.0 API: uploads, files, public files, share links
and trash, per workspace, in Managed and self-hosted modes, with `init`,
`check`, `prove_isolation`, `example` and `explain_error`.
