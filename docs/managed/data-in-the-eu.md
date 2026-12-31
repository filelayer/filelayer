# Data in the EU

When you create a Filelayer Managed project in the EU region, its files, with their names, metadata, permissions and audit records, are stored in the EU. You choose the region when you create the project, and it cannot be changed afterwards. Choosing the region chooses where data is stored. It is not a promise that no data, and no operation, ever touches a server outside the EU, and this page says where that happens.

[En español](https://filelayer.dev/managed/datos-en-la-ue).

## What is stored in the EU, for an EU project

- **Files.** In a Cloudflare R2 bucket under Cloudflare's EU jurisdiction ([what Cloudflare says that means](https://developers.cloudflare.com/r2/reference/data-location/)). The service that writes them reaches the bucket through the EU jurisdiction endpoint. A check run after production deployments reads each bucket with the jurisdiction header; it passed in the deployment of 30 December 2026.
- **The project's database:** file names and metadata, permissions and the audit trail. In Neon's Frankfurt instance, as Annex III of the [data processing agreement](https://filelayer.dev/managed/dpa) says.

## What is stored in the EU for every project, EU or US

Accounts, sessions, hashes of API keys, settings and the name and region of each project, region acceptances, the app's public address, the id, size and time of each upload, storage measured every hour, usage and limits, failed requests, alerts, abuse counters, deletion records, and the record of manual access to the production database. None of this contains files, file names or your app's user ids.

The record of manual access to the production database is kept in a bucket under the EU jurisdiction, for 12 months, locked against changes.

## Where requests are handled

The service that serves an EU project's data is configured to run next to its database, in AWS Europe Central 1 ([how Cloudflare places it](https://developers.cloudflare.com/workers/configuration/placement/)).

The services that receive API requests (api.filelayer.dev) and deliver file downloads (filelayercontent.com) have no fixed placement: Cloudflare runs them in the data centre nearest to whoever is calling. So file names, metadata and the bytes of a download can pass through data centres outside the EU on the way. They are not stored there.

## Backups and how long things are kept

A summary. Clause 10 of the data processing agreement has every case.

- **Files have no backup copy.** A trashed file stays in the trash for at least the period your app sets, 30 days by default; once it leaves the trash, neither you nor Filelayer can recover it.
- **Audit records:** 90 days at most. You can set a shorter period, of at least 30 days, and export them to keep them longer.
- **The database** has a restore window of 7 days at most, used to bring the service back after a failure. It is not used to recover data you deleted, except where the law requires it. That window is checked before every production deployment that migrates the database; it passed in the deployment of 30 December 2026. A deleted database project or branch can be recovered for 7 days.

## Caches

- Cloudflare's cache stores nothing of ours: responses are sent as private and not to be stored.
- The database connection pool (Hyperdrive) has its query cache turned off, as checked in the deployment of 30 December 2026.
- Cloudflare KV holds only the ids of suspended projects, no file data.

## Logs

- **Our own log lines** have no file contents and no per-request log, and are kept for 7 days at most.
- **Usage analytics** (project, operation, region, result, units and bytes) are kept for 3 months and are not stored in the project's region.
- **Cloudflare's network request logs** (IP address, path, query, user agent) are kept for at least 31 days and can be stored outside the project's region. Our URLs carry no file names, no share-link secrets and no ids of your app's users. A download URL carries an encrypted token, valid for 5 minutes at most; its path, with the token, stays in these logs. An upload's bytes go straight to a signed URL on R2, not through our domains; starting and finishing the upload are calls to our API, whose URLs carry none of the above.
- Neon keeps its own operational and security logs, for periods Neon sets.

## Sub-processors

The [sub-processors](https://filelayer.dev/subprocessors) and where each keeps data:

| Company | What for | Where |
|---|---|---|
| Cloudflare, Inc. | File storage (R2), network and delivery | Files in the project's region; its global network to receive requests, deliver and record requests |
| Databricks, Inc. (the Neon service) | Database | Annex III gives its Frankfurt instance for EU projects and for the account data above |
| Google LLC (Google Workspace) | Our email and support | EU or US, according to the service's configuration |

Neon uses Grafana Labs, in the US, for its infrastructure, including for EU projects. Service emails (notices and alerts) are sent from inside Cloudflare.

We announce a change of sub-processors 30 days ahead, by email and on [/subprocessors](https://filelayer.dev/subprocessors). Transfers outside the EU use the applicable GDPR Chapter V mechanism, with the 2021/914 standard contractual clauses and a transfer impact assessment where required.

## What this page does not say

It does not say that all processing happens in the EU, that nothing is transferred outside it, or that Filelayer holds a certification: Filelayer Managed holds no ISO 27001 or other certification. It does not promise a file backup.
