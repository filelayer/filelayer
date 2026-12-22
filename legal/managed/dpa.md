# Data processing agreement (article 28 GDPR)

This agreement is part of the Filelayer Managed terms of service. It is made between:
- the customer that holds a Filelayer Managed account, as **controller** ("customer");
- Technology Pro Bono S.L., NIF B88502364, Paseo de la Castellana 43, 28046 Madrid, Spain, as **processor** ("Filelayer").

Where the customer is itself a processor for its own customers, Filelayer acts as its sub-processor, and the customer is responsible for having the authorizations this requires.

## 1. Subject, duration, nature and purpose

- **Subject:** storing, organizing, protecting, delivering and deleting the files and metadata (customer content) that the customer and its end users send to Filelayer Managed.
- **Duration:** as long as the terms of service are in force, plus the export and deletion periods of clause 10.
- **Nature:** hosting, structuring, access control, delivery over the network and audit logging.
- **Purpose:** to provide the service to the customer. Filelayer does not process customer content for its own purposes.

The categories of data and of data subjects are in **Annex I**.

## 2. Instructions

Filelayer processes personal data only on the customer's documented instructions. The terms of service, this agreement, the configuration of the account and the API calls of the customer's application are those instructions. They include the region the customer selects for each project and the storage, processing and records described in clause 6, which the customer knows and accepts when it opens the account, for all its projects in either region. The exception is processing required by EU or Member State law; in that case Filelayer will tell the customer before processing, unless that law forbids it. Filelayer will tell the customer immediately if, in its opinion, an instruction infringes data protection law.

## 3. Confidentiality

Filelayer ensures that the people authorized to process personal data have committed to confidentiality or are under a legal duty of confidentiality.

- **Administrators of the customer's workspaces.** By default, they cannot read other users' private files. Only the customer can change this, in its configuration.
- **Filelayer staff.**
  - They do not ordinarily access customer content. They may do so only exceptionally, where strictly necessary to provide support the customer requests, investigate abuse, protect security or comply with a legal obligation, and always by authorized staff bound by confidentiality and access controls.
  - They access customer content only in the cases of clause 5 of the terms of service.
  - Access to the systems that hold that content is limited to the people Filelayer has named to operate the service. What they do in Filelayer's Cloudflare and GitHub accounts is recorded in those providers' audit logs. The database provider does not give Filelayer a log of direct access to the database, so Filelayer keeps its own record. Its staff must record each manual access to the production database, including through the provider's web console, before it begins: who, when, why, to which system and, where there is one, the authorization or incident it belongs to. The record is protected against unauthorized changes, and few people can read it; whoever administers Filelayer's storage account could remove that protection. This is an internal rule and not a technical barrier: Filelayer has no means of detecting an access that was not recorded. Nor does the record cover access by the provider's own staff to its infrastructure, which Filelayer cannot see and which is governed by the provider's contract.
  - Filelayer operates those systems with its own credentials, and encryption at rest is applied by the storage provider. The measures above are therefore organizational and access-control measures, not a technical impossibility.

## 4. Security

Filelayer applies the technical and organizational measures of **Annex II** (article 32 GDPR). It may update them, provided that the overall level of protection does not fall.

## 5. Sub-processors

- The customer gives a **general authorization** for Filelayer to use sub-processors. The current list is in **Annex III**.
- Filelayer will announce any new or replacement sub-processor at least **30 days** before it starts processing, by email to the account owner and on https://filelayer.dev/subprocessors. The customer may object on reasonable data protection grounds within that period. If the parties cannot resolve the objection, the customer may terminate the affected service without penalty.
- Filelayer imposes on each sub-processor the same data protection obligations as this agreement, and remains liable to the customer for its sub-processors.

## 6. International transfers

Each project’s files, with their names, metadata, permissions and audit records, are stored in the region selected by the customer when creating it: EU or US.

Selecting a region is a choice of where those files and data are stored. It is not a guarantee that all data or all operations stay in that region. **Selecting the US does not mean that all of the project's data is stored only in the US:** part of it is stored in the EU for every project. **Selecting the EU does not mean that every request and every download is processed only in the EU:** they pass through Cloudflare's global network. In detail:

- **Stored in the EU for every project:** 
  - the account data, with its sessions, its API keys in hashed form and its region acceptances;
  - the name, settings and region of each project, and the public address of the customer's application;
  - the usage records, because the limits are counted in one place for all regions: units, storage measured every hour, and the identifier, size and time of each upload;
  - the records of failed requests, the service's alerts and the counters that prevent abuse;
  - the records of deletions, with internal identifiers of projects and files, and the record of manual access to the production database.

  These data do not include files, file names or the user identifiers sent by the application.
- **Request records in Cloudflare's analytics service:** project, operation, region, result, usage units and bytes, without file names or user identifiers. They are not kept in the project's region.
- **Passing through, without Filelayer storing it there:** Cloudflare receives each request and each download in its global network, normally in the data centre closest to whoever makes it, which may be outside the selected region. File names, metadata and file contents may be processed there on their way to or from the project's region. Cloudflare's own records of requests may also be stored outside the selected region; clause 10 describes them.
- **Providers' own sub-processors:** the providers in Annex III use other companies, some of them outside the European Economic Area. Neon, for example, uses Grafana Labs, in the United States, for infrastructure services, and does not exclude EU projects.

