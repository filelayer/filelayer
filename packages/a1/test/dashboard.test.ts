// npx filelayer dashboard: the local server's guards, one test each (design v3 signed by 06 on
// 31 Dec 2026, ops/_scratch-p/02-dashboard-design-v3.md). Against the real server on a free port and
// a stand-in account API on another. Requests go through node:http so the Host, Origin and
// Sec-Fetch-Site headers are exactly the ones each test sends.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, type AddressInfo } from 'node:net';
import { startDashboard, dashboardData, LINK_MS, IDLE_MS, LIVE_LINKS, type DashboardOptions } from '../src/build-tools/dashboard.ts';
import { keyChecksum } from '../src/keys.ts';

const dirs: string[] = [];
const servers: Array<{ close(): Promise<void> } | Server> = [];
after(async () => {
  for (const s of servers) await ('closeAllConnections' in s ? new Promise<void>((r) => { (s as Server).closeAllConnections(); (s as Server).close(() => r()); }) : (s as { close(): Promise<void> }).close());
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const body32 = 'A1b2C3d4E5f6G7h8J9k0L1m2N3p4Q5r6';
const ACCOUNT_TOKEN = `fl_acct_${body32}${keyChecksum(`fl_acct_${body32}`)}`;
const WHOLE_KEY = 'fl_live_k3P9xQ2aZZZZZZZZZZZZZZZZZZZZZZZZ000000';

/** The stand-in account API: the four reads the page needs, each with fields the page must never get. */
async function fakeApi(o: { unauthorized?: string } = {}) {
  const seen: string[] = [];
  const s = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers.authorization === `Bearer ${ACCOUNT_TOKEN}` ? 'token' : 'no token'}`);
    const op = req.url!;
    if (o.unauthorized && op.startsWith(o.unauthorized)) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { code: 'unauthenticated', message: 'expired' } })); }
    const json = (b: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (op === '/v1/account/plan') return json({ plan: 'free', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z', limits: { units: 100000, members: null, sharedUnits: 80000 }, usage: { units: 812 }, projects: [{ id: 'prj_1', usage: { units: 800 }, secret: WHOLE_KEY }], accountToken: ACCOUNT_TOKEN });
    if (op === '/v1/projects') return json({ projects: [{ id: 'prj_1', name: 'portal', region: 'eu', environment: 'live', createdAt: '2026-12-02T10:00:00Z', ownerEmail: 'ana@example.com' }] });
    if (op === '/v1/projects/prj_1/keys') return json({ keys: [{ id: 'key_1', projectId: 'prj_1', name: 'prod', environment: 'live', visible: 'k3P9xQ2a', createdAt: '2026-12-02T10:01:00Z', lastUsedAt: null, revokedAt: null, key: WHOLE_KEY, hash: 'deadbeef' }] });
    if (op === '/v1/auth/sessions') return json({ sessions: [{ id: 'ses_1', client: 'filelayer-cli', createdAt: '2026-12-02T09:55:00Z', lastUsedAt: null, expiresAt: '2027-01-30T10:00:00Z', current: true, token: ACCOUNT_TOKEN }] });
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  servers.push(s);
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, seen };
}

/** A HOME with a saved session for that API. */
function home(apiUrl: string) {
  const d = mkdtempSync(join(tmpdir(), 'fl-dash-'));
  dirs.push(d);
  mkdirSync(join(d, '.config', 'filelayer'), { recursive: true, mode: 0o700 });
  const file = join(d, '.config', 'filelayer', 'credentials');
  writeFileSync(file, JSON.stringify({ apiUrl, accountToken: ACCOUNT_TOKEN, expiresAt: '2099-01-01T00:00:00Z', account: { id: 'acc_1', email: 'ana@example.com' } }), { mode: 0o600 });
  return { env: { HOME: d }, file };
}

async function start(extra: Partial<DashboardOptions> = {}, api?: { url: string }) {
  const a = api ?? (await fakeApi());
  const h = home(a.url);
  const d = await startDashboard({ apiUrl: a.url, env: h.env, ...extra });
  servers.push(d);
  return { d, ...h, api: a };
}

/** A dashboard that should not have started is still closed at the end, so a broken guard fails instead of hanging. */
const kept = <T extends { close(): Promise<void> }>(p: Promise<T>) => p.then((d) => { servers.push(d); return d; });

interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function raw(port: number, path: string, o: { method?: string; headers?: Record<string, string> } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method: o.method ?? 'GET', setHost: false, headers: { host: `127.0.0.1:${port}`, ...o.headers } }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: b }));
    });
    r.on('error', reject);
    r.end();
  });
}
const tokenOf = (link: string) => new URL(link).hash.slice(3);
const sameOrigin = (port: number) => ({ 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${port}` });
async function sessionFor(port: number, link: string) {
  const r = await raw(port, '/session', { headers: { authorization: `Bearer ${tokenOf(link)}`, ...sameOrigin(port) } });
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body).session as string;
}
const data = (port: number, session: string, headers: Record<string, string> = {}) => raw(port, '/data', { headers: { authorization: `Bearer ${session}`, ...sameOrigin(port), ...headers } });

