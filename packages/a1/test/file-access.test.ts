// D167. fileAccess, the app's own rule per file: asked once Filelayer's rules allow, on every way to a
// file, and only === true allows. These tests hold 06's conditions on the design: every route of ROUTES
// is either driven here with a refusing rule or declared out with its reason, so a new route fails until
// someone decides (registration is not coverage, so each covered route is CALLED, not listed); a refusal
// answers exactly what a file that does not exist answers; a refused share link spends no download; a
// listing's cursor neither repeats nor skips; public files are not cached by others when a rule exists;
// the app's reason reaches the trail and never the caller; Managed refuses the option.

// The tests with a rule that never answers carry their own timeout (06): without an effective deadline
// they fail red in 20 s instead of hanging CI.
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory, type FileAccess, type FileAccessQuery } from '../src/index.ts';
import { ROUTES } from '../src/generated/api.ts';
import { FilelayerError } from '../src/errors.ts';
import { generateApiKey } from '../src/keys.ts';

const APP = 'https://app.example';
const BASE = `${APP}/api/filelayer`;
type Actor = { user: string; workspace: string; role: 'viewer' | 'member' | 'admin' | 'owner' | null };

async function world(timeout = 300) {
  let rule: FileAccess = () => true;
  let actor: Actor | null = { user: 'ana', workspace: 'team_x', role: 'member' };
  const asked: FileAccessQuery[] = [];
  const fl = filelayer({
    database: new PGlite(), storage: memory(), publicUrl: APP, resolveActor: () => actor,
    fileAccess: (q) => { asked.push(q); return rule(q); }, fileAccessTimeoutMs: timeout,
    settings: { allowPublic: true },
  });
  const call = (method: string, path: string, body?: unknown) => fl.handlers.fetch(new Request(path.startsWith('http') ? path : `${BASE}${path}`, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json', origin: APP }, body: JSON.stringify(body) }),
    ...(body === undefined && method !== 'GET' && method !== 'HEAD' ? { headers: { origin: APP } } : {}),
  }));
  async function upload(name = 'a.pdf', contentType = 'application/pdf'): Promise<string> {
    const create = await call('POST', '/uploads', { name, size: 3, contentType });
    assert.equal(create.status, 201, await create.clone().text());
    const u = (await create.json()) as { id: string; put: { url: string; method?: string; headers: Record<string, string> } };
    const headers = { ...u.put.headers };
    delete headers['content-length'];
    assert.equal((await fl.handlers.fetch(new Request(u.put.url, { method: u.put.method ?? 'PUT', headers, body: new Uint8Array([1, 2, 3]) }))).status, 200);
    const done = await call('POST', `/uploads/${u.id}/complete`, {});
    assert.equal(done.status, 200, await done.clone().text());
    return ((await done.json()) as { id: string }).id;
  }
  return {
    fl, call, upload, asked,
    allow: (r: FileAccess) => { rule = r; },
    as: (a: Actor | null) => { actor = a; },
  };
}
type World = Awaited<ReturnType<typeof world>>;

const refuse: FileAccess = () => false;
const allowAll: FileAccess = () => true;

/**
 * Each covered route, driven twice: once with a rule that allows (it must work) and once with one that
 * refuses (it must answer 404, or leave the file out of a listing). Taking the call out of any one way
 * to a file turns its refused run into a success, and this fails.
 */
