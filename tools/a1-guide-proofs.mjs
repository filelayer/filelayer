#!/usr/bin/env node
/**
 * TWO A1 GUIDES SAY WHAT THE PUBLISHED PACKAGE DOES, AND THIS RUNS IT (D165).
 *
 *     node tools/a1-guide-proofs.mjs
 *
 * docs/a1-guides/your-own-access-rules.md and docs/a1-guides/leaving-filelayer.md
 * answer two questions asked before adopting Filelayer: can my own rules
 * decide who gets a file, and can I take everything with me and go. Their
 * answers are claims about behaviour, so a page that only describes them would
 * be the kind of document this repository refuses: right until the day it is
 * not. This installs filelayer@VERSION from the registry into an empty
 * directory, runs it self-hosted (Postgres in the process with PGlite, the
 * bucket in a temporary directory), and does what each page says, checking
 * every result the page states.
 *
 * Each check is named by the sentence it backs. Every SQL statement the leaving
 * guide shows in code must be one this runs, verbatim, and every one this runs
 * must be on the page: a first version only asked that the page contain each
 * statement, and a page whose step said `DROP SCHEMA filelayer` still passed,
 * because the full statement appeared in another sentence.
 *
 * No network: fetch and net.Socket.connect are watched for the whole run, and any request to a host
 * other than the app's own origin fails the run. That backs the sentence that
 * self-hosted Filelayer calls nothing outside your app, your Postgres and your
 * bucket.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const A1 = JSON.parse(readFileSync(join(ROOT, 'docs/a1-guides/spec/filelayer.json'), 'utf8'));
const PKG = A1.spec.info.package;
const VERSION = A1.version;
const PGLITE = '@electric-sql/pglite@0.6.3';
const ORIGIN = 'http://localhost:3000';
const MOUNT = '/api/filelayer';
const RULES = 'docs/a1-guides/your-own-access-rules.md';
const LEAVING = 'docs/a1-guides/leaving-filelayer.md';
// The SQL the leaving guide names, run here exactly as written there.
const SQL = {
  files: 'SELECT f.id, f.name, w.external_id AS workspace, a.external_id AS uploaded_by, v.storage_key, v.content_type, v.size_bytes FROM filelayer.file f JOIN filelayer.workspace w ON w.id = f.workspace_id LEFT JOIN filelayer.actor a ON a.id = f.owner_id JOIN filelayer.file_version v ON v.id = f.current_version_id WHERE f.state = \'ready\'',
  links: 'SELECT file_id, expires_at, max_downloads, download_count, revoked_at FROM filelayer."grant" WHERE subject_type = \'link\'',
  drop: 'DROP SCHEMA filelayer CASCADE',
};

let failures = 0;
const results = [];
function check(claim, ok, detail = '') {
  results.push(`  ${ok ? 'ok  ' : 'FAIL'} ${claim}${ok || !detail ? '' : ` (${detail})`}`);
  if (!ok) failures++;
}

function install() {
  const dir = mkdtempSync(join(tmpdir(), 'a1-guide-proofs-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a1-guide-proofs', private: true, type: 'module' }));
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', `${PKG}@${VERSION}`, PGLITE], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
  const req = createRequire(join(dir, 'x.js'));
  return { dir, pkg: req.resolve(PKG), pglite: req.resolve('@electric-sql/pglite') };
}

// Any request that leaves this machine fails the run (the "calls nothing outside" sentence). The app,
// its Postgres (PGlite, in the process) and its bucket (a folder, or the local S3 on 127.0.0.1) are all
// on it, so anything else is a call outside.
const outside = [];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!LOOPBACK.has(url.hostname)) { outside.push(url.href); throw new Error(`a request left this machine: ${url.href}`); }
  return realFetch(input, init);
};
// And any socket opened by other means (node:http, net.connect, a driver). net.connect and node:http
// call connect with ONE argument, an array [options, callback] (06, N368: a first version read the
// host from the array, found none, and took every such socket for localhost).
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const o = typeof first === 'object' && first !== null ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
  const host = o.path ? 'localhost' : (o.host ?? 'localhost');
  if (!LOOPBACK.has(host)) outside.push(`socket to ${host}:${o.port}`);
  return realConnect.apply(this, args);
};

// --self-test: the guard must see a socket opened by net.connect and by node:http to a host outside, the
// two ways the first version missed. Nothing needs to answer: the attempt is what is recorded.
if (process.argv.includes('--self-test')) {
  const { default: http } = await import('node:http');
  const tries = [
    ['net.connect to example.invalid:443', () => net.connect({ host: 'example.invalid', port: 443 })],
    ['node:http to 192.0.2.1:80', () => http.get({ host: '192.0.2.1', port: 80, path: '/', timeout: 50 })],
    ['fetch to https://example.com', () => fetch('https://example.com').catch(() => {})],
  ];
  let bad = 0;
  for (const [name, open] of tries) {
    const n = outside.length;
    const s = open();
    s?.on?.('error', () => {}); s?.destroy?.();
    if (outside.length !== n + 1) { bad++; console.error(`  self-test FAILED: ${name} was not seen`); }
  }
  const n = outside.length;
  net.connect({ host: '127.0.0.1', port: 9 }).on('error', () => {}).destroy();
  if (outside.length !== n) { bad++; console.error('  self-test FAILED: a socket to 127.0.0.1 was counted as outside'); }
  if (bad) process.exit(1);
  console.log(`a1-guide-proofs --self-test: the guard sees ${tries.length} calls outside, each by a different means, and lets this machine through.`);
  process.exit(0);
}

async function bench(mod, settings = {}, store = null) {
  const { filelayer, disk } = await import(pathToFileURL(mod.pkg));
  const { PGlite } = await import(pathToFileURL(mod.pglite));
  const bucket = mkdtempSync(join(tmpdir(), 'a1-guide-bucket-'));
  const database = new PGlite();
  let resolve = () => null;
  const fl = filelayer({ database, storage: store ?? disk(bucket), publicUrl: ORIGIN, signingSecret: 'ci-only-signing-secret', resolveActor: (r) => resolve(r), settings });
  await fl.ready();
  const call = (method, path, body) => fl.handlers.fetch(new Request(`${ORIGIN}${MOUNT}${path}`, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const bytes = (s) => new TextEncoder().encode(s);
  async function file(actor, name, text, access) {
    const up = await fl.uploads.create({ actor, name, size: bytes(text).length, contentType: 'text/plain', ...(access ? { access } : {}) });
    // disk() takes the bytes through the handler; s3() hands a URL signed for the store itself.
    const req = new Request(up.put.url, { method: up.put.method ?? 'PUT', headers: up.put.headers ?? {}, body: bytes(text) });
    const res = new URL(up.put.url).origin === ORIGIN ? await fl.handlers.fetch(req) : await fetch(req);
    if (!res.ok) throw new Error(`storage PUT answered ${res.status}`);
    await fl.uploads.complete(up.id, { actor });
    return up.fileId;
  }
  return { fl, database, bucket, call, file, as: (fn) => { resolve = fn; }, cleanup: async () => { await database.close(); rmSync(bucket, { recursive: true, force: true }); } };
}

async function denies(fl, actor, user) {
  const r = await fl.audit.list({ actor });
  return r.events.filter((e) => e.decision === 'deny' && e.actor === user);
}

async function ownRules(mod) {
  const t = await bench(mod);
  const admin = { user: 'user_admin', workspace: 'finance', role: 'admin' };
  const fileId = await t.file(admin, 'plan.pdf', 'the plan', 'workspace');
  // The app's own records: a subscription and a membership.
  const subscription = { user_ana: 'active', user_bob: 'cancelled' };
  const members = { user_ana: { finance: 'member' }, user_bob: { finance: 'member' }, user_vic: { finance: 'viewer' } };
  let session = null;
  t.as(() => session && {
    user: session.user,
    workspace: session.ws,
    role: subscription[session.user] === 'cancelled' ? null : (members[session.user]?.[session.ws] ?? null),
  });

  session = { user: 'user_ana', ws: 'finance' };
  check('an active subscription and a membership of the finance workspace: the file is listed and downloads', (await t.call('GET', '/files')).status === 200 && (await t.call('GET', `/files/${fileId}/content`)).status === 200);

  session = { user: 'user_bob', ws: 'finance' };
  const bobList = await t.call('GET', '/files'), bobGet = await t.call('GET', `/files/${fileId}/content`);
  check('a cancelled subscription (role null): every call answers 404 not_found', bobList.status === 404 && bobGet.status === 404, `${bobList.status} ${bobGet.status}`);
  check('and each refusal is recorded in the finance workspace\'s trail with the user', (await denies(t.fl, admin, 'user_bob')).length >= 2);

  session = { user: 'user_eve', ws: 'finance' };
  check('a user your records do not place in the finance workspace (role null): 404, recorded', (await t.call('GET', `/files/${fileId}/content`)).status === 404 && (await denies(t.fl, admin, 'user_eve')).length >= 1);

  session = { user: 'user_vic', ws: 'finance' };
  const vicUp = await t.call('POST', '/uploads', { name: 'x.txt', size: 1, contentType: 'text/plain' });
  const vicBody = await vicUp.json().catch(() => ({}));
  check('a viewer reads and downloads, and may not upload: 403 role_too_low', (await t.call('GET', `/files/${fileId}/content`)).status === 200 && vicUp.status === 403 && vicBody?.error?.details?.reason === 'role_too_low', `${vicUp.status} ${JSON.stringify(vicBody?.error ?? {})}`);

  session = null;
  const before = (await t.fl.audit.list({ actor: admin })).events.length;
  check('not signed in (resolveActor returns null): 401, and nothing is recorded', (await t.call('GET', '/files')).status === 401 && (await t.fl.audit.list({ actor: admin })).events.length === before + 1 /* the admin's own audit.list */);

  // The limit. Your server code may run its own check and, when it says no, not call fl.files.downloadUrl:
  // that is your code, and Filelayer never sees it, so nothing here can measure it. What is measured is
  // the other half: the same user, asking the mounted handler for the same file, is served.
  session = { user: 'user_ana', ws: 'finance' };
  check('a per-file check in your own server code does not stop the mounted handler: the same user gets the same file from it', (await t.call('GET', `/files/${fileId}/content`)).status === 200);
  await t.cleanup();
}

