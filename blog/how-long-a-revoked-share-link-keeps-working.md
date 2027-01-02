---
title: "When you revoke a share link, how long does it keep working?"
date: 2027-01-08
authorNote: "Jorge Urios maintains Filelayer, an open-source Node library for user files in SaaS apps (per-file permissions, revocable links, audit log)."
library: filelayer
---

Few teams write down what their "Revoke link" button means. The customer who clicks it after sending a contract to the wrong address expects that nobody opens the file from then on. What actually happens depends on where the bytes come from, and there are usually three different clocks behind the button.

## The link itself

The first clock is the link your app hands out, the URL a person pastes into an email. If your app stores links in its own database and checks each request against them, revoking can take effect on the very next request, and most hand-rolled sharing gets this right.

In Filelayer a link is a row with a hash of its secret. Run against filelayer@1.0.0-alpha.6 from npm, a revoked link opened again answers 404, the same answer as a link that never existed. A Range request, the kind a video player sends, gets 404 too.

## The URL the link already handed out

Serving every byte through your app server is slow and expensive, so most setups do not do it. The link checks the request, then redirects the browser to a short-lived signed URL on the storage itself, S3 or R2 or whatever you use, and the bytes go straight from the bucket.

That signed URL is a bearer token with its own expiry, and storage never asks your app about it again. Revoking the link stops the link, while the signed URL it already issued keeps working until it expires.

In the same run, a link redirected to a signed URL, the link was revoked, and the signed URL was then fetched: it returned the whole file, 200, because its 60 seconds had not run out. Filelayer's default for that lifetime is 60 seconds, the `downloadUrlLifetime` setting, and its LIMITATIONS page says so. In Filelayer Managed it is at most five minutes.

Someone who started a download a few seconds before the revoke already had the file, so for them those seconds change nothing. A link posted in a public channel is different: after the revoke the link answers 404 to everyone, but anyone it already handed a signed URL to, or who was passed that URL, can still fetch the file until that URL's 60 seconds run out. Keep the window short and tell your users what it is.

If it has to be zero, the bytes have to go through something that checks. Self-hosted, with `delivery: "proxy"`, Filelayer streams the bytes through your app and checks the link on every request. A link revoked in that mode gets 404 on the next request and on the next Range request, and there is no signed URL left to use. The cost is that every byte goes through your server. Filelayer Managed has no zero-window mode: its content domain does not check revocations, and its URLs live at most five minutes.

## Caches

The third clock is caching: anything sent with a public cache header can be served from a browser or a CDN after you change your mind. Filelayer's answers for a link or a private file are sent as `private, no-store`, whether the handler streams the bytes or redirects to the bucket. After a redirect the bytes come from the bucket, and Filelayer adds no cache header to that answer: any caching of it is up to the bucket's own settings. A public file is the one case with a cache lifetime, and only when the handler streams its bytes itself: with `delivery: "proxy"`, or with a store that does not sign URLs (`disk()`, or `r2()`, the Worker binding). There, without your own access rule, it goes out as `public, max-age=300`, so a cache may serve it for up to five minutes after you make it private. That number is also on the LIMITATIONS page. With the default redirect on a store that signs, a public file's answer is a redirect sent as `private, no-store` too.

## Storage that signs its own URLs

Many apps skip the link layer and give out the storage's signed URLs directly, which leaves only the storage's clock.

On S3 there is no switch for a single presigned URL. [An earlier article](no-switch-to-revoke-an-s3-presigned-url.md) covers that, and the SQL table that gives you one.

Supabase Storage documents the same limit plainly. Its downloads page says "You can't revoke individual signed URLs. To invalidate a specific one, delete, move, or rename the underlying object." To revoke all of them, it says to "rotate your project's URL signing key, and then revoke the previous key." Its uploads FAQ says the same of signed upload URLs, and that after revocation "new requests to signed URLs on the old key fail" ([downloads](https://supabase.com/docs/guides/storage/serving/downloads), [uploads FAQ](https://supabase.com/docs/guides/storage/uploads/faq)). Moving the object does work for one link, but it also breaks every other place that pointed at that object, and rotating works for one link only by ending all of them.

A signature is cheap to check because the storage asks nobody, which is a reasonable design for storage. Revoking one link at a time then has to happen a layer up, in something that knows what a link is.

## The revoke button

If you build this yourself, the revoke button should rest on three facts you can state. The link stops on its next request. Anything it already handed out lives for a known, short time, and you can name the number. Public copies in caches live for their cache lifetime. If any of these is "until it expires in seven days", the button has to say so, or the customer will believe something your system does not do.
