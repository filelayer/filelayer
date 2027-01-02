---
title: "Your AI agent's file tool should not hold a key that opens every tenant's files"
pageTitle: "An AI agent's file tool and tenant isolation"
date: 2027-01-04
authorNote: "Jorge Urios maintains Filelayer, an open-source Node library for user files in SaaS apps (per-file permissions, revocable links, audit log)."
library: filelayer
---

You add an assistant to your SaaS app, and it needs to read the files your users upload, say to summarise a contract or answer questions about a PDF. So you give it a tool, `read_file`, through MCP or your framework's function calling: the model asks for a file id, your code fetches the bytes, and the model gets the text.

The quickest way to write that tool is also the dangerous one. Your server already has a bucket key and a database connection that see every file of every customer, so the tool takes the id the model sends, looks it up and fetches it.

The model chooses that id, and what the model reads can steer what it chooses. A document a user uploaded can carry an instruction, and so can an email the assistant summarises or a web page it was asked to read. Prompt injection comes with putting untrusted text in front of a model that can call tools, and no single patch removes it. If the tool will fetch any id with a key that opens everything, one injected line is enough to make it read another customer's file and repeat it in the chat.

## The tool acts as the signed-in user

What stops this is a tool with no more power than the person using it.

When a user clicks download in your app, your server does not decide what they may open from the URL they typed. It takes the user from their session and asks whether that user may read that file. The agent's tool should do the same: the user, their workspace and their role come from the session your app already trusts, and the model only supplies the file id, which the check then answers yes or no.

```ts
// The actor comes from the signed-in session, never from the model's arguments.
async function readFileTool({ fileId }: { fileId: string }, session: Session) {
  const actor = { user: session.userId, workspace: session.workspaceId, role: session.role };
  try {
    const { url } = await fl.files.downloadUrl(fileId, { actor });
    const res = await fetch(url);
    return { text: await res.text() };
  } catch (e) {
    if (e instanceof FilelayerError && e.code === 'not_found') return { error: 'No such file.' };
    throw e;
  }
}
```

That is Filelayer's API, and you can write the same thing with anything else. The check happens below the tool, in the layer that owns the files, with the user's identity, so the tool cannot ask for more than the user could.

## What the model learns when it asks for the wrong file

Suppose an injected instruction makes the model ask for a file in another customer's workspace. If the answer is "403 Forbidden", the model has learned that the id exists and belongs to someone else, and a model that can be steered can also be steered to try ids one after another and report which ones are real.

So the answer to "a file in a workspace you are not in" should be identical to the answer to "a file that does not exist". In Filelayer both are `404 not_found`, with the same message. Run against filelayer@1.0.0-alpha.6 from npm, with a user of one workspace asking for another workspace's file and then for an id that was never issued, the two errors have the same code, the same status and the same message, and the tool above returns `{ error: 'No such file.' }` for both. An earlier article covers [404 instead of 403](404-not-403-when-someone-loses-access.md) for people; with an agent it matters more, because the agent can be made to ask many times.

## The audit trail records the attempt

The workspace that owns the file should still find out about the attempt, even though the asker learns nothing.

In Filelayer the attempt lands in two places in the audit trail. The asking user's workspace records a refused `file.download` without the file id. The file's own workspace records the same refusal with the file id, marked `external`, with no user and no workspace of origin, so the owner sees that someone from outside tried to open that file and learns nothing about who. An admin reviewing what the assistant touched this week gets an answer that does not depend on the model telling the truth about itself.

## Do not hand the model a URL

The tool above fetches the file itself and returns text; it does not give the model the URL.

A signed download URL is a bearer token: anyone holding it can use it until it expires, signed in or not. In the same run, the URL `downloadUrl` returned downloads the file with no session at all, and it lives 60 seconds by default. Inside your server that is fine. Given to a model, it can end up in the chat transcript or in a reply shown to a different user. Keep the URL on your side and give the model the content.

## Testing it

None of this is visible from inside the tool, so test it from outside. Make two users in two workspaces, upload a file as the first, and have the second ask your assistant for it by id. The assistant should say it found nothing, and your audit trail should show the attempt in the first workspace. That test is the one that covers the tool. Below it, Filelayer's CLI has `npx filelayer prove_isolation`, which takes two users' sessions and tries every way through the mounted handler for one to reach the other's file. It does not call your agent's tools, so it does not replace the test above, but it keeps the layer under them honest as the app grows.
