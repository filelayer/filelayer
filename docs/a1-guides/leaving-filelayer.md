---
path: /guides/leaving-filelayer
title: Leaving Filelayer
description: What of a self-hosted Filelayer is yours, how to take the files, links and audit trail with you, and what to delete in which order.
---

# Leaving Filelayer

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.5`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free plan is open.

Before you adopt a library that holds your customers' files, you should know how to stop using it. This page is about self-hosted Filelayer: what it leaves in your database and your bucket, how to take it with you, and what to delete. Leaving Filelayer Managed is not covered here.

## What is yours

Self-hosted, everything Filelayer keeps is in two places you already own:

- **Your Postgres**, in one schema, `filelayer`: the workspaces and users it has been told about, the files and their versions, uploads in progress, links and access (`filelayer."grant"`), the audit trail (`filelayer.audit_event`) and the project's audit key (`filelayer.project_secret`). The signing secret is in your app's configuration, not in the database.
- **Your bucket**: one object per file version, at the key in `filelayer.file_version.storage_key`, which is `w/<workspace>/f/<file>/v/<version>`, under the `prefix` you set if you set one. The object is the bytes that were uploaded: the library does not encrypt them.

It calls nothing else. In the published package, Filelayer's servers are named only by Managed mode (`dist/managed.js`) and by the command-line tool's account commands (`dist/build-tools/account.js`); in the check below, no request leaves the app during the whole run.

The tables are not part of the API and can change before 1.0. Every statement on this page is run against alpha.5 on every commit (see Check it yourself).

## Take it with you

**1. Stop writes.** Unmount the handler, or stop the app, and stop calling `fl.jobs.run`, so nothing is uploaded, trashed or purged while you copy.

**2. Files.** This query lists every file that is not in the trash, in every workspace, with its uploader and the key of its object:

`SELECT f.id, f.name, w.external_id AS workspace, a.external_id AS uploaded_by, v.storage_key, v.content_type, v.size_bytes FROM filelayer.file f JOIN filelayer.workspace w ON w.id = f.workspace_id LEFT JOIN filelayer.actor a ON a.id = f.owner_id JOIN filelayer.file_version v ON v.id = f.current_version_id WHERE f.state = 'ready'`

Copy each object at `storage_key` with your bucket's own tools. Workspaces and users are your app's own ids (`external_id`), so you can match them to your records. Files in the trash have `state` `trashed`; leave the condition out to take them too.

**3. Links and access.** Share links are rows of the same table as access, with `subject_type` `link`. Their secrets are stored only as a hash, so the links themselves cannot be moved; their files, expiry and use can:

`SELECT file_id, expires_at, max_downloads, download_count, revoked_at FROM filelayer."grant" WHERE subject_type = 'link'`

A file shared with its whole workspace has a row with `subject_type` `workspace`; a public file has one with `anonymous`; a private file has neither.

**4. The audit trail.** `fl.audit.export` on your server gives every workspace's events, oldest first, the refusals included. It is an async iterable; resume with `after`, the id of the last event received.

## Delete, in this order

1. Check your copies: the number of objects and of rows, and the bytes of a few.
2. Drop the schema: `DROP SCHEMA filelayer CASCADE`. That removes every table, the audit trail and the audit key at once.
3. Delete the objects under `w/` (under your `prefix` if you set one). Filelayer writes nothing else to the bucket, so the bucket's other objects are untouched. On an S3 or R2 store, also abort any unfinished multipart uploads under `w/`: they are not objects, so a listing of objects does not show them.
4. Remove the package and the handler's route from your app.

## Check it yourself

`node tools/a1-guide-proofs.mjs` in the Filelayer repository installs alpha.5 from npm, runs it with Postgres in the process and the bucket in a folder, uploads files to two workspaces, makes a link and records a refusal, and then does what this page says. It checks that:

- the files query returns every file, private ones included;
- each object read at its `storage_key` is the bytes uploaded;
- the link is one row with its secret absent;
- `fl.audit.export` has both workspaces and the refusal;
- `DROP SCHEMA filelayer CASCADE` leaves no schema;
- deleting under `w/` leaves only the bucket's other objects;
- no request left the app during the whole run.

Each statement it runs must appear on this page exactly as written, so the page and the check cannot drift apart.

## Sources

- Filelayer 1.0.0-alpha.5, the schema: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.5/packages/a1/src/schema.ts
- Filelayer 1.0.0-alpha.5 specification, audit.export: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.5/packages/a1/spec/filelayer.yaml
- The checks behind this page: https://github.com/filelayer/filelayer/blob/main/tools/a1-guide-proofs.mjs
