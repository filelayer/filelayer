# filelayer

The file layer for SaaS applications. Private user files per workspace:
direct uploads, listing, downloads, share links, public assets and trash, with
the access check and the audit record built in. It runs in your app, on your
Postgres and an S3-compatible bucket (tested on Cloudflare R2).

This is filelayer 1.0. From 1.0.0 its API follows semantic versioning:
[Stability](#stability) says what that covers.

## Know these first

- Workspaces are kept apart by the library, not by the database: a query you
  write yourself against Filelayer's tables sees every workspace.
- The audit trail has no seal. Self-hosted, your app usually connects as the
  owner of Filelayer's tables, which can change or delete its events; in
  Managed, the app can add them, never change them, and delete only those older
  than the audit window, never one less than 30 days old.
- Admins do not read other members' private files unless you set
  `adminPrivateAccess` to `read`.
- The API follows semantic versioning from 1.0.0. The behaviour behind it is
  a promise kept by the suite, not something a check compares between
  versions.

The whole list, with what is not there yet: [LIMITATIONS.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/LIMITATIONS.md),
also in this package.

## Install

```sh
npm i filelayer pg
npx filelayer init --apply
```

`init` detects your framework (Next.js or Express) and auth library (Clerk,
Auth.js or your own), writes the setup file, the route that mounts the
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

From 1.0.0 the API follows semantic versioning: a minor or patch release does
not take away or change what 1.0.0 gives, and a change that does comes only in
2.0.0. What that covers is what the project's API check holds still from one
release to the next:

- the package's entry points (`exports`, `bin`, `engines`) and every name that
  `filelayer`, `filelayer/client` and `filelayer/build` export;
- every operation with its input, its output and its errors with their status,
  the errors every operation can give, the settings with their defaults, the
  id prefixes and the types the operations use;
- the mounted handler's HTTP paths and methods;
- the oldest database schema a release can read;
- the environment variables the package reads;
- the CLI's commands and its exit codes: 0 when the command did what was
  asked, 1 when it answered a failure or refused its arguments, 2 when it
  stopped on an unexpected error;
- the MCP tools with their input schemas.

A minor release may add operations, optional inputs, output fields, error
codes with a status the operation already gave, CLI commands, MCP tools,
environment variables and settings whose default keeps today's behaviour. It
does not add or change an exit code, and does not make an error code one that
every operation gives. Anything else on the list above, such as taking
something away, renaming it, making an input stricter, changing a default or
raising the oldest schema a release can read, waits for 2.0.0.

Not covered: the text the CLI prints, the descriptions of operations and MCP
tools (their JSON is covered), the database tables themselves, which
`migrate()` updates in place, and the project archive that `export` writes,
whose format is not fixed yet. The check compares types, not behaviour: that a
change of behaviour with the same types also waits for 2.0.0 is this project's
policy, held by its test suite, and no check compares one release's behaviour
with another's. Every change, and what to do about it, is in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.38 is the
library that came before it, with a different API. It stays installable and
0.38 gets security fixes.

## License

Apache-2.0
