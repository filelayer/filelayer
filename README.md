# Filelayer: file uploads, permissions and sharing for SaaS apps

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/filelayer/filelayer/tree/main/examples/try?file=demo.mjs) Try it in the browser, with no account: two users of two workspaces, one file, one share link ([what it prints](examples/try/README.md#what-it-prints)).

![A real run: npm install, npx filelayer init, an upload as alice, then the file answers 200 to alice, 404 to bob, and the same 404 for an id that does not exist](https://raw.githubusercontent.com/filelayer/filelayer/main/web/demo/run-15s.gif)

A real run, recorded on 31 December 2026 in a new Node 22 container with filelayer 1.0.0-alpha.6 from npm and Postgres 17. The app's server and its upload script were written before recording; `npx filelayer init` does not write them. With filelayer 1.0.0-alpha.6, Node prints an experimental warning when it runs `npx filelayer`; it was turned off for the recording.

[![CI](https://github.com/filelayer/filelayer/actions/workflows/ci.yml/badge.svg)](https://github.com/filelayer/filelayer/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/filelayer/next.svg)](https://www.npmjs.com/package/filelayer)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](https://github.com/filelayer/filelayer/blob/main/LICENSE)

<!-- This page is the repository's, on GitHub. It is not the README of either
     npm package: @filelayer/core ships packages/core/README.md and filelayer
     ships packages/a1/README.md, each its own file (tools/package-copies.mjs
     says why they stopped being one). -->

Your users upload files that belong to a workspace, and send some of them by
link. Filelayer is a TypeScript library that decides who may open each file,
and lets you take a link back: the next request gets 404. Self-hosted on your
own Postgres and S3-compatible bucket, or on Filelayer Managed, with the same
API. → **[filelayer.dev](https://filelayer.dev)**

The source of the `filelayer` package is on the
[`a1-core`](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/README.md)
branch until it merges into `main`. `main` holds `@filelayer/core` 0.38, the
previous library, and the specification of the published `filelayer`.

<!-- filelayer: file="components/share.ts" -->
<!-- doccheck: skip reason="the filelayer package, not @filelayer/core: compiled against npm by check:a1-examples" -->
```ts
import { createClient } from "filelayer/client";

const files = createClient();

export async function sendContract(file: File) {
  const contract = await files.upload(file);
  return files.share(contract.id, { expiresIn: "7d", maxDownloads: 3 });
}

export async function takeItBack(shareId: string) {
  await files.unshare(shareId); // the next request gets 404
}
```

![A share link to q3.pdf answers 200; Alice revokes it; the next request to the same link answers 404 not_found](docs/revoke-a-link.svg)

The package has no runtime dependencies, not even peer ones (`pg` is yours),
and no install scripts: npm lists none for `filelayer@1.0.0-alpha.6`. Every
1.0.0 version is published from CI with signed provenance to the commit it was
built from.

Why a signed URL cannot do this, and what can:
[How do I make a file link that expires, and that I can take back?](https://filelayer.dev/guides/expiring-and-revocable-file-links).
What is tested, and how to check it yourself: [`TRUST.md`](https://github.com/filelayer/filelayer/blob/main/TRUST.md).

## Using Clerk or Better Auth?

```sh
npm install filelayer@next pg
npx filelayer init --apply
```

- **Clerk:** `init` sees it and writes the setup that takes the user, the
  active organization as the workspace, and the role in it from Clerk's
  session (`org:admin` is admin, `org:member` is member), plus the route that
  mounts the handler.
- **Better Auth:** `init` does not detect it yet. It writes the same files with
  a `getSession` for you to replace: return the user, the workspace they are
  working in and their role, from Better Auth's session and your records.

## Architecture and trust

- **No runtime dependencies.** You install `pg` for your own Postgres.
- **The access check runs in your app.** Your app says who is asking (user,
  workspace, role) from its own session; Filelayer decides for each file. A
  file the user may not see answers 404 `not_found`, the same as a file that
  does not exist.
- **Allowed and refused, both recorded.** Each call by a signed-in user that
  reaches an access decision writes one audit event, and so does a download
  through a share link.
- **You can test your own app.** `npx filelayer prove_isolation` uses the
  sessions of two real users in two workspaces and tries to reach one's file
  as the other.
- **Run against real storage once a day.** `s3()` is tested against a real
  Cloudflare R2 bucket, and
  [every run is public](https://github.com/filelayer/filelayer/blob/proof-history/records.ndjson),
  failures included.
- **Signed provenance on npm**, Apache-2.0 with a patent grant, and
  [public security advisories](https://github.com/filelayer/filelayer/security/advisories).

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

## For coding agents

- **Agent Skill**, for Claude Code: once the package is installed, copy its
  skill into the project.

  ```sh
  mkdir -p .claude/skills && cp -R node_modules/filelayer/skills/filelayer .claude/skills/
  ```

- **MCP server** with the command line's tools (`init`, `check`,
  `prove_isolation`, `explain_error`, `example`, `diagnose` and the Managed
  account tools), for Claude Code:

  ```sh
  claude mcp add filelayer -- npx -y filelayer mcp
  ```

- [`llms.txt`](https://github.com/filelayer/filelayer/blob/main/packages/a1/llms.txt),
  also in the package as `node_modules/filelayer/llms.txt`; the
  [MCP tool definitions](https://github.com/filelayer/filelayer/blob/main/packages/a1/mcp/build-tools.json)
  and the [OpenAPI 3.1](https://github.com/filelayer/filelayer/blob/main/packages/a1/openapi.yaml)
  description. All generated from the same specification as the SDK types.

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

To start from a working app instead, two starters are Next.js apps where each
workspace has its own private files, on `filelayer@1.0.0-alpha.6`:
[nextjs-clerk-starter](https://github.com/filelayer/nextjs-clerk-starter) signs
in with Clerk, and
[nextjs-supabase-starter](https://github.com/filelayer/nextjs-supabase-starter)
with Supabase Auth, keeping the files in Supabase Storage. The Supabase one has
been tried against a local `supabase start`, not a hosted project.

The package is [`filelayer`](https://www.npmjs.com/package/filelayer), a
pre-release of 1.0. Its alphas are published under the `next` dist-tag, and
`latest` points to an alpha as well, so `npm install filelayer` without
`@next` installs one too. Until 1.0.0, any alpha may change the API, the
schema or a format.

## Try it locally, without a database

Postgres in process (PGlite) and storage in memory, so nothing to set up: an
upload, a share link that answers 200, and the same link after it is revoked.

```sh
npm init -y && npm install filelayer@next @electric-sql/pglite
```

<!-- filelayer: run -->
```js
import { PGlite } from "@electric-sql/pglite";
import { filelayer, memory, migrate } from "filelayer";

const database = new PGlite();                       // Postgres in this process
await migrate(database);
const alice = { user: "alice", workspace: "acme", role: "member" };
const fl = filelayer({
  database,
  storage: memory(),
  publicUrl: "http://localhost:3000",
  migrations: "deploy",
  signingSecret: "a-local-secret-at-least-32-characters",
  resolveActor: async () => alice,
});
const app = fl.handlers.fetch;                       // the routes your app mounts

const bytes = new TextEncoder().encode("Q3 plan");
const upload = await fl.uploads.create({ actor: alice, name: "q3.txt", size: bytes.length, contentType: "text/plain" });
await app(new Request(upload.put.url, { method: "PUT", headers: upload.put.headers, body: bytes }));
const file = await fl.uploads.complete(upload.id, { actor: alice });

const link = await fl.shares.link(file.id, { actor: alice, expiresIn: "7d" });
const open = async () => (await app(new Request(link.url))).status;

console.log(await open());                           // 200
await fl.shares.revoke(link.id, { actor: alice });
console.log(await open());                           // 404
```

Save it as `try.mjs` and run `node try.mjs`. In an app, `resolveActor` reads
your session instead, and `npx filelayer init --apply` writes that for you.

## Read these first

- [What it does not do](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/LIMITATIONS.md),
  also in the package as `LIMITATIONS.md`.
- [The guide](https://filelayer.dev/guides/add-file-uploads), from an empty app
  to the first upload.
- [The reference](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/docs/REFERENCE.md):
  every operation, setting and error code.
- [The package README](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/README.md).

## @filelayer/core 0.38

Filelayer is developed as [`filelayer`](https://www.npmjs.com/package/filelayer),
the 1.0 package, in pre-release; each of its versions is on its
[list of versions on npm](https://www.npmjs.com/package/filelayer?activeTab=versions).
[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.38 is the
library that came before it, with a different API. It stays installable and
0.38 gets security fixes; new projects start on `filelayer`. Its documentation is
[`packages/core/README.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/README.md),
which is also its README on npm.

## Badge

If your app keeps its users' files with Filelayer, you can say so in your README:

[![Files powered by Filelayer](https://filelayer.dev/badge/files-powered-by-filelayer.svg)](https://filelayer.dev)

```md
[![Files powered by Filelayer](https://filelayer.dev/badge/files-powered-by-filelayer.svg)](https://filelayer.dev)
```

## This repository

The code of `filelayer` is developed on the
[`a1-core`](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/README.md)
branch until 1.0; `@filelayer/core` is under `packages/core/` here.
[`AGENTS.md`](https://github.com/filelayer/filelayer/blob/main/AGENTS.md) says
how to work in it. Security reports:
[`SECURITY.md`](https://github.com/filelayer/filelayer/blob/main/SECURITY.md).
Apache-2.0.