Where access or storage involves an international transfer of personal data, Filelayer will apply the relevant Chapter V GDPR mechanism, including, where appropriate, the standard contractual clauses in Commission Implementing Decision (EU) 2021/914 and a transfer impact assessment. Selecting the US region is the customer’s documented instruction to store in that region the files and data of the project listed at the start of this clause.

## 7. Assistance with data subject rights

The API lets the customer list the files a user uploaded, download them and delete them without Filelayer's help. A deleted file stays in the trash for the period the customer sets. Once that period ends, Filelayer deletes the content of the file together with its name and its free metadata, and removes its link to the users who uploaded, shared or deleted it. Only minimal audit records remain, for the period in clause 10. The database recovery copies may still contain the name, the metadata and that link for the period in clause 10. The user and workspace identifiers sent by the application remain until the project's data is deleted. To correct a file, the customer uploads the corrected version and deletes the previous one. If a data subject writes to Filelayer directly, Filelayer will pass the request to the customer without undue delay and will not answer it except on the customer's instructions.

## 8. Personal data breaches

- Filelayer will notify the customer **without undue delay, and in any case within 48 hours** of becoming aware of a breach affecting customer content.
- The notice will include what is known, as set out in article 33(3) GDPR: the nature of the breach, the categories and approximate number of data subjects and records concerned, the likely consequences, the measures taken or proposed, and a contact point. Information not yet available will follow in phases.
- Filelayer will help the customer meet its own notification duties under articles 33 and 34.

## 9. Other assistance

Filelayer will provide reasonable help, taking into account the nature of the processing and the information available to it, for the customer's data protection impact assessments and prior consultations (articles 35 and 36). Help that goes beyond the documentation may be charged at the then-current extraordinary assistance rate, disclosed to and accepted by the customer before work begins, agreed in advance.

## 10. End of the processing

When the service ends, the customer may export customer content within 30 days. Once that period ends, Filelayer deletes it from active systems within a further 30 days at most.

If the customer asks for its account to be deleted, Filelayer deletes the account and its customer content from active systems within 30 calendar days of a valid request, without waiting for the export period to end. A request is valid once it has been confirmed from the account's email address.

The periods by category of data are as follows:

- **Customer content in object storage (Cloudflare R2):** it is deleted from active storage under Filelayer's deletion procedure and within the periods above. A file in the trash is still in active storage. **Filelayer does not keep a backup copy of the files.** Once a file has been deleted from active storage, neither the customer nor Filelayer can recover it.
- **Active data in the database:** it is deleted within the periods above.
- **Audit records:** they show who acted on which file, when, and whether it was allowed or denied. They are kept on the customer's behalf, for security, traceability and the defence of claims, with restricted access, for 90 days at most. The customer can set a shorter period, of at least 30 days, and can export them to keep them longer in its own systems. They are deleted with the account.
- **Request hash for idempotency:** when the application sends an idempotency key, Filelayer computes a keyed hash from the project and from values sent by the application: the user identifier, that key and the content of the request, which can include the file name. Those original values are customer content, and the periods above apply to them. The hash is separate from them. Its only purpose is to recognise the same request if it is sent again. Because it is derived from them, it may be pseudonymised personal data. Filelayer computes and keeps it only as the customer's processor, to provide that function. It is deleted within 48 hours.
- **Database recovery copies managed by Filelayer:** Filelayer configures a restore window of 7 days at most. This period describes the configured recovery capability and is not a guarantee that all copies or internal logs of the provider's infrastructure are deleted.
- **Platform backups managed by Neon:** Neon, as a sub-processor, keeps backups of its platform under its own policies and terms. Filelayer does not control how long they are kept and does not guarantee a specific deletion period for those backups. Neon must apply the security measures and data protection obligations that apply to it as a sub-processor.
- **Operational and security logs of Neon:** the operational and security logs generated and managed by Neon, as a sub-processor, may contain certain personal data, including technical identifiers and error messages. These logs are used for the operation, monitoring, security and auditing of the service. Their retention and deletion are governed by the provider's applicable policies and terms, and the provider must apply appropriate security measures, limit access to authorised personnel and keep those logs only for as long as necessary for those purposes.
- **Execution logs of Cloudflare Workers:** with Filelayer's configuration and architecture, they do not contain file content and are kept for 7 days at most.
- **Request records of the Cloudflare network:** Cloudflare keeps a record of each request to the service for at least 31 days. Filelayer does not extend that period or export those records. Cloudflare's role depends on the processing:
  - It is a **sub-processor** when it carries and stores customer content and when it keeps the request records it makes available to Filelayer. Its data processing agreement with Filelayer governs that processing.
  - It states that it is an **independent controller** of what it calls network data, which it derives from traffic to operate and protect its own network and which may include IP addresses. Its privacy policy governs that processing, and Filelayer does not decide on it.

  The address of a request may contain identifiers generated by Filelayer (such as those of projects, files and uploads), operation names, dates, limits, filter values and list cursors. Access keys and the secrets of share links travel in headers. There are two exceptions, because the file is sent or received directly at that address: the encrypted token of a download, valid for 5 minutes, and the signature of an upload address, valid for 15 minutes at most. Filelayer does not intentionally put file content, file names, free metadata, or the identifiers or email addresses of end users in the address of a request. Cloudflare may store these records in its core data centres anywhere in the world, whichever region the project uses. The record may include technical data of the request, such as the IP address.

