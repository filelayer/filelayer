# Stability of filelayer 1.0.0-alpha

Until 1.0.0, any `1.0.0-alpha` release may change an operation, a setting, an
error code or a format. Each change, and what to do about it, is listed in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).
From 1.0.0 the API follows semantic versioning.

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.38.2 is
the earlier library, with a different API. It is an alpha too.

## What is tested, and how to check it

What is tested, against what, and how to check it yourself is on [the trust page](/trust#filelayer-the-current-package): no runtime dependencies, a daily run against real storage, `npx filelayer prove_isolation` for your own app, signed provenance on npm, the licence and public security advisories.

| | |
|---|---|
| Release | alpha |
| Licence | Apache-2.0 |
| Runtime dependencies | **0** |

## What it does not do

The list the package ships, in `LIMITATIONS.md`:

<!-- the list in the package LIMITATIONS.md -->

The code on the guides for this version is generated from its specification
and checked against the package from npm on every commit. The foot of each
guide says what was checked on that page.
