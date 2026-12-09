# Two sessions for prove_isolation

`npx filelayer prove_isolation` signs in as two users of two different
workspaces and tries every way for user B to reach user A's file. It needs
the request headers of each session: what the browser sends to your app when
that user is signed in.

```sh
npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.txt --b-file b.txt
```

Each file holds one session's headers, either as JSON or one per line:

```text
Cookie: __session=...; __client_uat=...
```

```json
{ "cookie": "__session=...; __client_uat=..." }
```

`FILELAYER_A_HEADERS` and `FILELAYER_B_HEADERS` take the same content, for a
run with no files. A session never goes on the command line, where the shell's
history keeps it. Delete the files when the run is done.

## Any auth library: copy them from the browser

1. Sign up two users and put each in a workspace of their own, through your
   app.
2. Signed in as user A, open DevTools, Network, pick a request to your app,
   and copy its `Cookie` request header into `a.txt` as `Cookie: ...`.
3. The same for user B into `b.txt`, from a private window or another browser.

## Clerk: create them with the Backend API

Clerk's session cookie holds a token that lives 60 seconds, so a copied cookie
can expire during a run. In a development instance, the Backend API creates a
session and a session token for it, which your app accepts as
`Authorization: Bearer <token>`. This script creates two users, an
organization for each (the user is its admin), a session in that organization,
and writes each token as the header file:

```js
// clerk-sessions.mjs. Run: CLERK_SECRET_KEY=sk_test_... node clerk-sessions.mjs
import { writeFileSync } from "node:fs";

const key = process.env.CLERK_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) throw new Error("Use a development instance's secret key (sk_test_...).");

async function clerk(path, body) {
  const res = await fetch(`https://api.clerk.com/v1${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const run = Date.now();
for (const side of ["a", "b"]) {
  const user = await clerk("/users", {
    email_address: [`isolation-${side}-${run}+clerk_test@example.com`],
    skip_password_requirement: true,
  });
  const org = await clerk("/organizations", { name: `Isolation ${side.toUpperCase()} ${run}`, created_by: user.id });
  const session = await clerk("/sessions", { user_id: user.id, active_organization_id: org.id });
  const token = await clerk(`/sessions/${session.id}/tokens`, {});
  writeFileSync(`${side}.txt`, `Authorization: Bearer ${token.jwt}\n`, { mode: 0o600 });
}
console.log("Wrote a.txt and b.txt. They expire in 60 seconds: run prove_isolation now.");
```

Then, within the minute:

```sh
npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.txt --b-file b.txt
```

If the run takes longer than the tokens live, run the script again for fresh
ones. Creating a session from the Backend API works only in development
instances; delete the test users from the Clerk dashboard when you are done.

The setup file `npx filelayer init` writes for Clerk maps `org:admin` to
`admin`, so both users act as admins of their own workspace, and every check
asks whether B, at full rights in its own workspace, can reach A's file.
