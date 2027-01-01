---
path: /compare/upload-pipelines
title: Filelayer vs Uploadcare, Filestack and Cloudinary
description: Uploadcare, Filestack and Cloudinary own the file's journey: upload, transformation and CDN delivery, with private delivery through signed URLs and tokens. Filelayer decides which user of which workspace may get each file. Where each wins.
---

# Filelayer vs Uploadcare, Filestack and Cloudinary

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

## What each option is

These three services own the file's journey: the upload widget, transformations (resizing, format conversion and more), and delivery from a CDN. All three can keep files private.

- **Uploadcare.** Signed delivery keeps CDN files private until your backend grants access. The CDN checks a token with an expiry, the path it covers and an HMAC signature, and answers 403 when it is missing, expired or for another path. Signed URLs are on all plans, free included. ([Secure delivery](https://uploadcare.com/docs/security/secure-delivery/), checked 9 Dec 2026)
- **Filestack.** Every request can be checked against a policy signed with a shared secret: the policy has an expiry, and can limit the operations allowed (upload, read, delete), a single file, storage paths and upload sizes. Requests that change existing files or account settings are authenticated by default; uploads and delivery are not until you turn security on. ([Security](https://www.filestack.com/docs/security/), checked 9 Dec 2026; [Policies](https://www.filestack.com/docs/security/policies), read 10 Dec 2026)
- **Cloudinary.** Assets uploaded as `private` need a signed URL for the original; `authenticated` assets need one for the original and every derived version. Token-based access, by time, IP or URL pattern, is on the Advanced plan or higher. ([Media access methods](https://cloudinary.com/documentation/control_access_to_media); [Delivery URL signatures](https://cloudinary.com/documentation/delivery_url_signatures); checked 9 Dec 2026)

In each, the signing secret stays on your backend, and your backend decides which of your users gets a signed URL or token. Uploadcare's signing-proxy example, for instance, asks you to replace its sample permission check with your application's own.

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your app on your Postgres and your S3 or R2 bucket; Filelayer Managed runs it for you. It has no transformations and no CDN of its own. What it owns is the decision those services leave to your backend: which user of which workspace may upload, list, download, share or delete each file.

## What each leaves to your code

| | Uploadcare, Filestack, Cloudinary | Filelayer |
|---|---|---|
| Upload widget, transformations, CDN | Theirs, and mature | Not in Filelayer; uploads go straight from the browser to storage |
| Keeping a file private | Signed URLs, tokens or signed policies | `private` by default, `workspace` or `public` per file |
| Which user of which customer workspace gets a token | Your backend's code | The library's check, from the workspace and role your app returns |
| Listing a workspace's files for one user | Your app's records | `files.list`, filtered by the same check |
| Share links that can be revoked one by one | Your app's code | `shares.link` and `shares.revoke` |

## Where they win

- **Transformations and delivery.** Resizing, format conversion and global CDN delivery, which Filelayer doesn't do.
- **Upload widgets** that are mature and cover many sources.
- **Nothing to run.** They have run for years. Filelayer Managed needs no bucket or database from you either, but it has just opened.
- **Many languages.** Uploadcare publishes token libraries for Node.js, Python, Ruby, Java, Go, PHP and C#. Filelayer is TypeScript on Node.js.

## What Filelayer adds

- **The permission is part of the file**: owner, workspace, role, access, share links with revocation and trash, in one API.
- **Isolation you can test in your own app** with `npx filelayer prove_isolation`, using two real sessions in two workspaces. It checks these cases in your running app and nothing more; it is not a security audit.

## When to pick which

**Pick one of them** if the work is media: images and video that need resizing and fast delivery, where who sees a file is simple.

**Pick Filelayer** if the work is customer documents inside workspaces, where who sees a file is the hard part.

## Access record, self-hosting and licence

**Uploadcare.**
- Access record: the Dashboard's access logs show API requests (POST, GET, PUT, DELETE), errors and infected files. Whether deliveries of files appear there is not stated in its documentation. ([Features](https://uploadcare.com/features/), checked 18 Dec 2026)
- Self-hosting: not stated in its documentation.
- Licence: proprietary, under the Uploadcare Terms of Service; its file uploader is MIT. ([Terms](https://uploadcare.com/about/terms/); [file-uploader LICENSE](https://github.com/uploadcare/file-uploader/blob/main/LICENSE); checked 18 Dec 2026)

**Filestack.**
- Access record: the Event Logger in its digital asset management records uploads, metadata edits, transformations and deletions, with the user and the time. Whether downloads are recorded is not stated in its documentation. ([Digital Asset Management](https://www.filestack.com/docs/asset-management/digital-asset-management/), checked 18 Dec 2026)
- Self-hosting: not stated in its documentation.
- Licence: proprietary, under the Filestack Service Terms; its JavaScript SDK is MIT. ([Filestack legal terms](https://www.ideracorp.com/legal/filestack); [filestack-js LICENSE](https://github.com/filestack/filestack-js/blob/master/LICENSE); checked 18 Dec 2026)

**Cloudinary.**
- Access record: Activity Reports, a premium offering for its Assets product, record account management and actions such as uploading and deleting assets; Last access reports, for Enterprise plans on request, give each asset's most recent delivery time, not who asked. ([Activity Reports](https://cloudinary.com/documentation/dam_admin_usage_data); [Last access reports](https://cloudinary.com/documentation/admin_api#resources_last_access_reports); checked 18 Dec 2026)
- Self-hosting: hosted by Cloudinary: "Cloudinary's secure and safe cloud-based solution is accessible via secure and authenticated HTTPS APIs." ([Solution overview](https://cloudinary.com/documentation/solution_overview), checked 18 Dec 2026)
- Licence: proprietary, under the Cloudinary Terms of Use; its Node.js SDK is MIT. ([Terms of Use](https://cloudinary.com/tos); [cloudinary_npm LICENSE](https://github.com/cloudinary/cloudinary_npm/blob/master/LICENSE); checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- Uploadcare, Secure delivery: https://uploadcare.com/docs/security/secure-delivery/ (checked 9 Dec 2026)
- Filestack, Security: https://www.filestack.com/docs/security/ (checked 9 Dec 2026)
- Cloudinary, Media access methods: https://cloudinary.com/documentation/control_access_to_media (checked 9 Dec 2026)
- Cloudinary, Delivery URL signatures: https://cloudinary.com/documentation/delivery_url_signatures (checked 9 Dec 2026)
- Uploadcare, Features: https://uploadcare.com/features/ (checked 18 Dec 2026)
- Uploadcare, Terms of Service: https://uploadcare.com/about/terms/ (checked 18 Dec 2026)
- Uploadcare, file-uploader licence: https://github.com/uploadcare/file-uploader/blob/main/LICENSE (checked 18 Dec 2026)
- Filestack, Digital Asset Management: https://www.filestack.com/docs/asset-management/digital-asset-management/ (checked 18 Dec 2026)
- Filestack, legal terms: https://www.ideracorp.com/legal/filestack (checked 18 Dec 2026)
- Filestack, filestack-js licence: https://github.com/filestack/filestack-js/blob/master/LICENSE (checked 18 Dec 2026)
- Cloudinary, Activity Reports: https://cloudinary.com/documentation/dam_admin_usage_data (checked 18 Dec 2026)
- Cloudinary, Last access reports: https://cloudinary.com/documentation/admin_api#resources_last_access_reports (checked 18 Dec 2026)
- Cloudinary, Solution overview: https://cloudinary.com/documentation/solution_overview (checked 18 Dec 2026)
- Cloudinary, Terms of Use: https://cloudinary.com/tos (checked 18 Dec 2026)
- Cloudinary, cloudinary_npm licence: https://github.com/cloudinary/cloudinary_npm/blob/master/LICENSE (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
