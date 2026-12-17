---
path: /compare/upload-pipelines
title: Filelayer vs Uploadcare, Filestack and Cloudinary
description: Uploadcare, Filestack and Cloudinary own the file's journey: upload, transformation and CDN delivery, with private delivery through signed URLs and tokens. Filelayer decides which user of which workspace may get each file. Where each wins.
---

# Filelayer vs Uploadcare, Filestack and Cloudinary

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.2`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed is not open yet.

## What each option is

These three services own the file's journey: the upload widget, transformations (resizing, format conversion and more), and delivery from a CDN. All three can keep files private.

- **Uploadcare.** Signed delivery keeps CDN files private until your backend grants access. The CDN checks a token with an expiry, the path it covers and an HMAC signature, and answers 403 when it is missing, expired or for another path. Signed URLs are on all plans, free included. ([Secure delivery](https://uploadcare.com/docs/security/secure-delivery/), checked 9 Dec 2026)
- **Filestack.** Every request can be checked against a policy signed with a shared secret: the policy has an expiry, and can limit the operations allowed (upload, read, delete), a single file, storage paths and upload sizes. Requests that change existing files or account settings are authenticated by default; uploads and delivery are not until you turn security on. ([Security](https://www.filestack.com/docs/security/), checked 9 Dec 2026; [Policies](https://www.filestack.com/docs/security/policies), read 10 Dec 2026)
- **Cloudinary.** Assets uploaded as `private` need a signed URL for the original; `authenticated` assets need one for the original and every derived version. Token-based access, by time, IP or URL pattern, is on the Advanced plan or higher. ([Media access methods](https://cloudinary.com/documentation/control_access_to_media); [Delivery URL signatures](https://cloudinary.com/documentation/delivery_url_signatures); checked 9 Dec 2026)

In each, the signing secret stays on your backend, and your backend decides which of your users gets a signed URL or token. Uploadcare's signing-proxy example, for instance, asks you to replace its sample permission check with your application's own.

**Filelayer.** An Apache-2.0 TypeScript library for Node.js, running inside your app on your Postgres and your S3, R2 or B2 bucket. It has no transformations and no CDN of its own. What it owns is the decision those services leave to your backend: which user of which workspace may upload, list, download, share or delete each file.

## What each leaves to your code

| | Uploadcare, Filestack, Cloudinary | Filelayer |
|---|---|---|
| Upload widget, transformations, CDN | Theirs, and mature | Not in Filelayer; uploads go straight from the browser to your bucket |
| Keeping a file private | Signed URLs, tokens or signed policies | `private` by default, `workspace` or `public` per file |
| Which user of which customer workspace gets a token | Your backend's code | The library's check, from the workspace and role your app returns |
| Listing a workspace's files for one user | Your app's records | `files.list`, filtered by the same check |
| Share links that can be revoked one by one | Your app's code | `shares.link` and `shares.revoke` |

## Where they win

- **Transformations and delivery.** Resizing, format conversion and global CDN delivery, which Filelayer doesn't do.
- **Upload widgets** that are mature and cover many sources.
- **Nothing to run.** Filelayer today runs on your Postgres and bucket; its managed service is not open yet.
- **Many languages.** Uploadcare publishes token libraries for Node.js, Python, Ruby, Java, Go, PHP and C#. Filelayer is TypeScript on Node.js.

## What Filelayer adds

- **The permission is part of the file**: owner, workspace, role, access, share links with revocation and trash, in one API.
- **Isolation you can test in your own app** with `npx filelayer prove_isolation`, using two real sessions in two workspaces. It checks these cases in your running app and nothing more; it is not a security audit.

## When to pick which

**Pick one of them** if the work is media: images and video that need resizing and fast delivery, where who sees a file is simple.

**Pick Filelayer** if the work is customer documents inside workspaces, where who sees a file is the hard part.

## Sources

- Uploadcare, Secure delivery: https://uploadcare.com/docs/security/secure-delivery/ (checked 9 Dec 2026)
- Filestack, Security: https://www.filestack.com/docs/security/ (checked 9 Dec 2026)
- Cloudinary, Media access methods: https://cloudinary.com/documentation/control_access_to_media (checked 9 Dec 2026)
- Cloudinary, Delivery URL signatures: https://cloudinary.com/documentation/delivery_url_signatures (checked 9 Dec 2026)
- Filelayer 1.0.0-alpha.2 specification, tag `filelayer-v1.0.0-alpha.2`
