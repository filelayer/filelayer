---
title: "There is no switch to revoke one S3 presigned URL. Here is the SQL that gives you one"
pageTitle: "No switch to revoke one S3 presigned URL: the SQL that gives you one"
date: 2026-12-26
authorNote: "Jorge Urios maintains Filelayer, an open-source Node library for user files in SaaS apps (per-file permissions, revocable links, audit log)."
library: core
---

A customer shares a contract with a client by link, then realises it went to the wrong address. They ask you to kill the link. If that link is an S3 presigned URL, you can't, at least not that one link on its own.

A presigned URL is a signature over a request, made with your credentials. S3 checks the signature and the expiry inside it. It never calls your app, so it has no way of knowing the link was forwarded to the wrong person. The AWS documentation calls presigned URLs "bearer tokens that grant access to those who possess them," and says they can be used multiple times until they expire.

Most ways to end one early hit more than one link. Deleting the object removes the file for everyone. A deny in the bucket policy applies to every request it matches. Deactivating the credential that signed it works, because AWS says a presigned URL expires when that credential is revoked, deleted or deactivated, but it also kills every other URL that credential signed. The s3:signatureAge condition expires links by age across the whole bucket, which still isn't per link.

The one way that does reach a single link is to give each link its own credential. Sign every URL with its own short lived STS session, and revoke that session when you want that link dead. It works. It costs you a session per share, a table that maps links to sessions, and a quota you will hit sooner or later.

Logs don't close the gap either. CloudTrail data events and S3 server access logs do record requests made with a presigned URL, but in the words of the same AWS page, the logs identify the signer, not who later uses the URL.

Expiry has its own surprises. Under SigV4 the ceiling is seven days, and only when you sign with a long term IAM user key. Sign from a Lambda, an instance profile or any STS role and the URL dies when that session does, whatever expiry you asked for.

None of that makes presigned URLs bad. For a link that lives a minute and is used once, a presigned URL is the right tool, and the bytes never touch your server. The problem starts when a link is meant for a person and might need to be taken back.

The fix is to stop treating the URL as the permission. Make the link a row in your database. The URL carries a random secret that finds the row, and everything that decides lives in the row.

```sql
CREATE TABLE share_link (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    file_id        uuid NOT NULL REFERENCES file(id),
    secret_hash    bytea NOT NULL UNIQUE,
    expires_at     timestamptz,
    max_downloads  integer,
    download_count integer NOT NULL DEFAULT 0,
    revoked_at     timestamptz,
    created_by     uuid NOT NULL REFERENCES app_user(id),
    created_at     timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT downloads_within_cap
        CHECK (max_downloads IS NULL OR download_count <= max_downloads)
);
```

Creating a link is an insert. Revoking it is setting revoked_at, and it takes effect on the next request because the next request reads the row. Store a hash of the secret, not the secret, so a leaked database isn't a leaked set of live links. A SHA-256 is enough, since this is 32 random bytes and not a password. Put the secret in the path rather than the query string, which tends to end up in logs and Referer headers. And keep expiry and revocation as two things. Expiry is a promise made when the link was created. Revocation is a decision made later, and a design with only expiry can't express "I sent that to the wrong address."

The part people get wrong is the download itself. The obvious version reads the row, checks it in code, then increments the counter in a second query. Between the read and the write there's a gap, and two requests that land in it both read the same count and both decide they're allowed.

We ran that against a real PostgreSQL with two connections and a cap of one download. Without the CHECK constraint, both requests were served and the counter ended at 2. With the constraint, one was served and the other failed with SQLSTATE 23514. So the constraint is worth having, because it turns a silent overshoot into a loud error, but an error page for the second visitor isn't the answer either.

The answer is to make the check and the spend one statement.

```sql
UPDATE share_link
   SET download_count = download_count + 1
 WHERE secret_hash = $1
   AND revoked_at IS NULL
   AND (expires_at IS NULL OR expires_at > now())
   AND (max_downloads IS NULL OR download_count < max_downloads)
RETURNING id, file_id, download_count;
```

No row back means no download. It doesn't say why, which is fine for the response and bad for your logs, so record the reason separately.

It works because of how PostgreSQL handles a second UPDATE on a locked row under the default READ COMMITTED level. The second statement waits, and when the lock is released it checks its WHERE again against the row as the first one left it. The cap is tested against the value already written, not one read earlier. With that statement we ran 2 requests against a cap of 1, 10 against 3, 20 against 1 and 50 against 7, and every time exactly the cap was served. Under REPEATABLE READ the same statement doesn't wait and recheck; the loser aborts with SQLSTATE 40001 and your code has to retry it.

The route that serves the link then does one more thing than people expect. Answer 404 for a link that never existed, was revoked, expired or ran out, all the same. A 403 confirms the link exists. Serve the file as an attachment with nosniff, so an uploaded HTML or SVG file can't run on your domain, and with no-store, so a cached copy doesn't outlive the revocation. If you'd rather not stream the bytes through your server, sign a presigned URL that lives a few seconds and redirect to it. Then a revoked link still works for anyone already holding an unexpired redirect, so keep that window to seconds and know it's there.

Two edges are worth deciding on purpose. A download is counted when the response starts, so a client that drops at 90 percent has spent one. And a video player that seeks sends range requests, so decide whether a download means a request or a file.

Every figure above comes from a proof script next to our guide on this topic. It starts a real PostgreSQL as an ordinary process from the repository's development dependencies, so you need the repository but no Postgres installed, and it takes about twenty seconds. We ran it again on 26 December 2026 before publishing this, and every number reproduced.

If you'd rather not maintain this by hand, Filelayer packages it, under Apache-2.0 and with no runtime dependencies. It is alpha, and what it doesn't do yet is listed here: [https://github.com/filelayer/filelayer/blob/main/packages/a1/LIMITATIONS.md](https://github.com/filelayer/filelayer/blob/main/packages/a1/LIMITATIONS.md)

Sources, read on 26 December 2026:

- [https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)
- [https://docs.aws.amazon.com/AmazonS3/latest/userguide/ShareObjectPreSignedURL.html](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ShareObjectPreSignedURL.html)
- [https://repost.aws/questions/QUIdRjOEc2TaiZ7om8s9IMKg/how-to-invalidate-a-s3-pre-signed-url](https://repost.aws/questions/QUIdRjOEc2TaiZ7om8s9IMKg/how-to-invalidate-a-s3-pre-signed-url)
- [https://github.com/filelayer/filelayer/blob/main/docs/guides/expiring-and-revocable-file-links.md](https://github.com/filelayer/filelayer/blob/main/docs/guides/expiring-and-revocable-file-links.md)
- [https://github.com/filelayer/filelayer/blob/main/docs/guides/expiring-and-revocable-file-links.proof.mjs](https://github.com/filelayer/filelayer/blob/main/docs/guides/expiring-and-revocable-file-links.proof.mjs)
- [https://github.com/filelayer/filelayer](https://github.com/filelayer/filelayer)
