# Cryptography in Filelayer

This file lists every cryptographic mechanism in the `filelayer` package
(packages/a1) and in the managed service built on it: what each one protects,
the algorithm and key size, who holds and rotates the key, and how a rotation
happens without downtime. Key management, storage and authorization are kept
apart, and what the providers do is listed separately from what Filelayer
does.

Filelayer's own cryptography is symmetric: HMAC-SHA256, SHA-256 and random
values from the operating system's generator (`node:crypto` `randomBytes`).
Public-key cryptography is used only by the providers underneath, mainly for
TLS.

## 1. Authorization: values a client holds

### Signed upload and download URLs (self-hosted, disk storage)

- **What it protects.** A URL the handler serves for one upload part
  (`k: "put"`) or one download (`k: "get"`) of one object, for one project,
  until it expires.
- **Format.** `"f1." kid "." base64url(JSON claims) "." base64url(MAC)`, in
  the path `<mount>/_get/<token>` or the upload URL. Claims: `k`, `key`,
  `t`, `n`, `d` or `u`, `e` (expiry, ms), `p` (project), `r` (region,
  Managed only).
- **Algorithm.** Format `f1`: `MAC = HMAC-SHA256(projectKey, "f1." kid "." body)`,
  with `projectKey = HMAC-SHA256(signingSecret[kid], "filelayer-token\0" + projectId)`.
  Verified in constant time over the MAC's text. A token for another project
  or region, or for an object outside its project's key prefix, is refused.
- **Key.** `signingSecret` in the core's options: a string (key id `0`), or
  `{ current, keys }` with each key 16 characters or more under an id of 1 to
  16 lower-case letters or digits. 32 random bytes when not set, which is a
  new key per process. Held by whoever runs the core: the customer when
  self-hosted.
- **Lifetime.** `downloadUrlLifetime` (60 seconds by default) for downloads;
  at most 15 minutes for an upload part.
- **Rotation.** Set `{ current: "k2", keys: { k1: old, k2: new } }` on every
  instance: new URLs are signed with `k2`, and URLs signed with `k1` keep
  working. Drop `k1` once the longest URL signed with it has expired. No
  downtime. From the environment, `signingSecretFrom(env)` reads
  `SIGNING_KEYS` (a JSON object of key id to secret) with `SIGNING_KID`, or
  `SIGNING_SECRET` alone as key id `0`.
- **Algorithm or version identifier.** `f1` names the format and with it the
  algorithm; `kid` names the key. A token in another format, or with a key id
  the core does not hold, is refused like any bad token. Until
  1.0.0-alpha.2, a token in the format of 1.0.0-alpha.0 (`body "." mac`,
  without format or key id) is still accepted with the current key, so the
  URLs in flight at an upgrade keep working.

S3-compatible storage does not use this token: the core signs the request
with AWS Signature Version 4 (`X-Amz-Algorithm=AWS4-HMAC-SHA256`), with the
bucket's access key, held by the customer.

### Delivery tokens on the content domain (Managed)

- **What it protects.** One download of one object of one project, from
  `https://<project>.<content domain>/<token>/<name>`, for at most 5 minutes.
- **Format.** `kid "." base64url(JSON claims) "." base64url(MAC)`. Claims:
  `v` (format version, `1`), `k` (`"dl"`), `p`, `r`, `key`, `t`, `d`, `n`,
  `iat`, `exp`.
- **Algorithm.** Format version 1: `MAC = HMAC-SHA256(projectKey, kid "." body)`,
  with `projectKey = HMAC-SHA256(deliverySecret[kid], "filelayer-token\0" + projectId)`.
- **Key.** A delivery secret of 32 bytes or more per `kid` (1 to 16 lower-case
  letters or digits). Held by the managed service: the API that issues and the
  content Worker that verifies.
- **Rotation.** Give the verifier the new `kid` and its secret, then switch
  the issuer to it, then remove the old secret once the longest token issued
  under it has expired (5 minutes). No downtime.
- **Algorithm or version identifier.** `kid` names the key; `v` names the
  format and with it the algorithm.

### Share links

- **What it protects.** Read access to one file through
  `<mount>/l/<secret>`, until the link expires, is revoked or reaches its
  download limit.
- **Algorithm.** The secret is 32 random bytes (256 bits) in base64url. The
  database keeps only its SHA-256, and a request is matched by that hash.
- **Key.** None: each link is its own secret, held by whoever received the
  link.
- **Rotation.** A link is not rotated: revoke it and create another.

### API keys (Managed)

- **What it protects.** Every call to the managed API: the key names one
  project in one environment.
- **Format.** `fl_live_` or `fl_test_`, 32 random base62 characters (about
  190 bits), then 6 base62 characters of CRC-32 over the rest. The CRC lets
  the SDK refuse a mistyped key without a network call and lets secret
  scanners drop false matches; it is not a security mechanism.
- **Storage.** The service keeps `HMAC-SHA256(serviceSecret[kid], key)` and
  the `kid` of that secret, never the key.
- **Key.** The API key is held by the customer. The service secret is held by
  the managed service.
- **Rotation.** API key: create a new one, deploy it, revoke the old one.
  Service secret: new keys are stored under the new `kid`; existing ones keep
  verifying under the `kid` stored beside them.
- **Algorithm or version identifier.** The first segment names the format:
  `fl_live_` and `fl_test_` are format 1. A later format starts `fl2_`,
  `fl3_` and so on. The SDK refuses locally only what is not a Filelayer key,
  or claims format 1 and fails its checksum; a key in a later format goes to
  the service, so an older SDK keeps working with newer keys.

### Settings registration (Managed)

- **What it protects.** Nothing secret. It names a set of settings by content
  so the service can tell which ones a project registered.
- **Algorithm.** SHA-256 of the JSON of `{publicBase, settings}` with sorted
  keys, written `sha256-` and 64 hexadecimal characters, in
  `PUT /v1/settings/sha256-<hex>` and in the `Filelayer-Settings-Hash` header
  of every other call. The service keeps the settings by project and hash.
- **Algorithm or version identifier.** The `sha256-` prefix.

## 2. Values that are not cryptographic contracts

- **Ids** (UUID version 7 with 74 random bits) and **request ids**
  (`req_` and 96 random bits) are unique, not secret.
- **List cursors** are the base64url of an id. They are not signed: a
  cursor only says where a list resumes, every row is still filtered by the
  caller's permissions, and one that does not decode to an id is refused
  (`bad_cursor`).
- **Idempotency** stores the SHA-256 of a request body to tell a repeat from
  a different request under the same key.

## 3. What the providers do (Managed)

Filelayer does not hold these keys and does not choose these algorithms; the
provider does, and its own documentation is the source.

- **Cloudflare:** TLS for the API and the content domain (certificates and
  their keys); the Workers runtime that runs the API and the content Worker;
  the Worker secrets that hold the service and delivery secrets.
- **Neon:** TLS between the service and Postgres; encryption of the database
  at rest.
- **R2:** encryption of stored objects at rest; TLS between the service and
  the bucket.

Self-hosted, the same roles belong to whoever runs the database, the bucket
and the TLS endpoint.

## 4. Changing an algorithm later

Every format that leaves the service should say which key and which algorithm
made it, so a new algorithm can be added beside the old one and values already
issued keep working until they expire. Section 1 says, format by format,
which already do. Any public-key signature added later (for example, webhook
signatures or tokens verified by third parties) starts with the strongest
standardized algorithm available at the time, or a hybrid of two.
