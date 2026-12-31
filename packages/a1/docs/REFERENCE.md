<!-- Generated from spec/filelayer.yaml (sha256 929520f04f3a8494). Do not edit: change the spec and run npm run generate. -->

# Filelayer reference (API v1, slice A1)

Every operation, setting and error, generated from the one spec. Nothing here is hand written.

## Who is asking

Who is asking, as the application knows them. Every operation except links.content takes one. The application is the authority on who belongs to which workspace: Filelayer records what it is told on each call and decides access from it. There is no membership to keep in step.

Roles: viewer, member, admin, owner. A file is visible to its uploader, and to every member of its workspace when its access is "workspace" or "public". Admins and owners do not see other people's private files unless the project sets adminPrivateAccess to "read". Nobody sees a file of another workspace through the API: there is no setting for that. A public file's bytes are served to anyone at its publicUrl; its metadata, shares and actions stay inside its workspace.

"public" is an explicit choice per file, allowed only when the project sets allowPublic to true; otherwise asking for it is 403 public_access_disabled. The uploader, admins and owners may make a file public or take it back. Never a default: defaultAccess cannot be public.

| Role | read | upload | trash | share | manageShares |
|---|---|---|---|---|---|
| viewer | visible | no | no | no | no |
| member | visible | yes | own | own; visible when linkSharing is members | own |
| admin | visible | yes | visible | visible | visible |
| owner | visible | yes | visible | visible | visible |

"own" is the files the actor uploaded; "visible" the files the actor can read. admin and owner allow the same on files. owner is there for apps whose own roles have one.

Roles from Clerk: `org:admin` is admin, `org:member` is member. The Clerk setup init writes maps Clerk's two default organization roles, org:admin and org:member, to admin and member. It generates no viewer and no owner, because no default Clerk role means either: map a custom Clerk role to them ("org:viewer": "viewer"). A Clerk role that is not in the map gets role null, no access. The Auth.js and custom setups return the role your own records hold, any of the four.

## Refusals

- 404 not_found when the file, upload or share does not exist or is not visible to the actor. The two cases answer the same.
- 403 forbidden when the actor can see the thing and their role or ownership does not allow the action. `details.reason` is role_too_low or not_owner; trial_account when a Managed trial account asks projects.create or keys.create for a live project or key.
- 401 unauthenticated when there is no valid API key (managed) or resolveActor returned nothing (mounted handler).

## Storage (self-hosted)

Self-hosted. Where the bytes are kept. s3(options) for any S3-compatible bucket (R2; AWS S3, which has not been tested with this package: see LIMITATIONS.md; or a self-hosted server that refuses unsigned copy headers: see the caution in storage); r2(binding) for an R2 bucket bound to a Cloudflare Worker; disk(root) for one server's disk.

```ts
import { s3 } from "filelayer";

const storage = s3({
  endpoint: process.env.S3_ENDPOINT!,
  bucket: process.env.S3_BUCKET!,
  region: process.env.S3_REGION ?? "auto",     // "auto" for R2
  accessKeyId: process.env.S3_ACCESS_KEY_ID!,
  secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  pathStyle: true,                             // the default; false for <bucket>.host
});
```

s3() options:

| Option | Required | What it is |
|---|---|---|
| `endpoint` | yes | The service's endpoint: https://<account>.r2.cloudflarestorage.com, https://s3.eu-central-1.amazonaws.com. Never the bucket: the bucket goes in bucket. A path only where the service is served under one, such as Supabase Storage's https://<project>.supabase.co/storage/v1/s3, and then with pathStyle true (the default). |
| `bucket` | yes |  |
| `region` | yes | auto for R2; the bucket's region elsewhere. |
| `accessKeyId` | yes |  |
| `secretAccessKey` | yes |  |
| `sessionToken` | no | For temporary credentials. |
| `pathStyle` | no, default `true` | https://host/<bucket>/<key>, which R2 and MinIO use. false for https://<bucket>.host/<key>. (Named pathStyle, not forcePathStyle as in the AWS SDK.) |
| `provider` | no | What the file's storage location records. Default: r2 for an R2 endpoint, otherwise s3. |
| `prefix` | no | Put every object under this prefix, for a bucket shared with other uses. |

