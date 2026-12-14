// M4 from the terminal: filelayer login (device flow), logout, and init --managed, against the
// account stand-in. The token is never printed nor returned; the credentials file is 600 in a 700
// folder; .env is in .gitignore before the key is written to it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAccountService, type AccountService } from './support/account-service.ts';
import { accountCall, credentialsPath, ensureGitignored, login, readCredentials } from '../src/build-tools/account.ts';
import { render, run } from '../src/build-tools/cli.ts';
import { FilelayerError } from '../src/errors.ts';
import { isAccountToken, parseApiKey } from '../src/keys.ts';

let svc: AccountService;
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'fl-acct-')); dirs.push(d); return d; };
const noWait = async () => {};

before(async () => { svc = await startAccountService({ interval: 1 }); });
after(async () => { await svc.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** A person who approves on the page as soon as the CLI shows the code. */
const approver = (email: string) => (_page: string, code: string) => { setTimeout(() => svc.approve(code, email), 5); };

/** The real wait of the interval, shortened: the stand-in answers slow_down to a poll that comes too early. */
const shortWait = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 1100)));

test('M4 login: the device flow ends with the session in a 600 file inside a 700 folder; the result and the printed output carry no token', async () => {
  const home = temp();
  const env = { HOME: home };
  let shown = null as [string, string] | null;
  const out = await run('login', {}, { apiUrl: svc.url, env, sleep: shortWait, notify: (page, code) => { shown = [page, code]; approver('ana@example.com')(page, code); } });
  assert.equal(out.ok, true, JSON.stringify(out.output));
  assert.ok(shown && shown[0].includes(`code=${shown[1]}`) && /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/.test(shown[1]));
  const path = credentialsPath(env);
  assert.equal(path, join(home, '.config', 'filelayer', 'credentials'));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(home, '.config', 'filelayer')).mode & 0o777, 0o700);
  const saved = readCredentials(env)!;
  assert.ok(isAccountToken(saved.accountToken));
  assert.equal(saved.account.email, 'ana@example.com');
  const printed = render('login', out.output, false) + render('login', out.output, true);
  assert.ok(!printed.includes(saved.accountToken) && !printed.includes('fl_acct_'), 'never printed');
  assert.deepEqual(Object.keys(out.output as object).sort(), ['credentials', 'expiresAt', 'signedIn']);
});

test('M4 login: authorization_pending waits the interval; slow_down makes it slower, by what the API says', async () => {
  const waits: number[] = [];
  let polls = 0;
  const answers = [
    { status: 400, body: { error: { code: 'authorization_pending' } } },
    { status: 400, body: { error: { code: 'slow_down', details: { interval: 9 } } } },
    { status: 400, body: { error: { code: 'authorization_pending' } } },
    { status: 200, body: { accountToken: 'TOKEN', expiresAt: '2099-01-01T00:00:00Z', account: { id: 'act_x', email: 'a@b.c' } } },
  ];
  const home = temp();
  const fake = (async (url: string) => {
    if (url.endsWith('/auth/device')) return Response.json({ deviceCode: 'd'.repeat(40), userCode: 'BCDF-GHJK', verificationUri: 'https://x/device', verificationUriComplete: 'https://x/device?code=BCDF-GHJK', expiresIn: 600, interval: 5 });
    const a = answers[polls++]!;
    if (a.status === 200) {
      const { generateAccountToken } = await import('../src/keys.ts');
      return Response.json({ ...a.body, accountToken: generateAccountToken() });
    }
    return Response.json(a.body, { status: a.status });
  }) as unknown as typeof fetch;
  await login({ apiUrl: 'https://api.example', env: { HOME: home }, fetch: fake, sleep: async (ms) => { waits.push(ms); }, notify: () => {} });
  assert.deepEqual(waits, [5000, 5000, 9000, 9000]);
});

test('M4 login: a declined device, an expired code and an answer that is not an account token save nothing', async () => {
  for (const [what, act] of [['declined', (code: string) => svc.deny(code)], ['expired', null]] as const) {
    const home = temp();
    const short = await startAccountService({ interval: 1, expiresIn: what === 'expired' ? 1 : 600 });
    try {
      const out = await run('login', {}, { apiUrl: short.url, env: { HOME: home }, sleep: shortWait, notify: (_p, code) => { if (act) short.deny(code); } });
      assert.equal(out.ok, false);
      assert.equal((out.output as { error: { code: string } }).error.code, what === 'declined' ? 'access_denied' : 'expired_token');
      assert.equal(existsSync(credentialsPath({ HOME: home })), false, what);
    } finally { await short.close(); }
  }
  const home = temp();
  const fake = (async (url: string) => url.endsWith('/auth/device')
    ? Response.json({ deviceCode: 'd'.repeat(40), userCode: 'BCDF-GHJK', verificationUri: 'https://x', verificationUriComplete: 'https://x?code=BCDF-GHJK', expiresIn: 600, interval: 1 })
    : Response.json({ accountToken: 'fl_live_not_an_account_token', expiresAt: '2099-01-01T00:00:00Z', account: { id: 'act_x', email: 'a@b.c' } })) as unknown as typeof fetch;
  await assert.rejects(login({ apiUrl: 'https://api.example', env: { HOME: home }, fetch: fake, sleep: noWait, notify: () => {} }), (e: unknown) => e instanceof FilelayerError && e.code === 'internal');
  assert.equal(existsSync(credentialsPath({ HOME: home })), false);
});

