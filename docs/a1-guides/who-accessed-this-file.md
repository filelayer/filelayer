---
path: /guides/who-accessed-this-file
title: Who accessed this file?
description: What Filelayer records when someone opens a file or is refused, and what it does not.
---

# Who accessed this file?

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

A customer asks who opened one of their documents, or whether someone outside their workspace tried to. This page shows what Filelayer records for each file, and what it doesn't.

## What is recorded

Each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, named after the operation, with the acting user, the workspace and the file, if it is in that workspace. A download through a share link is recorded too.

| Event | When |
|---|---|
| `file.get`, `file.list` | Someone reads the file's details, or lists files |
| `file.download` | Someone signed in downloads it, or gets a download URL |
| `share.create`, `share.list`, `share.revoke` | A share link is created, listed or revoked |
| `link.download` | Someone downloads through a share link. The link carries no session, so the event has the link and not a person |
| `file.access` | A file is made public, or private again |
| `file.trash`, `file.restore` | A file is deleted to the trash, or brought back |
| `upload.create`, `upload.complete`, `upload.abort` | An upload is started, finished or abandoned |

**Refusals:**
- A signed-in user who is not a member of the workspace (`role: null`) gets a 404, and the attempt is recorded with that user.
- A refusal across workspaces is recorded in the workspace the caller acted in, without naming the file. It is also recorded in the file's workspace, marked `external: true`, with no user and nothing about where it came from; the caller gets the same 404 either way.

## What is not recorded

- Each download of a **public** file. Making a file public is recorded; downloads of it are not.
- A share link that does not exist. A revoked, expired or used-up link, or one whose file is in the trash or purged, also answers 404, and is recorded as a refusal with its reason, about once per link and reason an hour, with no user and nothing about the visitor.
- A `HEAD` request to a share link, which sends no bytes.
- A request with no signed-in user, which gets a 401.
- Completing an upload that is already complete. It returns the file and writes nothing.
- Internal checks that are not a decision about a person and a file.
- Access that bypasses Filelayer: a direct query to the database, or a read straight from the bucket. Keep the bucket private and its credentials on the server.
- Who is behind a share link. If you need to know which person opened a document, give them their own identity. See [Expiring and revocable file links](/guides/expiring-and-revocable-file-links) for how to do that today.
- A download URL already issued keeps working for its lifetime (60 seconds by default), even if the file is trashed or its link revoked after that. The `file.download` event is written when the URL is issued, not each time it is used.

## Reading the trail

Admins and owners read their workspace's trail with `audit.list` (`fl.audit.list` on your server, `client.audit.list` in the browser, `GET /audit`), newest first, filtered by file, user, decision, action and time. An event about another member's private file that the reader may not open shows who, what and when, without ids. Your server can export the whole project's trail, oldest first, with `audit.export`; the mounted handler never serves it.

On Filelayer Managed, the events are kept by the service. Self-hosted, they are rows in your own Postgres, in the `filelayer` schema ([schema at alpha.6](https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/src/schema.ts)). Their table layout is not part of the API and can change before 1.0.

## Where another option wins

- **S3 server access logs**
  - Win: they exist today, need nothing in your app, and record requests to the bucket.
  - Lose: records are delivered on a best-effort basis, most within a few hours, and a record might not be delivered at all ([Amazon S3 server access logging](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ServerLogs.html)). They record the request to the bucket; which user of your app made it, and why your app allowed it, is not in them.
- **Anything you need to read today.** If a customer needs the answer this month, the option above gives you something to query now. This release writes the trail but cannot show it yet.

## Sources

- Filelayer 1.0.0-alpha.6 specification: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/spec/filelayer.yaml
- Filelayer 1.0.0-alpha.6, where refusals are recorded: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/src/core.ts
- AWS, Amazon S3 server access logging: https://docs.aws.amazon.com/AmazonS3/latest/userguide/ServerLogs.html (read 10 Dec 2026)
