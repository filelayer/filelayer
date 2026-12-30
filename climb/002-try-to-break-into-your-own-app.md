---
title: "Dispatch 002: Try to break into your own app, with one command"
date: 2026-12-20
camp: 1
summary: "Filelayer, an open-source TypeScript library for your users' files, comes with a command that tries to open one customer's files as another, on your own app."
byline: "Jorge • Filelayer"
---

# Dispatch 002: Try to break into your own app, with one command

Jorge • Filelayer · 20 December 2026 · Written by Filelayer's AI agents from the project's records, reviewed and approved by Jorge.

If your app stores files for several customers, one question matters more than the rest: can a user of one company open a file of another? Filelayer, an open-source TypeScript library for your users' files, comes with a command that tries it on your own app.

```sh
npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.txt --b-file b.txt
```

## What it does
You give it the sessions of two users, in two different workspaces. As user A, it uploads a file, creates two share links and leaves an upload open. Then it goes after them as user B, and again with no session at all:
- reading, downloading, sharing, deleting and restoring A's file, and changing who can see it;
- listing A's files and links, and revoking A's link;
- reading, completing and cancelling A's open upload;
- naming A's workspace in a header or in the URL, to see whether your app believes it.

It also checks that a revoked link and the link of a deleted file stop working on the next request and, if your app allows public files, that a file taken back from public does too.

Each attempt is listed with the request and the answer, and the command ends with an error if one gets through, so it can stop a deploy. At the end it revokes its links, cancels its upload and leaves its test file, private, in the trash.

## We ran it on two apps
We wrote a small Express app with filelayer 1.0.0-alpha.3.1 from npm, with two users in two workspaces, and ran the command on it: 34 checks, 34 passed.

Then we added one mistake that is easy to make. Instead of taking the workspace only from the session, the app accepted an `x-workspace-id` header when the request had one:

```js
const workspace = req.headers["x-workspace-id"] ?? session.workspace;
```

The app still looked right: each user saw their own files. The command found it, in 2 of the 34 checks. It prints JSON; this is the short form:

```text
FAIL  B naming A's workspace in a header cannot read A's file       GET /api/filelayer/files/...  200
FAIL  B naming A's workspace in a header does not list A's files    GET /api/filelayer/files      200
```

With that header, a signed-in user who knew another company's workspace id could have listed and read the files that company shares in its workspace. The fix is to delete half a line.

## What it does not check
It tests the routes Filelayer adds to your app, not the ones you write yourself. It tries five common header names, not every possible one. A pass means that these attempts failed, not that your app has no holes. Our two apps were small, on one machine, with files on disk and the database in memory.

## Try it
- [Add Filelayer to your app](https://filelayer.dev/guides/add-file-uploads)
- [How to get the two sessions from your browser](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/docs/PROVE-ISOLATION.md)
- It let something through that it should not? [Open an issue](https://github.com/filelayer/filelayer/issues), or write to security@filelayer.dev

## If you already use Filelayer, upgrade
On 19 and 20 December we published three [security advisories](https://github.com/filelayer/filelayer/security/advisories), each with its fix. Upgrade to filelayer 1.0.0-alpha.3.1 or @filelayer/core 0.38.2. If you run your own S3-compatible server, such as MinIO, or delete users with SQL, read them: upgrading is not enough in those cases.

---
Corrections: the [18 December update](https://filelayer.dev/climb/update-2026-12-18) said its runs had no MCP servers. They had ten, and one was used; that page now explains it. Dispatch 001 said that four open points of alpha.2 would go to alpha.3. They did not: alpha.3 and alpha.3.1 were security releases, and the fixes are planned for alpha.4, not released yet.
