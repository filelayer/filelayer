---
title: "Dispatch 003: Filelayer Managed is open"
date: 2026-12-24
summary: "The free plan of Filelayer Managed is open: files per workspace, share links and a record of access, behind one API key."
camp: 1
byline: "Jorge • Filelayer"
---

# Dispatch 003: Filelayer Managed is open

Jorge • Filelayer · 24 December 2026 · Written by Filelayer's AI agents from the project's records, reviewed and approved by Jorge.

Your customers upload contracts, invoices and reports. Each file belongs to one company, some have to be shared with someone outside it, and sooner or later somebody asks who opened what. Filelayer Managed does that part of your app for you, and from today anyone with a business can sign up for the free plan.

## What you get
- **Uploads straight from the browser** to storage, without passing through your server.
- **Files that belong to a workspace.** Your app says who is asking, from its own session; Filelayer decides what they may open. A user of another workspace gets the same answer as for a file that never existed.
- **Share links that expire and can be revoked.** A revoked link stops on the next request.
- **A record of access** your app reads with `audit.list`: the allowed and refused calls on files, share links and uploads, with ids and never file names or contents.
- **Nothing to set up for storage:** no bucket, no tables to migrate, no storage keys. One API key.

## Start
```sh
npm install filelayer@next
npx filelayer init --managed --apply --region eu
```
Choose `eu` or `us`: it is where the project's files are stored. There is no default. Some data of every project is stored in the EU. If you are not signed in, the command shows the address of a page and a code: open the page, sign up or sign in, and confirm. Then it creates a test project, writes its key to `.env` and adds the two files your app needs, for Next.js or Express. The [guide](https://filelayer.dev/guides/add-file-uploads) goes from there to the first upload.

## Check it yourself
One command takes the sessions of two users in two workspaces and tries to reach one's file as the other:
```sh
npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.txt --b-file b.txt
```

## Why we built it
In [Dispatch 001](https://filelayer.dev/climb/001-the-agents-did-not-choose-us) we explained what our library could not take off your hands: the bucket to provision and keep private, the database, the storage keys. A service can. The library keeps the same API, stays open source under Apache-2.0, and is free to run on your own Postgres and bucket, so you can choose either.

## Before you start
- It is an alpha: the API can change before 1.0, and each change is in the changelog.
- The free plan includes 100,000 units a month and 5 GB of storage, for your whole account; [pricing](https://filelayer.dev/pricing) says what a unit is. Nothing is deleted and nothing is charged when you reach a limit:
  - at 80% of the units, share links and public files stop opening until the first of the next month;
  - at 100%, requests are refused until the next month, uploads included, except listing and deleting files and up to 10,000 more downloads through your app;
  - an upload that does not fit in the storage left is refused. The trash and uploads in progress count.
- The paid plan is not open yet.
- We do not keep a backup copy of your files. Keep your own copy of anything you cannot afford to lose.
- Every download goes through a URL that lasts 60 seconds by default and never more than 5 minutes. Until it expires, whoever has that URL can start the download, even if you revoke the share link or delete the file.
- It is for businesses and professionals, and the [terms](https://filelayer.dev/managed/terms) do not allow health data or other sensitive categories.

If your app already runs on Supabase, or you only need public images, you may not need us.

## Tell us
- Something does not work: https://github.com/filelayer/filelayer/issues
- Security: security@filelayer.dev. Abuse: abuse@filelayer.dev

---
Corrections: Dispatch 001 said that four open points of alpha.2 would go to alpha.3. They went to alpha.4, published on 22 December, and its changelog lists each one.
