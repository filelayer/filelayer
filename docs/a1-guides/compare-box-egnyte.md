---
path: /compare/box-egnyte
title: Filelayer vs Box and Egnyte
description: Box and Egnyte are enterprise content platforms with permissions, sharing and audit, which you can embed or integrate. Filelayer is a library for your SaaS app, managed or on your own Postgres and bucket. Which one the problem needs.
---

# Filelayer vs Box and Egnyte

> **Alpha.** Filelayer here is `filelayer@1.0.0-alpha.6`, running inside your app on your own Postgres and S3-compatible bucket. What may still change before 1.0 is in the [stability policy](/stability). Filelayer Managed runs the same API for you, and its Free and Pro plans are open (see [pricing](/pricing)).

Box and Egnyte come up when a SaaS team asks where its customers' documents should live. They solve a different problem from Filelayer, and the question is which problem you have.

## What each option is

**Box Platform.** Box's content cloud, which you can build on and embed: previews through embed links that expire after a minute ([Create a preview](https://developer.box.com/guides/embed/box-view/create-preview)), the Box web app inside your app ([Box Embed](https://developer.box.com/guides/embed/box-embed)), and APIs for permissions and retention ([Box Platform](https://www.box.com/platform/app-development)). Your users' files live in Box.

**Egnyte.** An enterprise file platform with a public API for folders, permissions (effective permissions included), links, audit reporting and webhooks. Partner apps go through certification ([Getting started](https://developers.egnyte.com/docs/read/Getting_Started)), and the API is not available on Trial, Legacy Office or Team plans ([API getting started](https://developers.egnyte.com/integration/cfs/api-docs/getting-started)). ([Permissions API](https://developers.egnyte.com/integration/cfs/api-docs/permissions-api), read 10 Dec 2026)

**Filelayer.** An Apache-2.0 TypeScript library for Node.js. Self-hosted, it runs inside your SaaS app, on your Postgres and your S3 or R2 bucket; Filelayer Managed runs it for you. Your app's users and workspaces are its users and workspaces: it asks your app who is asking on each signed-in request; public files and share links are served without a session. There is no separate account for your users, and no viewer or user interface.

## Who each is built around

| | Box, Egnyte | Filelayer |
|---|---|---|
| Whose files | Content in the vendor's cloud, organized in its folders and accounts | Your app's files, on Filelayer Managed or in your own bucket and Postgres |
| Who the users are | Accounts in the platform (Box also has service accounts) | Your app's own users and workspaces, from your session |
| What your app does | Embeds or integrates the platform's content, previews and permissions | Calls an API and mounts routes; the user interface is yours |
| Permissions, sharing, audit | The platform's own, rich | Four roles per workspace, per-file access, share links with revocation, trash |

## Where Box and Egnyte win

- **Enterprise content management out of the box**: previews, collaboration and retention (Box), audit reporting (Egnyte).
- **Customers who already use them.** If your customers' documents already live in Box or Egnyte, integrating with that is what they will ask for.
- **A user interface.** Filelayer has none; you build every screen.

## What Filelayer adds

- **Infrastructure embedded in your SaaS app.** The files belong to your app's users and workspaces and follow your app's own sessions, with no second account system for them. Self-hosted, they live in your bucket.
- **The permission is part of the file**: owner, workspace, role, access, share links with per-link revocation, and trash, in one API.
- **Isolation you can test in your own app** with `npx filelayer prove_isolation`. It checks the cases it lists in your running app and nothing more; it is not a security audit.

## When to pick which

**Pick Box or Egnyte** if your customers want their documents in an enterprise content platform they administer, or already use one.

**Pick Filelayer** if the files are part of your own product and belong to your app's users and workspaces.

## Access record, self-hosting and licence

**Box Platform.**
- Access record: the enterprise event stream records downloads and previews, among other events; an enterprise admin or co-admin reads it, with up to one year of history. Which plans include it is not stated in its documentation. ([Enterprise events](https://developer.box.com/guides/events/enterprise-events/for-enterprise/); [Events](https://developer.box.com/guides/events/); checked 18 Dec 2026)
- Self-hosting: hosted by Box: "Box is a cloud-based content management platform." ([Terms of Service](https://www.box.com/legal/termsofservice), checked 18 Dec 2026)
- Licence: proprietary, under the Box Terms of Service. ([Terms of Service](https://www.box.com/legal/termsofservice), checked 18 Dec 2026)

**Egnyte.**
- Access record: the File Audit Report, through the Audit Reporting API, covers file actions including uploads, downloads, previews and link activity. Audit reporting must be enabled on the domain's plan, and only admins, or power users allowed to run reports, can run it. ([Audit Reporting API](https://developers.egnyte.com/integration/cfs/api-docs/audit-reporting-api/v1), checked 18 Dec 2026)
- Self-hosting: hosted by Egnyte: "Egnyte provides the Services in a hosted, cloud-based format." ([Terms of Service](https://www.egnyte.com/terms-of-service/07-2026), checked 18 Dec 2026)
- Licence: proprietary, under the Egnyte Terms of Service. ([Terms of Service](https://www.egnyte.com/terms-of-service/07-2026), checked 18 Dec 2026)

**Filelayer.**
- Access record: each call by a signed-in user that reaches an access decision writes one audit event, allowed or refused, with the acting user, the workspace and the file, if it is in that workspace; downloads through a share link are recorded, and a refused link about once per link and reason an hour; downloads of a public file are not. Admins and owners read their workspace's trail with audit.list. ([Who accessed this file?](/guides/who-accessed-this-file))
- Self-hosting: yes, inside your app, on your own Postgres and S3-compatible bucket. Filelayer Managed runs the same API for you, and its Free and Pro plans are open. ([Add file uploads](/guides/add-file-uploads))
- Licence: Apache-2.0. ([LICENSE](https://github.com/filelayer/filelayer/blob/main/LICENSE))

## Sources

- Box, Create a preview: https://developer.box.com/guides/embed/box-view/create-preview
- Box, Box Embed: https://developer.box.com/guides/embed/box-embed
- Box, Platform app development: https://www.box.com/platform/app-development (read 10 Dec 2026, Director's watch)
- Egnyte, Getting started (Partner Certification): https://developers.egnyte.com/docs/read/Getting_Started
- Egnyte, API getting started: https://developers.egnyte.com/integration/cfs/api-docs/getting-started
- Egnyte, Permissions API: https://developers.egnyte.com/integration/cfs/api-docs/permissions-api (read 10 Dec 2026, Director's watch)
- Box, Enterprise events: https://developer.box.com/guides/events/enterprise-events/for-enterprise/ (checked 18 Dec 2026)
- Box, Events: https://developer.box.com/guides/events/ (checked 18 Dec 2026)
- Box, Terms of Service: https://www.box.com/legal/termsofservice (checked 18 Dec 2026)
- Egnyte, Audit Reporting API: https://developers.egnyte.com/integration/cfs/api-docs/audit-reporting-api/v1 (checked 18 Dec 2026)
- Egnyte, Terms of Service: https://www.egnyte.com/terms-of-service/07-2026 (checked 18 Dec 2026)
- Filelayer, Who accessed this file?: /guides/who-accessed-this-file
- Filelayer, Add file uploads: /guides/add-file-uploads
- Filelayer, LICENSE: https://github.com/filelayer/filelayer/blob/main/LICENSE
- Filelayer 1.0.0-alpha.6 specification, tag `filelayer-v1.0.0-alpha.6`
