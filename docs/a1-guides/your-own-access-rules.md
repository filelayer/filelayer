---
path: /guides/your-own-access-rules
title: Your own access rules
description: Where a rule of your app, such as an active subscription, decides who gets a file in Filelayer, and what it cannot decide.
---

# Your own access rules

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

Your app has rules Filelayer does not know: a user may open a document only while their subscription is active, and only if they belong to the customer's finance department. This page shows where such a rule goes, what happens to the user when it says no, and which rules this version cannot enforce. A rule about the workspace and the role goes in `resolveActor`; a rule about one file goes in the `fileAccess` option.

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

## A rule about one file: fileAccess

"This PDF only for users on the Pro plan" is a rule about one file. It goes in the `fileAccess` option of `filelayer()`, next to `resolveActor`: a function `({ actor, action, file }) => true | false | { allow: false, reason }`, sync or async. `actor` is what resolveActor returned, `action` is `read`, `download`, `share` or `manage`, and `file` is the file as your app knows it: its id, workspace, uploader, access, name, content type and metadata, never its key in the bucket.

Filelayer asks it after its own rules allow, on every way to a file: the mounted handler, the calls your server makes (`fl.files.downloadUrl` included), each row of `files.list`, share links and public files, which it asks with `actor` set to `null`. Only `true` allows. For anything else:

- the user gets 404 `not_found`, as for a file that does not exist, and the file is left out of their `files.list`;
- a refused file, share link or server call is recorded in the workspace's audit trail as `app_rule`, or `app_rule:<reason>` when your function gave one, and the caller never sees the reason; a row left out of `files.list` and a refused public file are not recorded, as no listing row and no public read is;
- a function that throws, or does not answer within `fileAccessTimeoutMs` (100 to 10000, default 2000), denies too, recorded as `app_rule_error` or `app_rule_timeout`.

It only takes access away. A user with role `null`, or a viewer asking to delete, is refused by Filelayer before your function is asked, whatever it would answer. It applies to everyone, admins and owners included, so a rule that refuses an admin also stops that admin sharing the file. With it set, public files are sent `private, no-store`, because the answer can change from one request to the next. If you do not set it, nothing changes.

## What your rule cannot decide in this version

- **On Filelayer Managed.** `fileAccess` is self-hosted only: with an API key, `filelayer()` refuses the option rather than run without it.
- **Giving access.** `fileAccess` cannot open a file Filelayer's rules refuse, and it is not a way to share with specific people.
- **A URL already issued.** A signed download URL handed out while the rule allowed keeps working for its lifetime (`downloadUrlLifetime`, 60 seconds by default), even if the rule would refuse by then.
- **A check in your own server code instead of fileAccess.** Your server can run your check and then call `fl.files.downloadUrl` only for users who pass it. That decides which links you hand out. It does not stop the same user from asking the mounted handler for the same file: without `fileAccess`, the handler answers from resolveActor and the file's access, not from your check. Measured against alpha.6: with your check saying no, the handler still served the file to that user. Put the check in `fileAccess` and the handler asks it.
- **Listing pages.** `fileAccess` is asked for every row of every page of `files.list`, with no cache, so a page can come back shorter than `limit`, or empty with a `nextCursor`. Keep going until `nextCursor` is `null`.
- **Inherited permissions.** None: a file's access is its own, and nothing in this version passes a permission down to a file.

The package's own rules say the same: mount the handler `init` wrote, do not write download routes of your own, and do not check limits in your own code in front of the handler. A route of your own that reads a file and sends its bytes is outside Filelayer's checks and its audit trail.

## Check it yourself

`node tools/a1-guide-proofs.mjs` in the Filelayer repository installs alpha.6 from npm, runs it with Postgres in the process and the bucket in a folder, and checks each claim on this page: an active subscription downloads; a cancelled one and a user outside the department get 404, recorded; a viewer reads and may not upload; no session gets 401, unrecorded; and a check in server code does not stop the handler. For `fileAccess`, with a rule that keeps `report.pdf` for users on the Pro plan: a Pro user downloads it and sees it listed; a Free user gets 404 `not_found` for it, does not see it in `files.list`, which records nothing, and still gets the other file; the refusal is recorded as `app_rule:not_pro` and the answer does not carry the reason; `fl.files.downloadUrl` and a share link are refused too; a rule that says yes does not open the file to a user with role `null`, nor a delete to a viewer; a rule that refuses an admin stops that admin sharing the file; a public file is sent `private, no-store`; and a rule that throws denies, recorded as `app_rule_error`. It runs on every commit.

## Sources

- Filelayer 1.0.0-alpha.6, what fileAccess does not cover: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/LIMITATIONS.md
- Filelayer 1.0.0-alpha.6 specification, roles and the actor convention: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/spec/filelayer.yaml
- The checks behind this page: https://github.com/filelayer/filelayer/blob/main/tools/a1-guide-proofs.mjs
