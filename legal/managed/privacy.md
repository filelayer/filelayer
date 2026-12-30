# Privacy policy

This policy explains how Technology Pro Bono S.L. ("we") handles personal data about:
- the people who visit filelayer.dev;
- the people who buy a Filelayer plan or open a Filelayer Managed account;
- the people who write to us.

It does not cover the files that applications store with Filelayer:
- **Filelayer Core**, the self-hosted library, runs on the customer's own database and bucket, and we never receive that data.
- In **Filelayer Managed**, we store those files on behalf of our customer, as its processor. End users of a customer's application should contact that customer first.

When you host Filelayer yourself, the library, the Agent Skill, the Claude Code plugin and the MCP server run on your own machines and infrastructure. They do not collect, store or send any data to us. The only network connections they make are to the database and storage you configure. Installing them, or starting the MCP server with `npx`, downloads the package from the npm registry. They connect to api.filelayer.dev only if you use Filelayer Managed.

In Filelayer Managed our role depends on the purpose of each processing:
- **As controller**, we decide the purposes. We process data to sell and bill our plans, run the customer's account, operate, secure and improve the service with the service data described in section 2, prevent abuse and answer those who write to us. This policy covers that processing.
- **As processor**, we act on the customer's behalf. We store, protect, deliver and delete the files its application sends, with their metadata, the user and workspace identifiers it sends, the audit records and the hash used to recognise a repeated request. The data processing agreement governs that processing.

## 1. Who is responsible

The controller is Technology Pro Bono S.L., NIF B88502364, Paseo de la Castellana 43, 28046 Madrid, Spain, incorporated by public deed executed in Madrid on 17 October 2019 before Notary Francisco Javier Barreiros Fernández, and registered with the Mercantile Registry of Madrid under notarial protocol 2019/2767, journal entry 110 of journal 125, first registration of company sheet M-705482, folio 98, volume 39704.

Contact for anything in this policy: privacy@filelayer.dev.

## 2. What we collect, and why

**When you visit filelayer.dev.** The site sets no cookies. It is served by Cloudflare, which processes the technical data of each request, such as the IP address, to deliver the page and protect the site. To know which pages are read, we use Cloudflare Web Analytics, which counts visits without cookies and does not store the parameters in a page's address. The same applies when a page on another site, such as another project's README, loads an image from filelayer.dev, like the Filelayer badge: that request also reaches Cloudflare, and Web Analytics does not count it.

**When you buy a support plan.** Checkout is run by Stripe. Stripe collects the card details, and we never see or store a full card number. From Stripe we receive:
- the buyer's name and email;
- the organization's name, billing address and VAT number;
- the plan;
- the history of payments, invoices and cancellations.

**When you open a Managed account.** It is free, and we do not ask for payment details. We keep the account's email, the names you give its projects and API keys, its sessions (the name each program or device gives itself, and the dates it was used), and usage records: the storage used, measured every hour, and monthly totals of usage units. We use this data to provide the service and apply its limits.

**Where you heard about us.** When you open a Managed account, the page asks where you heard about Filelayer. Answering is optional, and the answers are a fixed list. If you choose one, we do not store it with your account: we add one to the count of that answer for the week (Monday to Sunday, UTC). We keep only the week, the answer and how many chose it, with no email, account, day or time. In a week with very few new accounts, that count could still show what one account chose. If you leave "Prefer not to say", which is the default, nothing is recorded. We use these counts to learn which channels bring new accounts.

**When you sign up for or sign in to Managed.** We send a one-time code to the email address you enter, and keep that address with the code to check it, even if you do not finish signing up. To limit repeated attempts and prevent abuse, we also count them by IP address and by email address. For those counts our database keeps only a keyed hash of each one. Because it is derived from the address, it may be pseudonymised personal data.

**When you write to us.** If you email any Filelayer address, we receive your name, your email address and what you write, including any attachments. We use it to answer you and to provide the services of your plan.

**When we carry out a review** (Business plan and file-model review). We work from the material you choose to send. Send only what the review needs. We use it only for that review and delete it when the review is closed.