**Some S3-compatible servers are refused.** With `s3()`, the browser sends the bytes straight to
the storage. On a server with the flaw known as
[PickBucket](https://act.security/resources/pickbucket-s3-vulnerability), an upload URL can be
used to copy any object your key can read. Filelayer tests the storage before the first upload,
with two objects under `filelayer-probe/` that it removes, and answers `storage_unsafe` on such
a server. Only `x-amz-copy-source` is tested, and only with `s3()`: an adapter of your own is
not, unless it has `copiesOnUnsignedHeader()`. Fix the server, or put a proxy in front that
removes any `x-amz-*` header that is not signed, or refuses the request with a 403 and an S3
error body whose code is `AccessDenied`. Give Filelayer a key that can reach only its own
bucket. `disk()` and `r2()` are not affected.

`s3()` signs every request and every presigned URL with AWS Signature Version 4
(AWS4-HMAC-SHA256); there is no Signature Version 2 path.

## Operations

### `uploads.create`

Start an upload. The answer carries what the browser sends: put, one PUT, or parts, the requests for the first parts of a multipart upload. With a store that signs URLs (s3(), and Filelayer Managed) they are signed requests to the bucket, and the app's server never receives the bytes; with one that does not (the r2() binding, disk(), memory()) they go to the app's mounted handler, which writes the bytes to the store.

The size and content type are signed into each request, so storage refuses anything else. Uploads over multipartThresholdBytes are multipart and can be resumed for 24 hours; smaller ones are one PUT and stay open 1 hour. Parts are 8 MiB, or larger when the file would otherwise need more than 10,000 of them. The file is not listed or readable until uploads.complete succeeds.

- HTTP: `POST /uploads`
- Server: `fl.uploads.create`
- Browser: `files.upload(file, options)  (create, send, complete in one call)`
- Who: member, admin, owner
- Audit event: `upload.create`
- Errors: `forbidden`, `public_access_disabled`, `payload_too_large`, `unsupported_media_type`, `plan_limit_reached`, `idempotency_key_reused`, `storage_unsafe`, `storage_unavailable`

Server call, with the example's values:

```ts
await fl.uploads.create({ actor, name: "contract.pdf", size: 48213, contentType: "application/pdf" })
```

Example, a small file:

```json
{
  "request": {
    "body": {
      "name": "contract.pdf",
      "size": 48213,
      "contentType": "application/pdf"
    }
  },
  "response": {
    "status": 201,
    "body": {
      "id": "upl_01jdz3v8k4q2x7m9c5t6w0b1ae",
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "state": "open",
      "strategy": "single",
      "size": 48213,
      "expiresAt": "2026-12-03T11:00:00Z",
      "put": {
        "method": "PUT",
        "url": "https://storage.example/p/o/k?X-Amz-Signature=...",
        "headers": {
          "content-type": "application/pdf",
          "content-length": "48213"
        },
        "expiresAt": "2026-12-03T10:15:00Z"
      }
    }
  }
}
```

### `uploads.get`

The state of an upload and, for a multipart upload, which parts storage already holds. This is how a client resumes.

- HTTP: `GET /uploads/{uploadId}`
- Server: `fl.uploads.get`
- Browser: `files.resume(uploadId, file)`
- Who: the user who created the upload
- Audit event: none
- Errors: `not_found`, `upload_lost`

Server call, with the example's values:

```ts
await fl.uploads.get("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor })
```

Example, three of five parts arrived:

```json
{
  "request": {
    "path": {
      "uploadId": "upl_01jdz3v8k4q2x7m9c5t6w0b1ae"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "id": "upl_01jdz3v8k4q2x7m9c5t6w0b1ae",
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "state": "open",
      "strategy": "multipart",
      "size": 37748736,
      "expiresAt": "2026-12-04T10:00:00Z",
      "partSize": 8388608,
      "partCount": 5,
      "received": [
        1,
        2,
        4
      ]
    }
  }
}
```

### `uploads.signParts`

Signed requests for parts of a multipart upload. Call it for the parts still missing; signed requests expire after 15 minutes and can be asked for again.

- HTTP: `POST /uploads/{uploadId}/parts`
- Server: `fl.uploads.signParts`
- Who: the user who created the upload
- Audit event: none
- Errors: `not_found`, `upload_closed`, `upload_expired`, `storage_unsafe`, `storage_unavailable`

Server call, with the example's values:

```ts
await fl.uploads.signParts("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor, partNumbers: [3] })
```

Example, sign part 3:

```json
{
  "request": {
    "path": {
      "uploadId": "upl_01jdz3v8k4q2x7m9c5t6w0b1ae"
    },
    "body": {
      "partNumbers": [
        3
      ]
    }
  },
  "response": {
    "status": 200,
    "body": {
      "parts": [
        {
          "partNumber": 3,
          "size": 8388608,
          "put": {
            "method": "PUT",
            "url": "https://storage.example/p/o/k?partNumber=3&uploadId=u&X-Amz-Signature=...",
            "headers": {
              "content-length": "8388608"
            },
            "expiresAt": "2026-12-03T10:15:00Z"
          }
        }
      ]
    }
  }
}
```

### `uploads.complete`

Finish an upload. Filelayer asks storage what arrived, checks it against what was declared, and only then makes the file readable.

The client sends nothing about the parts: they are read from storage, never from the client's claim. Completing a completed upload returns the same file.

- HTTP: `POST /uploads/{uploadId}/complete`
- Server: `fl.uploads.complete`
- Who: the user who created the upload
- Audit event: `upload.complete`
- Errors: `not_found`, `upload_incomplete`, `upload_size_mismatch`, `upload_closed`, `upload_expired`, `upload_lost`, `plan_limit_reached`, `storage_unsafe`, `storage_unavailable`

Server call, with the example's values:

```ts
await fl.uploads.complete("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor })
```

Example, done:

```json
{
  "request": {
    "path": {
      "uploadId": "upl_01jdz3v8k4q2x7m9c5t6w0b1ae"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "id": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "name": "contract.pdf",
      "size": 48213,
      "contentType": "application/pdf",
      "state": "ready",
      "access": "private",
      "workspace": "org_acme",
      "uploadedBy": "user_ana",
      "version": 1,
      "metadata": {},
      "createdAt": "2026-12-03T10:00:00Z",
      "updatedAt": "2026-12-03T10:00:04Z"
    }
  }
}
```

### `uploads.abort`

Give up an upload. The parts already sent are removed and the file never appears; its name and who made it are not kept (if the store refuses to delete the parts, jobs.run removes them later).

- HTTP: `DELETE /uploads/{uploadId}`
- Server: `fl.uploads.abort`
- Browser: `files.upload(...).abort()`
- Who: the user who created the upload; admins and owners of its workspace
- Audit event: `upload.abort`
- Errors: `not_found`, `upload_closed`

Server call, with the example's values:

```ts
await fl.uploads.abort("upl_01jdz3v8k4q2x7m9c5t6w0b1ae", { actor })
```

Example, abort:

```json
{
  "request": {
    "path": {
      "uploadId": "upl_01jdz3v8k4q2x7m9c5t6w0b1ae"
    }
  },
  "response": {
    "status": 204
  }
}
```

### `files.list`

The files of the actor's workspace that the actor may read, newest first. Filelayer's permission filter is part of the query, never applied afterwards. With fileAccess set, it is asked for every row of the page and a refused row is left out, so a page can be shorter than limit, or empty with a nextCursor; keep going until nextCursor is null.

- HTTP: `GET /files`
- Server: `fl.files.list`
- Browser: `files.list`
- Who: any member
- Audit event: `file.list`
- Errors: `bad_cursor`

Server call, with the example's values:

```ts
await fl.files.list({ actor, limit: 2 })
```

Example, first page:

```json
{
  "request": {
    "query": {
      "limit": 2
    }
  },
  "response": {
    "status": 200,
    "body": {
      "files": [
        {
          "id": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
          "name": "contract.pdf",
          "size": 48213,
          "contentType": "application/pdf",
          "state": "ready",
          "access": "private",
          "workspace": "org_acme",
          "uploadedBy": "user_ana",
          "version": 1,
          "metadata": {},
          "createdAt": "2026-12-03T10:00:00Z",
          "updatedAt": "2026-12-03T10:00:04Z"
        }
      ],
      "nextCursor": null
    }
  }
}
```

### `files.get`

One file's metadata.

- HTTP: `GET /files/{fileId}`
- Server: `fl.files.get`
- Browser: `files.get`
- Who: whoever may read the file
- Audit event: `file.get`
- Errors: `not_found`

Server call, with the example's values:

```ts
await fl.files.get("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })
```

Example, get:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "id": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "name": "contract.pdf",
      "size": 48213,
      "contentType": "application/pdf",
      "state": "ready",
      "access": "private",
      "workspace": "org_acme",
      "uploadedBy": "user_ana",
      "version": 1,
      "metadata": {},
      "createdAt": "2026-12-03T10:00:00Z",
      "updatedAt": "2026-12-03T10:00:04Z"
    }
  }
}
```

### `files.downloadUrl`

A short-lived URL that downloads the file. For server code that hands a link to a signed-in user.

The access decision is taken and recorded when the URL is issued. The URL works for downloadUrlLifetime and honours Range, and keeps working for that time even if the file is trashed, made private or its link revoked after it was issued. With delivery proxy it is a URL of the handler, and the bytes go through it.

- HTTP: `POST /files/{fileId}/download-url`
- Server: `fl.files.downloadUrl`
- Browser: `files.downloadUrl`
- Who: whoever may read the file
- Audit event: `file.download`
- Errors: `not_found`, `plan_limit_reached`

Server call, with the example's values:

```ts
await fl.files.downloadUrl("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })
```

Example, a download URL:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    },
    "body": {}
  },
  "response": {
    "status": 200,
    "body": {
      "url": "https://storage.example/p/o/k?X-Amz-Signature=...",
      "expiresAt": "2026-12-03T10:01:00Z"
    }
  }
}
```

### `files.content`

The file's bytes, for a browser that is signed in to the app. Answers a redirect to a signed URL, or the bytes themselves when delivery is proxy. Range requests work in both.

- HTTP: `GET /files/{fileId}/content`
- Browser: `files.contentUrl(fileId)  (a URL to put in a link or to fetch)`
- Who: whoever may read the file
- Audit event: `file.download`
- Errors: `not_found`, `range_not_satisfiable`, `plan_limit_reached`

Example, redirect:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 302
  }
}
```

### `files.delete`

Move a file to the trash. It stops being listed and readable at once, its links stop working, and its bytes are removed after trashRetention.

Links of a trashed file are revoked for good and a public file stops being served. Restoring brings the file back, not its links; a restored public file is public again.

- HTTP: `DELETE /files/{fileId}`
- Server: `fl.files.delete`
- Browser: `files.delete`
- Who: the uploader; admins and owners for files they can see
- Audit event: `file.trash`
- Errors: `not_found`, `forbidden`, `retention_hold`

Server call, with the example's values:

```ts
await fl.files.delete("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })
```

Example, trash:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 204
  }
}
```

### `files.restore`

Bring a file back from the trash, as it was, until its purgeAfter time.

- HTTP: `POST /files/{fileId}/restore`
- Server: `fl.files.restore`
- Browser: `files.restore`
- Who: the uploader; admins and owners for files they can see
- Audit event: `file.restore`
- Errors: `not_found`, `forbidden`

Server call, with the example's values:

```ts
await fl.files.restore("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })
```

Example, restore:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "id": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "name": "contract.pdf",
      "size": 48213,
      "contentType": "application/pdf",
      "state": "ready",
      "access": "private",
      "workspace": "org_acme",
      "uploadedBy": "user_ana",
      "version": 1,
      "metadata": {},
      "createdAt": "2026-12-03T10:00:00Z",
      "updatedAt": "2026-12-03T10:00:04Z"
    }
  }
}
```

### `files.setAccess`

Change who may read a file. Making it public needs allowPublic and returns its publicUrl; taking it back stops serving it on the next request. When the handler streams the bytes (delivery proxy, disk(), memory(), the r2() binding), a copy cached as public, max-age=300 (without fileAccess) can still be served for up to 5 minutes; with the default redirect on a store that signs, the handler answers 302 private, no-store, and a signed URL already issued keeps working for downloadUrlLifetime. Changing a file to private from workspace or public revokes its links, unless revokeLinks is false; a file already private keeps its links, and revokeLinks set to true revokes them on any call. A revoked link is refused from its next request, but a download URL already issued through it keeps working for downloadUrlLifetime, at most 5 minutes in Managed. The answer says how many of the file's links are still open (openLinks).

- HTTP: `PUT /files/{fileId}/access`
- Server: `fl.files.setAccess`
- Browser: `files.setAccess`
- Who: the uploader; admins and owners for files they can see
- Audit event: `file.access`
- Errors: `not_found`, `forbidden`, `public_access_disabled`

Server call, with the example's values:

```ts
await fl.files.setAccess("file_01jdz3v8k7t5a0q2f8x9z3e4dh", { actor, access: "public" })
```

Example, make a logo public:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k7t5a0q2f8x9z3e4dh"
    },
    "body": {
      "access": "public"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "id": "file_01jdz3v8k7t5a0q2f8x9z3e4dh",
      "name": "logo.png",
      "size": 12044,
      "contentType": "image/png",
      "state": "ready",
      "access": "public",
      "workspace": "org_acme",
      "uploadedBy": "user_ana",
      "version": 1,
      "metadata": {},
      "publicUrl": "https://app.example/api/filelayer/p/file_01jdz3v8k7t5a0q2f8x9z3e4dh/logo.png",
      "createdAt": "2026-12-03T10:00:00Z",
      "updatedAt": "2026-12-03T10:02:00Z",
      "openLinks": 0
    }
  }
}
```

