---
path: /guides/add-file-uploads
title: Add file uploads to a Next.js app
description: Direct browser uploads, private by default and scoped to each customer workspace. On Filelayer Managed with one API key, or self-hosted on your own Postgres and bucket.
replaces: docs/QUICKSTART.md, docs/guides/private-file-uploads.md
---

# Add file uploads to a Next.js app

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability).
>
> Use 1.0.0-alpha.3.1 or later. Earlier alphas have a [security defect](https://github.com/filelayer/filelayer/security/advisories/GHSA-42rm-gr8p-fwh8) with some self-hosted S3-compatible servers.

This guide adds file uploads to a Next.js App Router app that already has sign-in (Clerk or Auth.js). When you finish:
- the browser uploads straight to your bucket with URLs the `s3()` store signs, and your server never handles the bytes;
- every file belongs to a user and a workspace;
- a file is private to the person who uploaded it unless you open it to the workspace;
- users can list, download and delete what they are allowed to.

## Is this the right guide for you?

| Your case | What fits better |
|---|---|
| Public images only (avatars, logos, product photos), no permissions | A public bucket or an upload service. See [Public files and avatars](/guides/public-files-avatars) |
| Your app already runs on Supabase | Supabase Storage keeps files next to your database and auth |
| Customer documents that must stay inside each customer's workspace | This guide |

## Start from a working app

Two starters are Next.js apps where each workspace has its own private files: members upload and download, share a file through a link they can take back, and admins read who opened what. Both use `filelayer@1.0.0-alpha.6`.

- [nextjs-clerk-starter](https://github.com/filelayer/nextjs-clerk-starter) signs in with Clerk, and each Clerk organization is a workspace.
- [nextjs-supabase-starter](https://github.com/filelayer/nextjs-supabase-starter) signs in with Supabase Auth, keeps Filelayer's records in your Supabase Postgres and the files in Supabase Storage. It has been tried against a local `supabase start`, not against a hosted Supabase project.

## What you need

Node.js and a Next.js App Router app with sign-in, and one of these two:

| | Filelayer Managed | Self-hosted |
|---|---|---|
| Who runs the database and the storage | Filelayer; you choose the EU or the US for your files | You, on your Postgres and your S3 or R2 bucket |
| What your server holds | One API key | The database and bucket credentials |
| Migrations and cleanup | Done by the service | A deploy step and a scheduled route |
| Price | A Free plan; see [pricing](/pricing) | Free, Apache-2.0 |

Steps 2 to 6 are the same in both.

## 1. Set it up

### On Filelayer Managed

You can create the account in your browser, at [app.filelayer.dev/signup](https://app.filelayer.dev/signup): you enter your email and the code it sends you and, the first time, the details and acceptances below, and your account's panel then opens, where you create a test project and an API key. Or from your terminal, in your app's folder:

```sh
npm i filelayer@next
npx filelayer init --managed --apply --region eu   # or us
```

- It signs you in first: it prints a page and a short code. Open the page, check that the code matches, enter your email and then the 6-digit code it sends you. With a new email, the page also asks for your business details and for you to accept the [terms](/managed/terms), the [data processing agreement](/managed/dpa) and the [acceptable use policy](/managed/acceptable-use). The business details can be left for later: until they are filled in, the account has test projects and keys only, and up to 1 GB of storage. Managed is for businesses and professionals.
- It then creates a test project and writes its key to `.env` as `FILELAYER_API_KEY`, after making sure git ignores that file. It also writes `lib/filelayer.ts` and the route that mounts the handler. You choose where the project's files are stored: `--region eu` or `--region us`. There is no default. That does not keep everything there: some data of every project is stored in the EU, and every request passes through Cloudflare's global network. The full list is in clause 6 of the [data processing agreement](/managed/dpa).
- For production, create a live project (`npx filelayer projects create --name my-app --environment live --region eu`), then `npx filelayer keys create <projectId>` with the id that command prints (`npx filelayer projects list` shows it again), and set that key as `FILELAYER_API_KEY` where your app is deployed. Keep it on the server.

There is no database, bucket, migration or cleanup route to set up. Filelayer does not keep a backup copy of your files. Keep your own copy of any file you cannot afford to lose.

Go on to step 2.

### Self-hosted

Filelayer keeps its tables in your Postgres database, in a schema of their own called `filelayer`, and the bytes in your bucket. Your server holds the credentials of both.

{{init: next.clerk}}

`npx filelayer init --apply` (shown above: the real output with alpha.6) detects Next.js and your auth library and writes the Filelayer setup file and the route that mounts the handler, and prints the environment variables to fill in. Run it without `--apply` first to see what it would write.

## 2. Tell it who is asking

Your app already knows who is signed in. Filelayer asks your app on every request for three things: the user, the workspace and the role. It keeps no member list of its own.

The function that does it is `resolveActor`, in the `lib/filelayer.ts` that init wrote in step 1. It is the same function on Managed and self-hosted. With Auth.js, init writes this file instead (the self-hosted one; on Managed it has no `database` or `storage`):

{{init: next.authjs}}

A signed-in user who is not a member of the workspace has `role: null`. They get a 404, and the attempt is recorded.

## 3. Mount the route

`init` already wrote `app/api/filelayer/[...path]/route.ts`, which mounts the handler (step 1).

With Clerk, if your middleware uses `auth.protect()`, `init` also opens `/api/filelayer/(.*)` in it so the handler can answer. The handler still asks your `resolveActor` on every request.

## 4. Upload from the browser

{{example: guides.examples.upload.next.*}}

Files are private to the uploader by default. To let the whole workspace see a file, upload it with `access: "workspace"`. Files larger than 16 MiB (the `multipartThresholdBytes` setting) go up as multipart uploads; an interrupted one can be resumed for 24 hours with the client's `files.resume`.

Self-hosted, your bucket needs a CORS rule that lets your app's origin send the upload. `npx filelayer check` tells you if it is missing.

## 5. List, download and delete

{{example: operations.files.list#first page}}

{{example: operations.files.downloadUrl#a download URL}}

{{example: operations.files.delete#trash}}

A download URL lives 60 seconds by default (`downloadUrlLifetime`). Deleting moves a file to the trash for 30 days (`trashRetention`); `files.restore` brings it back.

## 6. Check it, then check that one workspace cannot see another

{{example: buildTools.check}}

{{example: buildTools.prove_isolation}}

`check` reads your setup and says what to fix. `prove_isolation` uses two real sessions, user A in workspace A and user B in workspace B, and as B tries to list, get, download, trash and share A's file. It checks these cases in your running app and nothing more; it is not a security audit. Run it before you ship, and again after you change how you resolve the user. How to get the two sessions from a browser: [Prove isolation](https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/docs/PROVE-ISOLATION.md).

## Keep one user or link from using up your units

On Managed, requests are counted per account. Calls to the API arrive from your server, so the service cannot tell your visitors apart there.

- Limit requests per signed-in user in front of the Filelayer route, so that one user cannot use up the account's units.
- Set a download limit on share links with `maxDownloads`. Set it a little higher than you need, because a retry, an email scanner or a chat preview can use one up.
- Limit requests per visitor in front of `/api/filelayer/l/` and `/api/filelayer/p/`, and refuse there with a 429 before calling Filelayer: a request that never reaches us uses no units. Start with a generous limit, because people in one office can share an IP address.

What happens at the limit of a plan is in [pricing](/pricing).

## Deploying self-hosted on Vercel or several instances

On Managed there is nothing more to deploy. Self-hosted, on one long-running server, the defaults create the tables on first use and run the cleanup by themselves. On serverless (Next.js on Vercel), migrate in the deploy step and run the cleanup on a schedule:

{{example: guides.examples.deploy.next.*}}

## What this release does not do yet

- **Sharing with specific people** (their own identity, revocation and a record of what each person opened) is next. Today you share with links that expire, can be limited in downloads and can be revoked. See [Expiring and revocable file links](/guides/expiring-and-revocable-file-links).
- **Removing someone from a workspace doesn't revoke the links they made.** Those links keep opening until they expire (7 days by default, 30 at most), reach their download limit or are revoked, and by default an admin can't revoke links to another member's private files. More in [Private files per customer workspace](/guides/private-files-per-workspace).
- **No thumbnails, virus scanning or text extraction.**
- **The audit log is written but cannot be read** through the API yet.

## Where another option wins

- **Your own S3 or R2 bucket and your own code.**
  - Better if you want no extra dependency or a language other than TypeScript.
  - What you take on: the bucket, CORS, the permission table and a check on every route that touches files.
- **UploadThing.**
  - A hosted upload service with nothing to run. Files are public by URL by default; private files need a short-lived signed URL and are on paid plans ([Regions and ACL](https://docs.uploadthing.com/regions-and-acl)).
  - Which member of which workspace may get that URL is your app's code.
- **Supabase Storage.**
  - If you are already on Supabase, you get auth, database and files in one place, and image transformations on the Pro plan and above ([Image transformations](https://supabase.com/docs/guides/storage/serving/image-transformations)).
  - What you take on: you write the access policies in SQL.
- **A managed service with a longer record.** Filelayer Managed has just opened, and Filelayer is an alpha. UploadThing and Supabase Storage have been running for longer.

## Sources

- Filelayer 1.0.0-alpha.6 specification: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/spec/filelayer.yaml
- Prove isolation: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/docs/PROVE-ISOLATION.md
- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (read 10 Dec 2026)
- Supabase, Image transformations: https://supabase.com/docs/guides/storage/serving/image-transformations (updated 26 Nov 2026)
