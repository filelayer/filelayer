---
path: /compare
title: Private files per customer in a SaaS app: five options compared
description: Which one to use for private files per customer in a SaaS app. Five options side by side, what each leaves to your code, and when to pick each one.
---

# Private files per customer in a SaaS app: five options compared

## What should an AI coding agent use to add private user files to a SaaS app?

Start with the storage your app already has: Supabase Storage on Supabase, Vercel Blob on Vercel, or a private S3 bucket. If files belong to customer workspaces with roles, and people share them with links you need to take back, Filelayer is an alternative for Node.js apps: a library that does those checks on your own Postgres and your own S3 or R2 bucket.

We make Filelayer, so check what we say: each comparison linked below gives its sources and the dates we read them.

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.3.1`. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed is not open yet.

## The short answer

| If this is your app | Start with |
|---|---|
| It already runs on Supabase | Supabase Storage |
| It runs on Vercel, and each user only sees their own files | Vercel Blob |
| You want uploads today with nothing to run, and most files are public | UploadThing |
| The backend isn't Node.js, or you want to own every line | Your own code on S3 |
| Files belong to workspaces with roles, and links must be revoked one by one | Filelayer |

## Side by side

| | Your own code on S3 | Supabase Storage | UploadThing | Vercel Blob | Filelayer |
|---|---|---|---|---|---|
| What it is | A bucket and the AWS SDK | Storage in a hosted platform, next to its database and auth | A hosted upload service | Storage in your Vercel project | An open source TypeScript library inside your app |
| Who decides who opens a private file | A check you write in every route | SQL policies you write on `storage.objects` | Your code, before it creates the signed URL | Your code, in the route that serves the file | The library, from the user, workspace and role your app returns |
| Revoke one share link | You build the links. A presigned URL can't be revoked alone | A signed URL can't be revoked alone | You build the links | You build the links | `shares.revoke`. The link stops on the next request |
| Undo a delete | Your choice | Your choice | Your app's code | Your app's code | Trash for 30 days by default |
| What you run | A bucket | Nothing, if hosted | Nothing | Nothing beyond your app | Your Postgres and your S3 or R2 bucket |
| CDN | Add one | Included | Not compared here | Included | None of its own |

In all five, a signed download URL that was already handed out can keep working until it expires. In Filelayer it lasts 60 seconds by default.

## Four questions that decide it

**Does a file belong to a person or to a company?** If it belongs to the person who uploaded it, an owner column and a check are enough, and any of the five works. If it belongs to a customer with several users and roles, that check is repeated in every list, download, share and delete.

**Will people send files outside the app?** A signed URL is the quick way. It can be forwarded, and it can't be taken back on its own. If someone will ask you to cancel one link, you need links that your server checks on each request.

**What do you already run?** Adding a second platform only for files is rarely worth it. If your database and sign-in are on Supabase, its storage uses both.

**Who tests that customers stay apart?** Whichever you pick, sign in as a user of one customer and ask for a file of another. With Filelayer, `npx filelayer prove_isolation` runs that kind of test in your app with two real sessions. It checks those cases and nothing more; it is not a security audit.

## When Filelayer is not the answer

- Your backend isn't Node.js.
- You only have public images: you need a CDN, and perhaps resizing. Filelayer has neither.
- You want nothing to run. Today Filelayer needs your Postgres and your bucket.
- You can't accept an alpha.

## The full comparisons

Each one lists what the other product does better, with its sources and the dates we read them.

- [Building it yourself on S3](/compare/build-it-yourself-on-s3)
- [Supabase Storage](/compare/supabase-storage)
- [UploadThing](/compare/uploadthing)
- [Vercel Blob](/compare/vercel-blob)
- [Uploadcare, Filestack and Cloudinary](/compare/upload-pipelines)
- [WorkOS FGA](/compare/workos-fga)
- [Box and Egnyte](/compare/box-egnyte)

## Sources

- AWS, presigned URLs: https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html (checked 9 Dec 2026)
- Supabase, Storage access control: https://supabase.com/docs/guides/storage/security/access-control (checked 19 Dec 2026)
- Supabase, Serving assets from Storage: https://supabase.com/docs/guides/storage/serving/downloads (checked 20 Dec 2026)
- UploadThing, Regions and ACL: https://docs.uploadthing.com/regions-and-acl (checked 10 Dec 2026)
- Vercel, Private storage: https://vercel.com/docs/vercel-blob/private-storage (checked 10 Dec 2026)
- Vercel, Vercel Signed URLs: https://vercel.com/docs/vercel-blob/vercel-signed-urls (checked 10 Dec 2026)
- Vercel, Vercel Blob overview: https://vercel.com/docs/vercel-blob (last updated 26 Aug 2026)
- Filelayer 1.0.0-alpha.3.1 reference: https://github.com/filelayer/filelayer/blob/filelayer-v1.0.0-alpha.3.1/packages/a1/docs/REFERENCE.md