### `public.content`

The bytes of a public file, to anyone, at a URL that does not expire. Range works. In managed, by a redirect to a short-lived URL on the project's content domain; self-hosted, by the handler, or by a redirect to a signed URL when the storage signs (S3 or R2).

Answers 404 not_found, with the same body, for a file that does not exist, is not public, or is in the trash. Inline only for PNG, JPEG, GIF, WebP and AVIF images, video, audio, PDF and UTF-8 plain text; every other type is served as attachment. The name segment is for people and caches; only the id decides. Managed's API is asked for the id alone (GET /p/{fileId}): the name stays in the URL the handler serves, and the disposition comes from the stored name. Not audited per request: making a file public and taking it back are. With fileAccess set (self-hosted), fileAccess is asked on every request with actor null, a refusal is the same not_found and is not recorded either, and the bytes are served private, no-store instead of public, max-age=300, so no shared cache outlives a refusal. Managed, once the account's links and public files have stopped for the month, answers 402 plan_limit_reached with no details and no fix, and the message "This file is not available right now.": a visitor learns nothing about the account, its plan or its figures. Answers served by the handler carry nosniff and a sandbox policy; a redirect to a signed URL carries the content type and disposition in its signature.

- HTTP: `GET /p/{fileId}/{name}`
- Who: anyone, while the file is public
- Audit event: none
- Errors: `not_found`, `range_not_satisfiable`, `plan_limit_reached`

