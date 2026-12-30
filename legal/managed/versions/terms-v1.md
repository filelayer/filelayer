# Filelayer Managed terms of service

These terms are an agreement between Technology Pro Bono S.L., NIF B88502364, Paseo de la Castellana 43, 28046 Madrid, Spain ("we"), and the organization that creates a Filelayer Managed account ("you"). By creating an account or using the service, you accept them on behalf of that organization and confirm that you are authorized to do so.

## 1. Definitions

- **Service:** Filelayer Managed. It is the Filelayer API run by us behind an HTTPS endpoint, with the storage, database, delivery and tools we operate for it.
- **Your application:** the software you build that uses the service.
- **End users:** the people and organizations who use your application.
- **Customer content:** the files, metadata and other data that you or your end users send to the service. It includes the user and workspace identifiers your application sends and the request hash described in section 5.
- **Account data:** the data we need to run the account: its email, the names of its projects and API keys, its sessions and usage.
- **Service data:** the technical records the Managed servers keep of each project's requests: the identifiers of the request and of any upload, the time, project, operation, region, result, usage units and bytes and, for failed requests, the error code. They do not include file names, file contents, user identifiers or idempotency keys, or the request hash described in section 5, which is customer content.

## 2. Businesses only

The service is offered only to businesses and professionals acting in their trade, business or profession. It is not offered to consumers. You confirm that you are not acting as a consumer.

## 3. The service

- We provide the service as described in its documentation at the time you use it. We may improve it or change it. If a change materially reduces a feature you rely on, we will tell you at least 30 days before, except where the change is needed for security or by law.
- **Storage region.** When creating each project, you select the EU or US region. Files and metadata for that project are stored in the selected region. Selecting a region does not mean that all data or all operations stay there. To run the service we also keep some data of every project in the EU, including US projects. Requests and downloads pass through Cloudflare's global network, whichever region you select. Section 6 of the DPA lists both. You accept this arrangement when you open the account, for every project you create in either region, and it is part of your instructions to us. Account and authentication data are managed from the EU. Region availability is shown in the documentation.
- **Beta.** While we label the service, or part of it, as beta, it is provided without a service level commitment and may have limits that the documentation describes.
- The service is closed source. **Filelayer Core**, the self-hosted library, stays under the Apache License 2.0. These terms do not change or restrict that licence.

## 4. Your account and API keys

- You are responsible for everything done with your account and your API keys. Keep the keys secret, and rotate them if you think one has been exposed.
- Tell us without undue delay at security@filelayer.dev if you detect unauthorized use of your account.
- You decide which end users your application lets act on the service, and with which permissions. The service enforces the permissions your application asks it to enforce. It does not know who your end users are unless your application tells it.

## 5. Customer content and data protection

- You keep all rights to customer content. You grant us only the rights we need to store it, process it and deliver it in order to provide the service.
- For the personal data in customer content, you are the controller and we are the processor. The **data processing agreement**, which is part of these terms, governs that processing.
- We do not access customer content except: to provide the service; to handle a support request you make; to investigate abuse under the acceptable use policy; for security; or when the law requires it.
- **Service data.** We process service data as controller, to operate, maintain and improve the service, in line with our privacy policy. It is not customer content and is not governed by the DPA. Records of requests, including failed ones, are kept for 3 months. Additional records of error codes are kept for 7 days.
- **Repeated requests.** When your application sends an idempotency key, we compute a keyed hash from the project and from values your application sends: the user identifier, that key and the content of the request, which can include the file name. The hash is separate from those original values. Its only purpose is to recognise the same request if it is sent again. Because it is derived from them, it may be pseudonymised personal data. It is customer content: we process it as your processor, under the DPA, and delete it within 48 hours.

- **Special categories of data.** You may not use the service to process special categories of personal data within the meaning of Article 9 GDPR, including health, genetic or biometric data used for unique identification, racial or ethnic origin, political opinions, religious or philosophical beliefs, trade-union membership, or data concerning sex life or sexual orientation, or personal data relating to criminal convictions and offences under Article 10 GDPR.

## 6. Acceptable use

You must follow the acceptable use policy (AUP) and make your end users follow it. The AUP is part of these terms. You are responsible for the content your end users upload through your application.

## 7. The free plan and its limits

- We offer the service on a free plan. What it includes is published at https://filelayer.dev/pricing. We do not charge for it, and we do not ask for a payment card.
- If we offer paid plans later, your account only moves to one if you choose it, after accepting the terms that apply to it.
- **How storage is counted.** It is what your account is storing at each moment, including files in the trash, until their time there ends, and uploads in progress. A GB is 1,000,000,000 bytes.
- **When the month's units run out,** new uploads are refused and nothing is deleted. Share links and public files stop opening earlier, at 80% of the month's units. You can still list and delete files, and list and revoke share links. You can also download files with your API key, up to a further allowance each month of 10% of the plan's monthly units. That allowance does not cover share links or public files. Units are available again the next month.
- **When a new upload does not fit in the storage left,** it is refused. Nothing else stops. Storage has no monthly renewal: there is room again when files leave the trash for good, which may take about an hour to show.
- We email the account owner when we see usage approaching those limits. If it rises quickly, the email may arrive after a limit has been reached.
- We may reduce what the free plan includes with at least 30 days' notice. If you do not accept the change, you can cancel before it applies.

## 8. Security and confidentiality

- We protect customer content with the technical and organizational measures described in the DPA. They include encryption in transit and at rest, isolation between customers, and restricted access for our staff. Files are private by default and our staff do not ordinarily access customer content. They may do so only exceptionally, where strictly necessary to provide support you request, investigate abuse, protect security or comply with a legal obligation, and always by authorized staff bound by confidentiality and access controls. Administrative actions are logged where the infrastructure allows.
- Each party will keep confidential the non-public information it receives from the other and will use it only for this agreement.

