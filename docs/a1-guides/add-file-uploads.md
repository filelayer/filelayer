---
path: /guides/add-file-uploads
title: Add file uploads to a Next.js app
description: Direct browser uploads to your own bucket, private by default and scoped to each customer workspace. Self-hosted on your Postgres, set up with one command.
replaces: docs/QUICKSTART.md, docs/guides/private-file-uploads.md
---

# Add file uploads to a Next.js app

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.3.1`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed (one API key, nothing to run) is not open yet.
>
> Use 1.0.0-alpha.3.1 or later. Earlier alphas have a [security defect](https://github.com/filelayer/filelayer/security/advisories/GHSA-42rm-gr8p-fwh8) with some self-hosted S3-compatible servers.

This guide adds file uploads to a Next.js App Router app that already has sign-in (Clerk or Auth.js). When you finish:
- the browser uploads straight to your bucket, and your server never handles the bytes;
- every file belongs to a user and a workspace;
- a file is private to the person who uploaded it unless you open it to the workspace;
- users can list, download and delete what they are allowed to.

## Is this the right guide for you?

| Your case | What fits better |
|---|---|
| Public images only (avatars, logos, product photos), no permissions | A public bucket or an upload service. See [Public files and avatars](/guides/public-files-avatars) |
| Your app already runs on Supabase | Supabase Storage keeps files next to your database and auth |
| Customer documents that must stay inside each customer's workspace | This guide |

## What you need

- A Postgres database. Filelayer keeps its tables there, in a schema of their own called `filelayer`.
- An S3-compatible bucket (AWS S3, Cloudflare R2 or Backblaze B2) with its credentials on your server.
- Node.js and a Next.js App Router app with sign-in.

## 1. Install and run init

{{init: next.clerk}}

`npx filelayer init --apply` (shown above: the real output with alpha.3.1) detects Next.js and your auth library and writes the Filelayer setup file and the route that mounts the handler, and prints the environment variables to fill in. Run it without `--apply` first to see what it would write.

## 2. Tell it who is asking

Your app already knows who is signed in. Filelayer asks your app on every request for three things: the user, the workspace and the role. It keeps no member list of its own.

The function that does it is `resolveActor`, in the `lib/filelayer.ts` that init wrote above. With Auth.js, init writes this one instead:

{{init: next.authjs}}

A signed-in user who is not a member of the workspace has `role: null`. They get a 404, and the attempt is recorded.

## 3. Mount the route

`init` already wrote `app/api/filelayer/[...path]/route.ts`, which mounts the handler (step 1).

With Clerk, if your middleware uses `auth.protect()`, `init` also opens `/api/filelayer/(.*)` in it so the handler can answer. The handler still asks your `resolveActor` on every request.

## 4. Upload from the browser

{{example: guides.examples.upload.next.*}}

Files are private to the uploader by default. To let the whole workspace see a file, upload it with `access: "workspace"`. Files larger than 16 MiB (the `multipartThresholdBytes` setting) go up as multipart uploads; an interrupted one can be resumed for 24 hours with the client's `files.resume`.

Your bucket needs a CORS rule that lets your app's origin send the upload. `npx filelayer check` tells you if it is missing.

## 5. List, download and delete

{{example: operations.files.list#first page}}

{{example: operations.files.downloadUrl#a download URL}}

{{example: operations.files.delete#trash}}

A download URL lives 60 seconds by default (`downloadUrlLifetime`). Deleting moves a file to the trash for 30 days (`trashRetention`); `files.restore` brings it back.

## 6. Check it, then check that one workspace cannot see another

{{example: buildTools.check}}

{{example: buildTools.prove_isolation}}

`check` reads your setup and says what to fix. `prove_isolation` uses two real sessions, user A in workspace A and user B in workspace B, and as B tries to list, get, download, trash and share A's file. It checks these cases in your running app and nothing more; it is not a security audit. Run it before you ship, and again after you change how you resolve the user. How to get the two sessions from a browser: [Prove isolation](https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.3.1/packages/a1/docs/PROVE-ISOLATION.md).

## Deploying on Vercel or several instances

On one long-running server, the defaults create the tables on first use and run the cleanup by themselves. On serverless (Next.js on Vercel), migrate in the deploy step and run the cleanup on a schedule:

{{example: guides.examples.deploy.next.*}}

## What this release does not do yet

- **Managed.** One API key and nothing to run is not open yet. The API is the same in both modes.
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
- **Anything managed, today.** This release runs in your app on your infrastructure. If you want nothing to run, UploadThing and Supabase Storage are managed now.

## Sources

- Filelayer 1.0.0-alpha.3.1 specification: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.3.1/packages/a1/spec/filelayer.yaml
- Prove isolation: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.3.1/packages/a1/docs/PROVE-ISOLATION.md
- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (read 10 Dec 2026)
- Supabase, Image transformations: https://supabase.com/docs/guides/storage/serving/image-transformations (updated 26 Nov 2026)
