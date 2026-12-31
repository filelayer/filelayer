// Every step below is a real call into filelayer, as published on npm.
// PGlite is PostgreSQL compiled to WebAssembly and memory() keeps the bytes in memory, so nothing
// leaves this process: no account, no key, no bucket.
import { createServer } from 'node:http';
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

// The handler, on a plain Node server: the same fl.handlers.fetch you mount in Next.js or Express.
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  const response = await fl.handlers.fetch(new Request(`http://127.0.0.1:3000${req.url}`, { method: req.method, headers: req.headers, body: body && req.method !== 'GET' && req.method !== 'HEAD' ? body : undefined }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise((resolve) => server.listen(3000, '127.0.0.1', resolve));
step(1, 'Start filelayer on PGlite with in-memory storage, its handler on 127.0.0.1:3000', 'ready');

// The browser client, as your page runs it. Its requests carry the demo session cookie of whoever
// is signed in; in a browser, the browser sends your app's own cookie.
const send = globalThis.fetch;
let signedIn = null;
globalThis.fetch = (url, init = {}) => {
  const headers = new Headers(init.headers);
  if (signedIn) headers.set('cookie', `session=${signedIn}`);
  headers.set('origin', 'http://127.0.0.1:3000');
  return send(url, { ...init, headers });
};
const files = createClient({ baseUrl: 'http://127.0.0.1:3000/api/filelayer' });
const status = (e) => `${e.status} ${e.code}`;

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
  step(3, 'bob, from workspace globex, asks for it by its id', `refused: ${status(e)}`);
}
try {
  await files.get('file_01mb00000000000000000000aa');
  step(4, 'bob asks for an id that does not exist', 'found: this would be a bug');
} catch (e) {
  const same = theirs && e.status === theirs.status && e.code === theirs.code && e.message === theirs.message;
  step(4, 'bob asks for an id that does not exist', `refused: ${status(e)}; status, code and message ${same ? 'the same as in step 3' : 'DIFFERENT from step 3: this would be a bug'}`);
}

signedIn = 'alice';
const share = await files.share(file.id, { expiresIn: 3600, maxDownloads: 3 });
step(5, 'alice creates a share link (1 hour, at most 3 downloads)', share.url);

signedIn = null;
const got = await send(share.url);
step(6, 'Someone with the link and no session opens it', `${got.status}, "${await got.text()}"`);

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

server.close();
