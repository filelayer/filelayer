---
path: /integrations/nextjs-clerk
title: File uploads for Next.js with Clerk
description: Private file uploads per Clerk organization in a Next.js App Router app. Clerk says who is asking; files stay inside each organization. On Filelayer Managed, or self-hosted on your Postgres and bucket.
---

# File uploads for Next.js with Clerk

> **Alpha.** This page uses `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

Filelayer adds user files to a Next.js App Router app that signs people in with Clerk. Each Clerk organization is a workspace: a file uploaded in one organization can't be listed, read or downloaded from another. The browser uploads straight to your bucket with signed URLs from the `s3()` store, and the access check and the audit record happen in the route Filelayer mounts in your app.

## What Clerk and Filelayer each do

| Clerk | Filelayer |
|---|---|
| Who the user is, which organization is active, their role in it | Which files that user may see in that organization, and what they may do with them |
| Sign-in, sessions, invitations, organization membership | Uploads, listing, downloads, share links, public files, trash |

Filelayer keeps no member list of its own. On every request it asks Clerk's `auth()` through your `resolveActor`.

## Set it up

**Start from a working app instead.** [nextjs-clerk-starter](https://github.com/filelayer/nextjs-clerk-starter) is a Next.js app where each Clerk organization has its own private files: upload, download, share links you can revoke one by one, and a record of access for admins. It uses `filelayer@1.0.0-alpha.6`.

This is the self-hosted setup. On Filelayer Managed there is no database, bucket, migration or cleanup route to set up, and the Clerk part is the same: [On Filelayer Managed](/guides/add-file-uploads#on-filelayer-managed).

{{init: next.clerk}}

`npx filelayer init --apply` sees Next.js and Clerk and writes:
- `lib/filelayer.ts`, with your Postgres, your bucket and the Clerk mapping below;
- `app/api/filelayer/[...path]/route.ts`, which mounts the handler;
- if your Clerk middleware uses `auth.protect()`, a change so `/api/filelayer/(.*)` reaches the handler, which checks the session itself;
- and prints the environment variables to fill in.

Run it without `--apply` first to see the diff.

### How Clerk's roles map

| Clerk | Filelayer |
|---|---|
| `org:admin` | `admin` |
| `org:member` | `member` |
| any other role | no access (`role: null`) until you add it to `ROLES` |
| signed in, no active organization | not signed in for Filelayer (401) |

Custom Clerk roles get nothing until you map them. That is on purpose: a role nobody mapped never gets access by default.

## Upload, share, and show an avatar

{{example: guides.examples.upload.next.*}}

{{example: guides.examples.share.next.*}}

{{example: guides.examples.publicAsset.next.*}}

## Before you ship

{{example: buildTools.check}}

{{example: buildTools.prove_isolation}}

`check` confirms the handler answers, your bucket's CORS lets the browser upload, and `resolveActor` takes the organization from Clerk and not from the request. `prove_isolation` uses two real Clerk users in two organizations and as the second user, and with no session, tries to list, get, download, trash and share the first user's file, list its shares, complete and abort its upload, restore it and change its access; it also checks that a revoked link and the link of a trashed file stop, that a private file is not served at the public path, and that an organization named in the request is ignored. It checks these cases in your running app and nothing more; it is not a security audit. How to get the two sessions from a browser: [Prove isolation](https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/docs/PROVE-ISOLATION.md).

On Vercel, migrate in the deploy step and run the cleanup on a schedule:

{{example: guides.examples.deploy.next.*}}

## Limits of this release

- **Needs Clerk Organizations.** A user with no active organization can't upload or list. Personal accounts without organizations are not covered by this setup.
- **Two tabs on different organizations share one session.** Clerk keeps an active organization for each tab, but its session cookie is one per browser and follows the active tab ([Organizations](https://clerk.com/docs/guides/organizations/overview)). Filelayer's browser client sends only that cookie. If a tab showing organization A starts an upload while B is the active one, the file is stored in B, with no error. The user is a member of both, but with access `workspace` the members of B can see it.
- **Removing someone from an organization doesn't revoke the links they made.** Their own access ends once their current Clerk session token expires, within 60 seconds ([How Clerk works](https://clerk.com/docs/guides/how-clerk-works/overview)). Their links keep opening until they expire (7 days by default, 30 at most), reach their download limit or are revoked. An admin can revoke links to files with access `workspace`, but by default can't see another member's private files, or list or revoke the links to them. A lower `linkLifetimeDefault` and `linkLifetimeMax` shorten that time for new links.
- **Sharing with a specific person outside the organization** is next. Today: a link that expires, with a download limit, that you can revoke.
- **The audit trail is written but cannot be read** through the API yet.
- **No thumbnails, virus scanning or text extraction.**

## Where another option wins

- **Vercel Blob**, if the app is on Vercel and each file belongs to the person who uploaded it, or is public: it is already in your platform, and private stores require authentication for every read and write ([Private storage](https://vercel.com/docs/vercel-blob/private-storage)). Who in which organization sees which file stays in your code.
- **UploadThing**, a hosted upload service with nothing to run; private files with signed URLs are on paid plans ([Regions and ACL](https://docs.uploadthing.com/regions-and-acl)). Per-organization permissions stay in your code.
- **Your own S3 or R2 code with Clerk's `auth()` in each route**, if you want no dependency. The cost is that every route that touches files must repeat the organization check.

## Sources

- Filelayer 1.0.0-alpha.6 specification: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/spec/filelayer.yaml
- Prove isolation: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/docs/PROVE-ISOLATION.md
- Clerk, Organizations: https://clerk.com/docs/guides/organizations/overview (checked 19 Dec 2026)
- Clerk, How Clerk works: https://clerk.com/docs/guides/how-clerk-works/overview (checked 19 Dec 2026)
- Vercel, Private storage: https://vercel.com/docs/vercel-blob/private-storage (last updated 15 Sep 2026)
- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (read 10 Dec 2026)
