---
path: /compare/supabase-storage
title: Filelayer vs Supabase Storage
description: Private files per customer workspace with Supabase Storage and row-level security, or with Filelayer, managed or on your own Postgres and bucket. What each leaves to your code, where Supabase wins, and when to pick which.
---

# Filelayer vs Supabase Storage

## How do I create share links for files that I can revoke, in Node.js?

Give each link its own token and check it on every request, because a signed URL from Supabase Storage can't be revoked on its own. If you don't want to build that, Filelayer is an alternative. We make it: its share links stop on the next request after you revoke them, on Filelayer Managed or on your own Postgres and bucket.

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)). It doesn't keep a backup copy of your files.

## What each option is

**Supabase Storage.** File storage in Supabase's hosted platform, next to its Postgres database and its auth.
- Access control is Postgres row-level security: policies on the `storage.objects` table control uploading, listing, moving, copying, updating, deleting and creating signed URLs, and downloads from a private bucket with the user's token. Storage denies every file operation until a policy allows it. Three things are not checked against the policies: requests made with a secret key, downloads from a public bucket, and the use of a signed URL, whose policies were checked when it was created. ([Storage access control](https://supabase.com/docs/guides/storage/security/access-control), updated 9 Dec 2026, checked 19 Dec 2026)
- Private files are served through signed URLs, or through an authenticated endpoint that takes the user's token. ([Serving assets](https://supabase.com/docs/guides/storage/serving/downloads), updated 5 Nov 2026, checked 9 Dec 2026)
- A CDN, image optimization and resumable uploads over TUS are part of the service; image resizing is on the Pro Plan and above. ([Storage](https://supabase.com/docs/guides/storage), updated 23 Nov 2026; [Image transformations](https://supabase.com/docs/guides/storage/serving/image-transformations))

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app, keeps its records in your Postgres (in a schema of its own, `filelayer`) and the bytes in your S3 or R2 bucket. A file belongs to a user and a workspace, and every upload, list, download, share and delete by a signed-in user goes through one access check that takes the user, the workspace and the role from your app's session. Two paths skip the session by design: a public file is served on its public route, and a share link is redeemed with its own token.

**Before you choose Filelayer Managed.** It is an alpha. Share links and public files stop opening at 80% of the plan's units on Free, and on Pro when its included units are used, until the next month ([pricing](/pricing)). Managed is for businesses and professionals, and its terms don't allow health data, other special categories of personal data, or data about criminal convictions. You choose the EU or the US for where files are stored when you create the project.

## What each leaves to your code

| | Supabase Storage | Filelayer |
|---|---|---|
| Where the rules live | SQL policies on `storage.objects` that you write, often keyed on the object's path and the user's JWT | One model in the library: owner, workspace, role and access per file |
| Workspaces and roles | Your path conventions and your SQL helpers | The workspace and the role your `resolveActor` returns on each request |
| A new route that forgets the check | The database still applies the policy, unless the route uses a secret key: those requests skip every policy | The routes the library mounts apply the check; code that reads your bucket directly is not covered |
| Revoking one share link | You can't revoke a single signed URL. You delete, move or rename the object, which ends every URL for it, or rotate and revoke the Storage signing key, which ends all of them; copies already cached may be served until a CDN purge ([Signing keys](https://supabase.com/docs/guides/storage/security/signing-keys); [Uploads FAQ](https://supabase.com/docs/guides/storage/uploads/faq); [Serving assets](https://supabase.com/docs/guides/storage/serving/downloads)) | `shares.revoke` stops that link on the next request; the file and other links are untouched |
| Delete and undo | Your choice | Trash for 30 days by default, and `files.restore` |
| Testing that workspaces stay apart | Tests you write against your policies | `npx filelayer prove_isolation`, with two real sessions in two workspaces |

A signed URL already handed out keeps working until it expires on both sides. With Filelayer a download URL lives 60 seconds by default, and never more than 5 minutes on Managed.

## Where Supabase wins

- **It is a hosted platform.** Database, auth and storage in one service: no bucket to configure, no Postgres to run, no library to upgrade. Filelayer Managed is hosted too, but it covers files only and has just opened; self-hosted, you operate your own Postgres and bucket.
- **A CDN, and image transformations on the Pro Plan and above.** Filelayer has neither.
- **Rules that live in the database and fail closed.** With no policy, Storage refuses every file operation in a private bucket that isn't made with a secret key, and every client that connects as an ordinary role is bound by the policies.
- **You may already have it.** If your app is on Supabase, private files are a bucket and a few policies in SQL you already write.
- **Many clients and languages.** Supabase has client libraries for the browser, mobile and several server languages ([reference](https://supabase.com/docs/reference): JavaScript, Flutter, C#, Swift, Kotlin, Python). Filelayer is TypeScript on Node.js.
- **A large, widely used platform** with documentation and a community to match. Filelayer 1.0 came out on 3 January 2027.

## What Filelayer adds

- **The permission is part of the file, not of its path.** Owner, workspace, role, access (`private`, `workspace`, `public`), share links with per-link revocation, and trash are one model with one API. Changing who may see a file is a call, not a policy edit.
- **Isolation you can test in your own app.** `prove_isolation` uploads as user A in workspace A, and as user B tries to list, get, download, trash, share, restore and change access of A's file, then checks that a revoked link stops and that a workspace named in the request is ignored. Each check comes back with the request and the answer. It checks these cases in your running app and nothing more; it is not a security audit.
- **Managed, or on your Postgres and your bucket** (S3 or R2), with the same API in both.
- **Setup and checks from the command line.** One specification generates the API reference, the SDK types, MCP tool definitions and the Agent Skill. `npx filelayer init` shows the setup for Next.js or Express with Clerk, Auth.js or your own sessions, and writes it with `--apply`; `npx filelayer check` says what to fix.

## When to pick which

**Pick Supabase Storage** if:
- your app already runs on Supabase, or you want database, auth and files in one hosted service;
- you want a CDN, or image transformations (Pro Plan and above);
- your access rules fit in SQL policies you are happy to own;
- your clients are mobile, or your server is not Node.js.

**Pick Filelayer** if:
- you build a B2B SaaS on Node.js where files belong to customer workspaces with roles;
- customers share files outside the workspace and need to take one link back without touching the file;
- you want a test that proves isolation in your own app;
- you accept a library that reached 1.0 in January 2027.

## Both together

[nextjs-supabase-starter](https://github.com/filelayer/nextjs-supabase-starter) is a Next.js app on Supabase that keeps the files in Supabase Storage, and the workspaces and roles in its own Supabase tables. Filelayer decides who may open each file from the workspace and role the app gives it, and adds share links you can revoke one by one and the record of access. Sign-in is Supabase Auth, and Filelayer's records live in the same Supabase Postgres. It uses `filelayer@1.0.0-alpha.6`, and has been tried against a local `supabase start`, not against a hosted Supabase project.

## Access record, self-hosting and licence

**Supabase Storage.**
- Access record: Storage requests appear in the project's logs, with the request URL, method and IP address; the log field reference lists no user field for them. The retention its documentation gives is for "API and database logs", by plan: 1 day on Free, 7 on Pro, 28 on Team and 90 on Enterprise; a figure for Storage logs is not stated. Platform Audit Logs, on Team and Enterprise, record organization members' dashboard and Platform API actions. ([Logs](https://supabase.com/docs/guides/telemetry/logs); [Log field reference](https://supabase.com/docs/guides/observability/log-field-reference); [Platform audit logs](https://supabase.com/docs/guides/security/platform-audit-logs); checked 18 Dec 2026)
- Self-hosting: yes: "Install and run your own Supabase on your computer, server, or cloud infrastructure." ([Self-hosting](https://supabase.com/docs/guides/self-hosting), checked 18 Dec 2026)
- Licence: the Storage server is Apache-2.0. ([supabase/storage LICENSE](https://github.com/supabase/storage/blob/master/LICENSE), checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- Supabase, Storage access control: https://supabase.com/docs/guides/storage/security/access-control (updated 9 Dec 2026, checked 19 Dec 2026)
- Supabase, Serving assets from Storage: https://supabase.com/docs/guides/storage/serving/downloads (updated 5 Nov 2026, checked 9 Dec 2026)
- Supabase, Storage signing keys: https://supabase.com/docs/guides/storage/security/signing-keys (read 10 Dec 2026, Director's watch)
- Supabase, Uploads FAQ: https://supabase.com/docs/guides/storage/uploads/faq (updated 29 Nov 2026)
- Supabase, Storage overview: https://supabase.com/docs/guides/storage (updated 23 Nov 2026)
- Supabase, Image transformations: https://supabase.com/docs/guides/storage/serving/image-transformations (checked 17 Dec 2026)
- Supabase, Client library reference: https://supabase.com/docs/reference (checked 17 Dec 2026)
- Supabase, Logs: https://supabase.com/docs/guides/telemetry/logs (checked 18 Dec 2026)
- Supabase, Log field reference: https://supabase.com/docs/guides/observability/log-field-reference (checked 18 Dec 2026)
- Supabase, Platform audit logs: https://supabase.com/docs/guides/security/platform-audit-logs (checked 18 Dec 2026)
- Supabase, Self-hosting: https://supabase.com/docs/guides/self-hosting (checked 18 Dec 2026)
- Supabase, Storage server licence: https://github.com/supabase/storage/blob/master/LICENSE (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