test('dashboard T1: it listens on 127.0.0.1 only, and not on another address of this computer', async (t) => {
  const { d } = await start();
  const other = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  if (!other) { t.skip('this computer has no other IPv4 address to try: not counted as a pass'); return; }
  const refused = await new Promise<boolean>((resolve) => {
    const s = connect({ host: other, port: d.port });
    s.once('connect', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(true));
  });
  assert.equal(refused, true, `a connection to ${other}:${d.port} was accepted`);
});

test('dashboard T2: a Host other than 127.0.0.1 and its port is 403, on every path (DNS rebinding)', async () => {
  const { d } = await start();
  for (const host of ['localhost:' + d.port, 'evil.test', `127.0.0.1:${d.port + 1}`, '127.0.0.1', `[::1]:${d.port}`]) {
    for (const path of ['/', '/dashboard.js', '/session', '/data']) {
      const r = await raw(d.port, path, { headers: { host } });
      assert.equal(r.status, 403, `${host} ${path}`);
    }
  }
  assert.equal((await raw(d.port, '/')).status, 200);
});

test('dashboard T3: another Origin or a cross-site fetch is 403 on /session and /data, even with a good session', async () => {
  const { d } = await start();
  const s = await sessionFor(d.port, d.link());
  for (const bad of [{ origin: 'https://evil.test' }, { origin: `http://127.0.0.1:${d.port + 1}` }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' }]) {
    const r = await raw(d.port, '/data', { headers: { authorization: `Bearer ${s}`, ...bad } });
    assert.equal(r.status, 403, JSON.stringify(bad));
    const t = await raw(d.port, '/session', { headers: { authorization: `Bearer ${tokenOf(d.link())}`, ...bad } });
    assert.equal(t.status, 403, `session ${JSON.stringify(bad)}`);
  }
  assert.equal((await data(d.port, s)).status, 200);
});

test('dashboard T4: a link works once, for 60 seconds, and only as it was printed', async () => {
  let clock = 1_000_000;
  const { d } = await start({ now: () => clock });
  const link = d.link();
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${d.port}/#t=[A-Za-z0-9_-]{43}$`));
  await sessionFor(d.port, link);
  assert.equal((await raw(d.port, '/session', { headers: { authorization: `Bearer ${tokenOf(link)}`, ...sameOrigin(d.port) } })).status, 403, 'second use');
  const late = d.link();
  clock += LINK_MS;
  assert.equal((await raw(d.port, '/session', { headers: { authorization: `Bearer ${tokenOf(late)}`, ...sameOrigin(d.port) } })).status, 403, 'after 60 s');
  const fresh = tokenOf(d.link());
  const altered = (fresh[0] === 'A' ? 'B' : 'A') + fresh.slice(1);
  assert.equal((await raw(d.port, '/session', { headers: { authorization: `Bearer ${altered}`, ...sameOrigin(d.port) } })).status, 403, 'altered');
  assert.equal((await raw(d.port, '/session', { headers: { authorization: `Bearer ${fresh}`, ...sameOrigin(d.port) } })).status, 200, 'the real one still works');
});

test('dashboard T5: two requests with one link at once give one session (race reached at a barrier)', async () => {
  let arrived = 0;
  let open!: () => void;
  const together = new Promise<void>((r) => (open = r));
  const { d } = await start({ arrived: async () => { if (++arrived === 2) open(); await Promise.race([together, new Promise((r) => setTimeout(r, 5000))]); } });
  const t = tokenOf(d.link());
  const ask = () => raw(d.port, '/session', { headers: { authorization: `Bearer ${t}`, ...sameOrigin(d.port) } });
  const answers = await Promise.all([ask(), ask()]);
  assert.equal(arrived, 2, 'race not reached: the two requests did not both arrive before either was checked');
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 403]);
});

