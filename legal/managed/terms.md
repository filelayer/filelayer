# Filelayer Managed terms of service

These terms are an agreement between Technology Pro Bono S.L., NIF B88502364, Paseo de la Castellana 43, 28046 Madrid, Spain ("we"), and the organization that creates a Filelayer Managed account ("you"). By creating an account or using the service, you accept them on behalf of that organization and confirm that you are authorized to do so.

## 1. Definitions

- **Service:** Filelayer Managed. It is the Filelayer API run by us behind an HTTPS endpoint, with the storage, database, delivery and tools we operate for it.
- **Your application:** the software you build that uses the service.
- **End users:** the people and organizations who use your application.
- **Customer content:** the files, metadata and other data that you or your end users send to the service.
- **Account data:** the data about you and your team that we need to run the account: names, emails, billing details and usage.
- **Service data:** the product events the Managed servers record, aggregated per project: project and key created, first upload, first share link, time to first use, counts of operations and of error codes, SDK version and framework. They never include customer content, file names or data about your end users.

## 2. Businesses only

The service is offered only to businesses and professionals acting in their trade, business or profession. It is not offered to consumers. You confirm that you are not acting as a consumer.

## 3. The service

- We provide the service as described in its documentation at the time you use it. We may improve it or change it. If a change materially reduces a feature you rely on, we will tell you at least 30 days before, except where the change is needed for security or by law.
- **Storage region.** When creating each project, you select the EU or US region. Files and metadata for that project are stored in the selected region and are not deliberately moved to the other region, except for cross-border technical access described in the DPA. Account, authentication and billing data are managed from the EU. Region availability is shown in the dashboard and documentation.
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
- **Service data.** We process service data as controller, to operate, maintain and improve the service, in line with our privacy policy. It is not customer content and is not governed by the DPA. Retention: project milestones while the account exists; per-request counters for 3 months; daily aggregates for 25 months.

- **Special categories of data.** You may not use the service to process special categories of personal data within the meaning of Article 9 GDPR, including health, genetic or biometric data used for unique identification, racial or ethnic origin, political opinions, religious or philosophical beliefs, trade-union membership, or data concerning sex life or sexual orientation, or personal data relating to criminal convictions and offences under Article 10 GDPR.

## 6. Acceptable use

You must follow the acceptable use policy (AUP) and make your end users follow it. The AUP is part of these terms. You are responsible for the content your end users upload through your application.

## 7. Fees and payment

- The fees, what each plan includes and the prices above the included usage are those on the pricing page or in the order form in force when you subscribe: published at https://filelayer.dev/pricing or set out in the order accepted by both parties when subscribing.
- Payment is handled by Stripe. Fees are billed in advance for each period, except usage above what is included, which is billed in arrears.
- Prices exclude VAT and other taxes. Where the reverse charge applies within the EU, you account for VAT.
- We may change prices with at least 30 days' notice. The change applies from your next billing period. If you do not accept it, you can cancel before it applies.
- If a payment fails and is not resolved within 7 calendar days of our notice, we may suspend the service under section 9.

## 8. Security and confidentiality

- We protect customer content with the technical and organizational measures described in the DPA. They include encryption in transit and at rest, isolation between customers, and restricted access for our staff. Files are private by default and our staff do not ordinarily access customer content. They may do so only exceptionally, where strictly necessary to provide support you request, investigate abuse, protect security or comply with a legal obligation, and always by authorized staff bound by confidentiality and access controls. Administrative actions are logged where the infrastructure allows.
- Each party will keep confidential the non-public information it receives from the other and will use it only for this agreement.

## 9. Suspension

We may suspend all or part of the service, after notice where possible, if:
- you materially breach these terms or the AUP;
- there is a security risk to the service or to other customers;
- payment is overdue under section 7;
- the law or an authority requires it.

We will limit the suspension to what is necessary and lift it when the cause has been resolved.

## 10. Term, termination and your data

- These terms apply while you have an account. You can cancel at any time. We can terminate with 30 days' notice, or immediately for a serious or repeated breach.
- **Export and deletion.** After termination, you have 30 days to export customer content through the API. Once that period ends, we delete customer content from active systems within a further 30 days at most.

  The periods by category of data are as follows:

  - **Customer content in object storage (Cloudflare R2):** it is deleted under our deletion procedure and within the periods above. The storage keeps no versions or replicas of deleted objects.
  - **Active data in the database:** it is deleted within the periods above.
  - **Database recovery copies we manage:** we configure a restore window of 7 days at most. This period describes the configured recovery capability and is not a guarantee that all copies or internal logs of the provider's infrastructure are deleted.
  - **Platform backups managed by Neon:** Neon, as a sub-processor, keeps backups of its platform under its own policies and terms. We do not control how long they are kept and do not guarantee a specific deletion period for those backups. Neon must apply the security measures and data protection obligations that apply to it as a sub-processor.
  - **Operational and security logs of Neon:** the operational and security logs generated and managed by Neon, as a sub-processor, may contain certain personal data, including technical identifiers and error messages. These logs are used for the operation, monitoring, security and auditing of the service. Their retention and deletion are governed by the provider's applicable policies and terms, and the provider must apply appropriate security measures, limit access to authorised personnel and keep those logs only for as long as necessary for those purposes.
  - **Execution logs of Cloudflare Workers:** with our configuration and architecture, they do not contain file content and are kept for 7 days at most.

  Backups are not used to recover deleted data, except where necessary to restore the service; if a restore recovers data that should already have been deleted, we apply the deletion procedure again. Data that the law requires us to keep is excepted, and its processing is limited to that purpose.
- Fees already paid are not refunded, except where these terms or the law say otherwise.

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
