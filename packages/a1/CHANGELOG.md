# Changelog

Pre-releases of `filelayer` 1.0, published under the `next` dist-tag. Until
1.0.0, any of them may change an operation, a setting, an error code or a
format; each entry says what to change.

## 1.0.0-alpha.1 (unreleased)

- The README published with the package is written for people who install
  it.
- Every install line (README, `llms.txt`, `llms-full.txt`, the Agent Skill,
  the MCP examples and the output of `npx filelayer init`) says
  `npm i filelayer@next` while 1.0 is a pre-release. Without `@next`, npm
  installs the `latest` dist-tag, not this version.
- New error code `settings_not_registered` (409, Managed): the service holds
  no settings for the project. The SDK registers them and repeats the call
  once; if the service still has none, the call now fails with this code
  instead of `internal`.

## 1.0.0-alpha.0 (9 December 2026)

First pre-release of the 1.0 API: uploads, files, public files, share links
and trash, per workspace, in Managed and self-hosted modes, with `init`,
`check`, `prove_isolation`, `example` and `explain_error`.
