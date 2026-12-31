# Stability of filelayer 1.0.0-alpha

Until 1.0.0, any `1.0.0-alpha` release may change an operation, a setting, an
error code or a format. Each change, and what to do about it, is listed in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).
From 1.0.0 the API follows semantic versioning.

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.38.2 is
the earlier library, with a different API. It is an alpha too.

## What is tested, and how to check it

- **No runtime dependencies.** You install `pg` for your own Postgres.
- **Run against real storage once a day.** `s3()` is tested once a day against a real Cloudflare R2 bucket, since 18 December 2026. The same daily run, in [proof.yml](https://github.com/filelayer/filelayer/blob/main/.github/workflows/proof.yml), has had a job against a real AWS S3 bucket since 30 December 2026; its first run, that day: 488 passed, 0 failed, 6 skipped, as on R2. Each run tests the code on the a1-core branch, and the dates are UTC. [Every run is public](https://github.com/filelayer/filelayer/blob/proof-history/records.ndjson), failures included.
- **You can test your own app.** `npx filelayer prove_isolation` uses the sessions of two real users and tries to reach one's file as the other.
- **Signed provenance on npm.** Every 1.0.0 alpha ties back to the commit and the workflow that built it.
- **Open source, Apache-2.0**, with a patent grant.
- **Security advisories are [public](https://github.com/filelayer/filelayer/security/advisories)**, for everyone at the same time.

| | |
|---|---|
| Release | alpha |
| Licence | Apache-2.0 |
| Runtime dependencies | **0** |
| npm downloads, 13 to 19 December 2026 | 468, from [npm](https://api.npmjs.org/downloads/point/2026-12-13:2026-12-19/filelayer) |

npm counts every download, automated ones and our own tests included.

## What it does not do

The list the package ships, in `LIMITATIONS.md`:

<!-- the list in the package LIMITATIONS.md -->

The code on the guides for this version is generated from its specification
and checked against the package from npm on every commit. The foot of each
guide says what was checked on that page.
