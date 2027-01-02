---
path: /compare/appwrite
title: Filelayer vs Appwrite Storage
description: Appwrite Storage gives files team and role permissions and file tokens that can expire and be deleted, inside Appwrite's platform. Filelayer does it for files in a Node.js app that keeps its own auth, managed or on your own Postgres and bucket. Where each wins.
---


# Filelayer vs Appwrite Storage

## Should I use Appwrite Storage or Filelayer for files that belong to customer workspaces?

Use Appwrite if your app already runs on Appwrite, or you want database, auth and files from one platform: its Storage gives files permissions per team and role, and file tokens that can expire and be deleted one by one. Filelayer is the alternative when your Node.js app keeps its own auth and database. We make it: the check takes the user, the workspace and the role from your app's session, on Filelayer Managed or on your own Postgres and bucket.

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)). It doesn't keep a backup copy of your files.

## What each option is

**Appwrite Storage.** File storage in Appwrite, a platform that also provides auth, databases and functions, hosted or self-hosted.
- No user has any permission by default, except that a file created with a Client SDK without explicit permissions gives its creator read, update and delete. Permissions are granted on a bucket, for every file in it, or, when the bucket has File Security on, on each file; access at either level is enough. ([Storage permissions](https://appwrite.io/docs/products/storage/permissions), checked 29 Dec 2026; [Permissions](https://appwrite.io/docs/advanced/security/permissions))
- A permission names an action (read, update, delete) and a role: any user, guests, every user with a session, authenticated or anonymous, one user, a team, a role within a team, one membership, or a label. With a Server SDK and an API key with the right scopes, a request has access to every resource regardless of its permissions. ([Permissions](https://appwrite.io/docs/advanced/security/permissions), checked 29 Dec 2026)
- Teams are Appwrite's groups of users: the creator is `owner`, only owners invite and remove members, and other roles are names you choose. ([Teams](https://appwrite.io/docs/products/auth/teams), checked 29 Dec 2026)
- File tokens let someone outside those permissions open one file. They are created in the Console or with a Server SDK and an API key with the `tokens.write` scope, can have an expiry date or none, and can be listed, with the time each was last used, have their expiry changed, and be deleted one by one. ([File tokens](https://appwrite.io/docs/products/storage/file-tokens), checked 29 Dec 2026)
- Buckets can limit file size and extensions, encrypt files and compress them. Image resizing and conversion is on paid plans. ([Buckets](https://appwrite.io/docs/products/storage/buckets); [Image transformations](https://appwrite.io/docs/products/storage/images); checked 29 Dec 2026)

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app, keeps its records in your Postgres and the bytes in your S3 or R2 bucket. A file belongs to a user and a workspace, and every upload, list, download, share and delete by a signed-in user goes through one access check that takes the user, the workspace and the role from your app's session. Two paths skip the session by design: a public file is served on its public route, and a share link is redeemed with its own token.

**Before you choose Filelayer Managed.** It is an alpha. Share links and public files stop opening at 80% of the plan's units on Free, and on Pro when its included units are used, until the next month ([pricing](/pricing)). Managed is for businesses and professionals, and its terms don't allow health data, other special categories of personal data, or data about criminal convictions. You choose the EU or the US for where files are stored when you create the project.

## What each leaves to your code

| | Appwrite Storage | Filelayer |
|---|---|---|
| Where users and workspaces live | Appwrite's users and teams: team permissions refer to them | Your app's auth; your `resolveActor` returns the user, the workspace and the role on each request |
| Where the rules live | Permissions on each bucket or file, set by your code when it creates them | One model in the library: owner, workspace, role and access (`private`, `workspace`, `public`) per file |
| A server route that uses an API key | Has access regardless of the permissions; your code decides for the user | The routes the library mounts apply the check; code that reads your bucket directly is not covered |
| Links for someone outside the workspace | File tokens: expiry optional, deleted one by one, created with a server key or in the Console | `shares.link` with an expiry and an optional download cap, and `shares.revoke` |
| Delete and undo | Not stated in its documentation | Trash for 30 days by default, and `files.restore` |
| Testing that workspaces stay apart | Tests you write against your permissions | `npx filelayer prove_isolation`, with two real sessions in two workspaces |


## Where Appwrite wins

- **One platform.** Auth, databases, functions and storage from one service, hosted or self-hosted. Filelayer covers files only, and expects your app to have its auth and database already.
- **Roles you name.** Permissions can name any role within a team, a single membership or a label, on each file. Filelayer's workspace roles are four and fixed.
- **Many clients and languages.** Client SDKs for web, Flutter, React Native, Apple and Android, and server SDKs in ten languages. Filelayer is TypeScript on Node.js. ([SDKs](https://appwrite.io/docs/sdks), checked 29 Dec 2026)
- **More done to the bytes.** Encryption and compression per bucket, and image transformations on paid plans. Filelayer has no image transformations.
- **An open-source project since 2019.** Its repository was created in April 2019 ([appwrite/appwrite](https://github.com/appwrite/appwrite), checked 29 Dec 2026). Filelayer 1.0 came out on 3 January 2027.

## What Filelayer adds

- **It works with the auth you already have.** Users, workspaces and roles stay in your app (Clerk, Auth.js or your own sessions); Filelayer reads them on each request instead of keeping its own copy.
- **The permission is part of the file.** Owner, workspace, role and access decide every list, download and share link, with one API; changing who may see a file is a call.
- **Share links with a download cap**, besides an expiry and revocation one by one.
- **Isolation you can test in your own app.** `prove_isolation` uploads as user A in workspace A, and as user B tries to list, get, download, trash, share, restore and change access of A's file, then checks that a revoked link stops and that a workspace named in the request is ignored. It checks these cases in your running app and nothing more; it is not a security audit.
- **The access record in your own Postgres**, self-hosted, kept as long as you keep it.

## When to pick which

**Pick Appwrite Storage** if:
- your app already runs on Appwrite, or you want auth, database and files from one platform;
- you need roles you name, per file, or clients for mobile and languages other than Node.js;
- you want image transformations or compression from the storage service.

**Pick Filelayer** if:
- you build a B2B SaaS on Node.js that already has its auth and Postgres, and files belong to customer workspaces with roles;
- customers share files outside the workspace, with links that expire, can carry a download cap and can be taken back one by one;
- you want a test that proves isolation in your own app;
- you accept a library that reached 1.0 in January 2027.


## Access record, self-hosting and licence

**Appwrite Storage.**
- Access record: its documentation says all Appwrite products, Storage among them, provide audit logs, each with the event, the actor (a user, an API key or another actor), the resource, the IP address and the time; they are kept 7 days on Pro and 1 hour on Free. ([Audit logs](https://appwrite.io/docs/advanced/security/audit-logs), checked 29 Dec 2026)
- Self-hosting: yes, with Docker or on Kubernetes with its Helm chart, with the same APIs and SDKs as the hosted service. ([Self-hosting](https://appwrite.io/docs/advanced/self-hosting), checked 29 Dec 2026)
- Licence: the Appwrite server is BSD-3-Clause. ([appwrite LICENSE](https://github.com/appwrite/appwrite/blob/main/LICENSE), checked 29 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- Appwrite, Storage permissions: https://appwrite.io/docs/products/storage/permissions (checked 29 Dec 2026)
- Appwrite, Permissions: https://appwrite.io/docs/advanced/security/permissions (checked 29 Dec 2026)
- Appwrite, Teams: https://appwrite.io/docs/products/auth/teams (checked 29 Dec 2026)
- Appwrite, File tokens: https://appwrite.io/docs/products/storage/file-tokens (checked 29 Dec 2026)
- Appwrite, Buckets: https://appwrite.io/docs/products/storage/buckets (checked 29 Dec 2026)
- Appwrite, Image transformations: https://appwrite.io/docs/products/storage/images (checked 29 Dec 2026)
- Appwrite, SDKs: https://appwrite.io/docs/sdks (checked 29 Dec 2026)
- Appwrite, Audit logs: https://appwrite.io/docs/advanced/security/audit-logs (checked 29 Dec 2026)
- Appwrite, Self-hosting: https://appwrite.io/docs/advanced/self-hosting (checked 29 Dec 2026)
- Appwrite, repository: https://github.com/appwrite/appwrite (checked 29 Dec 2026)
- Appwrite, server licence: https://github.com/appwrite/appwrite/blob/main/LICENSE (checked 29 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