**Filelayer Managed service data.** The Managed servers record, for each request of a project, the identifiers of the request and of any upload, the time, the project, the operation, the region, the result, the usage units and the bytes. For failed requests they also record the error code. These records do not include file content, file names, user identifiers or idempotency keys. We process them as controller, to operate the service, detect errors and improve it. This policy governs them, not the data processing agreement. The self-hosted library (Filelayer Core) sends no data of this kind.

**Repeated requests in Filelayer Managed.** When the customer's application sends an idempotency key, the servers compute a keyed hash from the project and from values the application sends: the user identifier, that key and the content of the request. The hash is not service data. Its only purpose is to recognise a repeated request, and because it is derived from those values it may be pseudonymised personal data. We process both the original values and the hash as processor, on the customer's behalf. The data processing agreement governs them, not this policy.

**Security and abuse.** We keep access and security logs of the service, and the notices of illegal content we receive, with what we did about them. We use them to protect the service and to meet our duties as a hosting provider.

## 3. Legal basis

- **Selling and providing a plan or a Managed account, and support under it:** performance of the contract with your organization (article 6(1)(b) GDPR). For the people who act for that organization: our legitimate interest in dealing with our customer's representatives (article 6(1)(f)).
- **Invoices, accounting and tax records:** legal obligation (article 6(1)(c)).
- **Emails from people without a plan:** our legitimate interest in answering (article 6(1)(f)).
- **Visit counts, the technical data of each request, and security and abuse logs:** our legitimate interest in delivering and protecting the site and the service (article 6(1)(f)). Handling notices of illegal content is also a legal obligation (Regulation (EU) 2022/2065, the Digital Services Act).
- **The one-time code sent when you sign up or sign in:** steps taken at your request before the contract with your organization, and its performance (article 6(1)(b)), or, for the people who act for that organization, our legitimate interest in checking who opens or uses the account (article 6(1)(f)).
- **Counting sign-up and sign-in attempts:** our legitimate interest in preventing abuse of the service (article 6(1)(f)).
- **Counts of where new accounts heard about us:** our legitimate interest in knowing which channels bring us customers (article 6(1)(f)).
- **The record of an account deletion, the messages that requested it, and the record of your acceptance of the documents:** our legitimate interest in showing that we did what was asked and in answering claims (article 6(1)(f)).
- **Managed service data:** our legitimate interest in operating, maintaining and improving the service (article 6(1)(f)). These records can relate to a person, for example when the account belongs to an individual professional.

We do not use your data for advertising, we do not sell it, and we do not send marketing email.

## 4. How long we keep it

- **Billing and invoice records of support plans:** as long as Spanish tax and commercial law requires, currently up to six years after the end of the year they refer to.
- **Managed account data:** while the account is active. When the account is deleted, its email, projects, API keys, sessions and usage totals are deleted from active systems within 30 calendar days of a valid request or, if the service ends without one, within 60 days of its end.
- **Recovery copies of the Managed database:** deleted account data may remain in them for 7 days at most. The platform backups that Neon manages follow the provider's own policies.
- **Sign-up and sign-in:** the email address kept with a one-time code, until about a day after the code expires; the hashes used to count attempts, 8 days.
- **Counts of where new accounts heard about us:** 12 months from the start of each week.
- **Record of each account deletion:** 12 months. It holds only internal identifiers, dates and counts, and lets us show that the deletion was done and repeat it after a restore. The messages in which the deletion was requested and confirmed, with the email address they came from, are kept for at most 12 months, to show who asked for it and that it was done, and to answer claims. They are kept apart from the service's systems, with restricted access, and are not used for anything else. We delete them earlier if they are no longer needed.
- **Emails the service sends you, such as one-time codes:** Cloudflare keeps a record of each one, with the address and the subject, for 31 days. If an address rejects our email or reports it as spam, Cloudflare may keep it longer on a list of addresses not to write to.
- **Support emails:** while your plan or account is active and for one year after it ends.
- **Your acceptance of the Managed documents,** with the email address, the company, the person who accepted, the versions and the date: while the account is active and for one year after it ends, to show what was agreed and answer claims. Access to it is restricted, and once the account is deleted it is kept apart from the service's systems.
- **Review material:** deleted when the review is closed, except the written report, which is kept with the support emails.
- **Security and abuse logs generated and managed by Filelayer:** 12 months, unless an investigation or a legal obligation justifies keeping them longer.
- **Record of security breaches:** 3 years from the day each one is closed. It contains the facts, the effects, the measures taken, the dates and the internal identifiers of the accounts affected. The law requires us to document every breach but does not set a period. We set this one, to have evidence of the incidents, the decisions and the corrective measures, and to answer possible claims.
- **Operational and security logs managed by sub-processors, such as Neon:** under the provider's applicable policies and terms, with the corresponding security and retention-limitation safeguards.
- **Managed service data:** records of requests, including failed ones, 3 months; additional records of error codes, 7 days; hourly measurements of the storage used, 3 months; the record of the usage notices we email you (which limit, the percentage, the month, when it was sent and how many attempts it took), 3 months.

