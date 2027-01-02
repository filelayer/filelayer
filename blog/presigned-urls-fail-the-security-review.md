---
title: "Presigned URLs pass the demo and fail the security review"
date: 2027-01-06
authorNote: "Jorge Urios maintains Filelayer, an open-source Node library for user files in SaaS apps (per-file permissions, revocable links, audit log)."
library: filelayer
---

Presigned URLs are a good answer to "how do users download files without the bytes going through my server". Your server checks the user, signs a URL for a minute, and the browser fetches straight from S3, which is fast, cheap and demos well.

Then a larger customer sends a security questionnaire. Few of its questions are about how the bytes move; most are about what you can show afterwards, and a bucket and a signing key cannot show much.

## "Who downloaded this file, and when?"

This usually comes first, and a presigned URL cannot answer it on its own. S3 can log every request, but AWS is explicit about what the log says: it identifies the signer, not who later uses the URL. The signer is your server, so the log says every download was made by your app, which is true and useless.

The answer has to come from your app, recorded at the moment it decides. In Filelayer every call that reaches an access decision writes an event: the action, allow or deny, the user, the workspace, the file and the request id. A download through a share link has no user, because the person opening it may not have an account, so it records the link instead. Opening a link writes `link.download` with the share id and the file. A HEAD request, the kind a chat app sends to build a preview, writes nothing.

When the app hands out a download URL, the decision is recorded when the URL is issued, not when the bytes are fetched. If the questionnaire asks whether a download completed, the honest answer is no: the trail says who was given access and when.

## "Who can see that log?"

The customer will want to read their own trail without asking you, which means the log is separated by tenant and readable by the right people in that tenant and no one else.

In Filelayer the trail is per workspace. An admin or owner reads their workspace's events with `audit.list`. Run against filelayer@1.0.0-alpha.6 from npm, a member who tries gets `403 forbidden` with `role_too_low`, and the refused attempt is itself in the trail. For the vendor side there is `audit.export`, the whole project as NDJSON, oldest first, for shipping to Datadog, Splunk or whatever the customer's SIEM is.

## "How long is it kept, and can it be changed?"

Retention and tampering come up in almost every review, and answers about them are often vague.

Retention is a setting, `auditRetention`, at least 30 days, or no limit at all. Shortening it does not take effect for seven days, so a changed setting cannot empty the trail in one go, and the change is itself an event.

Tampering depends on who runs the database. In Filelayer Managed the app's database role can add events and never change them. It can delete only events older than the project's window, which Managed keeps between 30 and 90 days. Self-hosted, the tables are in your Postgres, and whoever has write access to them can change or delete rows. That comes with self-hosting, and the honest answer to the questionnaire says so rather than claiming an immutability the database does not have.

## "What happens when someone leaves the customer's company?"

Offboarding catches most teams. The customer removes a person from their workspace in your app; what can that person still open?

Files their account could read: nothing, as long as every request checks the workspace and role from your own records at request time, which is how Filelayer works. Links they created are different, and Filelayer documents it plainly: removing someone from a workspace does not revoke the links they made. Those links keep opening until they expire, reach their download limit, or someone revokes them: the person who made the link, the file's uploader, an admin or an owner. Links never live forever, 30 days by default at most, but your customer should hear "up to 30 days" from you rather than discover it.

Presigned URLs have the same gap in a harder form: a URL already issued stays valid until it expires, whoever the person is now, and there is no list of them to revoke from.

## Before the questionnaire arrives

You can keep your storage as it is and add a layer between your app and the bucket. It should record each decision with the user and the tenant, keep that record per tenant where the tenant's admins can read it, and say exactly what still works after access is taken away. Whether you build it or use a library like Filelayer, write the answers down before the questionnaire comes, weak spots included.
