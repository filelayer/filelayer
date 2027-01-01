# What is tested, and how to check it

Filelayer is built to keep each file inside the workspace it belongs to, unless
you share it or make it public. This page says what we test, against what, and
how to check it yourself.

## `filelayer`, the current package

In alpha. What may still change before 1.0 is in its
[stability policy](https://filelayer.dev/stability).

- **No runtime dependencies.** You install `pg` for your own Postgres.
- **Run against real storage once a day.** `s3()` is tested once a day against a real Cloudflare R2 bucket, since 18 December 2026. The same daily run, in [proof.yml](https://github.com/filelayer/filelayer/blob/main/.github/workflows/proof.yml), has had a job against a real AWS S3 bucket since 30 December 2026; its first run, that day: 488 passed, 0 failed, 6 skipped, as on R2. Each run tests the code on the a1-core branch, and the dates are UTC. [Every run is public](https://github.com/filelayer/filelayer/blob/proof-history/records.ndjson), failures included.
- **You can test your own app.** `npx filelayer prove_isolation` uses the sessions of two real users and tries to reach one's file as the other.
- **Signed provenance on npm.** Every 1.0.0 alpha ties back to the commit and the workflow that built it.
- **Open source, Apache-2.0**, with a patent grant.
- **Security advisories are [public](https://github.com/filelayer/filelayer/security/advisories)**, for everyone at the same time.

What it does not do is listed on its [stability page](https://filelayer.dev/stability#what-it-does-not-do), from the package's `LIMITATIONS.md`, which the package also ships.

## Where Filelayer Managed keeps your files

Files are stored in Cloudflare R2, in the project's region. The storage bucket has no public address and no custom domain, so it can be reached only with its credentials or through Filelayer's content address. Filelayer serves them from its own content address, not from the storage: your app gets short-lived signed URLs to upload, and downloads go through that address with a signed token. Your app never holds the storage keys. One project's address never serves another project's files. Every response from that address, downloads and errors alike, is sent with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` and `Cache-Control: private, no-store`. R2 keeps no earlier versions of a file. A trashed file stays in the trash for the period your app sets, 30 days by default, and can be restored until then; it is then purged. Filelayer does not keep a backup copy of your files. Once a file leaves the trash, neither you nor Filelayer can recover it.

What an EU project stores in the EU, and what is processed or kept elsewhere: [Data in the EU](https://filelayer.dev/managed/data-in-the-eu).

## Check it yourself

Add Filelayer to an app, sign in as two users in two workspaces, and run:

```sh
npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.txt --b-file b.txt
```

It lists each attempt with the request and the answer, and ends with an error
if one gets through. [How to get the two sessions](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/docs/PROVE-ISOLATION.md).
It tests the routes Filelayer adds to your app, not the ones you write yourself.

## Who builds and maintains Filelayer?

[Jorge Urios](https://github.com/jorgeurios), an independent founder, supported
by specialized AI agents.

Each agent has a defined responsibility across engineering, independent code
auditing, verification of public claims and sources, website and distribution,
technical storytelling, Filelayer Managed, gateways, growth, and strategic
direction.

The agents do the work. The founder sets direction, makes the important
decisions, and remains accountable for every release.

## What happens if the maintainer disappears?

Filelayer is designed to remain useful and maintainable independently of its
original creator.

- **Open source.** The core library is and will remain Apache-2.0 licensed.
- **No runtime dependencies.** The core library has no runtime dependencies; you install `pg` for your own Postgres.
- **Your infrastructure, your data.** Your files and data remain under your control, using infrastructure you can operate independently.
- **Forkable by design.** Anyone can fork, modify, maintain, and release their own version.
- **No privileged knowledge of the code.** Its architecture, documentation, tests and the gates that check them are in the public repository.

A fork should be able to reproduce the same engineering standards, testing
requirements, and release safeguards without depending on the original
maintainer.

## How is Filelayer built and governed?

Filelayer follows an explicit engineering and release process.

GitHub requires:

- Every change to `main` must arrive through a pull request.
- CI must pass before changes can be merged; it runs every check of `npm run verify` except a local release stamp (62 checks).
- Every npm release waits for approval from the maintainer's account.

Our process adds:

- Every change is also reviewed by an audit agent that did not author it.
- A change to CI, where the live-storage secrets are, must say so explicitly before it is reviewed.
- Public technical claims are checked against their underlying evidence before publication.
- The approval of each npm release is given by the maintainer himself, never by an agent.

AI agents can write code, investigate problems, run tests, review changes, and
propose decisions. They do not authorize releases: every npm release waits for
the maintainer's approval in GitHub.

The principle is simple: AI-assisted execution, founder-led accountability.

Security reports: see [`SECURITY.md`](https://github.com/filelayer/filelayer/blob/main/SECURITY.md).

---

## `@filelayer/core`, the previous package

It receives security fixes only. Everything in this section is about it, at
version 0.38.2.

| | |
|---|---|
| Tests | 907 across 179 suites, every commit. Most run on PGlite (PostgreSQL 17 compiled to WebAssembly); the concurrency, audit retention and MCP server suites run against a real PostgreSQL 17 |
| Adversarial suite | Our own 26 attacks find no breach in the current version ([advisories](https://github.com/filelayer/filelayer/security/advisories)) |
| Live Cloudflare R2 | 14 tests every commit, and 15 once a day |
| Live AWS S3 | 14 tests every commit, and 15 once a day, `eu-north-1` only |
| Runtime dependencies | **0** |
| Releases | Published from CI; every version since 0.34.2 carries provenance to its commit and its run |
| Load | Measured on one machine, with no network and no object store: [`benchmark/load/RESULTS.md`](https://github.com/filelayer/filelayer/blob/main/benchmark/load/RESULTS.md) |

Before you depend on it, read what it does not do in
[`LIMITATIONS.md`](https://github.com/filelayer/filelayer/blob/main/LIMITATIONS.md). Four things to know first:

- Org admins and owners can read `private` files.
- Access is enforced in the library, not in the database: there is no RLS
  policy, and a direct `SELECT` is not filtered.
- Whoever can delete the most recent audit events can also remove the seals.
  Keep the head hash from `verifyAuditChain()` somewhere else.
- The schema may change before 1.0. The files to apply are in
  [`MIGRATIONS.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/MIGRATIONS.md);
  your own migration runner applies them.
