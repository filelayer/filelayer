#!/usr/bin/env node
/**
 * EVERY A1 HTTP EXAMPLE RUNS AGAINST THE PUBLISHED PACKAGE, SELF-HOSTED (D099).
 *
 *     node tools/a1-operations-run.mjs
 *     node tools/a1-operations-run.mjs --self-test
 *
 * The A1 guides show each operation as an HTTP request and its response,
 * taken from operations.<name>.examples in the pinned specification
 * (docs/a1-guides/spec/filelayer.json). This installs filelayer@VERSION from
 * the registry into an empty directory, starts it self-hosted the way the
 * package's own conformance suite does (Postgres in the process with PGlite,
 * the bucket in a temporary directory), and sends every example request to
 * the mounted handler, as a browser on the app would.
 *
 * Each example assumes a state (an upload with three of five parts, a file in
 * the trash, a public logo). SCENARIOS builds that state with the package's
 * own server calls before the request, and maps the example's ids and link
 * secret to the real ones. Then the answer must match the example: the same
 * status, and a body with the same fields, the same values, and the same
 * array lengths. Only ids, timestamps (any RFC 3339 time) and URLs (any
 * absolute URL, carrying the ids) may differ. An id the request names is
 * mapped to the real one; an id that first appears in the answer (the upload
 * or share the request creates) is learned from where the example puts it,
 * and must then be the same everywhere else.
 *
 * A redirect example (files.content, links.content: 302 to a signed URL)
 * needs a store that signs, and the disk store does not: the handler streams
 * the bytes instead, with 200, which http.success allows. Those are checked
 * byte for byte, and the redirect is named in the output as not run.
 *
 * Operations the mounted handler does not serve (http.servedBy without
 * mountedHandler: settings.register, managed only) are not run and are named
 * in the output. An example with no scenario fails: a new
 * example cannot go out unrun.
 *
 * --self-test changes one example at a time (a status, a value, a field the
 * answer does not have, a missing array element, an unknown example) and
 * checks that each one fails. A run that accepted anything would fail it too.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const A1 = JSON.parse(readFileSync(join(ROOT, 'docs/a1-guides/spec/filelayer.json'), 'utf8'));
const PKG = A1.spec.info.package;
const VERSION = A1.version;
const PGLITE = '@electric-sql/pglite@0.6.3';
const ORIGIN = 'http://localhost:3000';
const MOUNT = '/api/filelayer';
const ACTOR = { user: 'user_ana', workspace: 'org_acme', role: 'member' };
const ID = new RegExp(A1.spec.conventions.ids.pattern.slice(1, -1), 'g');
const OPAQUE = /\.(nextCursor|requestId)$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

const MiB = 1024 * 1024;
const bytesOf = (n) => new Uint8Array(n).fill(120);

/** What each example assumes, built with the package's server calls. */
const SCENARIOS = {
  'uploads.create#a small file': async () => ({}),
  'uploads.get#three of five parts arrived': async (t) => multipart(t, [1, 2, 4]),
  'uploads.signParts#sign part 3': async (t) => multipart(t, []),
  'uploads.complete#done': async (t) => t.upload('contract.pdf', 48213, 'application/pdf', { send: true }),
  'uploads.abort#abort': async (t) => t.upload('contract.pdf', 48213, 'application/pdf', { send: false }),
  'files.list#first page': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'files.get#get': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'files.downloadUrl#a download URL': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'files.content#redirect': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'files.delete#trash': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'files.restore#restore': async (t) => {
    const m = await t.file('contract.pdf', 48213, 'application/pdf');
    await t.fl.files.delete(m.ids.file, { actor: ACTOR });
    return m;
  },
  'files.setAccess#make a logo public': async (t) => t.file('logo.png', 12044, 'image/png'),
  'public.content#a logo': async (t) => {
    const m = await t.file('logo.png', 12044, 'image/png');
    await t.fl.files.setAccess(m.ids.file, { actor: ACTOR, access: 'public' });
    return m;
  },
  'shares.link#three downloads within a week': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'shares.list#none yet': async (t) => t.file('contract.pdf', 48213, 'application/pdf'),
  'shares.revoke#revoke': async (t) => t.share(),
  'links.content#redirect': async (t) => t.share(),
  // Someone signed in who is not a member (role null) asks for the file twice and gets 404 twice; an
  // admin reads the trail. Two, so the page of one has a next cursor.
  'audit.list#refusals of one file': async (t) => {
    const m = await t.file('contract.pdf', 48213, 'application/pdf');
    t.as({ user: 'user_9', workspace: 'org_acme', role: null });
    for (let i = 0; i < 2; i++) await t.call(new Request(`${ORIGIN}${MOUNT}/files/${m.ids.file}/download-url`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    t.as({ user: 'user_ana', workspace: 'org_acme', role: 'admin' });
    return m;
  },
};

async function multipart(t, sent) {
  const size = 37748736;
  const up = await t.fl.uploads.create({ actor: ACTOR, name: 'recording.mp4', size, contentType: 'video/mp4' });
  if (sent.length) {
    const { parts } = await t.fl.uploads.signParts(up.id, { actor: ACTOR, partNumbers: sent });
    for (const p of parts) await t.put(p.put, bytesOf(p.size));
  }
  return { ids: { upload: up.id, file: up.fileId } };
}

/** The ids of an example, by kind, in the order they appear. */
function exampleIds(example) {
  const seen = new Map();
  for (const id of JSON.stringify(example).match(ID) ?? []) seen.set(id, id.split('_')[0]);
  return seen;
}

function mapping(example, made) {
  const map = new Map();
  const kinds = { upl: 'upload', file: 'file', shr: 'share' };
  for (const [id, prefix] of exampleIds(example.request ?? {})) {
    const real = made.ids?.[kinds[prefix]];
    if (!real) throw new Error(`the example names ${id} and the scenario made no ${kinds[prefix] ?? prefix}`);
    map.set(id, real);
  }
  if (made.secret) {
    const secret = example.request.path?.secret ?? JSON.stringify(example).match(/\/l\/([A-Za-z0-9_-]+)/)?.[1];
    if (secret) map.set(secret, made.secret);
  }
  return map;
}

const swap = (value, map) => {
  let s = JSON.stringify(value);
  for (const [from, to] of map) s = s.split(from).join(to);
  return s === undefined ? undefined : JSON.parse(s);
};

/** Differences between the answer and the example, as paths. Empty when they match. */
export function differences(expected, actual, path = 'body', fresh = new Map()) {
  if (expected === null || typeof expected !== 'object') {
    if (expected === actual) return [];
    if (typeof expected === 'string' && fresh.has(expected)) {
      const real = fresh.get(expected);
      if (real === null && typeof actual === 'string' && new RegExp(`^${expected.split('_')[0]}_`).test(actual) && actual.match(ID)?.[0] === actual) { fresh.set(expected, actual); return []; }
      if (real === actual) return [];
      return [`${path}: expected ${real ? `${real} (${expected} in the example)` : `an id like ${expected}`}, got ${JSON.stringify(actual)}`];
    }
    if (typeof expected === 'string' && typeof actual === 'string') {
      if (TIME.test(expected) && TIME.test(actual)) return [];
      // A cursor and a request id are opaque: any the server makes stands for the example's, but not null or empty.
      if (OPAQUE.test(path) && actual.length) return [];
      if (/^https?:\/\//.test(expected) && /^https?:\/\//.test(actual)) {
        const ids = (expected.match(ID) ?? []).map((id) => [id, fresh.has(id) ? fresh.get(id) : id]);
        const missing = ids.filter(([, real]) => real === null || !actual.includes(real));
        return missing.length ? [`${path}: the URL does not carry ${missing.map(([id, real]) => real ?? `an id that matches ${id}`).join(', ')}`] : [];
      }
    }
    return [`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`];
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [`${path}: expected an array, got ${JSON.stringify(actual)}`];
    if (expected.length !== actual.length) return [`${path}: expected ${expected.length} elements, got ${actual.length}`];
    return expected.flatMap((e, i) => differences(e, actual[i], `${path}[${i}]`, fresh));
  }
  if (actual === null || typeof actual !== 'object' || Array.isArray(actual)) return [`${path}: expected an object, got ${JSON.stringify(actual)}`];
  const out = [];
  for (const k of Object.keys(expected)) {
    if (!(k in actual)) out.push(`${path}.${k}: missing`);
    else out.push(...differences(expected[k], actual[k], `${path}.${k}`, fresh));
  }
  for (const k of Object.keys(actual)) if (!(k in expected)) out.push(`${path}.${k}: not in the example`);
  return out;
}

function install() {
  const dir = mkdtempSync(join(tmpdir(), 'a1-operations-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a1-operations', private: true, type: 'module' }));
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', `${PKG}@${VERSION}`, PGLITE], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
  const req = createRequire(join(dir, 'x.js'));
  return { dir, pkg: req.resolve(PKG), pglite: req.resolve('@electric-sql/pglite') };
}

async function bench(mod, settings) {
  const { filelayer, disk } = await import(pathToFileURL(mod.pkg));
  const { PGlite } = await import(pathToFileURL(mod.pglite));
  const bucket = mkdtempSync(join(tmpdir(), 'a1-bucket-'));
  const database = new PGlite();
  let who = null;
  const fl = filelayer({
    database,
    storage: disk(bucket),
    publicUrl: ORIGIN,
    signingSecret: 'ci-only-signing-secret',
    resolveActor: () => who ?? ACTOR,
    settings,
  });
  await fl.ready();
  const call = (r) => fl.handlers.fetch(r);
  const put = async (signed, body) => {
    const res = await call(new Request(signed.url, { method: signed.method ?? 'PUT', headers: signed.headers ?? {}, body }));
    if (!res.ok) throw new Error(`storage PUT answered ${res.status}: ${await res.text()}`);
  };
  const t = {
    fl, call, put,
    /** The next requests are this actor's (the default is ACTOR). */
    as(actor) { who = actor; },
    async upload(name, size, contentType, { send }) {
      const up = await fl.uploads.create({ actor: ACTOR, name, size, contentType });
      if (send) await put(up.put, bytesOf(size));
      return { ids: { upload: up.id, file: up.fileId }, size };
    },
    async file(name, size, contentType) {
      const m = await t.upload(name, size, contentType, { send: true });
      await fl.uploads.complete(m.ids.upload, { actor: ACTOR });
      return m;
    },
    async share() {
      const m = await t.file('contract.pdf', 48213, 'application/pdf');
      const s = await fl.shares.link(m.ids.file, { actor: ACTOR, expiresIn: '7d', maxDownloads: 3 });
      return { ...m, ids: { ...m.ids, share: s.id }, secret: s.url.split('/l/')[1] };
    },
    // Each example gets its own database; closed after, or every PGlite instance stays in memory.
    cleanup: async () => { await database.close(); rmSync(bucket, { recursive: true, force: true }); },
  };
  return t;
}

function request(op, example) {
  let path = op.http.path;
  for (const [k, v] of Object.entries(example.request?.path ?? {})) path = path.replace(`{${k}}`, encodeURIComponent(v));
  const q = new URLSearchParams(Object.entries(example.request?.query ?? {}).map(([k, v]) => [k, String(v)]));
  const url = `${ORIGIN}${MOUNT}${path}${q.size ? `?${q}` : ''}`;
  const body = example.request?.body;
  return new Request(url, {
    method: op.http.method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Runs every example of the spec given. Returns the failures and the operations not run. */
export async function run(spec, mod) {
  const failures = [];
  const skipped = [];
  const unsigned = [];
  let ran = 0;
  for (const [name, op] of Object.entries(spec.operations)) {
    if (op.http.servedBy && !op.http.servedBy.includes('mountedHandler')) { skipped.push(`${name} (${op.http.servedBy.join(', ')} only)`); continue; }
    for (const example of op.examples ?? []) {
      const key = `${name}#${example.name}`;
      const scenario = SCENARIOS[key];
      if (!scenario) { failures.push(`${key}: no scenario builds what this example assumes`); continue; }
      const settings = example.request?.body?.access === 'public' || name === 'public.content' ? { allowPublic: true } : undefined;
      if (process.env.A1_OPS_DEBUG) console.error(`  running ${key}`);
      const t = await bench(mod, settings);
      try {
        const made = await scenario(t);
        const map = mapping(example, made);
        const ex = swap(example, map);
        const res = await t.call(request(op, ex));
        const raw = new Uint8Array(await res.arrayBuffer());
        const text = new TextDecoder().decode(raw);
        const problems = [];
        // A redirect example is a redirect to a URL the storage signs. The disk store does not sign, so the
        // handler streams the bytes instead (200, in http.success): that is checked, byte for byte, and the
        // redirect itself is reported as not run.
        if (ex.response.status >= 300 && ex.response.status < 400 && res.status === 200 && op.http.success.includes?.(200)) {
          const want = bytesOf(made.size);
          const got = raw;
          if (got.length !== want.length || got.some((b, i) => b !== want[i])) problems.push(`the streamed bytes are not the file's (${got.length} of ${want.length})`);
          unsigned.push(`${key} (${ex.response.status} needs a store that signs; disk streams: 200, bytes checked)`);
        } else if (res.status !== ex.response.status) problems.push(`status: expected ${ex.response.status}, got ${res.status}${text && res.status >= 400 ? ` (${text.slice(0, 200)})` : ''}`);
        else if (ex.response.body !== undefined) {
          let got;
          try { got = JSON.parse(text); } catch { got = text; }
          const fresh = new Map([...exampleIds(ex.response.body)].filter(([id]) => !map.has(id) && ![...map.values()].includes(id)).map(([id]) => [id, null]));
          problems.push(...differences(ex.response.body, got, 'body', fresh));
        }
        if (problems.length) failures.push(`${key}: ${problems.join('; ')}`);
        ran++;
      } catch (e) {
        failures.push(`${key}: ${e.message}`);
      } finally {
        await t.cleanup();
      }
    }
  }
  return { ran, failures, skipped, unsigned };
}

const clone = (x) => JSON.parse(JSON.stringify(x));

async function main() {
  const mod = install();
  try {
    if (process.argv.includes('--self-test')) {
      const base = await run(A1.spec, mod);
      if (base.failures.length) {
        console.error('  self-test FAILED: the examples do not run as published, so nothing can be learned from breaking them');
        for (const f of base.failures) console.error(`  ${f}`);
        process.exit(1);
      }
      const breaks = [
        ['a status', (s) => { s.operations['files.get'].examples[0].response.status = 201; }],
        ['a value', (s) => { s.operations['uploads.complete'].examples[0].response.body.size = 48214; }],
        ['a field the answer does not have', (s) => { s.operations['files.get'].examples[0].response.body.owner = 'user_ana'; }],
        ['a missing field', (s) => { delete s.operations['files.get'].examples[0].response.body.version; }],
        ['an array element', (s) => { s.operations['uploads.get'].examples[0].response.body.received.push(5); }],
        ['an id the URL must carry', (s) => { const b = s.operations['files.setAccess'].examples[0].response.body; b.publicUrl = b.publicUrl.replace(/file_[0-9a-z]+/, 'file_01jdz3v8k5r3y8n0d6v7x1c2bf'); }],
        ['a redirect the specification does not let the handler stream', (s) => { s.operations['links.content'].http.success = [302, 206]; }],
        ['a fresh id that is not the same everywhere', (s) => { s.operations['uploads.create'].examples[0].response.body.fileId = 'upl_01jdz3v8k4q2x7m9c5t6w0b1ae'; }],
        ['a page of two events, where the example shows one and a next cursor', (s) => { s.operations['audit.list'].examples[0].request.query.limit = 2; }],
        ['an example with no scenario', (s) => { s.operations['files.get'].examples.push({ ...clone(s.operations['files.get'].examples[0]), name: 'unknown' }); }],
      ];
      for (const [what, change] of breaks) {
        const s = clone(A1.spec);
        change(s);
        const only = Object.fromEntries(Object.entries(s.operations).filter(([k, op]) => JSON.stringify(op) !== JSON.stringify(A1.spec.operations[k])));
        const r = await run({ ...s, operations: only }, mod);
        if (!r.failures.length) { console.error(`  self-test FAILED: ${what} was accepted`); process.exit(1); }
      }
      console.log(`a1-operations-run --self-test: the ${base.ran} examples run as published against ${PKG}@${VERSION}, and ${breaks.length} changes to them each fail.`);
      return;
    }
    const { ran, failures, skipped, unsigned } = await run(A1.spec, mod);
    if (failures.length) {
      console.error(`a1-operations-run: ${failures.length} of the HTTP examples do not answer as the specification says, against ${PKG}@${VERSION} self-hosted:`);
      for (const f of failures) console.error(`  ${f}`);
      process.exit(1);
    }
    console.log(`a1-operations-run: ${ran} HTTP examples answer as the specification says, against ${PKG}@${VERSION} from npm, self-hosted (PGlite, disk). Redirects not run: ${unsigned.join('; ') || 'none'}. Not served by the mounted handler: ${skipped.join('; ') || 'none'}.`);
  } finally {
    rmSync(mod.dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
