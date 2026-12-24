---
path: /guides/your-own-access-rules
title: Your own access rules
description: Where a rule of your app, such as an active subscription, decides who gets a file in Filelayer, and what it cannot decide.
---

# Your own access rules

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.5`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free plan is open.

Your app has rules Filelayer does not know: a user may open a document only while their subscription is active, and only if they belong to the customer's finance department. This page shows where such a rule goes, what happens to the user when it says no, and which rules this version cannot enforce.

## Where your rule goes: resolveActor

Filelayer asks your app one question on every request to the mounted handler: who is asking. Your `resolveActor` answers it from the session, with the user, the workspace and the user's role in that workspace, taken from your own records. Filelayer decides from that answer, from the file's access (`private`, `workspace` or `public`) and from three project settings you declare in code: `adminPrivateAccess`, `linkSharing` and `allowPublic`. Two things open a file without a signed-in user. A public file, which needs `allowPublic`, is served at its `publicUrl` to anyone. A share link gives the file to whoever has the link, until it expires, is used up or is revoked, or the file goes to the trash.

So a rule of your app is part of that answer:

- **Which workspace.** A workspace is whatever your app makes it: a customer, or a department of one. "Belongs to the finance department" is resolveActor returning the finance workspace for a user your records place there, and role `null` for anyone else.
- **Which role.** `viewer` reads and downloads and may not upload, delete or share. `member` uploads and manages its own files. `admin` and `owner` manage every file they can see. A rule that should let someone read and not change anything returns `viewer`.
- **No role at all.** A rule that says no returns role `null`. For example, a cancelled subscription:

  `role: subscription.status === "cancelled" ? null : membership.role`

**What the user gets when the rule says no:**
- Role `null`: every call answers 404 `not_found`, as if the files were not there, and each attempt is recorded in that workspace's audit trail with the user.
- No answer at all (resolveActor returns `null`): 401, meaning not signed in, and nothing is recorded.

The setup `init` writes already has resolveActor in it, reading your session and your membership records; your rule goes there.

{{example: guides.examples.setup.next.custom}}

## What your rule cannot decide in this version

- **A rule about one file.** Filelayer decides per workspace, role and access level. "This PDF only for users on the Pro plan" has no place to go: there is no per-file condition, and no list of people per file. The closest you can get is to keep such files in a workspace of their own and give that workspace only to the users your rule allows.
- **A check in your own server code.** Your server can run your check and then call `fl.files.downloadUrl` to hand a link to a user who passes it. That decides which links you hand out. It does not stop the same user from asking the mounted handler for the same file: the handler answers from resolveActor and the file's access, not from your check. Measured against alpha.5: with your check saying no, the handler still served the file to that user.
- **Inherited permissions.** None: a file's access is its own, and nothing in this version passes a permission down to a file.

The package's own rules say the same: mount the handler `init` wrote, do not write download routes of your own, and do not check limits in your own code in front of the handler. A route of your own that reads a file and sends its bytes is outside Filelayer's checks and its audit trail.

## Check it yourself

`node tools/a1-guide-proofs.mjs` in the Filelayer repository installs alpha.5 from npm, runs it with Postgres in the process and the bucket in a folder, and checks each claim on this page: an active subscription downloads; a cancelled one and a user outside the department get 404, recorded; a viewer reads and may not upload; no session gets 401, unrecorded; and a check in server code does not stop the handler. It runs on every commit.

## Sources

- Filelayer 1.0.0-alpha.5 specification, roles and the actor convention: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.5/packages/a1/spec/filelayer.yaml
- The checks behind this page: https://github.com/filelayer/filelayer/blob/main/tools/a1-guide-proofs.mjs
