# Filelayer

[![CI](https://github.com/filelayer/filelayer/actions/workflows/ci.yml/badge.svg)](https://github.com/filelayer/filelayer/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/filelayer/next.svg)](https://www.npmjs.com/package/filelayer)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/filelayer/filelayer/blob/main/LICENSE)

<!-- This page is the repository's, on GitHub. It is not the README of either
     npm package: @filelayer/core ships packages/core/README.md and filelayer
     ships packages/a1/README.md, each its own file (tools/package-copies.mjs
     says why they stopped being one). -->

Filelayer is a TypeScript library that stores the files your app's users
upload, in your own bucket or in Filelayer Managed, and decides who may open
each one. Private user files per workspace: direct uploads, listing,
downloads, share links, public assets and trash, with the access check and the
audit record built in. Self-hosted, it runs in your app, on your Postgres and
an S3-compatible bucket (tested on Cloudflare R2); Filelayer Managed runs
the database and the storage for you. → **[filelayer.dev](https://filelayer.dev)**

![Your app tells Filelayer who is asking and which file; Filelayer checks access, records the call and returns a short-lived signed URL by default, or a not-found; with Managed or s3(), the browser talks to storage directly](docs/how-a-request-flows.svg)

<details>
<summary>The same, as text</summary>

```text
your app                   Filelayer                             storage
who is asking:      ---->  may this user open this file?         Managed's,
user, workspace,           yes: a short-lived signed URL, ---->  or your own
role + a file id           by default
                           no:  as for a file that does not exist
                           either way, the call goes in the audit record

With Managed or the s3() store, the browser uploads to storage
directly, and by default downloads from it too, with the signed URL;
self-hosted, downloads can instead stream through your app
(delivery: proxy). With disk() or r2(binding), uploads and downloads
go through your app's handler.
```

</details>

The package is [`filelayer`](https://www.npmjs.com/package/filelayer), a
pre-release of 1.0. Its alphas are published under the `next` dist-tag, and
`latest` points to an alpha as well, so `npm install filelayer` without
`@next` installs one too. Until 1.0.0, any alpha may change the API, the
schema or a format.

## Start

```sh
npm install filelayer@next pg
npx filelayer init --apply
```

`init` detects your framework (Next.js or Express) and auth library (Clerk,
Auth.js or your own), writes the setup file and the route that mounts the
handler, lists the variables in `.env.example`, and prints what is left to do.
Without `--apply` it only shows the files it would write.

Filelayer Managed runs the database and the storage for you, behind one API
key. The calls are the same:

```sh
npm install filelayer@next
npx filelayer init --managed --apply --region eu
```

Choose `eu` or `us`: it is where the project's files are stored, and there is
no default. [filelayer.dev/pricing](https://filelayer.dev/pricing) says what
the plan includes.

## Read these first

- [What it does not do](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/LIMITATIONS.md),
  also in the package as `LIMITATIONS.md`.
- [The guide](https://filelayer.dev/guides/add-file-uploads), from an empty app
  to the first upload.
- [The reference](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/docs/REFERENCE.md):
  every operation, setting and error code.
- [The package README](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/README.md).

## @filelayer/core 0.38

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) is the
previous library, with a different API. It receives security fixes only; new
work is done in `filelayer`. Its documentation is
[`packages/core/README.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/README.md),
which is also its README on npm.

A first file in an organization, and a refusal, in fourteen lines:

```bash
npm install @filelayer/core
npm install --save-dev "@electric-sql/pglite@^0.3.11"
```

The command pins PGlite's 0.3 line; 0.5 and 0.6 work too, and the
`await fl.close()` at the end of the block lets the process exit at once with
any of them.

```ts
import { Filelayer } from '@filelayer/core';
const fl = await Filelayer.quickstart({ baseUrl: 'http://localhost:3000' });

await fl.orgs.create('acme', { owner: 'alice' });                // a tenant and its owner
await fl.orgs.setRole('acme', 'bob', 'member', { as: 'alice' });  // a member of it
await fl.orgs.create('globex', { owner: 'eve' });                 // another tenant

const { id } = await fl.files.put(new TextEncoder().encode('Q3 plan'), {
  org: 'acme', owner: 'alice', visibility: 'org', name: 'q3.txt',
});

const { body } = await fl.files.get(id, { as: 'bob' });           // a member of acme: allowed
console.log(new TextDecoder().decode(body));                      // 'Q3 plan'
await fl.files.get(id, { as: 'eve' }).catch((e) => console.log(e.status, e.code)); // 404 not_found

const [refusal] = await fl.orgs.audit('acme', { as: 'alice', decision: 'deny' }); // oldest first
console.log(refusal.summary);   // '<time> eve file.read deny:no_membership q3.txt @acme'

await fl.close();                                                 // lets the process exit at once
```

To run it: in an empty directory, `npm init -y`, the two installs above, save
the block as `first.mjs`, then `node first.mjs`. No account, no credential and
no dashboard: `quickstart()` runs Postgres in process. The refusal is a `404`, so a stranger cannot tell the file exists, and
the reason is in the audit trail, not in the response.

## This repository

The code of `filelayer` is developed on the
[`a1-core`](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/README.md)
branch until 1.0; `@filelayer/core` is under `packages/core/` here.
[`AGENTS.md`](https://github.com/filelayer/filelayer/blob/main/AGENTS.md) says
how to work in it. Security reports:
[`SECURITY.md`](https://github.com/filelayer/filelayer/blob/main/SECURITY.md).
Apache-2.0.