test('dashboard T6: a session of one dashboard is 401 on another; two links of one dashboard give two sessions that both work', async () => {
  const api = await fakeApi();
  const one = await start({}, api);
  const two = await start({}, api);
  const s1 = await sessionFor(one.d.port, one.d.link());
  assert.equal((await data(two.d.port, s1)).status, 401);
  const s2 = await sessionFor(one.d.port, one.d.link());
  assert.notEqual(s1, s2);
  assert.equal((await data(one.d.port, s1)).status, 200);
  assert.equal((await data(one.d.port, s2)).status, 200);
});

test('dashboard T7: /data needs the session in Authorization; the link token, an invented one or none is 401; no answer sets a cookie', async () => {
  const { d } = await start();
  const link = d.link();
  const s = await sessionFor(d.port, link);
  assert.equal((await raw(d.port, '/data', { headers: sameOrigin(d.port) })).status, 401);
  assert.equal((await data(d.port, tokenOf(link))).status, 401, 'a spent link token is not a session');
  assert.equal((await data(d.port, tokenOf(d.link()))).status, 401, 'a live link token is not a session either');
  assert.equal((await data(d.port, 'x'.repeat(43))).status, 401);
  assert.equal((await raw(d.port, '/data', { headers: { cookie: `s=${s}`, ...sameOrigin(d.port) } })).status, 401, 'a cookie is never read');
  for (const r of [await raw(d.port, '/'), await raw(d.port, '/session', { headers: { authorization: `Bearer ${tokenOf(d.link())}`, ...sameOrigin(d.port) } }), await data(d.port, s), await raw(d.port, '/nope')]) {
    assert.equal(r.headers['set-cookie'], undefined);
  }
});

test('dashboard T8: every method but GET and HEAD is 405 on every path, with no Access-Control-* header', async () => {
  const { d } = await start();
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    for (const path of ['/', '/dashboard.js', '/session', '/data', '/nope']) {
      const r = await raw(d.port, path, { method, headers: { origin: 'https://evil.test', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } });
      assert.equal(r.status, 405, `${method} ${path}`);
      assert.ok(!Object.keys(r.headers).some((h) => h.startsWith('access-control-')), `${method} ${path} has an Access-Control header`);
    }
  }
});

test('dashboard T9: /data is the closed list of fields; nothing the API adds, no whole key and no account token reaches it', async () => {
  const { d } = await start();
  const r = await data(d.port, await sessionFor(d.port, d.link()));
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body), {
    plan: 'free', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z',
    limits: { units: 100000, members: null, sharedUnits: 80000 }, usage: { units: 812 },
    projects: [{ id: 'prj_1', name: 'portal', region: 'eu', environment: 'live', createdAt: '2026-12-02T10:00:00Z', usage: { units: 800 },
      keys: [{ id: 'key_1', name: 'prod', environment: 'live', visible: 'k3P9xQ2a', createdAt: '2026-12-02T10:01:00Z', lastUsedAt: null, revokedAt: null }] }],
    sessions: [{ client: 'filelayer-cli', createdAt: '2026-12-02T09:55:00Z', lastUsedAt: null, expiresAt: '2027-01-30T10:00:00Z', current: true }],
  });
  assert.doesNotMatch(r.body, /fl_(acct|live|test)_[0-9A-Za-z]{9}/);
  assert.ok(!r.body.includes(ACCOUNT_TOKEN) && !r.body.includes('ana@example.com') && !r.body.includes('deadbeef'));
});

test('dashboard T10: every answer carries the page headers, 200, 401, 403, 404 and 405 alike', async () => {
  const { d } = await start();
  const answers = [await raw(d.port, '/'), await raw(d.port, '/fonts/archivo.woff2'), await raw(d.port, '/data', { headers: sameOrigin(d.port) }), await raw(d.port, '/', { headers: { host: 'evil.test' } }), await raw(d.port, '/nope'), await raw(d.port, '/', { method: 'POST' })];
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 401, 403, 404, 405]);
  for (const a of answers) {
    assert.equal(a.headers['content-security-policy'], "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    assert.equal(a.headers['x-content-type-options'], 'nosniff');
    assert.equal(a.headers['cache-control'], 'no-store');
    assert.equal(a.headers['referrer-policy'], 'no-referrer');
    assert.equal(a.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(a.headers['cross-origin-resource-policy'], 'same-origin');
  }
});

