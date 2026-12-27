# Data in the EU

When you create a Filelayer Managed project, you choose its region: EU or US. You cannot change it later. This page says what an EU project stores in the EU, what passes through or is kept elsewhere, and who processes it.

Selecting a region is a choice of where those files and data are stored. It is not a guarantee that all data or all operations stay in that region.

## Stored in the EU

- **Your files.** In a Cloudflare R2 bucket created with Cloudflare's EU jurisdiction ([what Cloudflare says that means](https://developers.cloudflare.com/r2/reference/data-location/)).
- **Your project's database.** File names, metadata, permissions and the audit trail are in a Postgres database run by Neon in AWS Europe (Frankfurt), eu-central-1.
- **The service that reads and writes them** runs in the Cloudflare data centre that Cloudflare picks as closest to that AWS region ([how Cloudflare places it](https://developers.cloudflare.com/workers/configuration/placement/)).
- **Account data, for every project, EU or US.** Accounts, sessions, API keys in hashed form and region acceptances; each project's name, settings and region, and the public address of your app; usage records; records of failed requests, alerts and the counters that prevent abuse; records of deletions, with internal ids of projects and files; and the record of manual access to the production database. These do not include files, file names or the user ids your app sends.

## Not kept only in the EU

- **Requests and downloads pass through Cloudflare's global network.** Cloudflare receives each one in the data centre closest to whoever makes it, which may be outside the EU. File names, metadata and file contents can be processed there on their way to or from the EU. Filelayer does not store them there.
- **Cloudflare's own request records:** Cloudflare keeps a record of each request to the service for at least 31 days, and may store these records in its core data centres anywhere in the world, whichever region the project uses.
- **Usage analytics:** project, operation, region, result, usage units and bytes, with no file names and no user ids. They are not kept in the project's region.
- **Our providers' own sub-processors** can be outside the European Economic Area. Neon, for example, uses Grafana Labs, in the United States, for infrastructure, also for EU projects.

## How long things are kept

A summary. Clause 10 of the data processing agreement has every case.

- **Files:** Filelayer keeps no backup copy of your files. A trashed file stays in the trash for the period your app sets, 30 days by default; once it leaves the trash, neither you nor Filelayer can recover it.
- **Audit records:** 90 days at most. You can set a shorter period, of at least 30 days, and export them to keep them longer.
- **Database recovery copies:** Filelayer configures a restore window of 7 days at most. Neon, the database provider, also keeps backups of its platform under its own policies; Filelayer does not control how long they are kept.
- **Logs:** the execution logs of Filelayer's service on Cloudflare Workers are kept 7 days at most and contain no file contents. Neon's own operational and security logs can contain technical identifiers and error messages; Neon's policies set how long they are kept.

## Who processes it

| Company | What for | Where |
|---|---|---|
| Cloudflare, Inc. | File storage (R2), network and delivery | Files in the project's region; global network for receiving requests, delivery and request records |
| Databricks, Inc. (the Neon service) | Database | Frankfurt for EU projects, and for the account data of every project |
| Google LLC (Google Workspace) | Email and support | EU or US, depending on configuration |

## The legal texts

The data processing agreement says all of this in full, and how transfers outside the EU are handled: https://filelayer.dev/managed/dpa (clause 6, international transfers; clause 10, retention; Annex III, sub-processors). Filelayer Managed holds no ISO 27001 or other certification.
