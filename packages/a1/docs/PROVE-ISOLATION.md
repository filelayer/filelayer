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

## Copy them from the browser

1. Sign up two users and put each in a workspace of their own, through your
   app.
2. Signed in as user A, open DevTools, Network, pick a request to your app,
   and copy its `Cookie` request header into `a.txt` as `Cookie: ...`.
3. The same for user B into `b.txt`, from a private window or another browser.

With Clerk, the session cookie holds a token that lives about a minute, and
the browser renews it while the page is open. Copy both headers right before
the run, with both pages still open.
