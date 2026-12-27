# Security Policy

Filelayer is an authorization product. A bug in the authorization engine is not
a defect in a feature; it is a defect in the entire value proposition. We would
rather hear about one from you than from a customer.

## Status: alpha

Read this before you decide how much to trust us.

This policy covers both Filelayer packages.

- `filelayer` 1.0 is in alpha: until 1.0.0, any alpha release may change an
  operation, a setting, an error code or a format. New projects start here.
- `@filelayer/core` is **pre-1.0 (`0.38.2`)**: the previous library, with a
  different API. It gets security fixes only, and new projects should not
  start on it.

For `@filelayer/core`:

- The authorization core is covered by a property suite and an adversarial
  suite, both of which run in CI on every change.
- The S3/R2 storage adapter **runs against live Cloudflare R2 and live AWS S3 in
  CI on every commit**: 14 tests each, a fifteenth on the daily run, in
  addition to a local, signature-verifying S3 implementation. What is still
  unmeasured is load, and anything outside one region and one bucket
  configuration per provider.

The complete, current list of things we know are missing or weak is
[`LIMITATIONS.md`](LIMITATIONS.md) for `@filelayer/core`, and
[packages/a1/LIMITATIONS.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/LIMITATIONS.md)
for `filelayer`. It is maintained as part of the release and
is deliberately not duplicated here: a second copy would be a second thing to
forget to update. If you are assessing risk, read that list
first: several items there are design trade-offs we made deliberately and would
not treat as vulnerabilities.

## Reporting a vulnerability

**Do not open a public GitHub issue for a security problem.**

Report it privately, by either route:

- **GitHub Security Advisories** (preferred):
  <https://github.com/filelayer/filelayer/security/advisories/new>. This creates
  a private thread with the maintainer and gives you a CVE path if one is
  warranted.
- **Email:** `security@filelayer.dev`. GitHub Security Advisories remain the
  preferred route.