test('M4: the account token travels only in Authorization, never in the URL; an account call without a session fails before the network', async () => {
  const home = temp();
  const env = { HOME: home };
  await login({ apiUrl: svc.url, env, sleep: shortWait, notify: approver('ben@example.com') });
  const { accountToken } = readCredentials(env)!;
  const before = svc.seen.length;
  await accountCall('projects.list', {}, { apiUrl: svc.url, token: accountToken });
  const after = svc.seen.slice(before);
  assert.deepEqual(after.map((s) => s.auth), ['account']);
  assert.ok(after.every((s) => !s.query.includes('fl_') && !s.path.includes('fl_')));
  let sent = 0;
  await assert.rejects(accountCall('projects.list', {}, { apiUrl: svc.url, fetch: (async () => { sent++; return new Response(); }) as unknown as typeof fetch }), (e: unknown) => e instanceof FilelayerError && e.code === 'unauthenticated' && e.details['reason'] === 'account_token_required');
  assert.equal(sent, 0);
  // Plain http only to this machine, as in the SDK: the token would travel over it.
  await assert.rejects(accountCall('projects.list', {}, { apiUrl: 'http://api.example', token: accountToken }), (e: unknown) => e instanceof FilelayerError && e.code === 'config_api_url');
});

test('M4 logout: revokes the token at the API and removes the file; the old token is refused', async () => {
  const home = temp();
  const env = { HOME: home };
  await login({ apiUrl: svc.url, env, sleep: shortWait, notify: approver('cai@example.com') });
  const { accountToken } = readCredentials(env)!;
  const out = await run('logout', {}, { apiUrl: svc.url, env });
  assert.equal(out.ok, true);
  assert.equal((out.output as { loggedOut: boolean }).loggedOut, true);
  assert.equal(existsSync(credentialsPath(env)), false);
  await assert.rejects(accountCall('projects.list', {}, { apiUrl: svc.url, token: accountToken }), (e: unknown) => e instanceof FilelayerError && e.code === 'unauthenticated');
});

function nextApp(): string {
  const cwd = temp();
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'acme-app', dependencies: { next: '15.0.0' } }));
  mkdirSync(join(cwd, 'app'));
  return cwd;
}

test('M4 init --managed --apply: signs in, creates a test project and a key, adds .env to .gitignore, writes the key to .env and never prints it', async () => {
  const home = temp();
  const cwd = nextApp();
  writeFileSync(join(cwd, '.gitignore'), 'node_modules');
  const out = await run('init', { managed: true, apply: true }, { cwd, apiUrl: svc.url, env: { HOME: home }, sleep: shortWait, notify: approver('dee@example.com') });
  assert.equal(out.ok, true, JSON.stringify(out.output));
  assert.equal(readFileSync(join(cwd, '.gitignore'), 'utf8'), 'node_modules\n.env\n');
  const env = readFileSync(join(cwd, '.env'), 'utf8');
  const key = /^FILELAYER_API_KEY=(\S+)$/m.exec(env)![1]!;
  assert.deepEqual(parseApiKey(key), { environment: 'test' }, 'a test key by default');
  assert.equal(statSync(join(cwd, '.env')).mode & 0o777, 0o600);
  const managed = (out.output as { managed: { project: { name: string; environment: string }; key: { visible: string }; gitignore: string } }).managed;
  assert.equal(managed.project.name, 'acme-app');
  assert.equal(managed.project.environment, 'test');
  assert.equal(managed.gitignore, 'added');
  assert.equal(managed.key.visible, key.slice(8, 16));
  const printed = render('init', out.output, false) + render('init', out.output, true);
  assert.ok(!printed.includes(key), 'the key is never printed');
  // The setup it writes is the Managed one.
  assert.ok(existsSync(join(cwd, 'lib', 'filelayer.ts')) || existsSync(join(cwd, 'src', 'lib', 'filelayer.ts')) || (out.output as { files: unknown[] }).files.length > 0);
});

test('M4 init --managed: a key already in .env or the environment is kept; no project is created', async () => {
  const home = temp();
  const cwd = nextApp();
  writeFileSync(join(cwd, '.env'), 'FILELAYER_API_KEY=fl_test_existing\n');
  const before = svc.seen.length;
  const out = await run('init', { managed: true, apply: true }, { cwd, apiUrl: svc.url, env: { HOME: home }, sleep: noWait, notify: () => { throw new Error('no login expected'); } });
  assert.equal(out.ok, true);
  assert.equal((out.output as { managed?: unknown }).managed, undefined);
  assert.equal(svc.seen.length, before, 'no call to the API');
  assert.equal(readFileSync(join(cwd, '.env'), 'utf8'), 'FILELAYER_API_KEY=fl_test_existing\n');
});

test('M4 init --managed: if .env cannot be listed in .gitignore, nothing is created and no key is written', async () => {
  const home = temp();
  const env = { HOME: home };
  await login({ apiUrl: svc.url, env, sleep: shortWait, notify: approver('eve@example.com') });
  const cwd = nextApp();
  mkdirSync(join(cwd, '.gitignore')); // a folder: appending to it fails
  const before = svc.keys.size;
  await assert.rejects(run('init', { managed: true, apply: true }, { cwd, apiUrl: svc.url, env, sleep: noWait, notify: () => {} }));
  assert.equal(existsSync(join(cwd, '.env')), false);
  assert.equal(svc.keys.size, before, 'no key was created');
});

test('M4: ensureGitignored keeps an existing rule and adds .env once', () => {
  for (const [text, added] of [['', true], ['.env\n', false], ['/.env', false], ['.env*\n', false], ['node_modules\n.env.local\n', true]] as const) {
    const cwd = temp();
    if (text) writeFileSync(join(cwd, '.gitignore'), text);
    assert.equal(ensureGitignored(cwd), added, JSON.stringify(text));
    assert.equal(ensureGitignored(cwd), false, 'idempotent');
  }
});