const COVERED: Record<string, (w: World, allowed: boolean) => Promise<void>> = {
  'files.get': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('GET', `/files/${id}`)).status, allowed ? 200 : 404); },
  'files.downloadUrl': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('POST', `/files/${id}/download-url`, {})).status, allowed ? 200 : 404); },
  'files.content': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('GET', `/files/${id}/content`)).status, allowed ? 200 : 404); },
  'files.delete': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('DELETE', `/files/${id}`)).status, allowed ? 204 : 404); },
  'files.restore': async (w, allowed) => {
    const id = await w.upload();
    assert.equal((await w.call('DELETE', `/files/${id}`)).status, 204);
    w.allow(allowed ? allowAll : refuse);
    assert.equal((await w.call('POST', `/files/${id}/restore`, {})).status, allowed ? 200 : 404);
  },
  'files.setAccess': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('PUT', `/files/${id}/access`, { access: 'workspace' })).status, allowed ? 200 : 404); },
  'shares.link': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('POST', `/files/${id}/shares`, { expiresIn: '7d' })).status, allowed ? 201 : 404); },
  'shares.list': async (w, allowed) => { const id = await w.upload(); w.allow(allowed ? allowAll : refuse); assert.equal((await w.call('GET', `/files/${id}/shares`)).status, allowed ? 200 : 404); },
  'files.list': async (w, allowed) => {
    const id = await w.upload();
    w.allow(allowed ? allowAll : refuse);
    const r = await w.call('GET', '/files');
    assert.equal(r.status, 200);
    const ids = ((await r.json()) as { files: Array<{ id: string }> }).files.map((f) => f.id);
    assert.equal(ids.includes(id), allowed);
  },
  'links.content': async (w, allowed) => {
    const id = await w.upload();
    const link = (await (await w.call('POST', `/files/${id}/shares`, { expiresIn: '7d' })).json()) as { url: string };
    w.allow(allowed ? allowAll : refuse);
    assert.equal((await w.call('GET', link.url)).status, allowed ? 200 : 404);
  },
  'public.content': async (w, allowed) => {
    const id = await w.upload('logo.png', 'image/png');
    const made = (await (await w.call('PUT', `/files/${id}/access`, { access: 'public' })).json()) as { publicUrl: string };
    w.allow(allowed ? allowAll : refuse);
    assert.equal((await w.call('GET', made.publicUrl)).status, allowed ? 200 : 404);
  },
};

/** The routes fileAccess is not asked on, each with why. A route in ROUTES in neither list fails. */
const OUT: Record<string, string> = {
  'uploads.create': 'creates a file; there is no file to ask about yet',
  'uploads.get': 'an upload, not a file; only its creator sees it',
  'uploads.signParts': 'an upload in progress, not a file',
  'uploads.complete': 'turns the creator\'s own upload into a file; reading it later is asked',
  'uploads.abort': 'removes an upload in progress',
  'shares.revoke': 'only takes access away',
  'audit.list': 'events, with file ids and no names or bytes',
  'audit.export': 'the app\'s server only, the whole trail',
  'settings.register': 'Managed, project settings',
  'diagnostics.request': 'Managed, what happened to a request, no file',
  'auth.deviceStart': 'Managed account sign-in',
  'auth.deviceToken': 'Managed account sign-in',
  'auth.logout': 'Managed account session',
  'auth.sessions': 'Managed account sessions',
  'auth.revokeSession': 'Managed account session',
  'projects.create': 'Managed account, no file',
  'projects.list': 'Managed account, no file',
  'keys.create': 'Managed account, no file',
  'keys.list': 'Managed account, no file',
  'keys.revoke': 'Managed account, no file',
  'account.plan': 'Managed account, no file',
  'account.setSpendLimit': 'Managed account, the spend limit, no file',
  'account.usageHistory': 'Managed account, the use of past periods, no file',
  'account.requestDeletion': 'Managed account, asks for its deletion, no file',
  'projects.rename': 'Managed account, a project name, no file',
};

test('D167: every route is either asked through fileAccess (and driven here) or declared out with its reason; a new route fails until someone decides', () => {
  const routes = Object.keys(ROUTES).sort();
  const both = Object.keys(COVERED).filter((r) => r in OUT);
  assert.deepEqual(both, [], 'a route cannot be both covered and out');
  assert.deepEqual([...Object.keys(COVERED), ...Object.keys(OUT)].sort(), routes);
  for (const [route, why] of Object.entries(OUT)) assert.ok(why.length > 10, `${route}: say why`);
});

