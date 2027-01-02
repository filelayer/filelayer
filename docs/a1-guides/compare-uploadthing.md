---
path: /compare/uploadthing
title: Filelayer vs UploadThing
description: UploadThing is a hosted upload service with nothing to run. Filelayer decides which user of which workspace may list, download and share each file, on Filelayer Managed or on your own Postgres and bucket. Where each wins.
---

# Filelayer vs UploadThing

## What are alternatives to UploadThing that support organization roles and revocable links?

Filelayer is one, for Node.js apps. We make it: it has roles per workspace and share links you can revoke one by one, on Filelayer Managed or on your own Postgres and bucket. If your files are public, or you want a hosted service with a longer record, UploadThing is the better fit.

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)). It doesn't keep a backup copy of your files.

## What each option is

**UploadThing.** A hosted upload service, with nothing to run.
- By default a file is reachable by its URL alone. With the `private` access setting, a file is not reachable by its URL and needs a short-lived signed URL, generated on your server with `generateSignedURL`. The access setting can be set per app or per route, and per upload when the app lets the request change it (`acl` in UTApi and `uploadFiles`). ([Regions and ACL](https://docs.uploadthing.com/regions-and-acl); [UTApi reference](https://docs.uploadthing.com/api-reference/ut-api); read 10 Dec 2026)
- Private files and regions are on paid plans: the $10 and $25 per month plans list them; the free plan doesn't. ([Pricing](https://uploadthing.com/pricing), checked 9 Dec 2026)

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app, keeps its records in your Postgres and the bytes in your S3 or R2 bucket. A file belongs to a user and a workspace, and every upload, list, download, share and delete by a signed-in user goes through one access check that takes the user, the workspace and the role from your app's session. Two paths skip the session by design: a public file is served on its public route, and a share link is redeemed with its own token.

**Before you choose Filelayer Managed.** It is an alpha. Share links and public files stop opening at 80% of the plan's units on Free, and on Pro when its included units are used, until the next month ([pricing](/pricing)). Managed is for businesses and professionals, and its terms don't allow health data, other special categories of personal data, or data about criminal convictions. You choose the EU or the US for where files are stored when you create the project.

## What each leaves to your code

| | UploadThing | Filelayer |
|---|---|---|
| Storage and delivery | Hosted by UploadThing | Filelayer Managed, or your bucket, through routes the library mounts in your app |
| Private files | The `private` setting and a signed URL you generate | `private` by default, or `workspace`, or `public` when you allow it |
| Which member of which workspace may get a file | Your app's code, before it generates the signed URL | The library's check, from the workspace and role your `resolveActor` returns |
| Listing a workspace's files for one user | Your app's records | `files.list`, filtered by the same check |
| Share links that expire, cap downloads and can be revoked | Your app's code | `shares.link` and `shares.revoke` |
| Delete and undo | Your app's code | Trash for 30 days by default, and `files.restore` |

## Where UploadThing wins

- **Nothing to run.** No bucket, no database tables, no storage credentials. Filelayer Managed needs none of those either, but it has just opened. Self-hosted Filelayer runs on your Postgres and your bucket.
- **Public files.** Files are reachable by URL by default, which is what avatars and product images need.
- **A mature, widely used service.** Filelayer 1.0 came out on 3 January 2027.

## What Filelayer adds

- **The permission is part of the file.** Owner, workspace, role and access decide every list, download and share link, with one API.
- **Share links you can take back one by one.** They expire, and can carry a download cap.
- **Isolation you can test in your own app** with `npx filelayer prove_isolation`, using two real sessions in two workspaces. It checks these cases in your running app and nothing more; it is not a security audit.
- **Your Postgres and your bucket, if you want them.** Self-hosted, the records and the bytes stay in infrastructure you already run, with the same API as Managed.

## When to pick which

**Pick UploadThing** if you want a hosted service with a longer record, your files are public or per-user, and the workspace rules are simple enough to keep in your app.

**Pick Filelayer** if files belong to customer workspaces with roles, users list and share them inside the workspace, links must be revocable one by one, and you accept a library that reached 1.0 in January 2027.

## Access record, self-hosting and licence

**UploadThing.**
- Access record: its pricing lists 7 days of audit log retention on the 2GB App plan and 30 days on the 100GB App and Usage Based plans. What the audit log records is not stated in its documentation. ([Pricing](https://uploadthing.com/pricing), checked 18 Dec 2026)
- Self-hosting: not stated in its documentation.
- Licence: the SDK is MIT; the service is used under the T3 Tools Terms of Service. ([uploadthing LICENSE](https://github.com/pingdotgg/uploadthing/blob/main/LICENSE); [Terms of Service](https://uploadthing.com/info/terms-of-service); checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (read 10 Dec 2026)
- UploadThing, UTApi reference: https://docs.uploadthing.com/api-reference/ut-api (read 10 Dec 2026)
- UploadThing, Pricing: https://uploadthing.com/pricing (checked 9 Dec 2026)
- UploadThing, Terms of Service: https://uploadthing.com/info/terms-of-service (checked 18 Dec 2026)
- UploadThing, SDK licence: https://github.com/pingdotgg/uploadthing/blob/main/LICENSE (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
