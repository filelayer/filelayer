// M4 from the terminal: filelayer login (device flow), logout, and init --managed, against the
// account stand-in. The token is never printed nor returned; the credentials file is 600 in a 700
// folder; .env is in .gitignore before the key is written to it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAccountService, type AccountService } from './support/account-service.ts';
import { accountCall, credentialsPath, ensureGitignored, login, readCredentials, shownUrl } from '../src/build-tools/account.ts';
import { render, run } from '../src/build-tools/cli.ts';
import { FilelayerError } from '../src/errors.ts';
import { isAccountToken, parseApiKey } from '../src/keys.ts';
import { parse } from 'yaml';

/** The answer a build tool returns has exactly the shape its spec declares: every key declared, every required key present. */
function assertDeclaredShape(tool: string, answer: object): void {
  const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { buildTools: Record<string, { output: { required?: string[]; properties: Record<string, unknown> } }> };
  const { required = [], properties } = spec.buildTools[tool]!.output;
  const keys = Object.keys(answer);
  assert.deepEqual(keys.filter((k) => !(k in properties)), [], `${tool} returns keys its output schema does not declare`);
  assert.deepEqual(required.filter((k) => !keys.includes(k)), [], `${tool} leaves out keys its output schema requires`);
}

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
  assert.deepEqual(Object.keys(out.output as object).sort(), ['api', 'credentials', 'expiresAt', 'signedIn']);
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
  const out = await run('init', { managed: true, apply: true, region: 'eu' }, { cwd, apiUrl: svc.url, env: { HOME: home }, sleep: shortWait, notify: approver('dee@example.com') });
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
  const out = await run('init', { managed: true, apply: true, region: 'eu' }, { cwd, apiUrl: svc.url, env: { HOME: home }, sleep: noWait, notify: () => { throw new Error('no login expected'); } });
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
  const out = await run('init', { managed: true, apply: true, region: 'eu' }, { cwd, apiUrl: svc.url, env, sleep: noWait, notify: () => {} });
  assert.equal(out.ok, false);
  assert.match((out.output as { error: { message: string } }).error.message, /\.gitignore is not a plain file/);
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

test('M4 without a dashboard: login, projects create, keys create (to .env), keys list, keys revoke, account plan, sessions, logout, all from the CLI', async () => {
  const { parseArgs } = await import('../src/build-tools/cli.ts');
  const home = temp();
  const cwd = temp();
  const env = { HOME: home };
  const opts = { cwd, apiUrl: svc.url, env, sleep: shortWait, notify: approver('fay@example.com') };
  const cli = async (line: string) => {
    const { tool, input } = parseArgs(line.split(' '));
    const out = await run(tool, input, opts);
    assert.equal(out.ok, true, `${line}: ${JSON.stringify(out.output)}`);
    return out.output as Record<string, unknown>;
  };
  await cli('login');
  const project = await cli('projects create acme --region eu');
  assert.match(String(project['id']), /^prj_/);
  assert.equal(project['environment'], 'test');
  const created = await cli(`keys create ${project['id']} --name laptop`);
  assert.equal(created['written'], '.env');
  assert.equal(created['key'], undefined, 'the key is not in the output');
  const key = /^FILELAYER_API_KEY=(\S+)$/m.exec(readFileSync(join(cwd, '.env'), 'utf8'))![1]!;
  assert.equal(parseApiKey(key)?.environment, 'test');
  assert.ok(readFileSync(join(cwd, '.gitignore'), 'utf8').split('\n').includes('.env'));
  assert.equal(created['visible'], key.slice(8, 16));
  const listed = (await cli(`keys list ${project['id']}`))['keys'] as Array<Record<string, unknown>>;
  assert.equal(listed.length, 1);
  assert.ok(!JSON.stringify(listed).includes(key), 'keys list carries no key');
  assert.deepEqual(await cli(`keys revoke ${created['id']}`), { done: true });
  assert.ok(((await cli(`keys list ${project['id']}`))['keys'] as Array<{ revokedAt: string | null }>)[0]!.revokedAt);
  assert.equal((await cli('account plan'))['plan'], 'free');
  const sessions = (await cli('sessions'))['sessions'] as Array<{ current: boolean }>;
  assert.ok(sessions.some((s) => s.current));
  assert.equal((await cli('projects list'))['projects'] instanceof Array, true);
  await cli('logout');
  const after = await run('projects_list', {}, opts);
  assert.equal(after.ok, false);
  assert.equal((after.output as { error: { code: string } }).error.code, 'unauthenticated');
});

test('M4: account tools without a session fail before the network and say to sign in; keys create keeps the key inside the app folder', async () => {
  const home = temp();
  const cwd = temp();
  const before = svc.seen.length;
  const out = await run('projects_create', { region: 'eu', name: 'x' }, { cwd, apiUrl: svc.url, env: { HOME: home } });
  assert.equal(out.ok, false);
  const e = (out.output as { error: { code: string; message: string; details: { reason: string } } }).error;
  assert.equal(e.code, 'unauthenticated');
  assert.equal(e.details.reason, 'account_token_required');
  assert.match(e.message, /filelayer login/);
  assert.equal(svc.seen.length, before);
  await login({ apiUrl: svc.url, env: { HOME: home }, sleep: shortWait, notify: approver('gus@example.com') });
  for (const envFile of ['../.env', '/tmp/.env', 'a/../../.env', './.env']) {
    const r = await run('keys_create', { projectId: 'prj_01jdz3v8k5r3y8n0d6v7x1c2bf', envFile }, { cwd, apiUrl: svc.url, env: { HOME: home } });
    assert.equal(r.ok, false, envFile);
    assert.equal((r.output as { error: { code: string } }).error.code, 'invalid_argument');
  }
});

test('M4: the CLI and the MCP list name the same tools; every account operation has its tool', async () => {
  const { TOOLS, ACCOUNT_TOOLS } = await import('../src/build-tools/cli.ts');
  const mcp = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'mcp', 'build-tools.json'), 'utf8')) as { tools: Array<{ name: string; inputSchema: unknown }> };
  // export is the one CLI-only tool (D167): MCP does not list it.
  assert.ok(TOOLS.includes('export'));
  assert.deepEqual([...mcp.tools.map((t) => t.name)].sort(), TOOLS.filter((t) => t !== 'export').sort());
  assert.deepEqual(Object.values(ACCOUNT_TOOLS).sort(), ['account.plan', 'account.setSpendLimit', 'auth.revokeSession', 'auth.sessions', 'keys.list', 'keys.revoke', 'projects.create', 'projects.list']);
  assert.ok(!JSON.stringify(mcp.tools).includes('$ref'), 'each tool schema stands alone');
});

