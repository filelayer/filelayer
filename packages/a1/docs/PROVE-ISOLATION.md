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

## From an agent, through MCP

An agent calls `prove_isolation` with the two sessions in the call itself; it
reads no session from a file or an environment variable. It sends them only to
this machine (`localhost`, a name under `.localhost`, `127.0.0.1` to
`127.255.255.255` and `[::1]`). To let it run against another origin, such as
a deployed preview of your app, name that origin in `FILELAYER_PROVE_ORIGINS`,
comma separated, in the environment your MCP client gives the
`npx filelayer mcp` server:

```json
{ "env": { "FILELAYER_PROVE_ORIGINS": "https://preview.example.com" } }
```

Only the scheme, host and port count, so `https://preview.example.com/` and
`https://preview.example.com` are the same origin, and `http://` or another
port is a different one. No call can name an origin itself, and every request
that carries a session goes to `baseUrl`'s origin: `mount` is a path that
starts with one `/`, so a value such as `@evil.example` or `//evil.example` is
refused before anything is sent. The upload of the test file's bytes goes to
the URL your app answers for it, with no session. So an instruction injected into the agent cannot send the sessions to
a host of its own. In a terminal, `npx filelayer prove_isolation` sends them to
whatever `--baseUrl` you give, under the same rule for `--mount`.
