---
path: /guides/public-files-avatars
title: Public files and avatars
description: Let users upload an avatar or a workspace logo and show it to anyone, with the same API and ownership rules as private files.
---

# Public files and avatars

> **Alpha.** This guide uses `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

Avatars, workspace logos and product images are meant to be seen by anyone. This page shows how to make a file public, and when a different tool is the better choice.

## When to use something else

If public images are all you need, with no private files and no permissions, a public bucket behind a CDN or an upload service is simpler and faster to serve. See "Where another option wins" below.

Use Filelayer for public files when your app already keeps private files with it. The logo belongs to the workspace, and only its uploader and the workspace's admins and owners can change who sees it, in the same model as every other file.

## 1. Allow public files, and upload with public access

Public files are off by default. Turn them on with `allowPublic: true` in the settings of your `filelayer({ ... })` call, then upload with `access: "public"`:

{{example: guides.examples.publicAsset.next.*}}

Without the setting, a public upload is refused with `403 public_access_disabled`.

The file gets a stable URL that does not expire (`publicUrl`). Store it as the avatar and put it straight in an `<img>` tag.

## 2. Change it later

{{example: operations.files.setAccess#make a logo public}}

Making a file public, or private again, is recorded in the audit trail (`file.access`). Taking it back stops serving it on the next request. Each download of a public file is not recorded.

## How public files are served

The public URL is `/p/{fileId}/{name}` under your handler's mount. Only the id decides which file; the name is there for people and caches.

- **With S3 or R2**, the handler answers with a redirect to a signed URL of your bucket, which carries the content type and disposition in its signature.
- **With disk storage**, the handler streams the bytes itself, with `nosniff` and a sandbox policy.
- Images (PNG, JPEG, GIF, WebP, AVIF), video, audio, PDF and plain text declared as UTF-8 (`text/plain; charset=utf-8`) are served inline. Every other type is served as a download.
- A file that does not exist, is not public or is in the trash answers the same 404.

All of this is `public.content` in the specification (see Sources).

**We recommend serving the bucket from its own domain.** When files come from the bucket, give it a registrable domain of its own, not a subdomain of your app's, so a file can never run with your app's cookies or origin.

## Where another option wins

- **For public images alone, all three common alternatives are as good or better.**
  - **A public S3 or R2 bucket behind a CDN.** On S3, new buckets don't allow public access by default ([Blocking public access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html)), so you write a bucket policy that opens one prefix, not the whole bucket.
  - **UploadThing**: files are reachable by their URL by default ([Regions and ACL](https://docs.uploadthing.com/regions-and-acl)), with nothing to run.
  - **Supabase Storage** has public buckets, and image transformations to resize them on the Pro plan and above ([Image transformations](https://supabase.com/docs/guides/storage/serving/image-transformations)).
- **Self-hosted Filelayer has no CDN of its own.** Every public URL goes through your app first, even when it ends in a redirect. With S3 or R2 that redirect is marked `no-store`, so a CDN in front does not cache it. If your images are hot, use one of the options above.
- **Resizing and thumbnails are not part of this release.**

## Sources

- Filelayer 1.0.0-alpha.6 specification: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.6/packages/a1/spec/filelayer.yaml
- AWS, Blocking public access to your Amazon S3 storage: https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html (read 10 Dec 2026)
- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (read 10 Dec 2026)
- Supabase, Image transformations: https://supabase.com/docs/guides/storage/serving/image-transformations (updated 26 Nov 2026)
