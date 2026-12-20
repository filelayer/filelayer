# Stability of filelayer 1.0.0-alpha

Until 1.0.0, any `1.0.0-alpha` release may change an operation, a setting, an
error code or a format. Each change, and what to do about it, is listed in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).
From 1.0.0 the API follows semantic versioning.

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.38.2 is
the earlier library, with a different API. It is an alpha too.

## What is tested, and how to check it

- **No runtime dependencies.** You install `pg` for your own Postgres.
- **Run against real storage once a day.** `s3()` is tested once a day against a real Cloudflare R2 bucket, since 18 December 2026. The run of 20 December 2026: 211 passed, 0 failed, 6 skipped. [Every run is public](https://github.com/filelayer/filelayer/blob/proof-history/records.ndjson), failures included.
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

## What to know before you use it

- **Your app says who is asking.** Filelayer decides access from the user, the
  workspace and the role that your `resolveActor` returns. Take them from the
  session, never from the URL, the body or a header.
- **Access is checked in Filelayer's calls.** Code that reads your Postgres or
  your bucket directly skips those checks, and keeping the bucket private is up
  to you.
- **A download URL already issued works until it expires:** 60 seconds by
  default, even if the link is revoked or the file is deleted in the meantime.
- **Removing someone from a workspace does not revoke the links they made.**
  Those keep opening until they expire, reach their download limit or are
  revoked.
- **You can share with a link, not yet with a named person** outside the
  workspace.
- **The record of access is written, but the API cannot read it yet.**
- **Files are stored as they arrive.** Filelayer does not scan them for viruses,
  resize images or convert formats.
- **Uploads to some S3-compatible servers are refused,** because an upload URL
  there could copy other files. `npx filelayer check` tells you if yours is one.

The code on the guides for this version is generated from its specification
and checked against the package from npm on every commit. The foot of each
guide says what was checked on that page.
