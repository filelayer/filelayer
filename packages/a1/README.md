# filelayer

The file layer for SaaS applications. Private user files per workspace:
direct uploads, listing, downloads, share links, public assets and trash, with
the access check and the audit record built in. It runs in your app, on your
Postgres and an S3-compatible bucket (tested on Cloudflare R2).

This is a pre-release of 1.0, published under the `next` dist-tag.

## Know these first

- Workspaces are kept apart by the library, not by the database: a query you
  write yourself against Filelayer's tables sees every workspace.
- The audit trail has no seal. Self-hosted, your app usually connects as the
  owner of Filelayer's tables, which can change or delete its events; in
  Managed, the app can add them, never change them, and delete only those older
  than the audit window, never one less than 30 days old.
- Admins do not read other members' private files unless you set
  `adminPrivateAccess` to `read`.
- Until 1.0.0, any alpha may change the API, the schema or a format.

The whole list, with what is not there yet: [LIMITATIONS.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/LIMITATIONS.md),
also in this package.

## Install

```sh
npm i filelayer@next pg
npx filelayer init --apply
```

`init` detects your framework (Next.js or Express) and auth library (Clerk,
Auth.js, Better Auth, Supabase or your own), writes the setup file, the route that mounts the
handler and, for Next.js, the migration script and the cleanup route, lists
the variables in `.env.example`, and prints what is left to do. In an Express
app it adds the mount to the file that calls `express()` only when that file
is TypeScript and creates the app with a plain `const app = express()`;
otherwise it prints the two lines to add there. Without
`--apply` it only shows the files it would write.

## Say who is asking

One function, `resolveActor`, reads the user, the workspace and the user's
role in it from your session. Never from the URL, the body or a header.

```ts
// lib/filelayer.ts (Next.js and Clerk)
import { filelayer, s3 } from "filelayer";
import { Pool } from "pg";
import { auth } from "@clerk/nextjs/server";

const ROLES: Record<string, "member" | "admin"> = { "org:admin": "admin", "org:member": "member" };

export const fl = filelayer({
  database: new Pool({ connectionString: process.env.DATABASE_URL }),
  storage: s3({
    endpoint: process.env.S3_ENDPOINT!,
    bucket: process.env.S3_BUCKET!,
    region: process.env.S3_REGION ?? "auto",
    accessKeyId: process.env.S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  }),
  publicUrl: process.env.FILELAYER_PUBLIC_URL,
  migrations: "deploy",
  resolveActor: async () => {
    const { userId, orgId, orgRole } = await auth();
    if (!userId || !orgId) return null;
    return { user: userId, workspace: orgId, role: orgRole && Object.hasOwn(ROLES, orgRole) ? ROLES[orgRole] : null };
  },
});
```

```ts
// app/api/filelayer/[...path]/route.ts
import { fl } from "@/lib/filelayer";

export const { GET, POST, PUT, DELETE } = fl.handlers.next;
```

The browser uploads straight to the bucket when your store signs URLs
(`s3()`, and Filelayer Managed), and through your mounted handler when it does
not (the `r2()` binding, `disk()`, `memory()`); your server lists, shares and
trashes:

```ts
import { createClient } from "filelayer/client";
const file = await createClient().upload(input.files[0], { access: "workspace" });
```

## Your database and your bucket

- **Postgres:** Filelayer keeps its tables in the schema `filelayer` of the
  database the app already uses. `npm run migrate`
  (`scripts/filelayer-migrate.mts`) creates and upgrades them in the deploy
  step, never on a request.
- **Bucket:** an S3-compatible store (tested on Cloudflare R2; a server that
  copies on unsigned headers is refused, see LIMITATIONS.md). The browser
  uploads to it directly, so its CORS must allow PUT and GET from the app's
  origin; `npx filelayer check` tells you when it does not.
- **Cleanup:** files in the trash past their retention are purged, and
  expired or abandoned uploads removed, when `/api/cron/filelayer-jobs` runs,
  once a day.

Filelayer Managed runs the database and the storage for you, behind one API
key. The calls are the same. Set it up with
`npx filelayer init --managed --apply` and `--region eu` or `--region us`,
where the project's files are stored. https://filelayer.dev/pricing says whether sign-ups
are open and what the plan includes. Filelayer does not keep a
backup copy of the files: keep your own copy of any file you cannot afford to
lose.
`npx filelayer dashboard` shows the plan, its use, the projects, their keys
(never a whole key) and where you are signed in, in a read-only page on this
computer.

## Check it before you ship

```sh
npx filelayer check                # settings, handler, resolveActor and the backend, each with what to fix
npx filelayer prove_isolation      # signed in as two real users of two workspaces, tries every way across
npx filelayer explain_error <code> # what an error code means and the change that fixes it
```

prove_isolation needs the request headers of two real sessions. How to copy
them from the browser: `docs/PROVE-ISOLATION.md` in this package.

## Reference

- [API reference](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/docs/REFERENCE.md):
  every operation, setting and error, also in this package at `docs/REFERENCE.md`.
- [Guide for coding agents](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/llms-full.txt):
  setup for each framework and auth library, also at `llms-full.txt`, with
  an Agent Skill at `skills/filelayer/SKILL.md` and MCP tools at
  `mcp/build-tools.json`.
- OpenAPI: `openapi.yaml` in this package.

## Stability

Until 1.0.0, any `1.0.0-alpha` release may change an operation, a setting, an
error code or a format. Each change, and what to do about it, is listed in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).
From 1.0.0 the API follows semantic versioning.

The 0.x library,
[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core), is a
different API, and an alpha too.

## License

Apache-2.0