for (const [route, drive] of Object.entries(COVERED)) {
  test(`D167 ${route}: works when fileAccess allows, and answers as if the file did not exist when it refuses`, async () => {
    await drive(await world(), true);
    await drive(await world(), false);
  });
}

test('D167: a refusal, a throw, a timeout and an answer that is not === true all answer exactly what a file that does not exist answers; the app\'s reason never reaches the caller', { timeout: 20_000 }, async () => {
  const w = await world(150);
  const id = await w.upload();
  const comparable = async (r: Response) => {
    const headers: string[] = [];
    r.headers.forEach((v, k) => { if (k !== 'x-request-id' && k !== 'date') headers.push(`${k}: ${v}`); });
    return { status: r.status, body: (await r.text()).replace(/"requestId":"[^"]+"/, '"requestId":"-"'), headers: headers.sort() };
  };
  const missing = await comparable(await w.call('GET', `/files/file_01jdz3v8k5r3y8n0d6v7x1c2bf`));
  assert.equal(missing.status, 404);
  const rules: Array<[string, FileAccess]> = [
    ['false', () => false],
    ['a reason', () => ({ allow: false, reason: 'subscription cancelled for ana@example.com' })],
    ['a throw', () => { throw new Error('the rule broke'); }],
    ['a timeout', () => new Promise<boolean>((r) => setTimeout(() => r(true), 1000))],
    ['1', () => 1 as unknown as boolean],
    ['"yes"', () => 'yes' as unknown as boolean],
    ['{}', () => ({}) as unknown as boolean],
    ['{ allow: true }', () => ({ allow: true }) as unknown as boolean],
    ['a promise of false', async () => false],
  ];
  for (const [name, rule] of rules) {
    w.allow(rule);
    const got = await comparable(await w.call('GET', `/files/${id}`));
    assert.deepEqual(got, missing, `${name}: the same answer as a missing file`);
    assert.ok(!got.body.includes('subscription') && !got.body.includes('rule broke'), `${name}: no reason in the answer`);
  }
  w.allow(async () => true);
  assert.equal((await w.call('GET', `/files/${id}`)).status, 200, 'a promise of true allows');
});

test('D167: the trail records each refusal with the file and why: app_rule:<reason> cut to 200 characters, app_rule, app_rule_error, app_rule_timeout', { timeout: 20_000 }, async () => {
  const w = await world(150);
  const id = await w.upload();
  // Workspace, so the admin reading the trail sees the file's id (a private file's stays hidden from them).
  assert.equal((await w.call('PUT', `/files/${id}/access`, { access: 'workspace' })).status, 200);
  const reasons: Array<[FileAccess, string]> = [
    [() => ({ allow: false, reason: 'x'.repeat(300) }), `app_rule:${'x'.repeat(200)}`],
    [() => false, 'app_rule'],
    [() => { throw new Error('boom'); }, 'app_rule_error'],
    [() => new Promise<boolean>(() => {}), 'app_rule_timeout'],
  ];
  for (const [rule] of reasons) { w.allow(rule); assert.equal((await w.call('GET', `/files/${id}`)).status, 404); }
  w.allow(allowAll);
  const admin = { user: 'boss', workspace: 'team_x', role: 'admin' as const };
  const events = (await w.fl.audit.list({ actor: admin, limit: 50 })).events.filter((e) => e.decision === 'deny');
  assert.deepEqual(events.map((e) => e.reason).reverse(), reasons.map(([, r]) => r));
  for (const e of events) assert.equal(e.fileId, id);
});

// The deadline answers the call even when the process has nothing else to do. Its timer was unref'd, so
// on Node 22 a process whose only pending work was that call ended before the deadline, and the call never
// answered: the test above was cancelled on Node 22 when run on its own.
test('D167: a rule that never answers is cut at the deadline even when nothing else keeps the process running', { timeout: 30_000 }, () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./support/file-access-alone.ts', import.meta.url))], { encoding: 'utf8', timeout: 25_000 });
  assert.equal(r.status, 0, `the process ended with ${r.status}: ${r.stderr.slice(-400)}`);
  assert.equal(r.stdout, '404', 'the call answered as a file that does not exist (app_rule_timeout)');
});