// The two ways in with no signed-in user (08): a public file, and a share link, which stops when the file
// goes to the trash as well as when it expires, is used up or is revoked.
async function noUser(mod) {
  const t = await bench(mod, { allowPublic: true });
  const admin = { user: 'user_admin', workspace: 'finance', role: 'admin' };
  const logo = await t.file(admin, 'logo.txt', 'the logo', 'public');
  const plan = await t.file(admin, 'plan.txt', 'the plan', 'workspace');
  t.as(() => null);
  const { publicUrl } = await t.fl.files.get(logo, { actor: admin });
  const pub = await t.fl.handlers.fetch(new Request(publicUrl));
  check('a public file (allowPublic) is served at its publicUrl with no signed-in user', pub.status === 200 && (await pub.text()) === 'the logo', `${pub.status}`);
  const link = await t.fl.shares.link(plan, { actor: admin, expiresIn: '7d' });
  const before = await t.fl.handlers.fetch(new Request(link.url));
  check('a share link serves its file with no signed-in user', before.status === 200 && (await before.text()) === 'the plan', `${before.status}`);
  await t.fl.files.delete(plan, { actor: admin });
  const after = await t.fl.handlers.fetch(new Request(link.url));
  check('and stops when the file goes to the trash', after.status !== 200 && after.status < 500, `${after.status}`);
  await t.cleanup();
}