## 9. Suspension

We may suspend all or part of the service, after notice where possible, if:
- you materially breach these terms or the AUP;
- there is a security risk to the service or to other customers;
- the law or an authority requires it.

We will limit the suspension to what is necessary and lift it when the cause has been resolved.

## 10. Term, termination and your data

- These terms apply while you have an account. You can cancel at any time. We can terminate with 30 days' notice, or immediately for a serious or repeated breach.
- **Export and deletion.** After termination, you have 30 days to export customer content through the API. During that period, downloading files with your API key to export them does not use units; opening share links and public files does. Once that period ends, we delete customer content from active systems within a further 30 days at most.
- **Deletion of the account on request.** If you ask us to delete your account, we delete it and its customer content from active systems within 30 calendar days of a valid request, without waiting for the export period to end. A request is valid once it has been confirmed from the account's email address. After the deletion you can no longer export the content.
- **What we keep.** The account's email is deleted from active systems with the account. It remains for a limited time in the record of your acceptance of these documents, in the messages that asked for the deletion and in the records of emails sent, as the privacy policy explains.
- **Periods by category of data:**

  - **Customer content in object storage (Cloudflare R2):** it is deleted from active storage under our deletion procedure and within the periods above. A file in the trash is still in active storage. **We do not keep a backup copy of the files.** Once a file has been deleted from active storage, neither you nor we can recover it. Keep your own copy of any file you cannot afford to lose.
  - **Active data in the database:** it is deleted within the periods above.
  - **Database recovery copies we manage:** we configure a restore window of 7 days at most. This period describes the configured recovery capability and is not a guarantee that all copies or internal logs of the provider's infrastructure are deleted.
  - **Platform backups managed by Neon:** Neon, as a sub-processor, keeps backups of its platform under its own policies and terms. We do not control how long they are kept and do not guarantee a specific deletion period for those backups. Neon must apply the security measures and data protection obligations that apply to it as a sub-processor.
  - **Operational and security logs of Neon:** the operational and security logs generated and managed by Neon, as a sub-processor, may contain certain personal data, including technical identifiers and error messages. These logs are used for the operation, monitoring, security and auditing of the service. Their retention and deletion are governed by the provider's applicable policies and terms, and the provider must apply appropriate security measures, limit access to authorised personnel and keep those logs only for as long as necessary for those purposes.
  - **Execution logs of Cloudflare Workers:** with our configuration and architecture, they do not contain file content and are kept for 7 days at most.
  - **Request records of the Cloudflare network:** Cloudflare keeps them for at least 31 days. Clause 10 of the DPA describes what they may contain and Cloudflare's role in each processing.

  Database recovery copies are not used to recover deleted data, except where necessary to restore the service or to comply with an obligation under the law to keep the data; if a restore recovers data that should already have been deleted, we apply the deletion procedure again. For this purpose we keep a separate record of changes in the state of files and links: completed uploads, deletions, restorations, links created or revoked, and downloads made with them. It contains only internal identifiers, the state and access setting of each file, upload or link, the times and the number of downloads used, is kept in the project's region and is deleted after 8 days. Changes made in the minutes before a failure may be missing from it; if a restore may have undone any of them, we tell the affected customers which period to check. Data that the law requires us to keep is excepted, and its processing is limited to that purpose. Those data stay blocked, in the project's region and with restricted access, and are deleted when the obligation ends.

## 11. Intellectual property

The service, its software (other than Filelayer Core, which is under Apache-2.0), its documentation and the Filelayer brand belong to us. If you send us suggestions, we may use them without obligation to you.

## 12. Warranties

We will provide the service with reasonable skill and care. Except for the commitments expressly set out in these terms and to the extent permitted by law, we give no implied warranties of merchantability, fitness for a particular purpose or uninterrupted availability. Nothing in this section excludes warranties or liabilities that cannot be excluded by law.

## 13. Liability

- Neither party is liable for indirect damage, loss of profit or loss of business.
- Each party's total aggregate liability arising from the agreement is limited, to the extent permitted by law, to the amounts paid or payable by the customer to Filelayer for the affected service in the 12 months before the event that gave rise to the claim. For claims arising from a personal data breach attributable to a party, the aggregate limit is twice that amount. No limit applies where liability cannot be limited by law, including wilful misconduct and other cases that cannot be waived by law, and no limit restricts the customer's payment obligations.

## 14. Indemnity

Each party will defend and indemnify the other against third-party claims, damages and reasonable costs (including legal fees) to the extent they arise directly from: (a) its breach of its legal or contractual obligations; (b) infringement of intellectual property rights by materials or technology it provides; or (c) in the customer's case, customer content or use of the service by its end users in breach of these terms. The party seeking indemnity will notify the claim without delay, allow the other party to control the defence and cooperate reasonably. No settlement that imposes obligations on or admits liability of the other party may be reached without its consent.

## 15. Changes to these terms

We may update these terms. We will give at least 30 days' notice of material changes, by email to the account owner and on this page. If you do not accept a change, you can cancel before it applies.

## 16. Governing law and jurisdiction

These terms are governed by Spanish law. The parties submit to the courts of Madrid, unless a mandatory rule provides for another forum.

## 17. General

- These terms, the DPA, the AUP and any order form are the whole agreement.
- If one clause is invalid, the rest remain in force.
- Neither party may assign this agreement without the other's consent, except to a successor of its business.
- Notices go to the account owner's email, and to us at legal@filelayer.dev.
- If the Spanish and English versions differ, the Spanish version prevails.