test('D167: fileAccess is asked only after Filelayer\'s own rules allow: a user who cannot see the file never reaches it', async () => {
  const w = await world();
  const id = await w.upload();
  w.as({ user: 'eve', workspace: 'team_x', role: null });
  const before = w.asked.length;
  w.allow(allowAll);
  assert.equal((await w.call('GET', `/files/${id}`)).status, 404);
  assert.equal(w.asked.length, before, 'not asked for a user with no role');
});

test('D167: what the rule is told: the actor, the action, and the file as the app knows it, never its storage key', async () => {
  const w = await world();
  const id = await w.upload('plan.pdf');
  w.asked.length = 0;
  await w.call('GET', `/files/${id}/content`);
  const q = w.asked[0]!;
  assert.deepEqual(q.actor, { user: 'ana', workspace: 'team_x', role: 'member' });
  assert.equal(q.action, 'download');
  assert.deepEqual(Object.keys(q.file).sort(), ['access', 'contentType', 'id', 'metadata', 'name', 'uploadedBy', 'workspace']);
  assert.equal(q.file.id, id);
  assert.equal(q.file.workspace, 'team_x');
  assert.ok(!JSON.stringify(q).includes('/f/'), 'no storage key');
});

test('D167: the PDF case in a few lines: only an active subscription in team_x sees the PDF, everyone else as before; links and public with no actor are refused', async () => {
  const subscription: Record<string, string> = { ana: 'active', bob: 'cancelled' };
  const w = await world();
  w.allow(({ actor, file }) => file.contentType !== 'application/pdf' || (actor !== null && subscription[actor.user] === 'active' && actor.workspace === 'team_x'));
  const pdf = await w.upload('report.pdf');
  const txt = await w.upload('notes.txt', 'text/plain');
  for (const f of [pdf, txt]) assert.equal((await w.call('PUT', `/files/${f}/access`, { access: 'workspace' })).status, 200);
  assert.equal((await w.call('GET', `/files/${pdf}/content`)).status, 200, 'ana, active, team_x');
  w.as({ user: 'bob', workspace: 'team_x', role: 'member' });
  assert.equal((await w.call('GET', `/files/${pdf}/content`)).status, 404, 'bob, cancelled');
  assert.equal((await w.call('GET', `/files/${txt}/content`)).status, 200, 'not a PDF: as before');
  const listed = ((await (await w.call('GET', '/files')).json()) as { files: Array<{ id: string }> }).files.map((f) => f.id);
  assert.deepEqual(listed, [txt], 'bob\'s list does not name the PDF');
  w.as({ user: 'ana', workspace: 'team_x', role: 'member' });
  const link = (await (await w.call('POST', `/files/${pdf}/shares`, { expiresIn: '7d' })).json()) as { url: string };
  assert.equal((await w.call('GET', link.url)).status, 404, 'a link has no actor');
});

test('D167: a share link refused by the rule spends no download (max_downloads 1)', async () => {
  const w = await world();
  const id = await w.upload();
  const link = (await (await w.call('POST', `/files/${id}/shares`, { expiresIn: '7d', maxDownloads: 1 })).json()) as { url: string };
  w.allow(refuse);
  for (let i = 0; i < 3; i++) assert.equal((await w.call('GET', link.url)).status, 404);
  w.allow(allowAll);
  assert.equal((await w.call('GET', link.url)).status, 200, 'the one download is still there');
  assert.equal((await w.call('GET', link.url)).status, 404, 'and now it is used');
});

