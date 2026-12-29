# Limitations

This package receives security fixes only, so these limits stay. For
filelayer, the current package, see https://filelayer.dev/stability.

The complete list. The five to check first are in the
[README](README.md#know-these-before-you-start); this is everything,
because a limitations list that lives only in a README gets trimmed for length
and the trimming is always in our favour.

Each one is current as of
`0.38.2`; where a limitation has been lifted since an earlier release, the
[changelog](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md) says so.

1. **`Range` is answered, with three documented edges.** The shipped routes
   parse the `Range` request header, return `206` with `Content-Range`,
   advertise `Accept-Ranges: bytes` on every proxied response, and answer `416`
   with `Content-Range: bytes */<size>` for a range past the end. What they do
   not do: **multiple ranges in one request** (`bytes=0-9,20-29`) are ignored
   and the whole object is served under a `200` — answering one of several
   ranges under a `206` is indistinguishable, to the client, from an answer to a
   different question; **`If-Range` is not parsed**, which is safe here only
   because an object key is a fresh UUID that is never rewritten, so the
   representation cannot change under a resuming client; and **a range is
   dropped when a download cap binds**, served whole under a `200` with
   `Accept-Ranges: none`, because charging a capped grant per seek would make
   `maxDownloads: 3` mean "three seeks".
2. **A grant id is not a person's access.** `shares.create()` inserts a grant
   row on every call unless you name the call: two calls with an `expiresIn` are
   two legitimately different windows, and the engine cannot tell those from a
   double-clicked button.

   **Two things changed in `0.32.0` and neither closes it completely.** Pass an
   `idempotencyKey` — your own name for one act of sharing, derived from the
   request — and a repeat returns the grant that already exists, enforced by a
   unique index rather than by a lookup, so two concurrent retries cannot both
   insert. And `revoke()` now answers `subjectCanStillRead`, computed by
   re-running the read decision after the revoke, so "I revoked it and they can
   still read" is in the reply instead of in an audit a week later.

   **The engine now does invent a key, narrowly, and this entry said it never
   would.** An identical `share()` repeated within
   `DOUBLE_SUBMIT_WINDOW_SECONDS` (60) collapses to the grant already there, so
   the double-clicked button — the thing that actually produces this defect —
   no longer produces it. Call it double-submit protection rather than
   idempotency: it is bounded in time, it never resurrects a revoked or expired
   grant, and two shares that differ in window or capabilities stay two grants,
   because two windows are two intents.

   **It never applies to a `link`, and that boundary is the point.** A link
   grant carries a secret, so the grant *is* a URL; two link shares are two
   URLs, very likely for two different people. Collapsing them would hand the
   second recipient the first one's link and make one revoke cut off both — a
   worse defect than this one, and silent. `idempotencyKey` remains the only
   way to make a link share idempotent.

   What is still on you: `shares.unshare(fileId, { as, user })` remains the
   call that removes a named person, because several live grants are still
   ordinary — different windows, delegation, a share made last week — and
   `revoke(grantId)` is for a link whose secret you handed out. There is still
   no bound on how many live grants one subject may hold on one file.

   **The read cost of holding many is no longer linear**, and this entry said
   it was until 14 October 2026 — fourteen releases after it stopped being
   true, and a reviewer reasonably counted it against us in the meantime.
   Until `0.17.0` the read evaluated `grant_is_live()`
   — a recursive, `COST 100` function — once per grant held, so a subject with
   *n* grants paid *n* chain walks for an answer the loop took from the first:
   4.3 ms at five, 5 911 ms at a hundred thousand. Moving the short-circuit
   into SQL removed the cliff rather than fencing it, and
   [`benchmark/load/RESULTS.md`](https://github.com/filelayer/filelayer/blob/main/benchmark/load/RESULTS.md)
   H4b now measures 30.4 ms at **two hundred** thousand concentrated grants,
   1.13x the owner read on the same file and flat in the grant count. The
   limitation that remains is about correctness: a grant id is not a person's
   access.
3. **The tiered facade `fl.files.put()` takes a `Uint8Array`**, so a file put
   through it is fully resident in memory. The core `fl.upload()` accepts a
   `ReadableStream`; use that above a few tens of megabytes.
   **`upload()` is bounded by `maxUploadBytes`, which defaults to 512 MiB.**
   Until this release it was bounded by nothing at all, while the opt-in direct
   path (entry 4) required a ceiling and refused to start without one — so the
   route that spends your memory and your bandwidth was the unbounded one and
   the route that bypasses you was capped. An outside reviewer listed this as a
   gap and was right. The ceiling is counted on the bytes actually read, not on
   the caller's declared `size`, which is advisory; a stream that exceeds it is
   cut off on the chunk that crosses it and the partial object is deleted. Set
   `maxUploadBytes: null` to opt out, which puts the decision in your source
   rather than in our defaults.
4. **Direct browser → storage upload is opt-in, and only S3/R2 bypass your server.**
   `createUpload()` reserves a `pending` file row and returns a presigned PUT
   whose `content-length` and `content-type` are in the SIGNED HEADERS, so the
   object store rejects a body of the wrong size or type before accepting it —
   which is the hole in the usual "just issue a presigned PUT" answer. It
   requires the verbatim `DIRECT_UPLOAD_ACKNOWLEDGEMENT` and a
   `maxUploadBytes` you choose, because an exact pin to whatever the client
   asked for is not a bound.

   **`FsStorage` is the exception, and it says so in the response.** Configured
   with an `upload` block it mints a token for `localUploadRoute()`, which you
   mount — so the client code is identical in development, and
   `PresignedUpload.via` reads `'server'` rather than `'storage'` because on
   that adapter the bytes still travel through your process. Check `via` before
   concluding otherwise. Without that config it cannot sign and answers
   `direct_upload_unsupported`.

   What it does not do: **presigned POST** (Cloudflare R2 does not implement
   it, and R2 is the default store, so the POST policy's `content-length-range`
   is not available to us — the signed-header pin is stricter anyway), and
   **resumable or multipart direct upload**, so one PUT is one object.
   `collectUploadReservations()` is a job you must schedule, or abandoned
   reservations accumulate as invisible `pending` rows. `runMaintenance()`
   runs it alongside the other three if you would rather schedule one thing. Plain `upload()` is
   unchanged and still the default: bytes through your server, no
   acknowledgement, every adapter.

   On some S3-compatible servers it is refused: see 21.

5. **Org admins and owners can read `private` files.** Deliberate, since retention
   and legal hold are their responsibility. But if you need to exclude the
   operator, you need envelope encryption and we do not have it.
6. **Identifiers are unique per *project*, not per org.** `actor.external_id`
   and `org.external_id` are scoped to a project (one customer application). Two
   orgs inside one project cannot both have a user called `alice` meaning
   different people.
7. **The storage adapter has run against AWS S3 since 3 October 2026, and only
   in one region.** Fourteen tests against a real bucket in `eu-north-1` on every
   commit and a fifteenth on the daily run, alongside the same against
   Cloudflare R2. What that does not
   cover: other regions and their endpoint quirks, S3 Express One Zone, requester
   pays, object lock, cross-region replication, and any bucket policy more
   restrictive than the least-privilege IAM user the tests use.
8. **Unauthenticated callers can still append denial events to the audit chain
   of a tenant inside a project they can reach.** That is P5 working as designed.
   Denials are the events worth recording, but it is a load-bearing reason to
   rate-limit at ingest. `orgExists` is project-scoped, so the reach is bounded
   to a project the caller is already authenticated for.
9. **Orphan collection is a job you have to run.** Bytes are written before the
   metadata commits, so a crash in between leaves an unreferenced object.
   `collectStorageOrphans()` cleans them up and nothing calls it for you.
   It is the job most often left out of a crontab, because its absence is
   invisible and bills monthly; `runMaintenance()` exists so that scheduling
   one entry covers it.
10. **Redirect delivery has a revocation window.** If you enable it, a presigned
   URL stays valid for up to its TTL after the grant is revoked. It is off by
   default, defaults to anonymous grants only, and requires passing a verbatim
   acknowledgement string. That string is the point.
11. **Erasing one person from the audit trail is possible, and it is not free.**
   `eraseActorFromAuditChain(orgId, actorId, { note })` removes that actor's
   events and writes one checkpoint per contiguous run, so every hole it makes
   is attested: `verifyAuditChain()` returns `valid: true` with `attestedGaps`
   equal to the number of holes. Nobody else's events are touched, which was
   impossible until this release — the only answer then was to trim a date
   range that *contained* their events and everyone else's in it, and this
   entry said so four days ago.
   What it costs: the chain's history is now shorter than what happened, which
   is why `attestedGaps` is non-zero and must stay reported rather than
   smoothed away. **The removed events are not unrecoverable in the
   information-theoretic sense** — their hashes survive in the `prev_hash` of
   the next event and in the checkpoint, so a sufficiently motivated party with
   a small guess space can confirm what an event was. We do not offer
   crypto-shredding and do not claim this is erasure in a legal sense; whether
   it satisfies a request where you operate is a question for your counsel.
   And the audit half is the only half: files, grants, memberships and your own
   tables are yours to remove, and the bytes in your bucket are a separate job.
   **To remove a person, keep their `actor` row:** call `softDeleteActor()`,
   then replace its `external_id`. Before `0.38.0`, deleting the row left the
   grants that person had issued live, including the ones a soft delete had
   stopped (`MIGRATIONS.md`, entry 17, finds them); from `0.38.0`, with
   migration 017 applied, it deletes them, and the row is still worth keeping,
   because their audit events point to it.
   **The erasure itself is not audited.** The event that recorded it would name
   the person we were asked to remove. The `note` on each checkpoint is the
   record, which is why it is required and why a blank one is refused.
   One interaction, stated because it weakens something: a head that drops
   below a seal is forgiven when a trim checkpoint reaches that far, so an
   honest erasure of the most recent events no longer reports
   `truncated_past_seal`. Whoever can delete past a seal can also insert a
   checkpoint excusing it — the same limitation entry 12 describes, and the
   same answer: pin `lastHash` outside this database.
12. **Truncation of the most recent audit events is detectable only if you
   seal, and only against someone who does not also remove the seals.** Replay
   catches any edit to a recorded event, the removal of one from the middle, and
   the removal of the first. It cannot catch the removal of the last *n*:
   nothing in the chain records where it was supposed to end, so what remains
   verifies cleanly. Since `0.16.0`, `sealAuditChain()` writes a row recording
   the head at a moment, and `verifyAuditChain()` reports
   `truncated_past_seal` when the head is behind one. Schedule it and routine
   truncation stops being invisible. **It is not a solution and we will not
   describe it as one**: the seal lives in the same database as the events, so
   whoever deletes the rows can delete the seals in the same transaction. The
   only fix that leaves the blast radius is still to pin `lastHash` somewhere
   your database administrator cannot rewrite and compare it on the next run.
   Doing that is your job, not ours. `UPDATE` and `TRUNCATE` are refused at the
   database; `DELETE` is refused unless a transaction declares
   `filelayer.audit_trim`; all of it is a rule and a trigger the table's owner
   can drop.
13. **The audit log is trimmable but has no retention policy of its own, and
   nothing schedules one.** Since `0.16.0`, `trimAuditChain()` removes old
   events and leaves an `audit_checkpoint` row recording the hash the chain had
   reached, so a trimmed chain still verifies and `verifyAuditChain()` reports
   an attested gap rather than tampering. Choosing a policy and running it is
   yours: nothing is trimmed unless you ask, so **`audit_event` still grows
   without bound in a deployment that never calls it.** Replay is sequential by
   construction and its TIME is linear in what the tenant has accumulated since
   its last trim; verification has been bounded in memory since `0.14.0`, which
   is a different property. A trim is attested, not prevented: the same
   privileged path that removes events can remove them without writing a
   checkpoint, and that is reported as tampering, which is the point.
14. **`fl.store` and `fl.store.db` are public, and nothing on them authorizes
   anything.** `PostgresStore` is the engine's dependency surface: every method
   on it reads and writes rows directly, with no capability check and no audit
   event. It is exported, and `fl.store.db` reaches the raw query interface, so
   **any code running in your process that holds a `Filelayer` can read or
   change any tenant's files and leave no trace in the log.** That is not a
   hole to be closed -- an engine whose store it cannot reach is an engine that
   cannot work, and the same is true of the `pg.Pool` you handed us, which you
   already hold. It is a statement about where the boundary is: the boundary is
   your process, and `authorize()` protects it from the outside, not from the
   inside. Treat `fl.store` the way you treat your database credentials.
   `@filelayer/sdk`, when it exists, must not re-export it.
15. **A proxied delivery is audited at the decision, not at the last byte.** The
   allow event and the download-cap charge happen before any bytes move, so a
   transfer that dies mid-stream is recorded as an allowed read and still spends
   the cap. "Every access on the record" means every authorization decision. On
   the redirect path a `file.deliver` event does record the handoff; on the proxy
   path there is no event that says the bytes arrived.
16. **There is no way to adopt an object that is already in your bucket.** The
   storage key is chosen by the library, `<orgId>/<fileId>`, and every write
   path goes through a call that mints a new file row. There is no
   `importExisting()`, no "register this key", and no way to point a file row
   at bytes somebody else wrote. So **an application migrating to Filelayer
   with files already in a bucket has to copy them**: read each object, call
   `upload()` or `files.put()`, and either delete or leave the original. For a
   large bucket that is a real job with a real egress bill, and it is the first
   thing a prospective adopter with existing data runs into.

   Deliberate, and the reason is the half of the unique index that the key
   participates in: `UNIQUE (storage_provider, storage_key)` is what makes a
   file row and an object the same thing. Letting a caller supply a key would
   let two rows claim one object, or one row claim an object the caller does
   not own, which is ambient authority through the back door. But it is a cost
   paid at exactly the moment somebody decides to adopt this, and saying so
   here is cheaper than letting them find out.
17. **The usage report does not measure errors or `unshare()`.** In format 1,
   `errors` is always `null`: nothing records an error anywhere a report can
   read it, so a failing deployment and a healthy one look the same in it.
   `ops.unshare` is always `null` too, because `unshare()` writes one
   `grant.revoke` per grant it removes and nothing of its own, so it is counted
   inside `share_revoke`. Both say so in the report's `notes`
   (`errors_not_measured`, `unshare_not_recorded`). See
   [docs/USAGE-REPORT.md](docs/USAGE-REPORT.md).
18. **A caller can still learn, in two narrow ways, whether an org id
   exists.** The answer to a stranger is the same for an org that exists and
   one that does not (since 0.37.0, `test/org-existence.test.ts`), and a
   refused `orgs.setRole` or `orgs.removeMember` registers nobody either way
   (since 0.37.1), except:
   - `shares.create(file, { withOrg })` creates the grant for an org in the
     same project and answers `404 not_found` for one that does not exist,
     because a grant to another org in the project is the feature. An org in
     another project, or a deleted one, answers like a missing one. So someone
     allowed to share a file can learn which org ids exist in your project.
   - The answer is the same; the time it takes is not. A refusal for an org
     that exists does more work, about 1.5 to 5 times as long depending on the
     call (`put` least, `list` most), measured in-process on PGlite by the
     cold reviews of 0.37.0. Repeated requests can measure it.

   If your org ids are guessable (sequential, or a customer's name), decide
   the subject org in your own route, from your own data, rather than from
   what the user typed.
19. **The lower layers the package exports are not guarded against malformed
   input.** Since 0.37.1 every public method declared `async` on `Filelayer`
   and on `fl.files`, `fl.orgs`, `fl.shares` and `fl.ids` turns a database
   error caused by a malformed argument (a NUL byte, an object where a string
   goes, a value Postgres cannot read as its column type) into
   `invalid_argument` with no SQL text and no internal id, keeping the original
   as `err.cause` for the server log (`test/input-guard.test.ts`). These
   exports sit under that API and are not wrapped: `PostgresStore` (and
   `fl.store`), `auditReader`, `readAuditLog`, `verifyAuditChain`,
   `readAuditCheckpoints`, `buildUsageReport` and `withTransaction`. A raw
   Postgres error from them still carries the statement in `query` and its
   parameters in `params`. Do not pass request input to them directly, and do
   not return a caught error's fields to the caller: log them, and answer with
   `code` when it is a `FilelayerError` and a plain 500 when it is not.
20. **Changes reach `main` only through a pull request, but GitHub does not
   check who merges it.** The rule on `main` requires a pull request and
   every required CI check, and refuses force-pushes and deletion. It requires
   no approving review. The AI coding agents that work in this repository use
   the maintainer's GitHub account, so to GitHub a merge by the maintainer and
   a merge by an agent are the same thing. That only the maintainer merges is
   enforced by the configuration the agents run under, which refuses them the
   merge, and not by GitHub. What would close it: a GitHub account of their
   own for the agents, and one required approving review on `main`, so that a
   merge needs the maintainer's account.
21. **On some S3-compatible servers, direct upload is refused, and only one
   header is tested.** Servers with the flaw known as
   [PickBucket](https://act.security/resources/pickbucket-s3-vulnerability)
   act on an `x-amz-copy-source` header that was not signed, so a user with an
   upload URL could copy any object your storage key can read. Since 0.38.2,
   `createUpload()` tests the storage and answers `storage_unsafe` on such a
   server; `upload()` still works. `filelayer` does the same since
   1.0.0-alpha.3.1, where every upload with `s3()` is direct, so there all
   uploads stop. What this does not cover:

   - Other unsigned `x-amz-*` headers. We have not tested what they do on
     these servers.
   - A server that changes while your app is running. The answer is kept until
     the process restarts.
   - A storage adapter you wrote yourself, unless it has the method
     `copiesOnUnsignedHeader()`.
   - Copies made before you upgraded. They look like any other upload.

   The test can also refuse a safe server. It accepts a refusal only with the
   code `AccessDenied` or `SignatureDoesNotMatch`; with any other answer,
   direct upload stays refused. The error gives the status and the code: if
   this happens to you, open an issue with both.

   To close it, upgrade the server, or put a proxy in front that removes any
   `x-amz-*` header that is not signed, or refuses the request with a 403 and
   an S3 error body whose code is `AccessDenied`. Give Filelayer a storage key that can
   reach only its own bucket. Tested: MinIO
   `RELEASE.2025-10-15T17-29-55Z` and silo `RELEASE.2026-09-03` copy; silo
   `RELEASE.2026-09-16` and Cloudflare R2 refuse. Backblaze B2
   is untested.
22. **A call to an S3 store has no time limit, except the copy check.** A
   store that stops answering, before its headers or in the middle of a body,
   holds the request, and the database connection it may have open, until
   Node's HTTP client gives up: about 300 seconds, measured on Node 22.23 and
   26.13 against a server that sent no headers, and against one that stopped
   in the middle of a body. The test of item 21 is the exception: it answers
   within 15 seconds (`COPY_CHECK_LIMIT_MS`). `filelayer`, the package that is
   to become 1.0 and is in pre-release now, limits each control call to the
   store to 10 seconds (completing an upload from your own code, to 120) and
   all of them in a request to its handler to 20, though not the transfer of
   a file's bytes, and on Node 22 only from 1.0.0-alpha.6, its next
   pre-release. In this package, put a time limit in front of the app, such
   as a proxy's or a platform's request timeout.

---

## Why this is a separate file

It was 117 of the README's 528 lines, which a reader pointed out on 5 October
2026 reads as fragility rather than as candour -- and he was right about the
effect even though the content is the point. Moving it changes nothing about
what is disclosed: it ships in the npm tarball, so an install has it on disk,
and the README keeps the five that would actually make somebody walk away.

What is NOT the reason: shortening the list. If anything here is ever removed
rather than fixed, that is a defect in this file.