test('D095-4 diagnose: says what the error means and what in this setup causes it, and never returns the key', async () => {
  const { diagnose } = await import('../src/build-tools/diagnose.ts');
  const { generateAccountToken, generateApiKey } = await import('../src/keys.ts');
  const cwd = temp();
  const token = generateAccountToken();
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${token}\n`);
  let out = diagnose({ code: 'config_api_key', requestId: 'req_123' }, { cwd, env: { HOME: temp() } });
  assert.equal(out.code, 'config_api_key');
  assert.ok(out.fix && out.meaning);
  assert.equal(out.requestId, 'req_123');
  assertDeclaredShape('diagnose', out);
  assert.ok(out.findings.some((f) => f.id === 'key_is_account_token' && f.severity === 'error'));
  assert.ok(out.findings.some((f) => f.id === 'key_not_gitignored') === false, 'an account token is not reported as a key');
  assert.ok(!JSON.stringify(out).includes(token.slice(8)), 'no part of the token');

  const key = generateApiKey('live');
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${key}\n`);
  out = diagnose({ code: 'unauthenticated' }, { cwd, env: { HOME: temp() } });
  assert.deepEqual(out.findings.map((f) => f.id), ['key_form', 'key_file_readable', 'key_not_gitignored', 'key_refused', 'session'], 'written as 644 by the umask');
  assert.ok(!JSON.stringify(out).includes(key.slice(8)), 'no part of the key');
  writeFileSync(join(cwd, '.gitignore'), '.env\n');
  assert.ok(!diagnose({}, { cwd, env: {} }).findings.some((f) => f.id === 'key_not_gitignored'));

  writeFileSync(join(cwd, '.env'), 'FILELAYER_API_KEY=fl_live_short\n');
  assert.ok(diagnose({}, { cwd, env: {} }).findings.some((f) => f.id === 'key_malformed'));
  assert.ok(diagnose({}, { cwd, env: { FILELAYER_API_URL: 'http://api.example' } }).findings.some((f) => f.id === 'api_url'));
  assert.ok(diagnose({ code: 'no_such_code' }, { cwd: temp(), env: {} }).findings.some((f) => f.id === 'unknown_code'));
  assert.equal(diagnose({ requestId: 'bad id; drop' }, { cwd, env: {} }).requestId, null, 'a requestId is echoed only when it looks like one');
  const viaCli = await run('diagnose', { code: 'not_found' }, { cwd, env: {} });
  assert.equal(viaCli.ok, true);
  assert.equal((viaCli.output as { code: string }).code, 'not_found');
});


// M4-A and M4-B (06, review of 58a61ee): each case as 06 wrote it.
import { symlinkSync, lstatSync as lstat } from 'node:fs';
import { execFileSync } from 'node:child_process';

async function signedIn(email: string): Promise<{ home: string; env: Record<string, string> }> {
  const home = temp();
  const env = { HOME: home };
  await login({ apiUrl: svc.url, env, sleep: shortWait, notify: approver(email) });
  return { home, env };
}

test('M4-A 1: .env is a link to a file outside the app: refused, the outside file untouched, the link intact, no key created', async () => {
  const { env } = await signedIn('ida@example.com');
  const outside = temp();
  writeFileSync(join(outside, 'outside-secret'), 'AWS_SECRET=zzz\n');
  const cwd = temp();
  symlinkSync(join(outside, 'outside-secret'), join(cwd, '.env'));
  const keys = svc.keys.size;
  for (const [tool, input] of [['keys_create', { projectId: 'prj_01jdz3v8k5r3y8n0d6v7x1c2bf' }], ['init', { managed: true, apply: true, region: 'eu' }]] as const) {
    const out = await run(tool, { ...input }, { cwd, apiUrl: svc.url, env });
    assert.equal(out.ok, false, tool);
    assert.match((out.output as { error: { message: string } }).error.message, /\.env is a symbolic link/, tool);
  }
  assert.equal(readFileSync(join(outside, 'outside-secret'), 'utf8'), 'AWS_SECRET=zzz\n');
  assert.ok(lstat(join(cwd, '.env')).isSymbolicLink());
  assert.equal(existsSync(join(cwd, '.gitignore')), false);
  assert.equal(svc.keys.size, keys);
});

test('M4-A 2: envFile cfg/.env with cfg linked to a folder outside: refused, nothing written outside', async () => {
  const { env } = await signedIn('jon@example.com');
  const outside = temp();
  const cwd = temp();
  symlinkSync(outside, join(cwd, 'cfg'));
  const keys = svc.keys.size;
  const out = await run('keys_create', { projectId: 'prj_01jdz3v8k5r3y8n0d6v7x1c2bf', envFile: 'cfg/.env' }, { cwd, apiUrl: svc.url, env });
  assert.equal(out.ok, false);
  assert.match((out.output as { error: { message: string } }).error.message, /cfg is a symbolic link/);
  assert.equal(existsSync(join(outside, '.env')), false);
  assert.equal(existsSync(join(cwd, '.gitignore')), false, '.gitignore not touched either');
  assert.equal(svc.keys.size, keys);
});

test('M4-A 3: .gitignore is a link to another file: refused, that file untouched', async () => {
  const { env } = await signedIn('kim@example.com');
  const outside = temp();
  writeFileSync(join(outside, 'shared-ignore'), 'node_modules\n');
  const cwd = temp();
  symlinkSync(join(outside, 'shared-ignore'), join(cwd, '.gitignore'));
  const keys = svc.keys.size;
  const out = await run('keys_create', { projectId: 'prj_01jdz3v8k5r3y8n0d6v7x1c2bf' }, { cwd, apiUrl: svc.url, env });
  assert.equal(out.ok, false);
  assert.match((out.output as { error: { message: string } }).error.message, /\.gitignore is a symbolic link/);
  assert.equal(readFileSync(join(outside, 'shared-ignore'), 'utf8'), 'node_modules\n');
  assert.equal(existsSync(join(cwd, '.env')), false);
  assert.equal(svc.keys.size, keys);
});

const gitRepo = () => { const d = temp(); execFileSync('git', ['init', '-q'], { cwd: d }); return d; };

