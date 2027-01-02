# Stability of filelayer 1.0

From 1.0.0, filelayer follows semantic versioning: a change that breaks code
written against 1.0 comes only in 2.0.0, and a minor release only adds. Each
change, and what to do about it, is listed in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).

Semantic versioning covers:

- the operations, with their inputs, outputs and error codes, as the
  specification and REFERENCE.md give them;
- the settings;
- the routes of the mounted handler;
- the exports of `filelayer`, `filelayer/client` and `filelayer/build`.

A minor release adds only optional inputs, output fields, and new error codes
with a status the operation already returned.

It does not cover the text the command line prints or the descriptions of the
MCP tools (their JSON is covered), or the database tables, which `migrate()`
updates.

[`@filelayer/core`](https://www.npmjs.com/package/@filelayer/core) 0.38.2 is
the library that came before it, with a different API. It stays installable and
gets security fixes.

## What is tested, and how to check it

What is tested, against what, and how to check it yourself is on [the trust page](/trust#filelayer-the-current-package): no runtime dependencies, a daily run against real storage, `npx filelayer prove_isolation` for your own app, signed provenance on npm, the licence and public security advisories.

| | |
|---|---|
| Release | 1.0 |
| Licence | Apache-2.0 |
| Runtime dependencies | **0** |

## What it does not do

The list the package ships, in `LIMITATIONS.md`:

<!-- the list in the package LIMITATIONS.md -->

The code on the guides for this version is generated from its specification
and checked against the package from npm on every commit. The foot of each
guide says what was checked on that page.
