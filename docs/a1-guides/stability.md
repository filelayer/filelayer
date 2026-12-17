---
replaces: TRUST.md
---

# Stability of filelayer 1.0.0-alpha

Until 1.0.0, any `1.0.0-alpha` release may change an operation, a setting, an
error code or a format. Each change, and what to do about it, is listed in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).
From 1.0.0 the API follows semantic versioning.

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.37.3 is
the earlier library, with a different API. It is an alpha too.

## Should you depend on this?

| | |
|---|---|
| Release | alpha |
| Known production deployments | **0** |
| Maintainers with commit rights | **1** |
| Independent security review | **none** |

The last three rows are the project's own figures, the ones
[TRUST.md](https://github.com/filelayer/filelayer/blob/main/TRUST.md#the-state-of-it-in-numbers)
gives, and the build fails if the two pages stop agreeing.

The code on the guides for this version is generated from its specification
and checked against the package from npm on every commit. The foot of each
guide says what was checked on that page.
