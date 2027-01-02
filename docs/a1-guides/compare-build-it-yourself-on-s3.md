---
path: /compare/build-it-yourself-on-s3
title: Filelayer vs building it yourself on S3
description: Private user files in a SaaS app: an S3 bucket with presigned URLs and your own permission code, or Filelayer on the same bucket. What each leaves to your code, where building it yourself wins, and when to pick which.
---

# Filelayer vs building it yourself on S3

## How do I isolate files per organization in S3 for a multi-tenant SaaS?

Keep the bucket private, record which organization each file belongs to, and check it in your server before signing every URL. If you'd rather not write and test that yourself, Filelayer is an alternative for Node.js apps. We make it: it does that check on Filelayer Managed, or on your own Postgres and bucket.

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)). It doesn't keep a backup copy of your files.

Most teams that need private user files in a SaaS app don't pick a product. They put the files in S3 or an S3-compatible bucket, hand out presigned URLs, and write the permission checks in their own database. That is the most common alternative to Filelayer, so it comes first.

## What each option is

**Building it yourself on S3.** The bucket stays private. Your server checks who is asking, then signs a short-lived URL so the browser uploads or downloads straight from the bucket.
- AWS describes presigned URLs as bearer tokens: whoever holds one has the access it grants. With the SDK or CLI one can last up to 7 days; one signed with temporary credentials ends when those credentials do. ([S3 User Guide](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), checked 9 Dec 2026)
- Everything above the bucket is your code: which workspace a file belongs to, who may read it, share links, what happens on delete, what gets recorded.
- The same code runs on S3, Cloudflare R2, Backblaze B2 and other S3-compatible stores by changing the endpoint.

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app, keeps its records in your Postgres (in a schema of its own, `filelayer`) and the bytes in your S3 or R2 bucket. It owns one abstraction: a file belongs to a user and a workspace, and every upload, list, download, share and delete by a signed-in user goes through one access check that takes the user, the workspace and the role from your app's session. Two paths skip the session by design: a public file is served on its public route, and a share link is redeemed with its own token.

**Before you choose Filelayer Managed.** It is an alpha. Share links and public files stop opening at 80% of the plan's units on Free, and on Pro when its included units are used, until the next month ([pricing](/pricing)). Managed is for businesses and professionals, and its terms don't allow health data, other special categories of personal data, or data about criminal convictions. You choose the EU or the US for where files are stored when you create the project.

## What each leaves to your code

| | Building it yourself | Filelayer |
|---|---|---|
| The bucket, its credentials, CORS | Yours | Self-hosted, yours (`npx filelayer check` tells you if CORS is missing). On Filelayer Managed, none to set up |
| Who the user is, which workspace, their role | Your sign-in and membership records | Your sign-in and membership records, returned by one function, `resolveActor` |
| Which files a user may list, read, share or delete | A check you write in every route that touches files | One check in the library, behind the routes it mounts in your app |
| A file of another workspace | Whatever your route answers | 404, the same answer as a file that doesn't exist |
| Share links that expire, cap downloads and can be revoked | A table and a redemption path you design; the presigned URL itself can't be revoked | `shares.link` with `expiresIn` and `maxDownloads`, and `shares.revoke`, which stops the link on the next request |
| Delete and undo | Your choice of soft delete, and a job to remove the bytes | Trash for 30 days by default, `files.restore`, and `fl.jobs.run()` to purge |
| Testing that workspaces stay apart | Tests you write | `npx filelayer prove_isolation`: two real sessions in two workspaces, every cross-workspace attempt, each with the request and the answer |

One thing stays the same on both sides: a signed download URL already handed out keeps working until it expires. With Filelayer it lives 60 seconds by default (`downloadUrlLifetime`), and never more than 5 minutes on Managed, and revoking a link stops the next request, not a URL issued a moment before.

## Where building it yourself wins

