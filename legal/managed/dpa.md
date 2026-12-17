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

Filelayer processes personal data only on the customer's documented instructions. The terms of service, this agreement, the configuration of the account and the API calls of the customer's application are those instructions. The exception is processing required by EU or Member State law; in that case Filelayer will tell the customer before processing, unless that law forbids it. Filelayer will tell the customer immediately if, in its opinion, an instruction infringes data protection law.

## 3. Confidentiality

Filelayer ensures that the people authorized to process personal data have committed to confidentiality or are under a legal duty of confidentiality.

- **Administrators of the customer's workspaces.** By default, they cannot read other users' private files. Only the customer can change this, in its configuration.
- **Filelayer staff.**
  - They do not ordinarily access customer content. They may do so only exceptionally, where strictly necessary to provide support the customer requests, investigate abuse, protect security or comply with a legal obligation, and always by authorized staff bound by confidentiality and access controls.
  - They access customer content only in the cases of clause 5 of the terms of service.
  - Access to the systems that hold that content is limited to the people who operate the service, and is recorded in the providers' audit logs.
  - Filelayer operates those systems with its own credentials, and encryption at rest is applied by the storage provider. The measures above are therefore organizational and access-control measures, not a technical impossibility.

## 4. Security

Filelayer applies the technical and organizational measures of **Annex II** (article 32 GDPR). It may update them, provided that the overall level of protection does not fall.

## 5. Sub-processors

- The customer gives a **general authorization** for Filelayer to use sub-processors. The current list is in **Annex III**.
- Filelayer will announce any new or replacement sub-processor at least **30 days** before it starts processing, by email to the account owner and on https://filelayer.dev/subprocessors. The customer may object on reasonable data protection grounds within that period. If the parties cannot resolve the objection, the customer may terminate the affected service without penalty.
- Filelayer imposes on each sub-processor the same data protection obligations as this agreement, and remains liable to the customer for its sub-processors.

## 6. International transfers

Each project’s content and metadata are stored in the region selected by the customer when creating it: EU or US. Account data is managed from the EU. Where access or storage involves an international transfer of personal data, Filelayer will apply the relevant Chapter V GDPR mechanism, including, where appropriate, the standard contractual clauses in Commission Implementing Decision (EU) 2021/914 and a transfer impact assessment. Selecting the US region is the customer’s documented instruction to host the project in that region.

## 7. Assistance with data subject rights

The API lets the customer list the files a user uploaded, download them and delete them without Filelayer's help. To correct a file, the customer uploads the corrected version and deletes the previous one. If a data subject writes to Filelayer directly, Filelayer will pass the request to the customer without undue delay and will not answer it except on the customer's instructions.

## 8. Personal data breaches

- Filelayer will notify the customer **without undue delay, and in any case within 48 hours** of becoming aware of a breach affecting customer content.
- The notice will include what is known, as set out in article 33(3) GDPR: the nature of the breach, the categories and approximate number of data subjects and records concerned, the likely consequences, the measures taken or proposed, and a contact point. Information not yet available will follow in phases.
- Filelayer will help the customer meet its own notification duties under articles 33 and 34.

## 9. Other assistance

Filelayer will provide reasonable help, taking into account the nature of the processing and the information available to it, for the customer's data protection impact assessments and prior consultations (articles 35 and 36). Help that goes beyond the documentation may be charged at the then-current extraordinary assistance rate, disclosed to and accepted by the customer before work begins, agreed in advance.

## 10. End of the processing

When the service ends, the customer may export customer content within 30 days. Once that period ends, Filelayer deletes it from active systems within a further 30 days at most.

The periods by category of data are as follows:

- **Customer content in object storage (Cloudflare R2):** it is deleted under Filelayer's deletion procedure and within the periods above. The storage keeps no versions or replicas of deleted objects.
- **Active data in the database:** it is deleted within the periods above.
- **Database recovery copies managed by Filelayer:** Filelayer configures a restore window of 7 days at most. This period describes the configured recovery capability and is not a guarantee that all copies or internal logs of the provider's infrastructure are deleted.
- **Platform backups managed by Neon:** Neon, as a sub-processor, keeps backups of its platform under its own policies and terms. Filelayer does not control how long they are kept and does not guarantee a specific deletion period for those backups. Neon must apply the security measures and data protection obligations that apply to it as a sub-processor.
- **Operational and security logs of Neon:** the operational and security logs generated and managed by Neon, as a sub-processor, may contain certain personal data, including technical identifiers and error messages. These logs are used for the operation, monitoring, security and auditing of the service. Their retention and deletion are governed by the provider's applicable policies and terms, and the provider must apply appropriate security measures, limit access to authorised personnel and keep those logs only for as long as necessary for those purposes.
- **Execution logs of Cloudflare Workers:** with Filelayer's configuration and architecture, they do not contain file content and are kept for 7 days at most.
- **Request records of the Cloudflare network:** Cloudflare, as a sub-processor, keeps a record of each request to the service for at least 31 days, for its analytics and security and under its own terms. Filelayer does not extend that period or export those records. With Filelayer's architecture, the address of a request contains only project and file identifiers, operation names and encrypted access tokens that expire after 5 minutes. It contains no file content, file names, share-link secrets or other data about the customer's end users. The record may include technical data of the request, such as the IP address.

Backups are not used to recover deleted data, except where necessary to restore the service; if a restore recovers data that should already have been deleted, the deletion procedure is applied again. Data that EU or Member State law requires to be kept is excepted, and its processing is limited to that purpose. Filelayer will confirm the deletion in writing if asked.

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
5. Staff access to production systems on a least-privilege basis, with strong authentication. Actions on the providers' accounts are recorded in their audit logs. Administrative actions are logged where the infrastructure allows.
6. Secrets isolated from code and rotated after any suspected exposure.
7. Backups of the database, with restore tests every three months.
8. A vulnerability disclosure procedure (SECURITY.md) and a procedure for handling breaches.
9. Purge of the trash and deletion of the account, at the end of the service and on request.

## Annex III. Sub-processors

| Sub-processor | Service | Location of the data | Transfer basis |
|---|---|---|---|
| Cloudflare, Inc. | Object storage (R2), network, CDN and delivery | Project storage region (EU or US); global network for delivery | Applicable Chapter V GDPR mechanism, depending on contracting entity, certification and actual access; SCCs where required |
| Databricks, Inc. (Neon service) | Managed database (metadata, permissions and audit) and its operational and security logs | Frankfurt instance for EU projects and US instance for US projects | Applicable Chapter V GDPR mechanism for the instance and contracting entity; SCCs where required |
| Google LLC (Google Workspace) | Corporate email and support; customers should avoid including sensitive content in support requests | EU/US according to service configuration | Applicable Chapter V GDPR mechanism; SCCs or adequacy where applicable |

Stripe is not listed as a sub-processor for customer content. It processes payment and billing data under its own terms and in the roles applicable to those activities. It never receives customer content.
