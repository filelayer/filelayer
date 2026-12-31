// Every step below is a real call into filelayer, as published on npm.
// PGlite is PostgreSQL compiled to WebAssembly and memory() keeps the bytes in memory, so nothing
// leaves this process: no account, no key, no bucket.
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory } from 'filelayer';
import { createClient } from 'filelayer/client';

const step = (n, what, result) => console.log(`\n${n}. ${what}\n   -> ${result}`);

// Your app's session decides who is asking. Here a cookie names a demo user; in your app it is
// your auth (Clerk, Better Auth, Auth.js, your own), never the URL, the body or a header the
// browser can set.
const USERS = { alice: { workspace: 'acme', role: 'admin' }, bob: { workspace: 'globex', role: 'admin' } };
const fl = filelayer({
  database: new PGlite(),
  storage: memory(),
  publicUrl: 'http://127.0.0.1:3000',
  resolveActor: async (request) => {
    const user = /(?:^|;\s*)session=(\w+)/.exec(request.headers.get('cookie') ?? '')?.[1];
    return user && USERS[user] ? { user, ...USERS[user] } : null;
  },
});

// No port is opened: the browser client's requests go straight to fl.handlers.fetch, the same
// handler you mount in Next.js (fl.handlers.next) or Express (fl.handlers.express).
step(1, 'Start filelayer on PGlite with in-memory storage', 'ready');

// The browser client, as your page runs it. Its requests carry the demo session cookie of whoever
// is signed in; in a browser, the browser sends your app's own cookie.
let signedIn = null;
const send = (url, init = {}) => {
  const headers = new Headers(init.headers);
  if (signedIn) headers.set('cookie', `session=${signedIn}`);
  headers.set('origin', 'http://127.0.0.1:3000');
  return fl.handlers.fetch(new Request(url, { ...init, headers }));
};
globalThis.fetch = send;
const files = createClient({ baseUrl: 'http://127.0.0.1:3000/api/filelayer' });
const status = (e) => `${e.status} ${e.code}`;
const said = (e) => `\n   message: ${e.message}`;

signedIn = 'alice';
const file = await files.upload(new Blob(['Q4 board deck'], { type: 'application/pdf' }), { name: 'q4.pdf' });
step(2, 'alice (workspace acme) uploads q4.pdf', `${file.id}, ${file.size} bytes`);

signedIn = 'bob';
let theirs;
try {
  await files.get(file.id);
  step(3, 'bob, from workspace globex, asks for it by its id', 'ALLOWED: this would be a bug');
} catch (e) {
  theirs = e;
  step(3, 'bob, from workspace globex, asks for it by its id', `refused: ${status(e)}${said(e)}`);
}
try {
  await files.get('file_01mb00000000000000000000aa');
  step(4, 'bob asks for an id that does not exist', 'found: this would be a bug');
} catch (e) {
  const same = theirs && e.status === theirs.status && e.code === theirs.code && e.message === theirs.message;
  step(4, 'bob asks for an id that does not exist', `refused: ${status(e)}${said(e)}\n   status, code and message ${same ? 'the same as in step 3' : 'DIFFERENT from step 3: this would be a bug'}`);
}

signedIn = 'alice';
const share = await files.share(file.id, { expiresIn: 3600, maxDownloads: 3 });
// The URL your app would serve the link at. No port is open here, so the demo opens it itself in step 6.
step(5, 'alice creates a share link (1 hour, at most 3 downloads)', `URL your app would serve: ${share.url}`);

signedIn = null;
const got = await send(share.url);
step(6, 'The demo opens that link with no session', `${got.status}, "${await got.text()}"`);

signedIn = 'alice';
await files.unshare(share.id);
signedIn = null;
const again = await send(share.url);
step(7, 'alice revokes it; the same link is opened again', `${again.status}`);

signedIn = 'alice';
const { events } = await files.audit.list({ decision: 'deny' });
step(8, "acme's audit trail, denials only", `${events.length} events`);
for (const e of events) {
  const who = e.actor ?? (e.external ? 'someone from another workspace' : e.shareId ? 'a share link' : 'nobody signed in');
  console.log(`   ${e.action}, ${who}: ${e.reason}`);
}