Example, a logo:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k7t5a0q2f8x9z3e4dh",
      "name": "logo.png"
    }
  },
  "response": {
    "status": 200
  }
}
```

### `shares.link`

Create a link that downloads the file without signing in, until it expires, is revoked or reaches its download limit.

The lifetime defaults to linkLifetimeDefault and cannot exceed linkLifetimeMax. The URL is in this answer and nowhere else: only a hash of its secret is kept. The secret is 32 bytes from Node's cryptographic random generator (crypto.randomBytes), written as 43 base64url characters; only its SHA-256 hash is stored. This version shares by link, with the workspace (access workspace) or publicly; sharing with specific people comes in a later version.

- HTTP: `POST /files/{fileId}/shares`
- Server: `fl.shares.link`
- Browser: `files.share`
- Who: the uploader; admins and owners for files they can see; any member who is not a viewer when linkSharing is members and the file's access is workspace
- Audit event: `share.create`
- Errors: `not_found`, `forbidden`, `idempotency_key_reused`

Server call, with the example's values:

```ts
await fl.shares.link("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor, expiresIn: "7d", maxDownloads: 3 })
```

Example, three downloads within a week:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    },
    "body": {
      "expiresIn": "7d",
      "maxDownloads": 3
    }
  },
  "response": {
    "status": 201,
    "body": {
      "id": "shr_01jdz3v8k6s4z9p1e7w8y2d3cg",
      "kind": "link",
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "url": "https://links.example/l/Jb2mQ0dY3n1c7Kx9T5vE8hR4wZ6aP0sUqL2gF1oNdXk",
      "expiresAt": "2026-12-10T10:00:00Z",
      "maxDownloads": 3,
      "downloadCount": 0,
      "createdBy": "user_ana",
      "createdAt": "2026-12-03T10:00:00Z",
      "revokedAt": null,
      "active": true
    }
  }
}
```

### `shares.list`

The shares of a file, without their secrets.

- HTTP: `GET /files/{fileId}/shares`
- Server: `fl.shares.list`
- Browser: `files.shares`
- Who: whoever may create a link to the file
- Audit event: `share.list`
- Errors: `not_found`, `forbidden`

Server call, with the example's values:

```ts
await fl.shares.list("file_01jdz3v8k5r3y8n0d6v7x1c2bf", { actor })
```

Example, none yet:

```json
{
  "request": {
    "path": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "shares": []
    }
  }
}
```

### `shares.revoke`

Revoke a share. A link stops working on the very next request.

- HTTP: `DELETE /shares/{shareId}`
- Server: `fl.shares.revoke`
- Browser: `files.unshare`
- Who: whoever created the share; the file's uploader; admins and owners for files they can see
- Audit event: `share.revoke`
- Errors: `not_found`, `forbidden`

Server call, with the example's values:

```ts
await fl.shares.revoke("shr_01jdz3v8k6s4z9p1e7w8y2d3cg", { actor })
```

Example, revoke:

```json
{
  "request": {
    "path": {
      "shareId": "shr_01jdz3v8k6s4z9p1e7w8y2d3cg"
    }
  },
  "response": {
    "status": 204
  }
}
```

### `links.content`

What a share link serves, to anyone holding it. A redirect to a signed URL, or the bytes; Range works. Each GET counts as one download.

An unknown, expired, revoked or used-up link, and a link whose file is in the trash, all answer 404 not_found with the same body. HEAD does not count as a download. The download limit is taken atomically: two requests cannot both take the last one. A redirect points at a URL signed for downloadUrlLifetime, which keeps working for that time if the link is then revoked. With delivery proxy there is no redirect: the handler streams the bytes, and a revoked link stops on the next request. Managed's API takes the secret in the filelayer-link-secret header, never in the path (GET /l), so it is not in any log of request paths; without the header, or with one of another shape, it answers 400 invalid_argument. The URL the handler serves keeps the secret in its path, because that is the link a person opens. A refused GET on a link that exists is in the trail as the audit rule says; the visitor's answer is the same not_found. Managed, once the account's links and public files have stopped for the month, answers 402 plan_limit_reached with no details and no fix, and the message "This file is not available right now.": a visitor learns nothing about the account, its plan or its figures.

- HTTP: `GET /l/{secret}`
- Server: `fl.links.resolve`
- Who: anyone holding the link
- Audit event: `link.download`
- Errors: `not_found`, `range_not_satisfiable`, `plan_limit_reached`

Example, redirect:

```json
{
  "request": {
    "path": {
      "secret": "Jb2mQ0dY3n1c7Kx9T5vE8hR4wZ6aP0sUqL2gF1oNdXk"
    }
  },
  "response": {
    "status": 302
  }
}
```

### `audit.list`

The audit trail of the actor's workspace, newest first: the allowed and refused calls on its files, shares and uploads, as the audit rule says (a refused link about once per link and reason an hour). No file names or contents, only ids.

For a screen of who accessed what. Only events of the actor's workspace, never events of no workspace (audit.export, audit.retention, settings.register). Ids of files, shares and uploads of another workspace are null. An event about another member's private file that the reader may not read now (adminPrivateAccess none) shows who did what and when, with private true and no file, share or upload id. An attempt on this workspace's file from another workspace is here too, external, with no actor. Filters never tell apart an id that exists elsewhere from one that does not: both give an empty list, as does the fileId of a file the reader sees as private, and until at or before since. The cursor is opaque and belongs to the workspace and filters it was issued for: with others it is bad_cursor. Reading the trail is itself an event (audit.list).

- HTTP: `GET /audit`
- Server: `fl.audit.list`
- Browser: `audit.list`
- Who: admins and owners
- Audit event: `audit.list`
- Errors: `bad_cursor`, `forbidden`

Server call, with the example's values:

```ts
await fl.audit.list({ actor, fileId: "file_01jdz3v8k5r3y8n0d6v7x1c2bf", decision: "deny", limit: 1 })
```

Example, refusals of one file:

```json
{
  "request": {
    "query": {
      "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "decision": "deny",
      "limit": 1
    }
  },
  "response": {
    "status": 200,
    "body": {
      "events": [
        {
          "id": "aud_01jdz9m2q7r4t6v8x0b3c5d7fg",
          "at": "2026-12-14T09:12:03Z",
          "action": "file.download",
          "decision": "deny",
          "reason": "not_found",
          "actor": "user_9",
          "workspace": "org_acme",
          "fileId": "file_01jdz3v8k5r3y8n0d6v7x1c2bf",
          "shareId": null,
          "uploadId": null,
          "private": false,
          "external": false,
          "requestId": "req_7f3a"
        }
      ],
      "nextCursor": "c1.7Kq2mVx9WbP3nR8tYd0LsA"
    }
  }
}
```

### `audit.export`

The whole project's audit trail, every workspace, oldest first, as NDJSON (one AuditExportEvent per line). For the app's server: a scheduled job that ships it to a log store such as Datadog or Splunk.

Never through the mounted handler, in either mode: there is no actor, and the trail spans every workspace. Self-hosted, the server calls fl.audit.export directly; in Managed it is a call with the project's API key, not a delegated one, where actor headers are ignored and the answer is no-store and nosniff. The answer is streamed; from the server SDK, fl.audit.export is an async iterable of AuditExportEvent. Resume with after, the id of the last event received: each event is sent once, in order.

- HTTP: `GET /audit/export`
- Server: `fl.audit.export`
- Who: the app's server (the API key in Managed)
- Audit event: `audit.export`
- Errors: only the common ones

Example, from an event on:

```json
{
  "request": {
    "query": {
      "after": "aud_1841",
      "limit": 2
    }
  },
  "response": {
    "status": 200,
    "body": "{\"id\":\"aud_1842\",\"at\":\"2026-12-14T09:12:03Z\",\"action\":\"file.download\",\"decision\":\"deny\",\"reason\":\"not_found\",\"actor\":\"user_9\",\"workspace\":\"org_acme\",\"fileId\":\"file_01jdz3v8k5r3y8n0d6v7x1c2bf\",\"shareId\":null,\"uploadId\":null,\"external\":false,\"requestId\":\"req_7f3a\"}\n"
  }
}
```

### `diagnostics.request`

What happened to one request of this project in the last 7 days, by the requestId of its answer. The operation, status, error code, region and time; never its body nor who made it.

For an agent that got an error it cannot explain: the requestId is in every error body. A request of another project, or older than 7 days, is not_found, the same answer either way.

- HTTP: `GET /requests/{requestId}`
- Who: the project's API key, for that project's requests only
- Audit event: none
- Errors: `not_found`

Example, a refused upload:

```json
{
  "request": {
    "path": {
      "requestId": "aab32306-7d1e-4a3b-80bf-67be609f9385"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "requestId": "aab32306-7d1e-4a3b-80bf-67be609f9385",
      "operation": "uploads.create",
      "status": 402,
      "code": "plan_limit_reached",
      "region": "eu",
      "at": "2026-12-16T09:00:00Z"
    }
  }
}
```

### `auth.deviceStart`

Start signing in (or signing up) from a terminal or an agent. Show the person verificationUri and userCode; they confirm their email there and approve.

The device flow of RFC 8628. The approval page asks for an email and sends it a one-time code; a new email becomes an account then. Opening the page approves nothing. Each approval sends a notice to the account's email. Then call auth.deviceToken every interval seconds.

- HTTP: `POST /auth/device`
- Who: anyone; limited per IP
- Audit event: none
- Errors: only the common ones

Example, start:

```json
{
  "request": {
    "body": {
      "client": "filelayer-cli/1.0.0 darwin"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "deviceCode": "dvc_0000000000000000000000000000000000000000",
      "userCode": "BCDF-GHJK",
      "verificationUri": "https://filelayer.dev/device",
      "verificationUriComplete": "https://filelayer.dev/device?code=BCDF-GHJK",
      "expiresIn": 600,
      "interval": 5
    }
  }
}
```

### `auth.deviceToken`

Ask whether the person approved; once they have, get the account token. Call it every interval seconds.

- HTTP: `POST /auth/device/token`
- Who: whoever holds the device code
- Audit event: none
- Errors: `authorization_pending`, `slow_down`, `expired_token`, `access_denied`

Example, waiting:

```json
{
  "request": {
    "body": {
      "deviceCode": "dvc_0000000000000000000000000000000000000000"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "accountToken": "fl_acct_00000000000000000000000000000000000000",
      "expiresAt": "2027-03-14T09:00:00Z",
      "account": {
        "id": "act_01jdz3v8k5r3y8n0d6v7x1c2bf",
        "email": "ana@example.com"
      }
    }
  }
}
```

### `auth.logout`

Revoke the account token making the call.

- HTTP: `POST /auth/logout`
- Who: the account token
- Audit event: none
- Errors: only the common ones

Example, logout:

```json
{
  "request": {},
  "response": {
    "status": 204
  }
}
```

### `auth.sessions`

The account tokens alive for this account, with what asked for each and when it was last used.

- HTTP: `GET /auth/sessions`
- Who: the account token
- Audit event: none
- Errors: only the common ones

Example, one:

```json
{
  "request": {},
  "response": {
    "status": 200,
    "body": {
      "sessions": [
        {
          "id": "ses_01jdz3v8k5r3y8n0d6v7x1c2bf",
          "client": "filelayer-cli/1.0.0 darwin",
          "createdAt": "2026-12-14T09:00:00Z",
          "lastUsedAt": "2026-12-14T09:05:00Z",
          "expiresAt": "2027-01-13T09:05:00Z",
          "current": true
        }
      ]
    }
  }
}
```

### `auth.revokeSession`

Revoke one account token, such as one on a lost laptop. It fails on its next call.

- HTTP: `DELETE /auth/sessions/{sessionId}`
- Who: the account token
- Audit event: none
- Errors: `not_found`

Example, revoke:

```json
{
  "request": {
    "path": {
      "sessionId": "ses_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 204
  }
}
```

### `projects.create`

Create a project. A test project (the default) gets fl_test_ keys and does not count toward the plan's projects; an account has up to 20 of them.

- HTTP: `POST /projects`
- Who: the account token
- Audit event: none
- Errors: `forbidden`, `plan_limit_reached`

Example, test project:

```json
{
  "request": {
    "body": {
      "name": "acme app",
      "region": "eu"
    }
  },
  "response": {
    "status": 201,
    "body": {
      "id": "prj_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "name": "acme app",
      "region": "eu",
      "environment": "test",
      "createdAt": "2026-12-14T09:00:00Z"
    }
  }
}
```

### `projects.list`

The account's projects.

- HTTP: `GET /projects`
- Who: the account token
- Audit event: none
- Errors: only the common ones

Example, none yet:

```json
{
  "request": {},
  "response": {
    "status": 200,
    "body": {
      "projects": []
    }
  }
}
```

### `projects.rename`

Rename a project. Only the name changes; its id, region, environment and keys stay as they are.

- HTTP: `PATCH /projects/{projectId}`
- Who: the account token of the project's account
- Audit event: none
- Errors: `not_found`

Example, rename:

```json
{
  "request": {
    "path": {
      "projectId": "prj_01jdz3v8k5r3y8n0d6v7x1c2bf"
    },
    "body": {
      "name": "acme portal"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "id": "prj_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "name": "acme portal",
      "region": "eu",
      "environment": "test",
      "createdAt": "2026-12-14T09:00:00Z"
    }
  }
}
```

### `keys.create`

Create an API key for a project. The whole key is in this answer only; put it in FILELAYER_API_KEY. Its prefix is the project's environment.

- HTTP: `POST /projects/{projectId}/keys`
- Who: the account token of the project's account
- Audit event: none
- Errors: `not_found`, `forbidden`, `plan_limit_reached`

Example, create:

```json
{
  "request": {
    "path": {
      "projectId": "prj_01jdz3v8k5r3y8n0d6v7x1c2bf"
    },
    "body": {
      "name": "laptop"
    }
  },
  "response": {
    "status": 201,
    "body": {
      "id": "key_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "projectId": "prj_01jdz3v8k5r3y8n0d6v7x1c2bf",
      "name": "laptop",
      "environment": "test",
      "key": "fl_test_00000000000000000000000000000000000000",
      "visible": "00000000",
      "createdAt": "2026-12-14T09:00:00Z",
      "lastUsedAt": null,
      "revokedAt": null
    }
  }
}
```

### `keys.list`

The project's keys, without the keys themselves.

- HTTP: `GET /projects/{projectId}/keys`
- Who: the account token of the project's account
- Audit event: none
- Errors: `not_found`

Example, none yet:

```json
{
  "request": {
    "path": {
      "projectId": "prj_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 200,
    "body": {
      "keys": []
    }
  }
}
```

### `keys.revoke`

Revoke an API key. It is refused from the very next request.

- HTTP: `DELETE /keys/{keyId}`
- Who: the account token of the key's account
- Audit event: none
- Errors: `not_found`

Example, revoke:

```json
{
  "request": {
    "path": {
      "keyId": "key_01jdz3v8k5r3y8n0d6v7x1c2bf"
    }
  },
  "response": {
    "status": 204
  }
}
```

### `account.plan`

The account's plan, its limits and what each project used this period.

- HTTP: `GET /account/plan`
- Who: the account token
- Audit event: none
- Errors: only the common ones

Example, free:

```json
{
  "request": {},
  "response": {
    "status": 200,
    "body": {
      "plan": "free",
      "periodStart": "2026-12-01T00:00:00Z",
      "periodEnd": "2027-01-01T00:00:00Z",
      "limits": {
        "projects": 2,
        "units": 100000,
        "downloadsAfterLimit": 10000,
        "sharedUnits": 80000
      },
      "usage": {
        "units": 0,
        "downloadsAfterLimit": 0
      },
      "projects": []
    }
  }
}
```

### `account.setSpendLimit`

Set the account's spend limit, the most a period may cost beyond the plan's price, in cents. At the limit, a call that would cost more is refused with plan_limit_reached, uploads included; listing and deleting files go on; downloads with the project's key (files.content, files.downloadUrl) go on until downloadsAfterLimit is used; share links and public files stop. With a limit of 0, all of this happens at the plan's included units. Nothing is deleted.

- HTTP: `PUT /account/plan/spend-limit`
- Who: the account token, on the pro plan; on free the answer is invalid_argument with param cents, because the free plan has no spend: it stops at its limits
- Audit event: none
- Errors: only the common ones

Example, set:

```json
{
  "request": {
    "body": {
      "cents": 20000
    }
  },
  "response": {
    "status": 200,
    "body": {
      "spend": 20000,
      "spent": 500,
      "periodEnd": "2027-01-01T00:00:00Z"
    }
  }
}
```

### `account.usageHistory`

The account's use in the periods that have ended, newest first, as units and downloads after the limit. The current period, with its limits and spend, is in account.plan.

- HTTP: `GET /account/usage`
- Who: the account token
- Audit event: none
- Errors: `bad_cursor`

Example, one period:

```json
{
  "request": {
    "query": {
      "limit": 1
    }
  },
  "response": {
    "status": 200,
    "body": {
      "periods": [
        {
          "plan": "free",
          "periodStart": "2026-11-01T00:00:00Z",
          "periodEnd": "2026-12-01T00:00:00Z",
          "usage": {
            "units": 1200,
            "downloadsAfterLimit": 0
          }
        }
      ],
      "nextCursor": null
    }
  }
}
```

### `account.requestDeletion`

Ask for the account and its content to be deleted. The request is valid once it is confirmed from the account's email address. Managed mails a link to that address, and only whoever reads that email can confirm, so an agent cannot complete a deletion. The account and its customer content (its projects, their files and their records) are deleted from active systems within 30 calendar days of requestedOn, the day it was confirmed, without waiting for an export period to end. What the law requires Managed to keep, such as invoices, stays for the periods its privacy notice gives. Until it is deleted the account works and its data can be exported, but the deletion can come on any day within those 30, and after it the content can no longer be exported. Asking again before the confirmation mails a new link; after it, the answer is the same and no date moves.

- HTTP: `POST /account/deletion`
- Who: the account token
- Audit event: none
- Errors: `invalid_argument`

Example, asked:

```json
{
  "request": {
    "body": {
      "confirm": "ana@example.com"
    }
  },
  "response": {
    "status": 202,
    "body": {
      "status": "confirmation_sent",
      "requestedOn": null
    }
  }
}
```

## Settings

| Setting | Default | What it does |
|---|---|---|
| `defaultAccess` | `"private"` | Access of a new file when the upload does not say. Never public. |
| `allowPublic` | `false` | Whether files may be made public (a stable URL anyone can open, for avatars, logos and other assets). Off by default. |
| `adminPrivateAccess` | `"none"` | Whether admins and owners see other members' private files. |
| `linkSharing` | `"owner"` | Who may create a link to a workspace-access file: its uploader and admins, or any member who is not a viewer. |
| `maxUploadBytes` | `5368709120` | Largest file accepted. Default 5 GiB. The ceiling is the largest object the storage takes (5 TiB less 5 GiB). |
| `allowedContentTypes` | `null` | If set, uploads declaring another type are refused. Patterns like image/* are allowed. |
| `multipartThresholdBytes` | `16777216` | Uploads larger than this are resumable multipart uploads. Default 16 MiB. |
| `linkLifetimeDefault` | `"7d"` | Lifetime of a link when the call does not say. |
| `linkLifetimeMax` | `"30d"` | Longest lifetime a link may ask for. A link never lives forever. |
| `downloadUrlLifetime` | `"60s"` | Lifetime of a signed download URL. A URL already issued keeps working for that time even if the file is then trashed, made private or its link revoked. With delivery proxy, links, files.content and public files are streamed by the handler and checked on every request; a files.downloadUrl URL still lives this long, and a public file's cached copy (public, max-age=300 without fileAccess) up to 5 minutes. |
| `trashRetention` | `"30d"` | How long a trashed file is kept before its bytes are removed. It can be restored until then. |
| `auditRetention` | `null` | How long audit events are kept, in days, at least 30d. jobs.run removes events recorded before that; null keeps them all. A shorter value than the one in force applies only 7 days after it is first seen, so a changed setting cannot empty the trail at once. A value counts as seen when a process starts with it or runs jobs.run. A value new to the project, or a change of the window in force, is an event (audit.retention) with the old and new values. In Managed, the window in force is the shorter of this and the plan's, never under 30d. Self-hosted, the app owns the tables and this minimum is the only barrier. |
| `delivery` | `"redirect"` | Self-hosted downloads redirect to a signed storage URL, or stream through the handler, which then checks a link, the file's access and the trash on every request, a Range included; a public file is still sent public, max-age=300 without fileAccess (stores that cannot sign always proxy). Managed serves downloads from its content domain whatever this says. |

## Errors

| Code | Status | Retry | Meaning | Fix |
|---|---|---|---|---|
| `invalid_argument` | 400 | no | An argument is missing, malformed or unknown. `param` names it. | Send the argument as its type describes. Nothing was stored. |
| `bad_cursor` | 400 | no | The cursor is not one this API issued. | Start the listing again without a cursor. |
| `unauthenticated` | 401 | no | No valid API key, or resolveActor returned nothing for this request. A project key on an account operation is this too, with details.reason account_token_required; an account token on any other operation, with project_key_required. | Managed: set FILELAYER_API_KEY on the server. Mounted handler: make resolveActor return the signed-in user and workspace, or sign the user in. |
| `plan_limit_reached` | 402 | no | The account or project is at a limit of its plan, the one error for every plan limit. `details` is a PlanLimitDetails: limit (units, storage, spend, downloadsAfterLimit, projects, keys or members), used, max, and periodEnd for the limits that renew by period (units, spend, downloadsAfterLimit). Too many requests is rate_limited, not this. To a visitor of a share link or a public file it carries no details and no fix: the visitor learns nothing about the account. | On Free, move to Pro; on Pro, raise the spend limit (account_set_spend_limit), or wait until periodEnd. For projects, keys or members, remove one you no longer use. account_plan shows the plan, its limits and what was used. |
| `public_access_disabled` | 403 | no | The file was asked to be public and the project does not allow public files. | Set allowPublic to true in the settings if this app serves public assets, or use access private or workspace. |
| `cross_site_request` | 403 | no | A browser sent this change from a page whose origin is not allowed: the mounted handler takes changes only from the app's own origins. `details.origin` is the origin received; the allowed ones go to the server's log. The mounted handler sends no CORS headers: no Access-Control-Allow-Origin or Access-Control-Allow-Credentials on any answer, OPTIONS included, so a page on another origin cannot read what it answers, with or without credentials. Reads are not refused by origin; a change from a page on another origin is refused with cross_site_request. | If the page is the app's own (www or without, a preview URL, localhost), add its origin to allowedOrigins (or FILELAYER_ALLOWED_ORIGINS). A server calling the handler sends no Origin header and is not affected. |
| `config_allowed_origins` | at startup | no | An entry of allowedOrigins is not an https origin (http only for localhost, 127.0.0.1 and [::1]): it has a path, a query or a fragment, or is not a URL. | List origins only, such as https://www.example.com or http://localhost:3000. |
| `forbidden` | 403 | no | The actor can see this and may not do this to it. `details.reason` is role_too_low or not_owner. Managed: trial_account when an account that has not said who accepts its terms, and for which company, asks for a live project or a live key. | Use an actor whose role allows it, or change linkSharing or adminPrivateAccess if the rule itself is wrong for the app. For trial_account: run npx filelayer login and fill in who accepts and for which company on the sign-in page, or use a test project, which needs neither. |
| `not_found` | 404 | no | It does not exist, or this actor may not see it. The two are not told apart. | Check the id and the actor's workspace. A file of another workspace always answers this. |
| `idempotency_key_reused` | 409 | no | This Idempotency-Key was already used with different input. | Use a new key for a new request. |
| `upload_incomplete` | 409 | yes | The storage does not hold every byte yet. `details.missingParts` lists the part numbers. | Send the missing parts (uploads.signParts), then complete again. |
| `upload_size_mismatch` | 409 | no | What arrived is not the size that was declared. | Abort and create the upload again with the real size. |
| `upload_closed` | 409 | no | The upload is already completed or aborted. | Completed: use the file. Aborted: create a new upload. |
| `retention_hold` | 409 | no | The file is under retention and cannot be trashed until `details.retainUntil`. | Wait, or lift the hold. |
| `settings_not_registered` | 409 | no | The service holds no settings for this project: it is new, or its settings were not registered after a change. Nothing was done. | The SDK registers the settings declared in code (settings.register) and repeats the call once, on its own. Calling the API directly: send the settings with PUT /v1/settings/sha256-<hex> first, then repeat the request with that value in Filelayer-Settings-Hash. |
| `upload_expired` | 410 | no | The upload was not completed in time and its parts were removed. | Create a new upload. |
| `upload_lost` | 410 | no | Storage no longer holds this upload: it was removed outside Filelayer before it was completed. | Create a new upload. If it keeps happening, check for a bucket lifecycle rule that aborts incomplete multipart uploads. |
| `payload_too_large` | 413 | no | The declared size is over maxUploadBytes. `details.limit` is the limit. | Raise maxUploadBytes in the settings, or send a smaller file. |
| `unsupported_media_type` | 415 | no | The declared content type is not in allowedContentTypes. | Add the type to allowedContentTypes, or declare a type that is allowed. |
| `range_not_satisfiable` | 416 | no | The Range header asks for bytes the file does not have. | Ask for a range inside the file's size. |
| `authorization_pending` | 400 | yes | The person has not approved the device yet (RFC 8628). | Call auth.deviceToken again after interval seconds. |
| `slow_down` | 400 | yes | Asked before interval had passed (RFC 8628). `details.interval` is the new interval, 5 seconds longer. | Wait details.interval seconds between calls from now on. |
| `expired_token` | 400 | no | The device code expired (10 minutes) or was already used (RFC 8628). | Start again with auth.deviceStart. |
| `access_denied` | 400 | no | The person declined the device on the approval page (RFC 8628). | Start again with auth.deviceStart if it was a mistake. |
| `rate_limited` | 429 | yes | Too many requests. Retry-After says when. | Wait for Retry-After and repeat the same request. |
| `internal` | 500 | yes | A fault on our side. Nothing about the request is wrong. | Repeat the request. Report `requestId` if it keeps happening. |
| `storage_unavailable` | 503 | yes | The storage did not answer. | Repeat the request. Self-hosted: run `filelayer check` to test the bucket and its credentials. |
| `storage_unsafe` | 500 | no | The storage acts on an unsigned x-amz-copy-source header, so an upload URL could be used to copy another file into the upload. No upload is accepted on it. | Update the storage server to a version that refuses unsigned x-amz-* headers, or put a proxy in front of it that removes them, or that refuses the request with a 403 and an S3 AccessDenied error in XML. `filelayer check` says whether it is still affected. |
| `config_api_key` | on each call | no | The API key is not a Filelayer key: the prefix, the length or the checksum is wrong. Nothing was sent. | Copy the whole key again from where you got it, into FILELAYER_API_KEY or apiKey. It starts with fl_live_ or fl_test_ and is 46 characters long. |
| `config_api_url` | on each call | no | apiUrl (or FILELAYER_API_URL) is not an https URL. The key would travel over it. | Leave apiUrl unset for https://api.filelayer.dev, or give an https URL. Plain http only for localhost, 127.0.0.1 and [::1]. |
| `config_no_backend` | on each call | no | Neither an API key nor a database and storage were given. | Set FILELAYER_API_KEY (managed), or pass `database` and `storage` (self-hosted). |
| `actor_role_missing` | 500 | no | resolveActor answered an actor without role. | Return role from resolveActor: the user's role in that workspace from your own membership records, or null when they are not a member of it. Never a default value. |
| `config_no_resolve_actor` | at startup | no | The handler was mounted without resolveActor. | Pass resolveActor: a function from the request to { user, workspace, role } or null. |
| `config_public_url` | at startup | no | Share links, public files and uploads through the handler need the public address of the app, and it is missing or not an http(s) URL. | Set publicUrl (or FILELAYER_PUBLIC_URL) to the http(s) URL people reach the app at, with no query or fragment. It is never taken from the request. |
