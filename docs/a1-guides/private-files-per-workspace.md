---
path: /guides/private-files-per-workspace
title: Private files per customer workspace
description: Keep each customer's files inside their workspace. Private to the uploader by default, opened to the workspace on purpose, with refused attempts by signed-in users recorded.
replaces: docs/guides/multi-tenant-file-access.md, blog/404-not-403-when-someone-loses-access.md
---

# Private files per customer workspace

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

In a B2B SaaS app, each customer has a workspace, and a file uploaded in one workspace must never be readable, listable or downloadable from another. This page explains how Filelayer decides who sees a file, and how to check it in your own app.

## The model in five rules

1. **Your app says who is asking.** On every request it returns the user, the workspace and the role (`viewer`, `member`, `admin` or `owner`) from your own session and membership records. Filelayer keeps no member list of its own, so there are never two membership systems to keep in step.
2. **Private means private to the uploader.** A new file is visible only to the person who uploaded it, unless they upload it with `access: "workspace"`, which opens it to the workspace's members.
3. **Admins do not see other people's private files** unless your settings say so (`adminPrivateAccess: "read"`). No setting opens a file to another workspace.
4. **Not found and not allowed are different answers.** A file the caller cannot see returns 404, the same answer as a file that does not exist. A file the caller can see but whose role does not allow the action returns 403.
5. **Refusals are recorded with who tried.** A signed-in user with no role in the workspace (`role: null`) gets a 404, and the attempt is written to the audit trail of the workspace they acted in, never to the file owner's workspace.

| Role | Read | Upload | Move to trash | Share by link | Manage links |
|---|---|---|---|---|---|
| `viewer` | visible files | no | no | no | no |
| `member` | visible files | yes | own files | own files (any visible file when `linkSharing` is `members`) | own links |
| `admin` | visible files | yes | visible files | visible files | visible files |
| `owner` | visible files | yes | visible files | visible files | visible files |

A file is visible to its uploader, and to every member of its workspace when its access is `workspace` or `public`.

## Set it up

If you have not added uploads yet, start with [Add file uploads to a Next.js app](/guides/add-file-uploads). The one decision this page adds is the `access` of each upload:

{{example: operations.uploads.create#a small file}}

| Upload with | Who can see the file |
|---|---|
| default (`private`) | The uploader, and admins only if `adminPrivateAccess` is `read` |
| `access: "workspace"` | Every member of the workspace |
| `access: "public"` | Anyone with the URL, only if `allowPublic` is on. See [Public files and avatars](/guides/public-files-avatars) |

The one rule that keeps workspaces apart lives in your `resolveActor`: take the workspace from the session, never from the URL, the body or a header. If your URLs do name the workspace, check the user is a member and take the role from that membership. Return `role: null` when they are not.

## Check it in your app

Reading the code is not enough. Changing one line in how you resolve the user can open a hole. Run the two-session check:

{{example: buildTools.prove_isolation}}

You give it two real sessions, user A in workspace A and user B in workspace B. It uploads as A, then as B and with no session tries to list, get, download, trash, share, restore and change the access of A's file. It also checks that a revoked link stops on the next request, and that a workspace named in the request is ignored. Each check comes back with the request and the answer that prove it. It checks these cases in your running app and nothing more; it is not a security audit.

## What this release does not do yet

- **Sharing a file with a specific person outside the workspace** is next. Today, use a link that expires ([guide](/guides/expiring-and-revocable-file-links)) or give that person the role `viewer` in a workspace made for them.
- **Collections with inherited permissions** come in a later release.
- **Removing someone from a workspace doesn't revoke the links they made.** Their own access ends on the first request where your `resolveActor` returns `role: null` for them. Their links keep opening until they expire (7 days by default, 30 at most), reach their download limit or are revoked. An admin can revoke links to files with access `workspace`, but by default can't see another member's private files, or list or revoke the links to them. A lower `linkLifetimeDefault` and `linkLifetimeMax` shorten that time for new links.
- **The audit trail is written but cannot be read** through the API yet.

## Where another option wins

- **Your own S3 or R2 bucket, a table and a check on each route.**
  - Done carefully, this is correct.
  - The cost is that the check lives in every route that touches files, and a new route can forget it.
- **Supabase Storage with row level security.**
  - The policy lives in the database. In a private bucket, Storage refuses every file operation until a policy allows it, so a new route that sends the user's own token is still checked. A server route that uses a secret key is not: those requests skip every policy ([Storage access control](https://supabase.com/docs/guides/storage/security/access-control), updated 9 Dec 2026, checked 19 Dec 2026).
  - The cost: the tenant model is written as path conventions and SQL policies that you maintain, and a policy that covers a whole bucket, such as `using (bucket_id = 'avatars')`, lets any client list every file in it.
- **UploadThing.**
  - Private files with short-lived signed URLs on paid plans, with nothing to run ([Regions and ACL](https://docs.uploadthing.com/regions-and-acl)).
  - Which member of which organization sees which file is decided in your app.

## Sources

- Filelayer 1.0.0-alpha.6 specification: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/spec/filelayer.yaml
- Filelayer 1.0.0-alpha.6, where refusals are recorded: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/src/core.ts
- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (read 10 Dec 2026)
- Supabase, Storage access control: https://supabase.com/docs/guides/storage/security/access-control (updated 9 Dec 2026, checked 19 Dec 2026)