## 5. Who receives it

These providers process the data on our behalf or under their own terms, only as far as their service needs:
- **Stripe, for support plans:** checkout, payments, invoices, tax calculation and the customer portal.
- **Google, through Google Workspace:** the Filelayer email addresses, corporate email, support communications and the record of your acceptance of the Managed documents.
- **Cloudflare:** hosting filelayer.dev, web analytics and, for Managed, the storage and delivery of the service and the sending of its emails.
- **Databricks, Inc. (Neon service):** the Managed service database, with the EU-region instance in Frankfurt and the US-region instance in the contracted US location.

- **GitHub:** the automated tasks that deploy and watch the service. They may process internal identifiers of accounts or projects, which we do not keep in GitHub's records. Database updates run on GitHub's machines with administrator access: they are not made to read or record the data in the databases, but they could technically reach it.

Google, Cloudflare and Databricks act as our processors for the data we entrust to them. Cloudflare states that it is an independent controller of the network data it derives from traffic to operate and protect its own network. Stripe acts as our processor to handle payments, and as a controller for its own purposes, such as preventing fraud, meeting its legal duties and improving its products. We also give data to tax authorities, courts and other public bodies where the law requires it.

## 6. Transfers outside the European Economic Area

Some providers may process data from outside the European Economic Area. Before enabling each provider and region, we verify the contracting entity, the actual location of processing and the applicable transfer mechanism. Where applicable, we use an adequacy decision (including the EU-US Data Privacy Framework only if the recipient entity is certified for the relevant processing) or the European Commission’s standard contractual clauses, together with any necessary supplementary measures. In Managed, each project’s files, names and metadata are stored in the region selected by the customer when creating the project (EU or US). Account data is managed from the EU. Service data is kept in the EU and in Cloudflare's analytics service, whichever region the project uses. Requests and downloads pass through Cloudflare's global network, whichever region the project uses. The region is a choice of where those files, names and metadata are stored, not a guarantee that all data or all operations stay there. Selecting the US region instructs storage of that project’s files, names and metadata in that region; onward transfers will rely on the applicable legal mechanism.

## 7. Your rights

You can ask us for access to your personal data, and to correct it, delete it, restrict its processing or receive it in a portable format. You can object to processing based on our legitimate interest, and withdraw your consent at any time. Write to privacy@filelayer.dev. We answer within one month. Some data, such as invoices, we must keep for the periods in section 4 even if you ask us to delete it.

If you are an end user of an application built on Filelayer Managed, write to that application first. It is the controller of your files. We will help it answer you.

If you think we have not handled your data properly, you can complain to the Agencia Española de Protección de Datos (aepd.es), or to the authority in the country where you live or work.

## 8. Changes

If we change this policy in a way that matters to you, we will update this page and tell customers with an active plan or account by email before the change applies.

*Last updated: 30 December 2026*
