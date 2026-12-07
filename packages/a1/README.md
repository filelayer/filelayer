# Filelayer 1.0, slice A1 (under construction)

Not published. This folder holds the next major version while it is built.

- `spec/filelayer.yaml` is the one source of the API: operations, types, settings, errors,
  build tools and guides.
- `npm run generate` writes everything generated from it: `src/generated/`, `openapi.yaml`,
  `mcp/build-tools.json`, `skills/filelayer/SKILL.md`, `llms.txt`, `llms-full.txt` and
  `docs/REFERENCE.md`. None of these is edited by hand.
- `npm run check:generated` fails if the spec has a problem or if any generated file differs
  from what the spec produces.
- `npm run test:generator` checks the generator, with each check seen failing on a spec broken
  on purpose.

The released library is `packages/core` (0.37.x).

Self-hosted: when files are served from the bucket (signed downloads, public files), give the
bucket its own registrable domain, not a subdomain of your app's, so a file can never run with
your app's cookies or origin.
