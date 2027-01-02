---
path: /compare/vercel-blob
title: Filelayer vs Vercel Blob: when owner-only is not enough
description: Vercel Blob private storage and Vercel's agent prompt build an owner-only private file library. What it takes when files belong to customer workspaces, are shared and taken back, and go to a trash. Where Vercel Blob wins.
---

# Filelayer vs Vercel Blob: when owner-only is not enough

## How do I implement per-file permissions in a Next.js app with Postgres?

On Vercel Blob, keep the owner and the workspace of each file in Postgres and check them in the route that serves it. If files are shared by teams with roles, Filelayer is an alternative. We make it: it does those checks for you, on Filelayer Managed or on your own Postgres and bucket.

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)). It doesn't keep a backup copy of your files.

If your Next.js app is on Vercel, Vercel Blob is the storage already in your platform, and Vercel publishes a prompt that a coding agent can follow to build a private file library on it. For files that belong to the person who uploaded them, that is a sound design. This page is about what comes next: files that belong to a customer workspace, are shared with someone and taken back, and can be deleted and restored.

## What each option is

**Vercel Blob, private storage.** Private Blob stores require authentication for every read and write; a private blob's URL is not publicly accessible. Your app serves a private file through a route that authenticates the request, fetches the blob with the SDK and streams it back. ([Private storage](https://vercel.com/docs/vercel-blob/private-storage), last updated 15 Sep 2026; private stores generally available since 30 Jun 2026, [changelog](https://vercel.com/changelog/vercel-private-blob-is-now-generally-available))
- **Signed URLs** give time-limited access to one pathname, for `get`, `head`, `put` or `delete`, valid for up to 7 days; uploads can be limited by content type and size. ([Vercel Signed URLs](https://vercel.com/docs/vercel-blob/vercel-signed-urls), last updated 15 Sep 2026)
- **Per-user rules are your code.** Vercel's own migration guide says Blob has no policy layer: code that holds a store's credentials can read, write and delete every blob, so you keep the credentials on the server and check the user before each operation. ([Migrate from Supabase Storage to Vercel Blob](https://vercel.com/kb/guide/migrate-from-supabase-storage-to-vercel-blob), published 3 Dec 2026, updated 16 Dec 2026)

**Vercel's agent prompt**, "Build a private file upload app with Vercel Blob", asks for an owner-only library: signed-in users upload, list and download their own documents, with ownership taken from the server session, server-generated paths, short-lived presigned URLs issued after the ownership check, byte validation and size limits, and tests with two users for list and download isolation and tampered ids. It keeps sharing, public links, deletion and inline previews out of the first version. ([prompt](https://vercel.com/kb/prompts/build-private-file-upload-app), last updated 7 Nov 2026)

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app on your Postgres and your S3 or R2 bucket; Filelayer Managed runs it for you. A file belongs to a user and a workspace, and every upload, list, download, share and delete by a signed-in user goes through one access check that takes the user, the workspace and the role from your app's session. Two paths skip the session by design: a public file is served on its public route, and a share link is redeemed with its own token.

**Before you choose Filelayer Managed.** It is an alpha. Share links and public files stop opening at 80% of the plan's units on Free, and on Pro when its included units are used, until the next month ([pricing](/pricing)). Managed is for businesses and professionals, and its terms don't allow health data, other special categories of personal data, or data about criminal convictions. You choose the EU or the US for where files are stored when you create the project.

## Owner-only, and the next three steps

| What the app needs | On Vercel Blob, your code adds | With Filelayer |
|---|---|---|
| **Files that belong to a customer workspace**, seen by its members by role | A workspace column on your files table, membership and role checks in every route that lists, downloads or deletes, and paths that can't cross workspaces | The workspace and role your `resolveActor` returns; access `private`, `workspace` or `public` per file; another workspace's file answers 404 |
| **Sharing with someone outside, and taking it back** | A share table, a redemption route that checks expiry, a download cap and revocation on each request, then signs or streams | `shares.link` with `expiresIn` and `maxDownloads`; `shares.revoke` stops the link on the next request |
| **Delete, and undo** | A soft-delete column, a restore path, and a job that removes the blob when the retention ends | Trash for 30 days by default, `files.restore`, and `fl.jobs.run()` to purge |
| **A test that workspaces stay apart** | Tests you write, extending the prompt's two-user tests to workspaces, roles and links | `npx filelayer prove_isolation`, with two real sessions in two workspaces |

On both sides, a signed download URL already handed out works until it expires. With Filelayer a download URL lives 60 seconds by default, and never more than 5 minutes on Managed.

`prove_isolation` uploads as user A in workspace A, and as user B tries to list, get, download, trash, share, restore and change access of A's file, then checks that a revoked link stops and that a workspace named in the request is ignored. It checks these cases in your running app and nothing more; it is not a security audit.

## Where Vercel Blob wins

- **It is already in your platform.** No bucket, no storage credentials to manage on Vercel (the SDK authenticates with OIDC), and the store connects to the project from the dashboard or the CLI.
- **Owner-only files.** When each file belongs to the person who uploaded it, the prompt's design is complete: ownership from the session, short-lived URLs, byte checks, isolation tests.
- **Public files and media.** Vercel's CDN caches every blob, and for public blobs the browser reaches the CDN directly. ([Vercel Blob](https://vercel.com/docs/vercel-blob), last updated 26 Aug 2026)
- **Python as well as JavaScript.** Vercel publishes a Python SDK. Filelayer is TypeScript on Node.js.
- **Filelayer doesn't store in Vercel Blob.** It runs on Vercel. Self-hosted, its storage is S3, R2 or disk, and it needs a Postgres database; Filelayer Managed brings its own. If you want Blob as your storage, build on Blob.

## What Filelayer adds

- **The permission is part of the file.** Owner, workspace, role, access, share links with per-link revocation, and trash are one model with one API, behind one check in the routes it mounts.
- **Isolation you can test in your own app**, with the scope stated above.
- **Setup and checks from the command line.** `npx filelayer init` shows the setup for Next.js with Clerk, Auth.js or your own sessions, and writes it with `--apply`; `npx filelayer check` says what to fix.

## When to pick which

**Pick Vercel Blob** if your app is on Vercel and the files belong to the person who uploaded them, or are public. Start from Vercel's prompt.

**Pick Filelayer** if files belong to customer workspaces with roles, people share them and you need to take links back one by one, deleted files must be recoverable, and you accept a library that reached 1.0 in January 2027.

## Access record, self-hosting and licence

**Vercel Blob.**
- Access record: Observability has a Blob tab with data transfer, download volume, cache activity and API operations, which can be broken down by user agent, edge region and client IP. The longest range Observability can read depends on the plan: 12 hours on Hobby, 1 day on Pro, 3 days on Enterprise and 30 days with Observability Plus. A list of who read each blob is not stated in its documentation. ([Observability insights](https://vercel.com/docs/observability/insights); [Observability](https://vercel.com/docs/observability); checked 18 Dec 2026)
- Self-hosting: not stated in its documentation.
- Licence: proprietary, under the Vercel Terms of Service; the `@vercel/blob` SDK is Apache-2.0. ([Terms](https://vercel.com/legal/terms); [vercel/storage licence](https://github.com/vercel/storage/blob/main/license.md); checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- Vercel, Private storage: https://vercel.com/docs/vercel-blob/private-storage (last updated 15 Sep 2026; read 10 Dec 2026)
- Vercel, Signed URLs: https://vercel.com/docs/vercel-blob/vercel-signed-urls (last updated 15 Sep 2026; read 10 Dec 2026)
- Vercel, Private Blob generally available: https://vercel.com/changelog/vercel-private-blob-is-now-generally-available (30 Jun 2026)
- Vercel, Migrate from Supabase Storage to Vercel Blob: https://vercel.com/kb/guide/migrate-from-supabase-storage-to-vercel-blob (published 3 Dec 2026, updated 16 Dec 2026)
- Vercel, Vercel Blob overview: https://vercel.com/docs/vercel-blob (last updated 26 Aug 2026)
- Vercel, prompt "Build a private file upload app with Vercel Blob": https://vercel.com/kb/prompts/build-private-file-upload-app (last updated 7 Nov 2026)
- Vercel, Observability insights: https://vercel.com/docs/observability/insights (checked 18 Dec 2026)
- Vercel, Observability: https://vercel.com/docs/observability (checked 18 Dec 2026)
- Vercel, Terms of Service: https://vercel.com/legal/terms (checked 18 Dec 2026)
- Vercel, @vercel/blob licence: https://github.com/vercel/storage/blob/main/license.md (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