- **Nothing new to depend on.** No library, no schema someone else designed, no project whose maintenance you are trusting. Filelayer 1.0 came out on 3 January 2027.
- **You know every line.** When something breaks, the SQL and the signed URL tell you exactly what happened.
- **Any language.** Filelayer is TypeScript on Node.js 22.18 or later. With a Python, Go, Ruby or PHP backend, building it yourself is the answer.
- **Small scopes stay small.** Public files, avatars, or files only their uploader sees don't need workspaces, roles or share links. A private bucket and a presigned URL per request is the whole design.
- **A guardrail in the bucket.** A bucket policy can refuse presigned requests whose signature is older than a limit (`s3:signatureAge`; AWS's example uses 10 minutes), so a bug can't hand out a week-long URL. ([S3 User Guide](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), checked 9 Dec 2026)
- **Familiar parts.** The tricky pieces are ordinary Postgres (a guarded `UPDATE … RETURNING` for a download cap, transactions) and the AWS SDK, both widely documented.

## What Filelayer adds

- **The permission is part of the file.** Owner, workspace, role, access (`private`, `workspace`, `public`), share links with revocation, and trash are one model with one API, not tables and checks spread across routes.
- **Isolation you can test in your own app.** `prove_isolation` signs in as user A in workspace A and user B in workspace B, uploads as A, and as B tries to list, get, download, trash, share, restore and change access of A's file, then checks that a revoked link stops and that a workspace named in the request is ignored. It checks these cases in your running app and nothing more; it is not a security audit.
- **On your Postgres and your bucket, or managed.** Self-hosted, in your process, with storage adapters for S3, R2 and disk. Filelayer Managed runs the same API with one key.
- **Setup and checks from the command line.** One specification generates the API reference, the SDK types, MCP tool definitions and the Agent Skill. `npx filelayer init` shows the setup for Next.js or Express with Clerk, Auth.js or your own sessions, and writes it with `--apply`; `npx filelayer check` says what to fix.

## When to pick which

**Build it yourself** if:
- your files are public or belong to a single user;
- your backend is not Node.js;
- you need no share links that can be revoked one by one;
- you would rather own every line than adopt a library that reached 1.0 in January 2027.

**Use Filelayer** if:
- you build a B2B SaaS on Node.js where files belong to customer workspaces with roles;
- customers share files with people outside the workspace and need to take those links back;
- you want one place that decides who sees which file, and a test that proves it in your app;
- you have read the [stability policy](/stability).

## Access record, self-hosting and licence

**Building it yourself on S3.**
- Access record: S3 can record requests in two ways. Server access logs are off by default ("By default, Amazon S3 doesn't collect server access logs") and record each request with the AWS requester, not your app's user, and "server logging is not meant to be a complete accounting of all requests". CloudTrail data events can record object reads; they are off by default, at an extra charge. Which of your users opened which file is a record your own code writes. ([Server access logging](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ServerLogs.html); [Enabling server access logging](https://docs.aws.amazon.com/AmazonS3/latest/userguide/enable-server-access-logging.html); [Log format](https://docs.aws.amazon.com/AmazonS3/latest/userguide/LogFormat.html); [CloudTrail for S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/cloudtrail-logging-s3-info.html); checked 18 Dec 2026)
- Self-hosting: your code runs where you run it; the storage is Amazon S3, which AWS describes as "an object storage service". ([What is Amazon S3?](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html), checked 18 Dec 2026)
- Licence: your code is yours; S3 is used under the AWS Customer Agreement. ([AWS Customer Agreement](https://aws.amazon.com/agreement/), checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- AWS S3 User Guide, "Download and upload objects with presigned URLs": https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html (checked 9 Dec 2026)
- AWS S3 User Guide, "Logging requests with server access logging": https://docs.aws.amazon.com/AmazonS3/latest/userguide/ServerLogs.html (checked 18 Dec 2026)
- AWS S3 User Guide, "Enabling Amazon S3 server access logging": https://docs.aws.amazon.com/AmazonS3/latest/userguide/enable-server-access-logging.html (checked 18 Dec 2026)
- AWS S3 User Guide, "Amazon S3 server access log format": https://docs.aws.amazon.com/AmazonS3/latest/userguide/LogFormat.html (checked 18 Dec 2026)
- AWS S3 User Guide, "Logging Amazon S3 API calls using AWS CloudTrail": https://docs.aws.amazon.com/AmazonS3/latest/userguide/cloudtrail-logging-s3-info.html (checked 18 Dec 2026)
- AWS S3 User Guide, "What is Amazon S3?": https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html (checked 18 Dec 2026)
- AWS Customer Agreement: https://aws.amazon.com/agreement/ (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`: settings, operations `shares.link`, `shares.revoke`, `files.restore`, build tool `prove_isolation`
