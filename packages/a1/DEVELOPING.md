# Working on packages/a1

This folder is the `filelayer` package (1.0, pre-release). This file is for
people changing it; `README.md` is the one published with the package.

- `spec/filelayer.yaml` is the one source of the API: operations, types, settings, errors,
  build tools and guides.
- `npm run generate` writes everything generated from it: `src/generated/`, `openapi.yaml`,
  `mcp/build-tools.json`, `skills/filelayer/SKILL.md`, `llms.txt`, `llms-full.txt` and
  `docs/REFERENCE.md`. None of these is edited by hand.
- `npm run check:generated` fails if the spec has a problem or if any generated file differs
  from what the spec produces.
- `npm run test:generator` checks the generator, with each check seen failing on a spec broken
  on purpose.

`packages/core` is the 0.x library, published as `@filelayer/core`.

Self-hosted: when files are served from the bucket (signed downloads, public files), give the
bucket its own registrable domain, not a subdomain of your app's, so a file can never run with
your app's cookies or origin.
