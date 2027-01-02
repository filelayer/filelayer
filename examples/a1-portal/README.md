# Customer portal: private files per organization

A Next.js app where each Clerk organization is a workspace with its own files. Members upload,
list, download, share a link and delete; nobody outside the organization reaches them, except
through a link a member shares. Filelayer
A1 runs inside the app (self-hosted), on your Postgres and your bucket.

Built from what `npx filelayer init --mode selfHosted` writes for a Next.js app with Clerk:
`lib/filelayer.ts`, the handler route, the migrate script and the cleanup route are its output,
unchanged. The rest is the app around them.

## What is where

| File | What it does |
| --- | --- |
| `lib/filelayer.ts` | Filelayer's setup: database, bucket, and `resolveActor`, which maps the Clerk session to a user, a workspace (the active organization) and a role. A Clerk role not in the mapping gets no access. |
| `app/api/filelayer/[...path]/route.ts` | The handler, mounted at `/api/filelayer`. |
| `app/files.tsx` | The browser side: `createClient()` from `filelayer/client`. Bytes go from the browser to the bucket on signed URLs. |
| `middleware.ts` | Clerk on every page and API route except the cleanup route. |
| `scripts/filelayer-migrate.mts` | Creates or updates Filelayer's tables (`npm run migrate`). Runs in the build, before `next build`. |
| `app/api/cron/filelayer-jobs/route.ts` | Removes trashed files and expired uploads. Called once a day by the schedule in `vercel.json`, with `Authorization: Bearer <CRON_SECRET>`. |

## Run it

1. In the Clerk dashboard, turn on Organizations. Without an active organization every file
   route answers 401.
2. Copy `.env.example` to `.env.local` and fill it in: the Clerk keys, `DATABASE_URL`, the bucket,
   `FILELAYER_PUBLIC_URL` and `CRON_SECRET`. The bucket's CORS must allow `PUT` and `GET` from the
   app's origin.
3. `npm install`, then `npm run migrate` once (it reads `DATABASE_URL` from `.env.local`), then
   `npm run dev`.
4. With the app running, `npx filelayer check` reviews the setup, and `npx filelayer
   prove_isolation` shows that a member of one organization cannot reach another's file.

Changes from a browser are taken only from the app's own origins: `FILELAYER_PUBLIC_URL`'s, and
any in `FILELAYER_ALLOWED_ORIGINS` (comma-separated). A Vercel preview has its own URL: set
`FILELAYER_PUBLIC_URL` to it for previews, or add it to `FILELAYER_ALLOWED_ORIGINS`. The same for
www and without, or localhost and 127.0.0.1. `npx filelayer check` says when the address it reaches
is not allowed.

On Vercel, `npm run build` migrates production builds before `next build`. A preview build
does not migrate unless it has a database of its own and `FILELAYER_MIGRATE_PREVIEW=1`. `next build`
needs none of Filelayer's settings: the bucket, the database and `FILELAYER_PUBLIC_URL` are read
when the app runs.

## In this repository

The template installs Filelayer from `../../packages/a1`. Build that first:
`npm run build --prefix ../../packages/a1`. From the repository root, `npm run example:a1-portal`
builds the package, installs the template, typechecks it and runs `next build`; it needs npm's
network, and running the app needs Clerk keys. The template moves to a repository of its own once
the alpha is on npm.