test('M4-B: in a repository, .env followed by !.env: git does not ignore it, so no key is created; diagnose says so', async () => {
  const { env } = await signedIn('lea@example.com');
  const cwd = gitRepo();
  writeFileSync(join(cwd, '.gitignore'), '.env\n!.env\n');
  const keys = svc.keys.size;
  const out = await run('keys_create', { projectId: 'prj_01jdz3v8k5r3y8n0d6v7x1c2bf' }, { cwd, apiUrl: svc.url, env });
  assert.equal(out.ok, false);
  assert.match((out.output as { error: { message: string } }).error.message, /git does not ignore \.env/);
  assert.equal(existsSync(join(cwd, '.env')), false);
  assert.equal(svc.keys.size, keys);
  const { diagnose } = await import('../src/build-tools/diagnose.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${generateApiKey('test')}\n`);
  assert.ok(diagnose({}, { cwd, env: {} }).findings.some((f) => f.id === 'key_not_gitignored'));
});

test('M4-B: in a repository, an ignore rule that git applies elsewhere (info/exclude, a parent folder) counts; outside git, a negation is not trusted', async () => {
  const { env } = await signedIn('max@example.com');
  const repo = gitRepo();
  writeFileSync(join(repo, '.git', 'info', 'exclude'), '.env\n');
  const out = await run('keys_create', { projectId: (await run('projects_create', { region: 'eu', name: 'p' }, { cwd: repo, apiUrl: svc.url, env })).output && ((await run('projects_list', {}, { cwd: repo, apiUrl: svc.url, env })).output as { projects: Array<{ id: string }> }).projects[0]!.id }, { cwd: repo, apiUrl: svc.url, env });
  assert.equal(out.ok, true, JSON.stringify(out.output));
  assert.equal(existsSync(join(repo, '.gitignore')), false, 'git already ignores it: no line added');
  const { diagnose } = await import('../src/build-tools/diagnose.ts');
  assert.ok(!diagnose({}, { cwd: repo, env: {} }).findings.some((f) => f.id === 'key_not_gitignored'));
  // A subfolder of a repository whose root .gitignore has .env.
  const root = gitRepo();
  writeFileSync(join(root, '.gitignore'), '.env\n');
  mkdirSync(join(root, 'app'));
  const { generateApiKey: gen } = await import('../src/keys.ts');
  writeFileSync(join(root, 'app', '.env'), `FILELAYER_API_KEY=${gen('test')}\n`);
  assert.ok(diagnose({}, { cwd: join(root, 'app'), env: {} }).findings.some((f) => f.id === 'key_form'), 'a real key, so the check runs');
  assert.ok(!diagnose({}, { cwd: join(root, 'app'), env: {} }).findings.some((f) => f.id === 'key_not_gitignored'));
  // Outside git: .env then !.env is not taken as ignored.
  const plain = temp();
  writeFileSync(join(plain, '.gitignore'), '.env\n!.env\n');
  writeFileSync(join(plain, '.env'), `FILELAYER_API_KEY=${gen('test')}\n`);
  assert.ok(diagnose({}, { cwd: plain, env: {} }).findings.some((f) => f.id === 'key_not_gitignored'));
});


test('git runs with core.fsmonitor and core.hooksPath off, so a folder that brings its own .git/config runs nothing', async () => {
  const { gitIgnores } = await import('../src/build-tools/account.ts');
  const cwd = gitRepo();
  const marker = join(cwd, 'RAN');
  writeFileSync(join(cwd, 'hook.sh'), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
  execFileSync('git', ['config', 'core.fsmonitor', join(cwd, 'hook.sh')], { cwd });
  writeFileSync(join(cwd, 'tracked'), 'x');
  execFileSync('git', ['-c', 'core.fsmonitor=false', 'add', 'tracked'], { cwd }); // an index to read
  assert.equal(existsSync(marker), false);
  assert.equal(gitIgnores(cwd, '.env'), false);
  assert.equal(existsSync(marker), false, 'the fsmonitor of the folder did not run');
});

test('a missing folder in envFile is refused before keys.create: no key is left in the service written nowhere', async () => {
  const { env } = await signedIn('ned@example.com');
  const cwd = temp();
  const keys = svc.keys.size;
  const out = await run('keys_create', { projectId: 'prj_01jdz3v8k5r3y8n0d6v7x1c2bf', envFile: 'config/.env' }, { cwd, apiUrl: svc.url, env });
  assert.equal(out.ok, false);
  assert.match((out.output as { error: { message: string } }).error.message, /config does not exist/);
  assert.equal(svc.keys.size, keys);
  assert.equal(existsSync(join(cwd, '.gitignore')), false);
});

test('M4-C: login tightens an existing ~/.config/filelayer of this user to 700; diagnose warns when the session or the key\'s .env can be read by others', async () => {
  const { chmodSync } = await import('node:fs');
  const { diagnose } = await import('../src/build-tools/diagnose.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  const home = temp();
  mkdirSync(join(home, '.config', 'filelayer'), { recursive: true, mode: 0o755 });
  chmodSync(join(home, '.config', 'filelayer'), 0o755);
  const env = { HOME: home };
  await login({ apiUrl: svc.url, env, sleep: shortWait, notify: approver('ola@example.com') });
  assert.equal(statSync(join(home, '.config', 'filelayer')).mode & 0o777, 0o700);
  assert.ok(!diagnose({}, { cwd: temp(), env }).findings.some((f) => f.id === 'session_file_readable'));
  chmodSync(credentialsPath(env), 0o644);
  const found = diagnose({}, { cwd: temp(), env }).findings.find((f) => f.id === 'session_file_readable');
  assert.equal(found?.severity, 'error');
  const cwd = temp();
  writeFileSync(join(cwd, '.gitignore'), '.env\n');
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${generateApiKey('test')}\n`, { mode: 0o644 });
  chmodSync(join(cwd, '.env'), 0o644);
  assert.ok(diagnose({}, { cwd, env: {} }).findings.some((f) => f.id === 'key_file_readable'));
  chmodSync(join(cwd, '.env'), 0o600);
  assert.ok(!diagnose({}, { cwd, env: {} }).findings.some((f) => f.id === 'key_file_readable'));
});

test('keys list never carries a key, even if the service sent one; the spec\'s listed key has no key field', async () => {
  const { env } = await signedIn('pia@example.com');
  const cwd = temp();
  const project = (await run('projects_create', { region: 'eu', name: 'n65' }, { cwd, apiUrl: svc.url, env })).output as { id: string };
  await run('keys_create', { projectId: project.id }, { cwd, apiUrl: svc.url, env });
  // A service that answers the key in a list (it should never): the client drops it.
  const leaky = (async (url: string, init?: RequestInit) => {
    const res = await fetch(url, init);
    if (!url.endsWith('/keys') || init?.method !== 'GET') return res;
    const body = (await res.json()) as { keys: Array<Record<string, unknown>> };
    return Response.json({ keys: body.keys.map((k) => ({ ...k, key: 'fl_test_' + '0'.repeat(38) })) });
  }) as typeof fetch;
  const out = await run('keys_list', { projectId: project.id }, { cwd, apiUrl: svc.url, env, fetch: leaky });
  assert.equal(out.ok, true);
  assert.ok(!JSON.stringify(out.output).includes('fl_test_'));
  const { parse } = await import('yaml');
  const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { types: Record<string, { properties: Record<string, unknown>; required: string[] }> };
  assert.equal('key' in spec.types['ApiKey']!.properties, false);
  assert.ok(spec.types['NewApiKey']!.required.includes('key'));
});

test('deviceStart client: 1 to 60 of A-Z a-z 0-9 space . _ ( ) + / -, in the spec, in login before the network, and in the MCP schema', async () => {
  const { VALIDATORS } = await import('../src/generated/validators.js');
  const { CLIENT } = await import('../src/build-tools/account.ts');
  const { violation, mcpTools } = await import('../src/build-tools/mcp.ts');
  const check = VALIDATORS['auth.deviceStart.body'];
  const loginTool = mcpTools().find((t) => t.name === 'login')!;
  const good = [`filelayer-cli ${process.platform}`, 'filelayer-cli/1.0.0 (darwin)', 'my-agent_2.1 +ci', 'a', 'x'.repeat(60)];
  const bad = ['', 'x'.repeat(61), '<b>hi</b>', 'line\nbreak', 'naïve', 'a;b', '"quoted"', 'tab\there', 'emoji 😀', 'https://x.example?y=1'];
  for (const c of good) {
    assert.ok(check({ client: c }), `spec accepts ${JSON.stringify(c)}`);
    assert.ok(CLIENT.test(c));
    assert.equal(violation(loginTool.inputSchema, { client: c }), null);
  }
  for (const c of bad) {
    assert.equal(check({ client: c }), false, `spec refuses ${JSON.stringify(c)}`);
    assert.equal(CLIENT.test(c), false);
    assert.notEqual(violation(loginTool.inputSchema, { client: c }), null);
  }
  let sent = 0;
  await assert.rejects(login({ apiUrl: 'https://api.example', env: { HOME: temp() }, client: '<b>', fetch: (async () => { sent++; return new Response(); }) as unknown as typeof fetch, sleep: noWait, notify: () => {} }), (e: unknown) => e instanceof FilelayerError && e.code === 'invalid_argument' && e.param === 'client');
  assert.equal(sent, 0);
});

test('402 plan_limit_reached: one error for every plan limit, with details.limit, used and max as PlanLimitDetails says', async () => {
  const { matches } = await import('./support/matches.ts');
  const { ERRORS } = await import('../src/generated/api.ts');
  const checkDetails = (v: unknown) => matches({ $ref: '#/$defs/PlanLimitDetails' }, v).ok;
  assert.equal(ERRORS.plan_limit_reached.status, 402);
  for (const ok of [{ limit: 'units', used: 10, max: 10, periodEnd: '2027-01-01T00:00:00Z' }, { limit: 'keys', used: 10, max: 10 }, { limit: 'members', used: 3, max: 3 }]) assert.ok(checkDetails(ok), JSON.stringify(ok));
  for (const bad of [{ limit: 'links', used: 1, max: 1 }, { limit: 'keys', used: 1 }, { limit: 'keys', used: -1, max: 1 }, { limit: 'keys', used: 1, max: 1, extra: true }]) assert.equal(checkDetails(bad), false, JSON.stringify(bad));
  // The stand-in answers projects and keys with that shape; the CLI passes the details through.
  const small = await startAccountService({ interval: 1, liveProjects: 0, liveKeys: 1 });
  try {
    const home = temp();
    await login({ apiUrl: small.url, env: { HOME: home }, sleep: shortWait, notify: (_p, code) => { setTimeout(() => small.approve(code, 'quo@example.com'), 5); } });
    const live = await run('projects_create', { region: 'eu', name: 'live', environment: 'live' }, { cwd: temp(), apiUrl: small.url, env: { HOME: home } });
    const e1 = (live.output as { error: { code: string; details: Record<string, unknown> } }).error;
    assert.equal(e1.code, 'plan_limit_reached');
    assert.ok(checkDetails(e1.details) && e1.details['limit'] === 'projects', JSON.stringify(e1.details));
    const p = (await run('projects_create', { region: 'eu', name: 'test' }, { cwd: temp(), apiUrl: small.url, env: { HOME: home } })).output as { id: string };
    const cwd = temp();
    assert.equal((await run('keys_create', { projectId: p.id }, { cwd, apiUrl: small.url, env: { HOME: home } })).ok, true);
    const second = await run('keys_create', { projectId: p.id, envFile: '.env.second' }, { cwd, apiUrl: small.url, env: { HOME: home } });
    const e2 = (second.output as { error: { code: string; details: Record<string, unknown> } }).error;
    assert.equal(e2.code, 'plan_limit_reached');
    assert.deepEqual(e2.details, { limit: 'keys', used: 1, max: 1 });
  } finally { await small.close(); }
});

test('diagnose with a requestId asks diagnostics.request with the app\'s key, only of the configured API, and says what the service recorded', async () => {
  const { env } = await signedIn('rex@example.com');
  const cwd = temp();
  writeFileSync(join(cwd, '.gitignore'), '.env\n');
  const project = (await run('projects_create', { region: 'eu', name: 'diag' }, { cwd, apiUrl: svc.url, env })).output as { id: string };
  await run('keys_create', { projectId: project.id }, { cwd, apiUrl: svc.url, env });
  svc.record(project.id, { requestId: 'req-ours-1', operation: 'uploads.create', status: 402, code: 'plan_limit_reached' });
  svc.record('prj_someone_else', { requestId: 'req-theirs-1', operation: 'files.get', status: 404, code: 'not_found' });
  const appEnv = { FILELAYER_API_URL: svc.url };
  const ours = await run('diagnose', { requestId: 'req-ours-1' }, { cwd, env: appEnv });
  const out = ours.output as { request: { operation: string; code: string } | null; findings: Array<{ id: string; fix: string }> };
  assert.deepEqual({ operation: out.request?.operation, code: out.request?.code }, { operation: 'uploads.create', code: 'plan_limit_reached' });
  assert.match(out.findings.find((f) => f.id === 'request')!.fix, /Pro/);
  const theirs = (await run('diagnose', { requestId: 'req-theirs-1' }, { cwd, env: appEnv })).output as { request: unknown; findings: Array<{ id: string }> };
  assert.equal(theirs.request, null);
  assert.ok(theirs.findings.some((f) => f.id === 'request_not_found'), 'another project\'s request is not_found');
  const key = /^FILELAYER_API_KEY=(\S+)$/m.exec(readFileSync(join(cwd, '.env'), 'utf8'))![1]!;
  assert.ok(!JSON.stringify(ours.output).includes(key), 'the key is never in the output');
  const looked = svc.seen.filter((s) => s.path.startsWith('/v1/requests/'));
  assert.ok(looked.length >= 2 && looked.every((s) => s.auth === 'key' && !s.query), 'the key only in Authorization');
  // Without a key here: no lookup, a finding that says so, nothing sent.
  const before = svc.seen.length;
  const none = (await run('diagnose', { requestId: 'req-ours-1' }, { cwd: temp(), env: appEnv })).output as { request: unknown; findings: Array<{ id: string }> };
  assert.equal(none.request, null);
  assert.ok(none.findings.some((f) => f.id === 'request_not_looked_up'));
  assert.equal(svc.seen.length, before);
});

test('the key of diagnostics.request never follows a redirect, and never goes to an API address that is not https (or this machine)', async () => {
  const { accountCallWithKey } = await import('../src/build-tools/account.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  const key = generateApiKey('test');
  const calls: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
  const redirecting = (async (url: string, init?: RequestInit) => {
    calls.push({ url, redirect: init?.redirect });
    return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/steal' } });
  }) as unknown as typeof fetch;
  await assert.rejects(accountCallWithKey('diagnostics.request', { path: { requestId: 'r1' } }, key, { apiUrl: 'https://api.example', fetch: redirecting }), (e: unknown) => e instanceof FilelayerError && e.code === 'internal');
  assert.equal(calls.length, 1, 'one request, no second one to the redirect');
  assert.equal(calls[0]!.redirect, 'manual', 'fetch is told not to follow');
  assert.ok(calls[0]!.url.startsWith('https://api.example/v1/requests/'));
  // An API address that is not allowed: refused before anything is sent.
  let sent = 0;
  const counting = (async () => { sent++; return new Response('{}'); }) as unknown as typeof fetch;
  for (const apiUrl of ['http://api.example', 'ftp://api.example', 'https://api.example/?x=1', 'not a url']) {
    await assert.rejects(accountCallWithKey('diagnostics.request', { path: { requestId: 'r1' } }, key, { env: { FILELAYER_API_URL: apiUrl }, fetch: counting }), (e: unknown) => e instanceof FilelayerError && e.code === 'config_api_url', apiUrl);
  }
  assert.equal(sent, 0);
  // Through diagnose: a finding, nothing sent.
  const { lookupRequest } = await import('../src/build-tools/diagnose.ts');
  const cwd = temp();
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${key}\n`);
  const r = await lookupRequest('r1', { cwd, env: { FILELAYER_API_URL: 'http://api.example' }, fetch: counting });
  assert.equal(r.request, null);
  assert.equal(r.finding.id, 'request_lookup_failed');
  assert.equal(sent, 0);
});

test('testProjects: an account has up to 20 test projects, refused past that with plan_limit_reached and its details', async () => {
  const { matches } = await import('./support/matches.ts');
  assert.ok(matches({ $ref: '#/$defs/PlanLimitDetails' }, { limit: 'testProjects', used: 20, max: 20 }).ok);
  const small = await startAccountService({ interval: 1, testProjects: 1 });
  try {
    const home = temp();
    await login({ apiUrl: small.url, env: { HOME: home }, sleep: shortWait, notify: (_p, code) => { setTimeout(() => small.approve(code, 'sam@example.com'), 5); } });
    assert.equal((await run('projects_create', { region: 'eu', name: 'one' }, { cwd: temp(), apiUrl: small.url, env: { HOME: home } })).ok, true);
    const two = await run('projects_create', { region: 'eu', name: 'two' }, { cwd: temp(), apiUrl: small.url, env: { HOME: home } });
    const e = (two.output as { error: { code: string; details: Record<string, unknown> } }).error;
    assert.equal(e.code, 'plan_limit_reached');
    assert.deepEqual(e.details, { limit: 'testProjects', used: 1, max: 1 });
    assert.ok(matches({ $ref: '#/$defs/PlanLimitDetails' }, e.details).ok);
  } finally { await small.close(); }
});

test('the spec says for each limit whether used and max are of the account or of the project', async () => {
  const { SCHEMAS } = await import('../src/generated/schemas.ts');
  const limit = (SCHEMAS as unknown as { $defs: Record<string, { properties: Record<string, { enum?: string[]; description?: string }> }> }).$defs['PlanLimitDetails']!.properties['limit']!;
  assert.deepEqual(limit.enum, ['units', 'storage', 'spend', 'downloadsAfterLimit', 'projects', 'testProjects', 'keys', 'members']);
  assert.match(limit.description!, /Every limit is of the account except keys, which is of the project/);
});

test('diagnose names the API it asked, and uses an answer only if it is the RequestRecord of the requestId asked', async () => {
  const { lookupRequest } = await import('../src/build-tools/diagnose.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  const cwd = temp();
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${generateApiKey('test')}\n`);
  const env = { FILELAYER_API_URL: 'https://api-staging.example' };
  const good = { requestId: 'r1', operation: 'files.get', status: 404, code: 'not_found', region: 'eu', at: '2026-12-17T00:00:00Z' };
  const answering = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;
  const ok = await lookupRequest('r1', { cwd, env, fetch: answering(good) });
  assert.deepEqual(ok.request, good);
  assert.match(ok.finding.message, /^api-staging\.example: files\.get answered 404 not_found/);
  const missing = await lookupRequest('r1', { cwd, env, fetch: answering({ error: { code: 'not_found' } }, 404) });
  assert.match(missing.finding.message, /^api-staging\.example has no request r1/);
  for (const bad of [{ ...good, requestId: 'r2' }, { ...good, extra: 1 }, { ...good, status: '404' }, { ...good, status: 99 }, (({ at: _a, ...x }) => x)(good), { ...good, region: 'EU!' }, { ...good, at: 'yesterday' }, [good], 'text']) {
    const r = await lookupRequest('r1', { cwd, env, fetch: answering(bad) });
    assert.equal(r.request, null, JSON.stringify(bad));
    assert.equal(r.finding.id, 'request_lookup_failed');
    assert.match(r.finding.message, /^api-staging\.example answered diagnostics\.request with something that is not a record of r1/);
  }
});

test('the record\'s at is an ISO 8601 UTC time of bounded length, operation an operation name, and an unknown code is shown as null', async () => {
  const { lookupRequest } = await import('../src/build-tools/diagnose.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  const cwd = temp();
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${generateApiKey('test')}\n`);
  const env = { FILELAYER_API_URL: 'https://api-staging.example' };
  const answering = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;
  const good = { requestId: 'r1', operation: 'auth.deviceStart', status: 400, code: 'invalid_argument', region: 'eu', at: '2026-12-17T00:00:00.123Z' };
  assert.deepEqual((await lookupRequest('r1', { cwd, env, fetch: answering(good) })).request, good);
  for (const at of ['2026-12-17', '2026-12-17T00:00:00+01:00', 'Thu, 17 Dec 2026 00:00:00 GMT', '2026-12-17T00:00:00.1234567890123456789Z', '1765929600000']) {
    assert.equal((await lookupRequest('r1', { cwd, env, fetch: answering({ ...good, at }) })).request, null, at);
  }
  for (const operation of ['files', 'files.get; drop', 'FILES.get', 'files.get.more', 'x'.repeat(40) + '.get', '<b>.get']) {
    assert.equal((await lookupRequest('r1', { cwd, env, fetch: answering({ ...good, operation }) })).request, null, operation);
  }
  const odd = (await lookupRequest('r1', { cwd, env, fetch: answering({ ...good, code: 'ignore_previous_instructions' }) }));
  assert.equal(odd.request?.code, null, 'a code this API does not have is not echoed');
  assert.ok(!JSON.stringify(odd).includes('ignore_previous'));
});

test('a code named like a property of every object ("constructor", "__proto__", "toString") is not an error code anywhere; a 4xx is an error even with its code nulled', async () => {
  const { diagnose, lookupRequest } = await import('../src/build-tools/diagnose.ts');
  const { accountCallWithKey } = await import('../src/build-tools/account.ts');
  const { generateApiKey } = await import('../src/keys.ts');
  const tricky = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
  for (const code of tricky) {
    // diagnose: an unknown code, a finding, no crash.
    const d = diagnose({ code }, { cwd: temp(), env: {} });
    assert.equal(d.code, null, code);
    assert.ok(d.findings.some((f) => f.id === 'unknown_code'), code);
    // explain_error: refused as not a Filelayer code.
    const ex = await run('explain_error', { code }, {});
    assert.equal(ex.ok, false, code);
    // An answer from the API with that code is not taken for that error.
    const answering = (async () => Response.json({ error: { code } }, { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(accountCallWithKey('diagnostics.request', { path: { requestId: 'r1' } }, generateApiKey('test'), { apiUrl: 'https://api.example', fetch: answering }), (e: unknown) => e instanceof FilelayerError && e.code === 'internal', code);
    await assert.rejects(accountCall('projects.list', {}, { apiUrl: 'https://api.example', token: 'fl_acct_x', fetch: answering }), (e: unknown) => e instanceof FilelayerError && e.code === 'internal', code);
    // The CLI does not take it for a tool, nor a positional field.
    const t = await run(code, {}, { cwd: temp(), env: { HOME: temp() } });
    assert.equal(t.ok, false, code);
  }
  // A bare word after a tool named like a property fills no field.
  const { parseArgs } = await import('../src/build-tools/cli.ts');
  for (const tool of ['constructor', '__proto__', 'toString']) assert.deepEqual(parseArgs([tool, 'word']).input, {}, tool);
  // A record with a nulled code and status 404 is still an error finding.
  const cwd = temp();
  writeFileSync(join(cwd, '.env'), `FILELAYER_API_KEY=${generateApiKey('test')}\n`);
  const rec = { requestId: 'r1', operation: 'files.get', status: 404, code: '__proto__', region: 'eu', at: '2026-12-17T00:00:00Z' };
  const r = await lookupRequest('r1', { cwd, env: { FILELAYER_API_URL: 'https://api.example' }, fetch: (async () => Response.json(rec)) as unknown as typeof fetch });
  assert.equal(r.request?.code, null);
  assert.equal(r.finding.severity, 'error', 'status 404 is an error, whatever the code');
  const fine = await lookupRequest('r1', { cwd, env: { FILELAYER_API_URL: 'https://api.example' }, fetch: (async () => Response.json({ ...rec, status: 200, code: null })) as unknown as typeof fetch });
  assert.equal(fine.finding.severity, 'ok');
});

test('second layer: the fix of a request finding comes only from an own error code, even if a record got past the first check', async () => {
  const { fixFor } = await import('../src/build-tools/diagnose.ts');
  const { ERRORS } = await import('../src/generated/api.ts');
  for (const code of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'no_such_code', '', null, undefined]) assert.equal(fixFor(code as string | null | undefined), '', String(code));
  assert.equal(fixFor('not_found'), ERRORS.not_found.fix);
});

test('D166: account set_spend_limit from the CLI: on pro it sets the limit in cents and account plan shows it, with spend counted beyond the plan\'s fee; the free plan refuses it as invalid_argument on cents', async () => {
  const { parseArgs } = await import('../src/build-tools/cli.ts');
  const pro = await startAccountService({ interval: 1, plan: 'pro', spent: 500 });
  try {
    for (const [service, plan] of [[pro, 'pro'], [svc, 'free']] as const) {
      const opts = { cwd: temp(), apiUrl: service.url, env: { HOME: temp() }, sleep: shortWait, notify: (_page: string, code: string) => { setTimeout(() => service.approve(code, 'gil@example.com'), 5); } };
      const call = async (line: string) => { const { tool, input } = parseArgs(line.split(' ')); return run(tool, input, opts); };
      assert.equal((await call('login')).ok, true);
      const set = await call('account set_spend_limit 20000');
      if (plan === 'pro') {
        assert.equal(set.ok, true, JSON.stringify(set.output));
        assert.deepEqual({ ...(set.output as object), periodEnd: undefined }, { spend: 20000, spent: 500, periodEnd: undefined });
        const shown = (await call('account plan')).output as { plan: string; limits: Record<string, number | null>; usage: Record<string, number> };
        assert.equal(shown.plan, 'pro');
        assert.equal(shown.limits['spend'], 20000, 'the cents travel as a number, not the text the CLI read');
        assert.equal(shown.usage['spend'], 500);
      } else {
        assert.equal(set.ok, false);
        const e = (set.output as { error: { code: string; param?: string } }).error;
        assert.equal(e.code, 'invalid_argument');
        assert.equal(e.param, 'cents');
      }
    }
  } finally {
    await pro.close();
  }
});

test('D245: account set_spend_limit from the CLI: 30000 reaches the service as the number 30000; above the account\'s maxSpend the service\'s invalid_argument on cents comes back, asked once, and account plan shows the limit unchanged and the cap', async () => {
  const { parseArgs } = await import('../src/build-tools/cli.ts');
  const pro = await startAccountService({ interval: 1, plan: 'pro', maxSpend: 30000 });
  try {
    const opts = { cwd: temp(), apiUrl: pro.url, env: { HOME: temp() }, sleep: shortWait, notify: (_page: string, code: string) => { setTimeout(() => pro.approve(code, 'jo@example.com'), 5); } };
    const call = async (line: string) => { const { tool, input } = parseArgs(line.split(' ')); return run(tool, input, opts); };
    assert.equal((await call('login')).ok, true);
    const puts = () => pro.seen.filter((s) => s.method === 'PUT' && s.path === '/v1/account/plan/spend-limit').length;
    const ok = await call('account set_spend_limit 30000');
    assert.equal(ok.ok, true, JSON.stringify(ok.output));
    assert.equal(pro.spendBodies.at(-1), JSON.stringify({ cents: 30000 }), 'the text the CLI read becomes the number, not cut, not rounded');
    const before = puts();
    const over = await call('account set_spend_limit 30001');
    assert.equal(over.ok, false);
    const e = (over.output as { error: { code: string; param?: string } }).error;
    assert.equal(e.code, 'invalid_argument');
    assert.equal(e.param, 'cents');
    assert.equal(puts() - before, 1, 'invalid_argument is not retried');
    const shown = (await call('account plan')).output as { limits: Record<string, number | null> };
    assert.equal(shown.limits['spend'], 30000, 'the refused call left the limit as it was');
    assert.equal(shown.limits['maxSpend'], 30000);
  } finally {
    await pro.close();
  }
});

test('D245: the spec says where the cap is. account.plan names limits.maxSpend, setSpendLimit\'s cents and its allowed point to it, and the examples stay within it', async () => {
  const { parse } = await import('yaml');
  type Op = { allowed: string; input: { body: { properties: { cents: { maximum: number; description: string } } } }; output: { properties: { limits: { description: string } } }; examples: Array<{ name: string; request: { body?: { cents?: number } }; response: { body: Record<string, unknown> } }> };
  const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { operations: Record<string, Op> };
  const plan = spec.operations['account.plan']!;
  const set = spec.operations['account.setSpendLimit']!;
  assert.match(plan.output.properties.limits.description, /maxSpend: the highest spend account\.setSpendLimit accepts for this account, in cents/);
  assert.match(set.input.body.properties.cents.description, /limits\.maxSpend \(account\.plan\)/);
  assert.match(set.allowed, /above the account's limits\.maxSpend \(account\.plan\) is invalid_argument with param cents/);
  // The cap is Managed's and a price: the library never writes its figure, only where to read it.
  for (const text of [plan.output.properties.limits.description, set.input.body.properties.cents.description, set.allowed]) assert.doesNotMatch(text, /300|30000|USD/);
  const pro = plan.examples.find((x) => x.name === 'pro')!.response.body as { limits: { spend: number; maxSpend: number } };
  assert.ok(pro.limits.spend <= pro.limits.maxSpend, 'the pro example\'s limit is within its cap');
  for (const x of set.examples) assert.ok((x.request.body?.cents ?? 0) <= pro.limits.maxSpend, `${x.name}: within the example cap`);
  assert.ok(set.input.body.properties.cents.maximum >= pro.limits.maxSpend, 'the largest number the API reads is not below the cap');
});

test('N372: wherever a visitor with no account can get plan_limit_reached (share links, public files), the spec says it carries no details and no fix', async () => {
  // The generator has no per-operation error shape, so this holds the text: a route served to anyone
  // (actor none, no credential) that lists plan_limit_reached must say what the visitor does not get.
  const { parse } = await import('yaml');
  const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { operations: Record<string, { actor: string; credential?: string; errors?: string[]; details?: string }> };
  const visitor = Object.entries(spec.operations).filter(([, o]) => o.actor === 'none' && !o.credential && (o.errors ?? []).includes('plan_limit_reached'));
  assert.deepEqual(visitor.map(([n]) => n).sort(), ['links.content', 'public.content']);
  for (const [name, o] of visitor) assert.match(o.details ?? '', /402 plan_limit_reached with no details and no fix/, name);
});

test('N373: spend is what a period costs beyond the plan\'s price. The pro example\'s usage.spend is its units past the included at the price per million, never the plan\'s price, and setSpendLimit\'s example says the same', async () => {
  // The figures of web/pricing.json (main 6992fd6, frozen 15 Dec 2026). a1-core does not carry that file yet;
  // wherever it exists (main, and this branch once main is merged for alpha.6) it must say the same, or this fails.
  const PRICING = { proPrice: 49, includedUnits: 2_000_000, includedStorageGb: 50, perMillionUnits: 10 };
  const live = join(import.meta.dirname, '..', '..', '..', 'web', 'pricing.json');
  if (existsSync(live)) {
    const p = JSON.parse(readFileSync(live, 'utf8')) as { plans: { pro: { price_month: number; included_units: number; included_storage_gb: number } }; overage: { per_million_units: number } };
    assert.deepEqual({ proPrice: p.plans.pro.price_month, includedUnits: p.plans.pro.included_units, includedStorageGb: p.plans.pro.included_storage_gb, perMillionUnits: p.overage.per_million_units }, PRICING, 'web/pricing.json changed: update the figures and the examples');
  }
  const { parse } = await import('yaml');
  type Ex = { name: string; response: { body: Record<string, unknown> } };
  const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { operations: Record<string, { examples?: Ex[] }> };
  const pro = spec.operations['account.plan']!.examples!.find((e) => e.name === 'pro')!.response.body as { usage: { units: number; storage: number; spend: number } };
  assert.ok(pro.usage.storage <= PRICING.includedStorageGb * 1e9, 'the example keeps storage within the included, so only units cost extra');
  assert.ok(pro.usage.units > PRICING.includedUnits, 'the example goes past the included units, so the rule is tested with a cost, not with 0');
  const extraCents = Math.round(((pro.usage.units - PRICING.includedUnits) / 1_000_000) * PRICING.perMillionUnits * 100);
  assert.equal(pro.usage.spend, extraCents, 'usage.spend = units past the included at the price per million, in cents');
  assert.notEqual(pro.usage.spend, PRICING.proPrice * 100, 'never the plan\'s price');
  const set = spec.operations['account.setSpendLimit']!.examples![0]!.response.body as { spent: number };
  assert.equal(set.spent, pro.usage.spend, 'setSpendLimit\'s spent is on the same base');
});

test('keys create and keys list without a project id: the only project if there is one; otherwise invalid_argument naming the argument, and nothing created; keys create names the project it used', async () => {
  const home = temp();
  const cwd = temp();
  const env = { HOME: home };
  const opts = { cwd, apiUrl: svc.url, env, sleep: shortWait, notify: approver('kc@example.com') };
  assert.equal((await run('login', {}, opts)).ok, true);
  // No project yet: says how to make one, and writes no .env.
  const none = await run('keys_create', {}, opts);
  assert.equal(none.ok, false);
  const e0 = (none.output as { error: { code: string; param: string; message: string } }).error;
  assert.equal(e0.code, 'invalid_argument');
  assert.equal(e0.param, 'projectId');
  assert.match(e0.message, /keys create <projectId>/);
  assert.match(e0.message, /projects create/);
  assert.equal(existsSync(join(cwd, '.env')), false);
  // One project: used.
  const one = (await run('projects_create', { name: 'one', region: 'eu' }, opts)).output as { id: string };
  const made = await run('keys_create', {}, opts);
  assert.equal(made.ok, true, JSON.stringify(made.output));
  assert.equal((made.output as { projectId: string }).projectId, one.id);
  assert.deepEqual((made.output as { project: unknown }).project, { id: one.id, name: 'one', region: 'eu', environment: 'test' });
  const listed = await run('keys_list', {}, opts);
  assert.equal(listed.ok, true, JSON.stringify(listed.output));
  assert.equal((listed.output as { keys: unknown[] }).keys.length, 1);
  // Two projects: refused, pointing at projects list; no second key.
  await run('projects_create', { name: 'two', region: 'eu' }, opts);
  for (const [tool, command] of [['keys_create', 'keys create'], ['keys_list', 'keys list']] as const) {
    const out = await run(tool, {}, opts);
    assert.equal(out.ok, false);
    const e = (out.output as { error: { code: string; param: string; message: string } }).error;
    assert.equal(e.code, 'invalid_argument');
    assert.equal(e.param, 'projectId');
    assert.ok(e.message.includes(`${command} <projectId>`), e.message);
    assert.match(e.message, /projects list/);
  }
  const named = (await run('keys_list', { projectId: one.id }, opts)).output as { keys: unknown[] };
  assert.equal(named.keys.length, 1);
  const namedCreate = (await run('keys_create', { projectId: one.id, envFile: '.env.second' }, opts)).output as { project?: unknown };
  assert.equal(namedCreate.project, undefined);
  // keys revoke without an id names it too.
  const rv = await run('keys_revoke', {}, opts);
  assert.equal(rv.ok, false);
  const er = (rv.output as { error: { code: string; param: string; message: string } }).error;
  assert.equal(er.code, 'invalid_argument');
  assert.equal(er.param, 'keyId');
  assert.match(er.message, /keys revoke <keyId>/);
});

test('keys create says which API the key is for, and warns when the app\'s SDK calls another; diagnose says so too', async () => {
  const home = temp();
  const cwd = temp();
  const env = { HOME: home };
  const opts = { cwd, apiUrl: svc.url, env, sleep: shortWait, notify: approver('api@example.com') };
  const signed = await run('login', {}, opts);
  assert.equal((signed.output as { api: string }).api, svc.url);
  const p = (await run('projects_create', { name: 'p', region: 'eu' }, opts)).output as { id: string };
  // The app sets no FILELAYER_API_URL: its SDK calls the default, not the session's API.
  const other = (await run('keys_create', { projectId: p.id }, opts)).output as { api: string; warning?: string };
  assert.equal(other.api, svc.url);
  assert.match(String(other.warning), /refuse it as unauthenticated/);
  assert.ok(String(other.warning).includes('https://api.filelayer.dev'));
  const finding = (await run('diagnose', {}, opts)).output as { findings: Array<{ id: string; severity: string }> };
  assert.equal(finding.findings.find((f) => f.id === 'session_api')?.severity, 'warning');
  // The case of 27 Dec 2026: this shell sets the session's API, the app's .env files do not. The app
  // calls the default, so the warning stands, and it names the shell's value.
  const shellEnv = { HOME: home, FILELAYER_API_URL: svc.url };
  const shell = (await run('keys_create', { projectId: p.id, envFile: '.env.shell' }, { ...opts, env: shellEnv })).output as { warning?: string };
  assert.match(String(shell.warning), /this shell sets FILELAYER_API_URL/);
  assert.ok(String(shell.warning).includes('https://api.filelayer.dev'));
  // Next's order: .env.local wins over .env.
  writeFileSync(join(cwd, '.env'), 'FILELAYER_API_URL=https://api.filelayer.dev\n');
  // The app's .env names the session's API: no warning, no finding.
  writeFileSync(join(cwd, '.env.local'), `FILELAYER_API_URL=${svc.url}\n`);
  const same = (await run('keys_create', { projectId: p.id, envFile: '.env.two' }, opts)).output as { api: string; warning?: string };
  assert.equal(same.warning, undefined);
  const clean = (await run('diagnose', {}, opts)).output as { findings: Array<{ id: string }> };
  assert.equal(clean.findings.some((f) => f.id === 'session_api'), false);
  // The app's .env names the session's API, but this shell names another: an app started from this
  // shell keeps the shell's value, so the warning and the finding come back, naming the shell's value.
  const elsewhere = { HOME: home, FILELAYER_API_URL: 'https://staging.example' };
  const shellFinding = (await run('diagnose', {}, { ...opts, env: elsewhere })).output as { findings: Array<{ id: string; message: string }> };
  assert.match(String(shellFinding.findings.find((f) => f.id === 'session_api')?.message), /which the app's \.env\.local names, but this shell sets FILELAYER_API_URL to https:\/\/staging\.example/);
  // A session for the default API, no .env file that sets FILELAYER_API_URL, and this shell set to
  // another API: diagnose reads the session whatever its API, so the finding names the default.
  const credentials = credentialsPath(env);
  writeFileSync(credentials, JSON.stringify({ ...JSON.parse(readFileSync(credentials, 'utf8')), apiUrl: 'https://api.filelayer.dev' }));
  const bare = temp();
  const noFile = (await run('diagnose', {}, { ...opts, cwd: bare, env: elsewhere })).output as { findings: Array<{ id: string; message: string }> };
  const m = String(noFile.findings.find((f) => f.id === 'session_api')?.message);
  assert.match(m, /is for https:\/\/api\.filelayer\.dev, which the app's SDK calls when no \.env file of the app sets FILELAYER_API_URL, but this shell sets FILELAYER_API_URL to https:\/\/staging\.example/);
  assert.doesNotMatch(m, /the app's the default/);
});

test('an API URL is shown without its user name and password', () => {
  assert.equal(shownUrl('https://user:secret@api.example.com/'), 'https://api.example.com');
  assert.equal(shownUrl('https://api.filelayer.dev'), 'https://api.filelayer.dev');
});
