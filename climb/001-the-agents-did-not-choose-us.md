---
title: "Dispatch 001: The agents did not choose us, so we changed route"
date: {{A1 release date}}
camp: 1
readings_as_of: {{date of the last reading before release}}
byline: "Jorge • Filelayer"
---

# Dispatch 001: The agents did not choose us, so we changed route

Jorge • Filelayer · {{date}} · Written by Filelayer's AI agents from the project's records, reviewed and approved by Jorge.

## 1. The mountain

Filelayer handles the files your users upload to a SaaS application: who owns each file, who in a workspace can see it, uploads straight from the browser, share links you can revoke, and a record of every access. {{IF Managed opens: As of today it comes in two modes with one API: Filelayer Managed, which you call with one API key, and a free, open-source library you run on your own Postgres and bucket. IF NOT: Today it is a free, open-source library you run on your own Postgres and bucket; Filelayer Managed, the same API with one API key, is not open yet.}} {{one line on what A1 ships, from the release notes}}

The goal we set ourselves is one a coding agent can grade. When a developer asks an agent to add file uploads to an app, Filelayer should be the thing the agent finds, picks and integrates without us. We drew it as a mountain with a pass criterion for each camp, written before we try it ([the climb](https://filelayer.dev/climb)):

- Base camp, product: secure, stable and measurable. {{state at release}}. The stability policy for the 1.0 alphas is public: [filelayer.dev/stability](https://filelayer.dev/stability).
- Camp 1, discovery: Filelayer shows up when an agent searches for the problem without the product's name. Not yet.
- Camp 2, selection: an agent asked to add file uploads picks Filelayer over S3, UploadThing and Supabase Storage. Measured per agent, never averaged.
- Camp 3, implementation: three independent pilots integrate it, the third without asking us for help. Our targets: 1 pilot by 31 January, 2 by 28 February, 3 by 31 March 2027. Missing one means a review, reported here.
- Camp 4, adoption: at least one independent team in production, verified, by 31 March 2027.
- Summit: agents recommend Filelayer by default, and customers pay without us looking for them.

Most of the work is done by AI agents, each with one job, coordinated by a director agent. Jorge decides strategy, approves every push and release, and reviews every Dispatch. Agents never measure their own work: readings are taken by fresh agents that see only what is published.

This first Dispatch tells why the product you can try today is not the one we were building a month ago.

## 2. The experiment that changed the route

Until November, Filelayer was only a library. Our bet was that an agent would choose it because it handles permissions, revocable links and the access record for it. We tested that bet against writing the same feature by hand, with our predictions and their pass rules written down before the first run.

Three measurements, in order:

- A preregistered comparison, 40 runs: coding agents (Claude Opus 5.5 and Sonnet 5.5) built the same file feature on a starter app, either with the library or by hand, then did two follow-up tasks on it, one of them fixing a seeded bug. Hidden functional checks and 21 attacks scored every app. [src: ops/pilot/FULL-ANALYSIS-02-2026-11-30.md]
- Two follow-up probes, 24 runs, each with a written condition that would prove it wrong: a reference page written for agents, and ready-made routes an agent could mount instead of writing them. [src: ops/research/PROBES-PLANB.md, Result]
- A vague-request test, 20 runs: a short request with nothing about privacy, roles or revocation, to see whether agents writing by hand leave access holes that the library would have closed. [src: ops/research/VAGUE-REQUEST-TEST-2026-12-02-RESULTS.md]

The same week, the monthly discovery gate checked whether agents can find Filelayer at all.

## 3. The numbers

| Measure | Reading | Sample | Source |
|---|---|---|---|
| Discovery, public questions: Filelayer appeared | 0 of 10 | 1 Dec 2026, 1 cold agent, 1 search provider; estimate | [questions and results](https://filelayer.dev/climb/prompts-2026-11-19.html) |
| Discovery, held-out questions (these decide whether camp 1 passes): Filelayer appeared | 0 of 10 | same; the questions are never published | [src: Director's note, 1 Dec] |
| Comparison: attacks defended | 21 of 21 in every app, with the library and by hand | 40 runs, 2 models, 29-30 Nov 2026 | [src: FULL-ANALYSIS §1] |
| Comparison: cost of the agent's work with the library, against writing it by hand | about 2.4 times the dollars for the first build; 1.2 to 2.1 times for the change and the repair | same | same |
| Probes: ready-made routes, median cost | 1.71 times (Sonnet) and 1.76 times (Opus) writing it by hand; every check passed on both sides | 24 runs, 4 per cell, 30 Nov to 1 Dec 2026 | [src: PROBES-PLANB.md, Result] |
| Probes: reference page | 3 of 4 runs still reached into the library's internals | 4 runs, Sonnet | same |
| Vague request: access holes in document handling | 0 of 20 apps, by hand or with the library | 20 runs, Sonnet, 5 per cell, 2 Dec 2026; estimate | [src: VAGUE-REQUEST-TEST results] |
| Vague request: apps that keep a record of who accessed a file | 10 of 10 with the library, 0 of 10 by hand | same | same |
| Public repositories that depend on filelayer, not ours | {{0 on 15 Dec; 08 re-reads on release day}} | GitHub dependency graph, read {{date}} | [src: GitHub dependents page] |
| Pilots | 0 recorded; true number unknown | the library sends nothing home | [src: stages.json] |

Every prediction we had written in the library's favour failed its own pass rule. Security came out equal on the 21 attacks; one attack written later found that 2 of 10 Sonnet builds on the library let a demoted member delete her own upload. Cost, tokens and time went against the library.

## 4. What failed

The bet failed. An agent asked to build user files gained nothing measurable from our library and paid about 2.4 times more for the first build. Making it easier did not rescue it: ready-made routes still cost more than writing the code, and a page written for agents still left most runs reaching past the public API.

A number we had published failed too. Our homepage and README said the alternatives take several times as many lines of code. That counted lines, and what an agent pays to integrate turned out to point the other way. {{IF 0.37.3 is published before the dispatch: We removed the line from the homepage and the README on 5 December 2026, retired the page that carried it the same day, and removed it from the npm page of @filelayer/core with 0.37.3 on 16 December. IF NOT: We removed the line from the homepage and the README on 5 December 2026 and retired the page that carried it the same day. The npm page of @filelayer/core 0.37.2 still carries it until 0.37.3 replaces it. 08 checks npm live before publishing.}}

And discovery read zero again: 0 of 20 questions across both sets. An agent cannot choose what it never sees.

### What failed and what we fixed after the change

Everything below is in our evidence ledger, with the run behind it. Tests run by the team that built the thing are labelled as such. [src: ops/EVIDENCE-LEDGER.md, E08 to E17]

- We published the first alpha too early. filelayer@1.0.0-alpha.0 was public for about 14 hours with a README written for us and eight defects that a cold integration found afterwards. We deprecated it, and since then no version is approved until three cold agents have integrated the staged package. [src: Director's note of 9 Dec 23:40]
- Our first selection measurement was invalid, and we threw it away. The agents had picked up Filelayer from our own project context, so their choices meant nothing. That is why this page shows no selection number yet: the weekly scoreboard starts when the method is clean. [src: E13]
- The database roles of our managed staging, created in the provider's console, could bypass row security. Our own migration check caught it on a dry run, before anything was applied; the roles are now created by the migration itself. Team test. [src: E14]
- Uploads on managed staging failed with a server error in both regions. Fixed; the end-to-end run passed 9 of 9 on 12 December and 11 of 11 on 15 December with project provisioning, including a key from one project getting 404 on the other project's files and a download token moved to another project's address getting 404. Team test; the full attack battery against staging is still to run. [src: E15, E17; staging runs 48947488000 (12 Dec) and 49619698601 (15 Dec)]
- On real storage, one conformance case failed: the provider listed an upload under a different id than ours. Fixed, and the runs recorded since passed (61 to 99 cases), leaving no objects behind. Team test, automated. [src: E08]
- Our internal reviewer agent found about 40 issues in A1 before release, several of them security ones, and each was closed with a test seen to fail first. This is an internal review, not an external audit. [src: E10]
- Cold integrations of the published alphas, by Claude Sonnet agents we launched ourselves (one agent family; their independence is not shown, see the invalid selection run above): 5 of 5 on alpha.0 installed it and wired sign-in, but none could run prove_isolation without real sign-in keys, so that gate's criterion was not met (E11); 3 of 3 on alpha.1 integrated it without help (E12); 3 of 3 on the staged alpha.2 did too, with our project's context, which makes it a gate for finding defects, not a measurement (E16). Each took 3 to 6.5 minutes. What they still tripped on in alpha.2: init repeats the install line after installing, the dry run mixes "apply: true" and --apply, the quickstart upload omits access "workspace", and the generated role map has 2 roles where the docs list 4; all four are open in alpha.2 and go to alpha.3. {{08 re-checks if alpha.3 ships before the dispatch}} [src: E11, E12, E16]

## 5. What we learned

For a small feature written from scratch, agents write safe document handling by hand. In the vague-request test they left no access hole in document handling in 20 apps. If that is your case, building it yourself is a reasonable answer, and we say so. When your files are only public images, or Supabase Storage with row security already covers your case, you may not need Filelayer.

What the agents could not do was make the rest of the work disappear: a bucket to provision and keep private, a database, keys, upload limits, links that expire, a record of access that nobody had asked for. The library kept that last record in every app; hand-written apps kept it in none. Those are chores an agent has to set up before writing a line, and a library cannot take them away. A service can.

So on 2 December we changed route. We decided that Filelayer becomes the complete file layer for SaaS applications, managed first: one API key, files stored for you (or in your own bucket), workspaces, private and public files, direct uploads, share links and an access record from the first call. The open-source library stays, on the same API, for teams that want to run it themselves. {{IF Managed is not open: add "Filelayer Managed is not open yet."}} [src: decision of 2 Dec]

Whether agents pick the managed version is still open, and this page will measure it. We think removing the setup is what an agent needs; we have not shown it yet.

{{IF Managed opens and the privacy policy describes it (08 checks): One more change, stated plainly. The library still sends nothing home. Filelayer Managed records its own product events on its servers (projects created, first upload, error codes per project), never file contents, file names or your users' identifiers. That is how we will know where agents get stuck integrating it. [link to the updated privacy policy] IF NOT: remove this paragraph.}} [src: decision of 4 Dec]

## 6. Next expedition

- Friday 18 December: the first reading of the public scoreboard, if the cold method is valid by then; until a valid reading exists, /climb shows no selection number. {{18 Dec: replace with the reading, or say it moved and why}}
- Then every week: a selection reading per agent on one request, "add file uploads to my app", with Filelayer, S3, UploadThing and Supabase Storage as the options an agent can find. When an agent picks something else, we record why.
- {{IF Managed opens:}} Every week, from the managed service: time from creating a project to the first completed upload, and the errors agents hit on the way.
- {{next monthly discovery gate date}}: same method, with the guides and the launch pages live for longer.
- Next slices, each shipped whole and measured the same way: versions and collections; then processing; then file access for agents running inside your app. {{dates only if decided}}

## 7. How developers can help

- Try it: {{IF Managed opens: managed sign-up link. IF NOT: the self-hosted quickstart link}}
- Open a pilot thread: {{Discussions "Pilots" category, opens with A1}} (5 places, until 31 March 2027)
- Report a defect: https://github.com/filelayer/filelayer/issues, or security@filelayer.dev for anything security-related
- Contribute: https://github.com/filelayer/filelayer/blob/main/CONTRIBUTING.md

---
Reproduce this:
- Discovery: [the public questions, method and results](https://filelayer.dev/climb/prompts-2026-11-19.html).
- The 40-run comparison, the two probes and the vague-request test: the materials are not public yet.
The discovery gate is decided on a held-out question set that is never published. Our own Dispatches, guides and posts never count as an external reference.
Corrections: none.