Reports go directly to Jorge Urios, who maintains Filelayer.
[`TRUST.md`](TRUST.md#who-builds-and-maintains-filelayer) says who he is.

We do not currently run a bug bounty and have no budget for one. We will say so
plainly rather than imply a reward that does not exist.

### What to include

Whatever you have. A rough report beats no report. The ones we can act on
fastest contain:

1. The property you believe is broken: see the five security properties (P1 to P5)
   in the [README](README.md), if one of them applies.
2. A minimal reproduction, ideally against `Filelayer.quickstart()`, which needs
   no infrastructure and runs in-process.
3. The version (`@filelayer/core` version or commit SHA) and Node version.
4. What an attacker gets: which tenant's data, under which identity, and what
   they had to know beforehand.

### What counts

In scope, and taken seriously:

- Any cross-tenant read, write or metadata leak.
- Any read of a private file by a principal without a live grant.
- Any way to make a **revoked or expired** grant serve bytes.
- Any way to exceed a download cap, an expiry, or a delegated grant's attenuated
  authority.
- Any way to write, forge, suppress or break the audit chain, or to make an
  allowed access **not** appear in it.
- Response-header, content-type or content-disposition handling that lets stored
  content execute in the serving origin.

Out of scope, because they are documented behaviour rather than defects:

- Anything already named in [`LIMITATIONS.md`](LIMITATIONS.md), including the
  bounded revocation window on opt-in redirect delivery, and the fact that org
  admins and owners can read `private` files.
- Denial of service through resource exhaustion. We do not ship rate limiting
  and say so; that is your ingress's job.
- Findings against the comparison implementations under `benchmark/`. Those are
  reference builds on Supabase, Convex, Vercel Blob and raw S3, written so the
  measurements in `ARCHITECTURE-PROGRESSIVE.md` can be reproduced and checked.
  They are in this repository on purpose, they are not shipped in any npm
  package, and nobody should deploy them. A defect in one of them is a finding
  about that measurement, not about `@filelayer/core`: interesting to us, and
  best filed as a public issue rather than through this process.

## Our disclosure policy

Coordinated disclosure. Concretely, what we commit to:

| Stage | Target |
|---|---|
| Acknowledge your report | 3 business days |
| Initial assessment, with a severity and whether we agree it is a vulnerability | 10 business days |
| Fix released for a confirmed critical or high finding | 30 days from acknowledgement |
| Public advisory | With the fix, or at 90 days from your report, whichever comes first |

If we are going to miss one of these, we will tell you before it passes rather
than after.

Advisories are published to everyone at the same time, on GitHub Security
Advisories. No plan, paid or not, receives them earlier.

We will:

- keep your report private until an advisory is published;
- publish a GitHub Security Advisory for every confirmed vulnerability. A quietly patched auth bug is how a
  project teaches people not to trust its changelog;
- record the finding in the changelog of the package it affects:
  [`packages/core/CHANGELOG.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md)
  for `@filelayer/core`, which already contains the security defects we found
  in ourselves, and
  [packages/a1/CHANGELOG.md](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md)
  for `filelayer`;
- credit you by whatever name and link you ask for, or not at all if you prefer.

We ask that you give us the 90-day window before disclosing publicly, and that
you do not access, modify or retain data belonging to anyone else while
investigating. If you disclose earlier because we went silent on you, that is a
failure on our side, and we will say so in the advisory.

## Supported versions

Two release lines receive fixes today. Every other version is unsupported, and
there is no long-term support branch and no backporting.

| Package | Version | Supported | |
|---|---|---|---|
| `filelayer` | the latest `1.0.0-alpha` release | Yes | fixes ship in a new alpha release |
| `filelayer` | earlier `1.0.0-alpha` releases | No | |
| `@filelayer/core` | `0.38.x` | Yes | security fixes only |
| `@filelayer/core` | `0.37.x` and earlier | No | |

How each package is versioned:
[`@filelayer/core`](https://github.com/filelayer/filelayer/blob/main/packages/core/README.md#versioning),
[`filelayer`](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/README.md#stability).

Earlier versions of `@filelayer/core` with known defects, so you know to upgrade rather than patch:

- In `0.10.0` through `0.38.1`, with `directUpload` on and a self-hosted S3-compatible server that has the flaw known as PickBucket: a user who can upload could get a copy of any object your storage key can read. Uploads that go through your server with `upload()` are not affected. `0.38.2` refuses direct uploads on such a server; the server itself still needs the fix. See [GHSA-42rm-gr8p-fwh8](https://github.com/filelayer/filelayer/security/advisories/GHSA-42rm-gr8p-fwh8).
- Every version before `0.38.1`: two users whose ids differed only in malformed text (an unpaired UTF-16 surrogate) were treated as one, and one could read, share and delete the other's private files. Ids from an auth provider, UUIDs and ordinary names are not affected. Fixed in `0.38.1`. See [GHSA-2wf3-8wxr-f63j](https://github.com/filelayer/filelayer/security/advisories/GHSA-2wf3-8wxr-f63j).
- Every version before `0.38.0`: deleting a user's `actor` row with your own SQL left the links and grants that user created working, and brought back the ones `softDeleteActor` had stopped. Fixed in `0.38.0`; an existing database also needs migration 017, and neither closes access that already came back. See [GHSA-wq83-6m55-r2qv](https://github.com/filelayer/filelayer/security/advisories/GHSA-wq83-6m55-r2qv) and the [changelog entry](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md).
- Every version with `org` or `role` grant subjects, before `0.36.1`: a holder of a grant to a group with `share` could revoke the links a colleague had issued through it, and the group grant itself. Denial of service inside one group; nothing disclosed. Fixed in `0.36.1`, see [GHSA-g924-7xrj-g493](https://github.com/filelayer/filelayer/security/advisories/GHSA-g924-7xrj-g493) and the [changelog entry](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md).
- `0.10.x` and earlier: `shares.revoke(grantId)` could report success and leave a named user's access working. Fixed in `0.11.0`, see its [changelog entry](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md).
- `0.11.x` and earlier: `FsStorage` wrote world-readable bytes. Fixed in `0.12.0`.
- `0.3.0` through `0.5.3`: a remote unauthenticated denial of service and a tenant takeover, both fixed in `0.6.0`. See GHSA-835c-wg3v-pv7q and the [changelog entry](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md).
- `0.3.0` through `0.4.4`: a `password` passed to `share()` for a subject other than a link was stored and never checked, so a file shared with the `anonymous` subject could be opened without it. Share links were not affected. Fixed in `0.5.0`. See [GHSA-3w85-9hp5-cxrh](https://github.com/filelayer/filelayer/security/advisories/GHSA-3w85-9hp5-cxrh).
