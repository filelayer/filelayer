# filelayer

The file layer for SaaS applications. Private user files per workspace:
direct uploads, listing, downloads, share links, public assets and trash, with
the access check and the audit record built in. One API, two ways to run it:
Managed (one API key, nothing to provision) or self-hosted (your Postgres and
your bucket).

This is a pre-release of 1.0, published under the `next` dist-tag.

## Install

```sh
npm i filelayer@next
npx filelayer init --apply
```

`init` detects your framework (Next.js or Express) and auth library (Clerk,
Auth.js or your own), writes the setup file and the route that mounts the
handler, and prints what is left to do. Without `--apply` it only shows the
files it would write.

## Say who is asking

One function, `resolveActor`, reads the user, the workspace and the user's
role in it from your session. Never from the URL, the body or a header.

```ts
// lib/filelayer.ts (Next.js and Clerk)
import { filelayer } from "filelayer";
import { auth } from "@clerk/nextjs/server";

const ROLES: Record<string, "member" | "admin"> = { "org:admin": "admin", "org:member": "member" };

export const fl = filelayer({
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

The browser uploads straight to storage; your server lists, shares and
trashes:

```ts
import { createClient } from "filelayer/client";
const file = await createClient().upload(input.files[0], { access: "workspace" });
```

## Managed or self-hosted

- **Managed:** set `FILELAYER_API_KEY` to your project's key (`fl_live_...` or
  `fl_test_...`). Nothing else to run.
- **Self-hosted:** pass your Postgres and an S3-compatible bucket (S3, R2 or
  B2) instead of a key. `npx filelayer init --mode selfHosted --apply`
  writes that setup and, for Next.js, the migration script and the cleanup
  route.

The same calls work in both.

## Check it before you ship

```sh
npx filelayer check                # settings, handler, resolveActor and the backend, each with what to fix
npx filelayer prove_isolation      # signed in as two real users of two workspaces, tries every way across
npx filelayer explain_error <code> # what an error code means and the change that fixes it
```

prove_isolation needs the request headers of two real sessions. How to get
them from the browser, or with Clerk's Backend API in a development instance:
`docs/PROVE-ISOLATION.md` in this package.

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

The current stable library is
[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) (0.x), a
different API.

## License

Apache-2.0
