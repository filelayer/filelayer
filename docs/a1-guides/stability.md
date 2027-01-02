# Stability of filelayer 1.0

From 1.0.0 the API follows semantic versioning: a minor or patch release does
not take away or change what 1.0.0 gives, and a change that does comes only in
2.0.0. What that covers is what the project's API check holds still from one
release to the next:

- the package's entry points (`exports`, `bin`, `engines`) and every name that
  `filelayer`, `filelayer/client` and `filelayer/build` export;
- every operation with its input, its output and its errors with their status,
  the errors every operation can give, the settings with their defaults, the
  id prefixes and the types the operations use;
- the mounted handler's HTTP paths and methods;
- the oldest database schema a release can read;
- the environment variables the package reads;
- the CLI's commands and its exit codes: 0 when the command did what was
  asked, 1 when it answered a failure or refused its arguments, 2 when it
  stopped on an unexpected error;
- the MCP tools with their input schemas.

A minor release may add operations, optional inputs, output fields, error
codes with a status the operation already gave, CLI commands, MCP tools,
environment variables and settings whose default keeps today's behaviour. It
does not add or change an exit code, and does not make an error code one that
every operation gives. Anything else on the list above, such as taking
something away, renaming it, making an input stricter, changing a default or
raising the oldest schema a release can read, waits for 2.0.0.

Not covered: the text the CLI prints, the descriptions of operations and MCP
tools (their JSON is covered), the database tables themselves, which
`migrate()` updates in place, and the project archive that `export` writes,
whose format is not fixed yet. The check compares types, not behaviour: that a
change of behaviour with the same types also waits for 2.0.0 is this project's
policy, held by its test suite, and no check compares one release's behaviour
with another's. Every change, and what to do about it, is in
[CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md).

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
