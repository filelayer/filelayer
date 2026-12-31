# Try filelayer in the browser

Eight steps of `filelayer`, as published on npm, with no account, no key and
no bucket: alice uploads a file, bob from another workspace is refused it with
the same status, code and message as for an id that does not exist, a share link opens without
a session until alice revokes it, and the audit trail records both refusals.

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/filelayer/filelayer/tree/main/examples/try?file=demo.mjs)

PGlite (PostgreSQL compiled to WebAssembly) is the database and `memory()` the
storage, and the browser client's requests go straight to the handler, so
nothing leaves the process and no port is opened. The session is a demo cookie naming
alice or bob; in your app, `resolveActor` reads your own auth. Or run it on
your machine, with Node 22.18 or later:

```bash
git clone https://github.com/filelayer/filelayer.git
cd filelayer/examples/try
npm install
npm start
```

## What it prints

From a real run on Node 22. The file id and the link secret differ on every run.
The link in step 5 is where your app would serve it; no port is open here, so
clicking it reaches nothing, and the demo opens it itself in step 6.

```
1. Start filelayer on PGlite with in-memory storage
   -> ready

2. alice (workspace acme) uploads q4.pdf
   -> file_01mb611mp1e4g9nypcrsmk1yyw, 13 bytes

3. bob, from workspace globex, asks for it by its id
   -> refused: 404 not_found
   message: It does not exist, or this actor may not see it. The two are not told apart.

4. bob asks for an id that does not exist
   -> refused: 404 not_found
   message: It does not exist, or this actor may not see it. The two are not told apart.
   status, code and message the same as in step 3

5. alice creates a share link (1 hour, at most 3 downloads)
   -> URL your app would serve: http://127.0.0.1:3000/api/filelayer/l/-Tz9mlFMNrs6CzWBn222bYxfqIcJa4WhovxrR9jcnDA

6. The demo opens that link with no session
   -> 200, "Q4 board deck"

7. alice revokes it; the same link is opened again
   -> 404

8. acme's audit trail, denials only
   -> 2 events
   link.download, a share link: link_revoked
   file.get, someone from another workspace: not_found
```
