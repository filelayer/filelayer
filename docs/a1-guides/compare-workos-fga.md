---
path: /compare/workos-fga
title: Filelayer and WorkOS FGA
description: WorkOS FGA decides whether a user may act on a resource, with hierarchies and inherited roles, across your whole app. Filelayer decides it for files and also stores, delivers, shares and trashes them. What each covers.
---

# Filelayer and WorkOS FGA

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

These two are often mentioned together and answer different questions, so this page says what each covers rather than which is better.

## What each option is

**WorkOS FGA.** Fine-grained authorization that extends WorkOS's role-based access control with hierarchical, resource-scoped access: resources such as workspaces, projects or apps are registered with a type, an id and a parent, and a check answers whether a user may perform an action on a resource. The hierarchy goes up to five levels, with permissions inherited down it ([Resource types](https://workos.com/docs/fga/resource-types)). For many small resources such as files, WorkOS recommends keeping them in your own database and checking access on the nearest parent that FGA manages; more than 5,000 instances of one type in one organization means contacting them (a soft limit). ([FGA](https://workos.com/docs/fga), checked 9 Dec 2026; [High-cardinality entities](https://workos.com/docs/fga/high-cardinality-entities); [Resources](https://workos.com/docs/fga/resources); read 10 Dec 2026)
- WorkOS also offers **Audit Logs**: a record of significant actions in your app, who took them and which resources they touched. ([Audit Logs](https://workos.com/docs/audit-logs), checked 9 Dec 2026)
- FGA covers any resource in your app, not only files.

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app on your Postgres and your S3 or R2 bucket; Filelayer Managed runs it for you. It covers one kind of resource, the file, from end to end: the access decision for each user and workspace, and also the upload, storage, delivery, share links and trash.

## What each covers for a file

| | WorkOS FGA | Filelayer |
|---|---|---|
| May this user act on this file? | Yes, with your resource hierarchy and inherited roles | Yes, with four roles per workspace and the file's access (`private`, `workspace`, `public`) |
| Permissions for everything else in your app | Yes | No: files only |
| Upload and storage of the bytes | Elsewhere: your bucket and your code | Browser uploads straight to storage, multipart and resumable for large files |
| Delivery | Elsewhere | Short-lived signed URLs, or streaming through your app |
| Share links that expire, cap downloads and can be revoked | Elsewhere | `shares.link` and `shares.revoke` |
| Delete and undo | Elsewhere | Trash for 30 days by default, and `files.restore` |
| Where the resources and their relations live | Registered with WorkOS (type, id, parent) | Your app returns user, workspace and role on each request; Filelayer keeps only its file records |

## Where WorkOS FGA wins

- **One authorization model for the whole app.** Projects, records, settings and files under the same rules, with hierarchies deeper than a workspace.
- **Inherited roles across levels of your resource hierarchy**, which Filelayer's four workspace roles don't model.
- **Part of a larger platform:** Audit Logs from the same vendor.
- **Not tied to a language or a storage.** Filelayer is TypeScript on Node.js, managed or on your Postgres and bucket.

## What Filelayer covers besides the decision

- **The rest of the file's life**: upload, storage, delivery, share links with per-link revocation, and trash, behind the same check, in one API.
- **Isolation you can test in your own app** with `npx filelayer prove_isolation`, using two real sessions in two workspaces. It checks these cases in your running app and nothing more; it is not a security audit.

## When to pick which

**Pick WorkOS FGA** if you need one permission model across your whole app, with hierarchies and inherited roles, and you will build the file storage and delivery around it.

**Pick Filelayer** if the problem is user files per workspace, and you want the permission, storage, delivery, links and trash in one place.

## Access record, self-hosting and licence

**WorkOS FGA.**
- Access record: FGA's documentation does not state a record of access checks. WorkOS Audit Logs keep the events your app sends to them: "Before you can emit any Audit Log Events you must configure the allowed event schemas." ([FGA](https://workos.com/docs/fga); [Audit Logs](https://workos.com/docs/audit-logs); checked 18 Dec 2026)
- Self-hosting: hosted by WorkOS, "the cloud-based, hosted service". ([Terms of Service](https://workos.com/legal/terms-of-service), checked 18 Dec 2026)
- Licence: proprietary, under the WorkOS Terms of Service. ([Terms of Service](https://workos.com/legal/terms-of-service), checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- WorkOS, FGA: https://workos.com/docs/fga (checked 9 Dec 2026)
- WorkOS, Audit Logs: https://workos.com/docs/audit-logs (checked 9 Dec 2026)
- WorkOS, FGA high-cardinality entities: https://workos.com/docs/fga/high-cardinality-entities (read 10 Dec 2026)
- WorkOS, FGA resources: https://workos.com/docs/fga/resources (read 10 Dec 2026)
- WorkOS, FGA resource types: https://workos.com/docs/fga/resource-types
- WorkOS, Terms of Service: https://workos.com/legal/terms-of-service (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
