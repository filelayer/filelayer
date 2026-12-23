# What is tested, and how to check it

Filelayer is built to keep each file inside the workspace it belongs to, unless
you share it or make it public. This page says what we test, against what, and
how to check it yourself.

## `filelayer`, the current package

In alpha. What may still change before 1.0 is in its
[stability policy](https://filelayer.dev/stability).

- **No runtime dependencies.** You install `pg` for your own Postgres.
- **Run against real storage once a day.** `s3()` is tested once a day against a real Cloudflare R2 bucket, since 18 December 2026. The run of 20 December 2026: 211 passed, 0 failed, 6 skipped. [Every run is public](https://github.com/filelayer/filelayer/blob/proof-history/records.ndjson), failures included.
- **You can test your own app.** `npx filelayer prove_isolation` uses the sessions of two real users and tries to reach one's file as the other.
- **Signed provenance on npm.** Every 1.0.0 alpha ties back to the commit and the workflow that built it.
- **Open source, Apache-2.0**, with a patent grant.
- **Security advisories are [public](https://github.com/filelayer/filelayer/security/advisories)**, for everyone at the same time.

What it does not do, as the package's `LIMITATIONS.md` lists it:

<!-- the list in the package LIMITATIONS.md -->

*Correction, 23 December 2026:* the `README.md`, `LIMITATIONS.md` and
specification (`filelayer.yaml`) in filelayer 1.0.0-alpha.4, the version on npm, still say that in Managed the app's database role can never
remove audit events. For expired events that is no longer so; the sentence above
is the current one, and the next release of the package corrects them.

## Check it yourself

Add Filelayer to an app, sign in as two users in two workspaces, and run:

```sh
npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.txt --b-file b.txt
```

It lists each attempt with the request and the answer, and ends with an error
if one gets through. [How to get the two sessions](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/docs/PROVE-ISOLATION.md).
It tests the routes Filelayer adds to your app, not the ones you write yourself.

## Who maintains this

Jorge Urios, in Madrid, who builds and runs software products, maintains it: [github.com/jorgeurios](https://github.com/jorgeurios).

The library is and will remain Apache-2.0. It runs in your process, on your
Postgres and your bucket, with no service of ours to depend on, so your files
and your data stay with you and you can fork the code.

## How this is built

Filelayer is built with the assistance of AI agents. All externally published
claims, product documentation and technical specifications are subject to
defined validation gates and tests, and routine changes are verified by those
gates. A human remains accountable for public-facing information: material
public claims, product documentation, technical specifications and every
release are reviewed and approved by a human before they are published.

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