test('dashboard T11: after logout (the credentials file gone) the open page gets 401 on its next read', async () => {
  const { d, file } = await start();
  const s = await sessionFor(d.port, d.link());
  assert.equal((await data(d.port, s)).status, 200);
  rmSync(file);
  assert.equal((await data(d.port, s)).status, 401);
});

test('dashboard T12: a 401 from any of the API calls is a 401 to the page', async () => {
  for (const op of ['/v1/account/plan', '/v1/projects', '/v1/auth/sessions']) {
    const { d } = await start({}, await fakeApi({ unauthorized: op }));
    assert.equal((await data(d.port, await sessionFor(d.port, d.link()))).status, 401, op);
  }
});

test('dashboard T13: without a session for this API it refuses before opening any port', async () => {
  const api = await fakeApi();
  const d = mkdtempSync(join(tmpdir(), 'fl-dash-'));
  dirs.push(d);
  await assert.rejects(kept(startDashboard({ apiUrl: api.url, env: { HOME: d } })), (e: any) => e?.code === 'unauthenticated');
  const h = home('https://api.other.example');
  await assert.rejects(kept(startDashboard({ apiUrl: api.url, env: h.env })), (e: any) => e?.code === 'unauthenticated', 'a session for another API is not one');
});

test('dashboard T14: it closes by itself after an hour without an authenticated request, and says so', async () => {
  let clock = 5_000_000;
  const said: string[] = [];
  const { d } = await start({ now: () => clock, print: (l) => said.push(l) });
  const s = await sessionFor(d.port, d.link());
  clock += IDLE_MS - 1;
  assert.equal(await d.checkIdle(), false);
  assert.equal((await data(d.port, s)).status, 200, 'a read counts as use');
  clock += IDLE_MS - 1;
  assert.equal(await d.checkIdle(), false);
  clock += 1;
  assert.equal(await d.checkIdle(), true);
  await d.closed;
  await assert.rejects(raw(d.port, '/'));
  assert.equal(said.length, 1);
  assert.match(said[0]!, /an hour without use/);
});

test('dashboard T15: HEAD on /session spends nothing; the GET after it still opens', async () => {
  const { d } = await start();
  const t = tokenOf(d.link());
  const head = await raw(d.port, '/session', { method: 'HEAD', headers: { authorization: `Bearer ${t}`, ...sameOrigin(d.port) } });
  assert.equal(head.status, 405);
  assert.equal((await raw(d.port, '/session', { headers: { authorization: `Bearer ${t}`, ...sameOrigin(d.port) } })).status, 200);
});

test('dashboard T16: a port in use is an error, never another port', async () => {
  const { d, env, api } = await start();
  await assert.rejects(kept(startDashboard({ apiUrl: api.url, env, port: d.port })), (e: any) => e?.code === 'EADDRINUSE');
});

test(`dashboard: at most ${LIVE_LINKS} links are alive; a new one drops the oldest`, async () => {
  const { d } = await start();
  const links = Array.from({ length: LIVE_LINKS + 1 }, () => d.link());
  assert.equal((await raw(d.port, '/session', { headers: { authorization: `Bearer ${tokenOf(links[0]!)}`, ...sameOrigin(d.port) } })).status, 403, 'the oldest is gone');
  for (const l of links.slice(1)) await sessionFor(d.port, l);
});

test('dashboard: the page files are the ones served, with their types', async () => {
  const { d } = await start();
  for (const [path, type] of [['/', 'text/html'], ['/dashboard.css', 'text/css'], ['/dashboard.js', 'text/javascript'], ['/fonts/archivo.woff2', 'font/woff2'], ['/fonts/martian-mono.woff2', 'font/woff2']] as const) {
    const r = await raw(d.port, path);
    assert.equal(r.status, 200, path);
    assert.ok(String(r.headers['content-type']).startsWith(type), path);
  }
  assert.ok(dashboardData({}, {}, new Map(), {}));
});