test('D167 files.list: refused rows are left out, the cursor is the last row read, so pages neither repeat nor skip, and a page can come back short or empty with a cursor', async () => {
  const w = await world();
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) ids.push(await w.upload(`f${i}.txt`, 'text/plain'));
  const refused = new Set([ids[3], ids[4]]);
  w.allow(({ file }) => !refused.has(file.id));
  const seen: string[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const r = await w.call('GET', `/files?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
    const page = (await r.json()) as { files: Array<{ id: string }>; nextCursor: string | null };
    sizes.push(page.files.length);
    seen.push(...page.files.map((f) => f.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, [ids[2], ids[1], ids[0]], 'every allowed file once, newest first');
  assert.equal(sizes[0], 0, 'the first page is empty, with a cursor');
});

test('D167 files.list: the rule is asked for the rows at once, so a page waits one deadline, not one per row', { timeout: 20_000 }, async () => {
  const w = await world(400);
  for (let i = 0; i < 6; i++) await w.upload(`f${i}.txt`, 'text/plain');
  w.allow(() => new Promise<boolean>((r) => setTimeout(() => r(true), 150)));
  const t = performance.now();
  const page = (await (await w.call('GET', '/files')).json()) as { files: unknown[] };
  assert.equal(page.files.length, 6);
  assert.ok(performance.now() - t < 6 * 150, `took ${Math.round(performance.now() - t)} ms`);
});

test('D167 public files: with fileAccess they are served private, no-store; without it, public, max-age=300 as before', async () => {
  const w = await world();
  const id = await w.upload('logo.png', 'image/png');
  const made = (await (await w.call('PUT', `/files/${id}/access`, { access: 'public' })).json()) as { publicUrl: string };
  assert.equal((await w.call('GET', made.publicUrl)).headers.get('cache-control'), 'private, no-store');
  const plain = filelayer({ database: new PGlite(), storage: memory(), publicUrl: APP, resolveActor: () => ({ user: 'ana', workspace: 'team_x', role: 'member' }), settings: { allowPublic: true } });
  const c = await plain.handlers.fetch(new Request(`${BASE}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json', origin: APP }, body: JSON.stringify({ name: 'logo.png', size: 3, contentType: 'image/png' }) }));
  const u = (await c.json()) as { id: string; put: { url: string; method?: string; headers: Record<string, string> } };
  const h = { ...u.put.headers }; delete h['content-length'];
  await plain.handlers.fetch(new Request(u.put.url, { method: u.put.method ?? 'PUT', headers: h, body: new Uint8Array([1, 2, 3]) }));
  const f = (await (await plain.handlers.fetch(new Request(`${BASE}/uploads/${u.id}/complete`, { method: 'POST', headers: { 'content-type': 'application/json', origin: APP }, body: '{}' }))).json()) as { id: string };
  const pub = (await (await plain.handlers.fetch(new Request(`${BASE}/files/${f.id}/access`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: APP }, body: JSON.stringify({ access: 'public' }) }))).json()) as { publicUrl: string };
  assert.equal((await plain.handlers.fetch(new Request(pub.publicUrl))).headers.get('cache-control'), 'public, max-age=300');
});

test('D167: with an API key (Managed) fileAccess is refused at the call, never ignored; a timeout outside 100..10000 and a rule that is not a function are refused too', () => {
  const resolveActor = () => null;
  assert.throws(() => filelayer({ apiKey: generateApiKey('test'), resolveActor, fileAccess: allowAll }), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument' && e.param === 'fileAccess');
  for (const t of [99, 10001, 1.5]) {
    assert.throws(() => filelayer({ database: new PGlite(), storage: memory(), resolveActor, fileAccess: allowAll, fileAccessTimeoutMs: t }), (e: unknown) => e instanceof FilelayerError && e.param === 'fileAccessTimeoutMs');
  }
  assert.throws(() => filelayer({ database: new PGlite(), storage: memory(), resolveActor, fileAccess: 'yes' as unknown as FileAccess }), (e: unknown) => e instanceof FilelayerError && e.param === 'fileAccess');
});