Database recovery copies are not used to recover deleted data, except where necessary to restore the service or to comply with an obligation under EU or Member State law to keep the data; if a restore recovers data that should already have been deleted, the deletion procedure is applied again. For this purpose Filelayer keeps a separate record of changes in the state of files and links: completed uploads, deletions, restorations, links created or revoked, and downloads made with them. It contains only internal identifiers, the state and access setting of each file, upload or link, the times and the number of downloads used, is kept in the project's region and is deleted after 8 days. Changes made in the minutes before a failure may be missing from it; if a restore may have undone any of them, Filelayer tells the affected customers which period to check. Data that EU or Member State law requires to be kept is excepted, and its processing is limited to that purpose. Those data stay blocked, in the project's region and with restricted access, and are deleted when the obligation ends. Filelayer will confirm the deletion in writing if asked.

## 11. Audits

- Filelayer will make available to the customer the information needed to demonstrate compliance with article 28: this agreement, Annex II, the sub-processor list and, once they exist, its security reports or certifications.
- The customer may carry out an audit, or have an independent auditor bound by confidentiality carry it out, no more than once a year, with 30 days' notice and at its own cost. An audit may also be held at any time after a breach or at the request of a supervisory authority.

## 12. Liability and precedence

Liability under this agreement follows the terms of service, except where data protection law does not allow it to be limited. Where this agreement and the terms of service conflict on the processing of personal data, this agreement prevails.

---

## Annex I. Data and data subjects

- **Data subjects:** the customer's end users and any person whose data appears in files uploaded by them; the customer's staff who use the account.
- **Categories of data:**
  - file content of any kind uploaded by the customer's application;
  - file metadata (name, type, size, dates, owner, workspace and free metadata);
  - user and workspace identifiers sent by the application;
  - keyed hashes of requests that carry an idempotency key, as described in clause 10;
  - audit records (who acted on which file, when, and whether it was allowed or denied). Audit records do not store IP addresses.
- **Special categories:** Special categories of data under Article 9 GDPR and personal data relating to criminal convictions and offences under Article 10 GDPR are not permitted.
- **Frequency:** continuous while the service is in use.

## Annex II. Technical and organizational measures

1. Encryption in transit (TLS 1.2 or higher) and at rest (by the storage provider).
2. Logical isolation between customers and between workspaces. Every read requires one of three things: a user with permission; a valid share link created by a user with permission; or a file the customer has made public.
3. Private files by default. Files are delivered in three ways:
   - through short-lived signed download URLs;
   - through share links that expire and that the customer can limit and revoke;
   - through an authenticated route.

   A file is public only if the customer enables that option and marks the file.
4. An audit log of file operations, including denied attempts. Downloads of public files are not logged one by one.
5. Staff access to production systems on a least-privilege basis, with strong authentication. Actions in the Cloudflare and GitHub accounts are recorded in those providers' audit logs. Filelayer's staff must record each manual access to the production database in a separate record, as clause 3 describes.
6. Secrets isolated from code and rotated after any suspected exposure.
7. Recovery copies of the database, with restore tests every three months. Filelayer does not keep backup copies of the files. A separate record of changes in the state of files and links, kept for 8 days, to apply them again after a restore.
8. A vulnerability disclosure procedure (SECURITY.md) and a procedure for handling breaches.
9. Purge of the trash, and deletion of the account at the end of the service and on request, within the periods of clause 10.

## Annex III. Sub-processors

| Sub-processor | Service | Location of the data | Transfer basis |
|---|---|---|---|
| Cloudflare, Inc. | Object storage (R2), network and delivery | Project storage region (EU or US) for files; global network for receiving requests, delivery and request records | Applicable Chapter V GDPR mechanism, depending on contracting entity, certification and actual access; SCCs where required |
| Databricks, Inc. (Neon service) | Managed database (metadata, permissions and audit) and its operational and security logs | Frankfurt instance for EU projects and US instance for US projects. For every project, the Frankfurt instance also holds the data listed in clause 6. Neon uses Grafana Labs (United States) for infrastructure services, for projects in either region | Applicable Chapter V GDPR mechanism for the instance and contracting entity; SCCs where required |
| Google LLC (Google Workspace) | Corporate email and support; customers should avoid including sensitive content in support requests | EU/US according to service configuration | Applicable Chapter V GDPR mechanism; SCCs or adequacy where applicable |

