# Roadmap

Filelayer is published as two packages. New work goes into `filelayer`, the
current one. `@filelayer/core`, the one before it, receives security fixes only.

What each release changed is in the changelog of
[`filelayer`](https://github.com/filelayer/filelayer/blob/a1-core/packages/a1/CHANGELOG.md)
and of
[`@filelayer/core`](https://github.com/filelayer/filelayer/blob/main/packages/core/CHANGELOG.md).

## `filelayer` 1.0

It is in alpha. Before 1.0.0:

- **A stable API.** Until then, any alpha may change an operation, a setting, an
  error code or a format, and the changelog says what to do about it. From
  1.0.0 the API follows semantic versioning. See the
  [stability policy](https://filelayer.dev/stability).
- **Defects found by using it.** [Open an issue](https://github.com/filelayer/filelayer/issues)
  with what you were building and what went wrong.

**An independent security review** is still to be done. Nothing in this
repository has been audited by anyone outside it. What we test ourselves, and
how to check it, is in
[TRUST.md](https://github.com/filelayer/filelayer/blob/main/TRUST.md).

## Coming in `filelayer`, with a date

Each entry names the release it is planned for. If a date moves, it moves here
in the same commit.

- <a id="doc-link-secret"></a>**The reference says where a share link's
  secret comes from:** 32 bytes from Node's cryptographic random generator, of
  which only a SHA-256 hash is stored. By 1.0.0-alpha.7, 9 January 2027.
- <a id="doc-sigv4"></a>**The reference says how `s3()` signs:** every request
  and every presigned URL with AWS Signature Version 4, with no Signature
  Version 2 path. By 1.0.0-alpha.7, 9 January 2027.
- <a id="doc-cors-reads"></a>**The reference says what the mounted handler does
  with CORS:** it sends no CORS headers, so a page on another origin cannot read
  what it answers, and it refuses changes from other origins. By
  1.0.0-alpha.7, 9 January 2027.
- <a id="check-public-bucket"></a>**`filelayer check` warns about a bucket
  anyone can read**, by reading a test object without credentials.
  1.0.0-alpha.7, 9 January 2027.
- <a id="check-listable-bucket"></a>**`filelayer check` warns about a bucket
  anyone can list**, by listing it without credentials. 1.0.0-alpha.7,
  9 January 2027.
- <a id="check-bucket-cors-wildcard"></a>**`filelayer check` warns about bucket
  CORS open to any origin**, unless the rule allows only PUT, with a closed list
  of headers, no credentials and no exposed header but ETag. That rule is what
  signed uploads from a browser need, and check shows it as information, not as
  a problem.
  1.0.0-alpha.7, 9 January 2027.
- <a id="check-public-access-block"></a>**`filelayer check` reads the bucket's
  public access block on AWS.** If the app's key may not read it, the answer is
  "not verified", never a pass. 1.0.0-alpha.7, 9 January 2027.
- <a id="check-old-versions"></a>**`filelayer check` warns about bucket
  versioning that keeps old versions forever.** If the app's key may not read
  the bucket's versioning and lifecycle, the answer is "not verified", never a
  pass. 1.0.0-alpha.7, 9 January 2027.
- <a id="content-type-check"></a>**An upload's type is checked against its
  first bytes.** When an upload completes and its declared type is one
  Filelayer can recognise by its first bytes, such as PNG, JPEG, PDF or ZIP, a
  file whose first bytes show a different kind of file is refused, by default.
  Other declared types are not checked. 1.0.0-alpha.8, 25 January 2027.
- <a id="revoke-links-of-user"></a>**One server call revokes every link a
  person made in a workspace**, for when someone leaves an organization, with
  an audit entry for each link and without opening other members' private
  files to admins. 1.0.0-alpha.8, 25 January 2027.
- <a id="private-revokes-links"></a>**Making a file private says which of its
  links are still open, and can revoke them.** Today a link is a grant of its
  own and keeps opening when its file is made private. `files.setAccess` will
  answer the file's open links and take a `revokeLinks` option.
  1.0.0-alpha.8, 25 January 2027.
- <a id="download-url-10s"></a>**A signed download URL lives 10 seconds by
  default**, down from 60, so a URL handed out just before a link is revoked or
  a file is trashed stops sooner. `downloadUrlLifetime` still sets it.
  1.0.0-alpha.8, 25 January 2027.

## Filelayer Managed

The same API with one key, for teams that would rather not run the database and
the bucket. Its Free plan is open; Pro is not open yet. The library stays open source under Apache-2.0,
and you can keep running it on your own Postgres and bucket.

## Not planned

- **Thumbnails, transforms and format negotiation.** The bytes that go in are
  the bytes that come out.

## `@filelayer/core`

It gets no new features. If you run it, these stay as they are:

- **Cloudflare Workers is not supported**, and Deno and Bun are not run in CI.
- **Resumable and multipart direct upload** are not in it. `filelayer` has
  resumable multipart uploads.
- **Authority to revoke a link comes from one source.** A member who issued
  links through a group grant, and is later given a grant by name with `share`,
  can no longer revoke those earlier links. An admin or an owner can. See
  `SEMANTICS.md` §7c.
- **Your own migration runner applies the schema files.** See
  [`MIGRATIONS.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/MIGRATIONS.md).

Its other limits are in
[`LIMITATIONS.md`](https://github.com/filelayer/filelayer/blob/main/LIMITATIONS.md).