function filesUnder(dir) {
  const out = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p) : out.push(relative(dir, p)); } };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

async function leaving(mod) {
  const page = readFileSync(join(ROOT, LEAVING), 'utf8');
  // Every SQL statement the page shows in code is one run here, and every one run here is on the page.
  const shown = [...page.matchAll(/`((?:SELECT|DROP|DELETE|UPDATE|INSERT|ALTER|TRUNCATE)\b[^`]*)`/g)].map((m) => m[1]);
  const run = Object.values(SQL);
  for (const [name, sql] of Object.entries(SQL)) check(`the page shows the ${name} SQL exactly as it is run here`, shown.includes(sql));
  const unrun = shown.filter((q) => !run.includes(q));
  check('the page shows no SQL that is not run here', unrun.length === 0, unrun.join(' | '));

  const t = await bench(mod);
  const acmeAna = { user: 'user_ana', workspace: 'org_acme', role: 'member' };
  const acmeAdmin = { user: 'user_admin', workspace: 'org_acme', role: 'admin' };
  const globex = { user: 'user_gil', workspace: 'org_globex', role: 'owner' };
  const sent = new Map([
    [await t.file(acmeAna, 'contract.pdf', 'acme contract', 'workspace'), 'acme contract'],
    [await t.file(acmeAna, 'notes.txt', 'ana private notes'), 'ana private notes'],
    [await t.file(globex, 'invoice.pdf', 'globex invoice', 'workspace'), 'globex invoice'],
  ]);
  const [contract] = sent.keys();
  const link = await t.fl.shares.link(contract, { actor: acmeAna, expiresIn: '7d' });
  const secret = link.url.split('/l/')[1];
  t.as(() => ({ user: 'user_eve', workspace: 'org_acme', role: null }));
  await t.call('GET', `/files/${contract}/content`);
  // Another use of the same bucket, which leaving must not touch.
  writeFileSync(join(t.bucket, 'not-filelayer.txt'), 'yours');

  // 1. Every file, with its workspace and its object, from your own Postgres.
  const rows = (await t.database.query(SQL.files)).rows;
  check('the files query returns every ready file of every workspace, private ones included', rows.length === 3 && new Set(rows.map((r) => r.workspace)).size === 2);
  const exported = new Map();
  for (const r of rows) exported.set(r.id, readFileSync(join(t.bucket, r.storage_key), 'utf8'));
  const sentById = new Map([...sent].map(([k, v]) => [k, v]));
  const apiIds = (await t.fl.files.list({ actor: acmeAdmin })).files.map((f) => f.id);
  check('each object is the bytes uploaded, read straight from the bucket at storage_key: no encryption by the library', rows.every((r) => [...sentById.values()].includes(exported.get(r.id))) && [...exported.values()].sort().join('|') === [...sent.values()].sort().join('|'));
  check('storage_key is the object\'s key in your bucket: <prefix>w/<workspace>/f/<file>/v/<version>', rows.every((r) => /^w\/[0-9a-f-]{36}\/f\/[0-9a-f-]{36}\/v\/[0-9a-f-]{36}$/.test(r.storage_key)), rows[0]?.storage_key);
  check('the API agrees for a workspace: files.list as its admin names the workspace file (private files stay with their uploader unless adminPrivateAccess is read)', apiIds.length === 1);

  // 2. Links and permissions are rows too.
  const links = (await t.database.query(SQL.links)).rows;
  const contractRow = rows.find((r) => r.name === 'contract.pdf');
  const stored = JSON.stringify((await t.database.query('SELECT * FROM filelayer."grant"')).rows);
  check('the share link is a row of filelayer."grant" with subject_type link, its secret kept only as a hash', links.length === 1 && links[0].file_id === contractRow?.id && Boolean(secret) && !stored.includes(secret), JSON.stringify(links));
  const access = (await t.database.query("SELECT subject_type, count(*)::int AS n FROM filelayer.\"grant\" GROUP BY subject_type ORDER BY 1")).rows;
  check('a file\'s access is rows of the same table: workspace for the two workspace files', access.some((r) => r.subject_type === 'workspace' && r.n === 2), JSON.stringify(access));

  // 3. The audit trail, every workspace, from fl.audit.export.
  const events = [];
  for await (const e of t.fl.audit.export()) events.push(e);
  check('fl.audit.export gives every workspace\'s events, the refused download included', new Set(events.map((e) => e.workspace).filter(Boolean)).size === 2 && events.some((e) => e.decision === 'deny' && e.actor === 'user_eve'));

  // 4. Delete: the schema, then the objects under the prefix. Nothing else.
  await t.database.query(SQL.drop);
  const left = (await t.database.query("SELECT count(*)::int AS n FROM information_schema.schemata WHERE schema_name = 'filelayer'")).rows[0].n;
  check('DROP SCHEMA filelayer CASCADE leaves no filelayer schema', left === 0);
  for (const r of rows) rmSync(join(t.bucket, r.storage_key));
  const remaining = filesUnder(t.bucket).filter((f) => f.startsWith('w/') || f.startsWith('w\\'));
  check('after deleting the objects under w/, none of Filelayer\'s remain, and the bucket\'s other objects are untouched', remaining.length === 0 && filesUnder(t.bucket).includes('not-filelayer.txt'), remaining.join(','));
  await t.cleanup();
}

// The same exit on a store made with s3(), against the repository's local S3 (06, N369: on disk() the copy
// check does not run, so a run on disk alone could not show what it leaves in a bucket).
async function leavingS3(mod) {
  const page = readFileSync(join(ROOT, LEAVING), 'utf8');
  const { s3, COPY_PROBE_PREFIX } = await import(pathToFileURL(mod.pkg));
  check(`the page names the copy check's prefix, ${COPY_PROBE_PREFIX}, as the installed package exports it`, page.includes(`\`${COPY_PROBE_PREFIX}\``));
  // tools/a1-local-s3.mjs is packages/a1/test/support/local-s3.mjs at the tag, byte for byte (the core one has
  // no ListParts, which the a1 copy check uses). Pinned, so an edit here cannot pass for the tag's file.
  const LOCAL_S3 = join(ROOT, 'tools/a1-local-s3.mjs');
  const pinned = 'aba67090f3f20ed91ed9faea9547fb92097b70ea8c721003ab1f1decfcb95553';
  const got = createHash('sha256').update(readFileSync(LOCAL_S3)).digest('hex');
  check('tools/a1-local-s3.mjs is the local S3 of the tag, unchanged (sha256 pinned)', got === pinned, got);
  const { createLocalS3 } = await import(pathToFileURL(LOCAL_S3));
  const AK = 'AKIAGUIDEPROOFS00000', SK = 'guide-proofs-secret', BUCKET = 'fl-leaving', PREFIX = 'app/';
  const local = createLocalS3({ accessKeyId: AK, secretAccessKey: SK, bucket: BUCKET });
  await local.listen();
  // As AWS and R2 do: a PUT carrying an unsigned x-amz-copy-source is refused, so the copy check passes.
  local.setCopySource('refuse', { status: 403, code: 'AccessDenied' });
  try {
    const store = s3({ endpoint: local.endpoint(), bucket: BUCKET, region: 'auto', accessKeyId: AK, secretAccessKey: SK, pathStyle: true, prefix: PREFIX });
    const t = await bench(mod, {}, store);
    const ana = { user: 'user_ana', workspace: 'org_acme', role: 'member' };
    await t.file(ana, 'contract.pdf', 'acme contract', 'workspace');
    await t.file(ana, 'notes.txt', 'ana private notes');
    const writes = local.requestLog.filter((r) => r.method === 'PUT' || r.method === 'POST').map((r) => r.key);
    const elsewhere = writes.filter((k) => !k.startsWith(`${PREFIX}w/`) && !k.startsWith(`${PREFIX}${COPY_PROBE_PREFIX}`));
    check(`on an s3() store, every key Filelayer writes is under <prefix>w/ or <prefix>${COPY_PROBE_PREFIX}`, writes.length > 0 && elsewhere.length === 0, elsewhere.join(', '));
    check(`and the copy check did write under <prefix>${COPY_PROBE_PREFIX} during the run`, writes.some((k) => k.startsWith(`${PREFIX}${COPY_PROBE_PREFIX}`)));
    // A check cut short leaves its objects until a later check sweeps them: simulated here, as is another
    // use of the bucket.
    const sample = [...local.objects.values()][0];
    local.objects.set(`${PREFIX}${COPY_PROBE_PREFIX}${Date.now()}-cut-short/canary`, sample);
    local.objects.set('other/keep.txt', sample);
    for (const k of [...local.objects.keys()]) if (k.startsWith(`${PREFIX}w/`) || k.startsWith(`${PREFIX}${COPY_PROBE_PREFIX}`)) local.objects.delete(k);
    check(`deleting under <prefix>w/ and <prefix>${COPY_PROBE_PREFIX} leaves only the bucket's other objects`, JSON.stringify([...local.objects.keys()]) === JSON.stringify(['other/keep.txt']), [...local.objects.keys()].join(', '));
    const openUploads = [...(local.uploads?.values?.() ?? [])].map((u) => u.key ?? '').filter((k) => !k.startsWith(`${PREFIX}w/`) && !k.startsWith(`${PREFIX}${COPY_PROBE_PREFIX}`));
    check('no unfinished multipart upload outside those two prefixes', openUploads.length === 0, openUploads.join(', '));
    await t.cleanup();
  } finally {
    await local.close();
  }
}

const mod = install();
try {
  await ownRules(mod);
  await noUser(mod);
  await leaving(mod);
  await leavingS3(mod);
} finally {
  rmSync(mod.dir, { recursive: true, force: true });
}
check('no request left this machine during the run', outside.length === 0, outside.join(', '));
console.log(`a1-guide-proofs: against ${PKG}@${VERSION} from npm, self-hosted (PGlite, disk and a local S3)`);
console.log(results.join('\n'));
if (failures) { console.error(`a1-guide-proofs: ${failures} claim(s) the package does not do.`); process.exit(1); }
console.log(`a1-guide-proofs: clean. ${results.length} claims of ${RULES} and ${LEAVING} hold.`);
