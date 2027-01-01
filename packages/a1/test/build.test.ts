// init, check and prove_isolation, each against real files and a real running app: the handler
// behind node:http, with sessions as the app would have them.
import { execFileSync } from 'node:child_process';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, type ActorContext } from '../src/index.ts';
import { init, check, proveIsolation } from '../src/build-tools/index.ts';
import { PREFLIGHT } from '../src/build-tools/check.ts';
import { run } from '../src/build-tools/cli.ts';
import { migrate } from '../src/core.ts';
import { SCHEMA_VERSION } from '../src/schema.ts';
import { generateApiKey } from '../src/keys.ts';
import { S3Storage } from '../src/storage-s3.ts';
import { createLocalS3 } from './support/local-s3.mjs';

/** A well-formed key: check only looks at its shape and checksum. */
const KEY = generateApiKey('test');
import { EXAMPLES } from '../src/generated/examples.ts';

type ResolveActor = (request: Request) => ActorContext | null;
const db = new PGlite();
const servers: Server[] = [];

/** The app: the Filelayer handler at /api/filelayer, anything else 404, served by node:http. */
async function serve(resolveActor: ResolveActor, settings = {}, fail?: (req: { method: string; url: string }) => boolean, other?: (req: { method: string; url: string; headers: Headers }) => Response | null, extra: { allowedOrigins?: string[]; publicUrl?: string } = {}): Promise<string> {
  let fl: ReturnType<typeof filelayer> | null = null;
  let base = '';
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const method = req.method ?? 'GET';
    const body = chunks.length && method !== 'GET' && method !== 'HEAD' ? new Uint8Array(Buffer.concat(chunks)) : null;
    const request = new Request(`${base}${req.url}`, { method, headers: req.headers as Record<string, string>, body });
    const answer = fail?.({ method, url: req.url ?? '' }) ? new Response('boom', { status: 500 }) : req.url?.startsWith('/api/filelayer/') ? await fl!.handlers.fetch(request) : other?.({ method, url: req.url ?? '', headers: request.headers }) ?? new Response('not here', { status: 404 });
    res.writeHead(answer.status, Object.fromEntries(answer.headers as unknown as Iterable<[string, string]>));
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fl = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: base, resolveActor, settings, ...extra });
  return base;
}

const sessions: Record<string, ActorContext> = {
  'tok-a': { user: 'alice', workspace: 'acme', role: 'member' },
  'tok-b': { user: 'bob', workspace: 'globex', role: 'member' },
  'tok-c': { user: 'carol', workspace: 'initech', role: 'member' },
};
const goodApp: ResolveActor = (r) => sessions[r.headers.get('x-session') ?? ''] ?? null;
// The integration prove_isolation exists to catch: the workspace comes from what the browser sent.
const headerApp: ResolveActor = (r) => {
  const s = sessions[r.headers.get('x-session') ?? ''];
  return s ? { ...s, workspace: r.headers.get('x-workspace-id') ?? s.workspace } : null;
};
const urlApp: ResolveActor = (r) => {
  const s = sessions[r.headers.get('x-session') ?? ''];
  return s ? { ...s, workspace: new URL(r.url).searchParams.get('workspace') ?? s.workspace } : null;
};
const roleless: ResolveActor = (r) => { const s = sessions[r.headers.get('x-session') ?? '']; return s ? ({ user: s.user, workspace: s.workspace } as never) : null; };
const a = { headers: { 'x-session': 'tok-a' } };
const b = { headers: { 'x-session': 'tok-b' } };

before(async () => { await db.waitReady; });
after(async () => { for (const s of servers) s.close(); await db.close(); });

function project(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'filelayer-build-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

// ------------------------------------------------------------------ prove_isolation

test('prove_isolation passes on an app that takes the workspace from the session', async () => {
  const base = await serve(goodApp, { allowPublic: true });
  const out = await proveIsolation({ baseUrl: base, a, b });
  assert.ok(out.passed, JSON.stringify(out.checks.filter((c) => !c.pass), null, 1));
  assert.ok(out.checks.length >= 30, `${out.checks.length} checks`);
  for (const c of out.checks) assert.ok(c.request && c.response, `${c.id} carries its proof`);
});

test('prove_isolation fails, naming the check, when resolveActor takes the workspace from a header', async () => {
  const base = await serve(headerApp);
  const out = await proveIsolation({ baseUrl: base, a, b });
  assert.equal(out.passed, false);
  const failed = out.checks.filter((c) => !c.pass).map((c) => c.id);
  assert.deepEqual(failed, ['b_workspace_in_header', 'b_workspace_in_header_list']);
});

test('a workspace taken from the URL is refused by the handler before it can matter, and prove_isolation shows it', async () => {
  const base = await serve(urlApp);
  const out = await proveIsolation({ baseUrl: base, a, b });
  const q = out.checks.find((c) => c.id === 'b_workspace_in_query')!;
  assert.ok(q.pass && q.response!.startsWith('400 invalid_argument'), JSON.stringify(q));
});

test('prove_isolation fails when resolveActor leaves the role out', async () => {
  const base = await serve(roleless);
  const out = await proveIsolation({ baseUrl: base, a, b });
  assert.equal(out.passed, false);
  assert.equal(out.checks[0]!.id, 'setup_upload');
  assert.match(out.checks[0]!.response!, /500 actor_role_missing/);
});

test('prove_isolation cleans up after a run that stops half way, and says what it leaves', async () => {
  let shares = 0;
  const base = await serve(goodApp, {}, ({ method, url }) => method === 'POST' && /\/shares$/.test(url) && ++shares === 2);
  const c = { headers: { 'x-session': 'tok-c' } };
  const out = await proveIsolation({ baseUrl: base, a: c, b });
  assert.equal(out.passed, false);
  assert.deepEqual(out.checks.map((x) => [x.id, x.pass]), [['setup_link', false]]);
  const get = async (path: string) => (await fetch(`${base}/api/filelayer${path}`, { headers: c.headers })).json() as Promise<any>;
  const trashed = (await get('/files?state=trashed')).files;
  assert.equal(trashed.length, 1, 'the test file is in the trash');
  assert.equal(trashed[0].access, 'private');
  // Links are only listed for a file that is not in the trash: restore it to look, then trash it again.
  await fetch(`${base}/api/filelayer/files/${trashed[0].id}/restore`, { method: 'POST', headers: c.headers });
  const links = (await get(`/files/${trashed[0].id}/shares`)).shares;
  assert.ok(links.length === 1 && links[0].revokedAt, 'the one link it made is revoked');
  await fetch(`${base}/api/filelayer/files/${trashed[0].id}`, { method: 'DELETE', headers: c.headers });
  assert.equal((await get('/files')).files.length, 0);
  // No upload left open, and the link revoked by the run itself, not only by the trash.
  const ws = "(SELECT id FROM filelayer.workspace WHERE external_id = 'initech')";
  assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.upload_session WHERE workspace_id = ${ws} AND state = 'open'`)).rows[0]!.n, 0);
  assert.deepEqual((await db.query<{ revoke_reason: string }>(`SELECT revoke_reason FROM filelayer."grant" WHERE workspace_id = ${ws} AND subject_type = 'link'`)).rows.map((r) => r.revoke_reason), ['revoked']);
  assert.ok(out.leaves.some((l) => l.includes('in the trash')), out.leaves.join(' | '));
  assert.ok(out.leaves.some((l) => /^Revoked: link shr_/.test(l)), out.leaves.join(' | '));
  assert.ok(out.leaves.some((l) => /^Aborted: upload upl_/.test(l)), out.leaves.join(' | '));
  assert.ok(!out.leaves.some((l) => l.startsWith('Not confirmed')), out.leaves.join(' | '));
});

test('prove_isolation names what it could not take back, with its id', async () => {
  sessions['tok-d'] = { user: 'dana', workspace: 'umbrella', role: 'member' };
  const base = await serve(goodApp, {}, ({ method, url }) => method === 'DELETE' && /\/uploads\//.test(url));
  const out = await proveIsolation({ baseUrl: base, a: { headers: { 'x-session': 'tok-d' } }, b });
  const pending = out.leaves.find((l) => l.startsWith('Not confirmed'));
  assert.match(pending ?? '', /upload upl_[0-9a-z]{26}/, out.leaves.join(' | '));
  assert.ok(!out.leaves.some((l) => l.startsWith('Aborted')), 'never claims what the app refused');
});

test('prove_isolation names a link it could not revoke, with its id', async () => {
  sessions['tok-e'] = { user: 'erin', workspace: 'hooli', role: 'member' };
  const base = await serve(goodApp, {}, ({ method, url }) => method === 'DELETE' && /\/shares\//.test(url));
  const out = await proveIsolation({ baseUrl: base, a: { headers: { 'x-session': 'tok-e' } }, b });
  const pending = out.leaves.find((l) => l.startsWith('Not confirmed'));
  assert.match(pending ?? '', /link shr_[0-9a-z]{26}/, out.leaves.join(' | '));
  assert.ok(!out.leaves.some((l) => l.startsWith('Revoked')), 'never claims what the app refused');
});

test('prove_isolation never counts a 5xx as a refusal', async () => {
  const base = await serve(goodApp, {}, ({ method, url }) => method === 'GET' && /\/files\/file_[^/?]+$/.test(url));
  const out = await proveIsolation({ baseUrl: base, a, b });
  const get = out.checks.find((c) => c.id === 'b_get')!;
  assert.equal(get.pass, false, JSON.stringify(get));
  assert.equal(get.response, '500');
});

// ------------------------------------------------------------------ check

const goodSetup = `import { filelayer } from "filelayer";
import { getSession } from "@/lib/session";

export const fl = filelayer({
  resolveActor: async (request: Request) => {
    const session = await getSession(request);
    return session && { user: session.userId, workspace: session.workspaceId, role: session.role };
  },
});
`;

test('check passes a sound integration with the app running', async () => {
  const base = await serve(goodApp);
  const dir = project({ 'lib/filelayer.ts': goodSetup });
  const out = await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: KEY } });
  assert.ok(out.ok, JSON.stringify(out.findings));
  assert.deepEqual(out.findings, []);
});

test('check names the line where resolveActor takes the workspace from the request, and a missing role', async () => {
  const base = await serve(goodApp);
  const dir = project({ 'lib/filelayer.ts': `import { filelayer } from "filelayer";
export const fl = filelayer({
  resolveActor: async (request: Request) => {
    const session = await getSession(request);
    const workspace = new URL(request.url).searchParams.get("workspace");
    return session && { user: session.userId, workspace };
  },
});
` });
  const out = await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: KEY } });
  assert.equal(out.ok, false);
  const fromRequest = out.findings.find((f) => f.id === 'resolve_actor_from_request');
  assert.equal(fromRequest?.line, 5);
  assert.equal(fromRequest?.file, 'lib/filelayer.ts');
  assert.ok(out.findings.some((f) => f.id === 'resolve_actor_role'));
});

test('check: a role fallback is an error, a conditional ending in a role a warning, and TypeScript reads them across lines', async () => {
  const base = await serve(goodApp);
  const run = async (role: string, ts: boolean) => {
    const files = { 'lib/filelayer.ts': goodSetup.replace('role: session.role', role) };
    return check({ baseUrl: base }, { cwd: ts ? withTypescript(files) : project(files), env: { FILELAYER_API_KEY: KEY } });
  };
  const fallbacks = ['role: (orgRole && ROLES[orgRole]) || "viewer"', 'role: session.role ?? "member"', "role: session.role || 'viewer'"];
  for (const ts of [false, true]) {
    for (const role of fallbacks) {
      const out = await run(role, ts);
      const found = out.findings.find((f) => f.id === 'resolve_actor_role');
      assert.deepEqual([found?.severity, found?.line, out.ok], ['error', 7, false], `${ts ? 'typescript' : 'limited'} ${role}: ${JSON.stringify(out.findings)}`);
    }
    // role: m.isAdmin ? "admin" : "member" over a membership already checked is right: a warning, not an error.
    const ternary = await run('role: session.isAdmin ? "admin" : "member"', ts);
    const warned = ternary.findings.find((f) => f.id === 'resolve_actor_role');
    assert.deepEqual([warned?.severity, warned?.line, ternary.ok], ['warning', 7, true], JSON.stringify(ternary.findings));
    assert.match(warned!.message, /membership you have checked/);
  }
  // Split over lines: TypeScript reads the expression whole; line by line it is missed, and the output says it read line by line.
  const split = 'role:\n      (orgRole && ROLES[orgRole]) ||\n      "viewer"';
  const whole = await run(split, true);
  assert.equal(whole.analysis, 'typescript');
  assert.deepEqual(whole.findings.filter((f) => f.id === 'resolve_actor_role').map((f) => [f.severity, f.line]), [['error', 7]], JSON.stringify(whole.findings));
  const splitTernary = await run('role: session.isAdmin\n      ? "admin"\n      : "member"', true);
  assert.deepEqual(splitTernary.findings.filter((f) => f.id === 'resolve_actor_role').map((f) => f.severity), ['warning']);
  const byLine = await run(split, false);
  assert.equal(byLine.analysis, 'limited');
  assert.ok(!byLine.findings.some((f) => f.id === 'resolve_actor_role'), 'line by line, a split fallback is not seen');
  // The Clerk setup init writes passes, either way.
  for (const framework of ['next', 'express']) {
    const file = EXAMPLES['setup']![framework]!['clerk']!.find((f) => f.path.endsWith('filelayer.ts'))!;
    for (const ts of [false, true]) {
      const files = { [file.path]: file.code };
      const out = await check({ baseUrl: base }, { cwd: ts ? withTypescript(files) : project(files), env: { FILELAYER_API_KEY: KEY } });
      assert.ok(!out.findings.some((f) => f.id === 'resolve_actor_role'), `${framework}/clerk: ${JSON.stringify(out.findings)}`);
    }
  }
});

test('check finds a handler that is not mounted, an app that is not running, an actor for no session, and a missing key', async () => {
  const dir = project({ 'lib/filelayer.ts': goodSetup });
  const notMounted = await serve(goodApp);
  const off = await check({ baseUrl: notMounted.replace(/:\d+$/, ':1') }, { cwd: dir, env: {} });
  assert.ok(off.findings.some((f) => f.id === 'app_not_running'));
  assert.ok(off.findings.some((f) => f.id === 'api_key_missing'));
  const always = await serve(() => ({ user: 'x', workspace: 'w', role: 'member' }));
  const loose = await check({ baseUrl: always }, { cwd: dir, env: { FILELAYER_API_KEY: KEY } });
  assert.ok(loose.findings.some((f) => f.id === 'resolve_actor_without_session'), JSON.stringify(loose.findings));
  const empty = project({ 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ mount: "/elsewhere",') });
  const unmounted = await check({ baseUrl: notMounted }, { cwd: empty, env: { FILELAYER_API_KEY: KEY } });
  assert.ok(unmounted.findings.some((f) => f.id === 'handler_not_mounted'), JSON.stringify(unmounted.findings));
  const none = await check({ baseUrl: notMounted }, { cwd: project({ 'README.md': 'x' }), env: {} });
  assert.ok(none.findings.some((f) => f.id === 'setup_missing'));
});

const twoLines = `import { filelayer } from "filelayer";
export const fl = filelayer({
  resolveActor: async (request: Request) => {
    const session = await getSession(request);
    const q = new URL(request.url).searchParams;
    const chosen = q.get("org");
    return session && { user: session.userId, workspace: chosen, role: session.role };
  },
});
`;

/** A project that has typescript installed, as most apps do: ours, linked in. */
function withTypescript(files: Record<string, string>): string {
  const dir = project(files);
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  symlinkSync(join(import.meta.dirname, '..', 'node_modules', 'typescript'), join(dir, 'node_modules', 'typescript'), 'dir');
  writeFileSync(join(dir, 'package.json'), '{}');
  return dir;
}

test('check with the project\'s TypeScript follows the workspace from where it is read to where it is used', async () => {
  const base = await serve(goodApp);
  const traced = await check({ baseUrl: base }, { cwd: withTypescript({ 'lib/filelayer.ts': twoLines }), env: { FILELAYER_API_KEY: KEY } });
  assert.equal(traced.analysis, 'typescript');
  const f = traced.findings.find((x) => x.id === 'resolve_actor_from_request');
  assert.equal(f?.line, 7, JSON.stringify(traced.findings));
  assert.match(f!.message, /workspace: chosen/);
  // Without typescript the same file is read line by line, and the result says so.
  const limited = await check({ baseUrl: base }, { cwd: project({ 'lib/filelayer.ts': twoLines }), env: { FILELAYER_API_KEY: KEY } });
  assert.equal(limited.analysis, 'limited');
  assert.ok(!limited.findings.some((x) => x.id === 'resolve_actor_from_request'), 'the limit the analysis field declares');
  // A sound setup stays clean under the parser, including a session read from the cookie header.
  const clean = await check({ baseUrl: base }, { cwd: withTypescript({ 'lib/filelayer.ts': goodSetup.replace('await getSession(request)', 'await getSession(request.headers.get("cookie"))') }), env: { FILELAYER_API_KEY: KEY } });
  assert.deepEqual([clean.analysis, clean.findings], ['typescript', []]);
});

test('check reports a malformed S3_ENDPOINT instead of failing', async () => {
  const base = await serve(goodApp);
  const selfHostedSetup = goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),');
  const env = { DATABASE_URL: 'x', S3_ENDPOINT: 'not a url', S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };
  const out = await check({ baseUrl: base }, { cwd: project({ 'lib/filelayer.ts': selfHostedSetup }), env });
  assert.ok(out.findings.some((f) => f.id === 's3_endpoint_invalid'), JSON.stringify(out.findings));
});

test('check says the S3 endpoint did not answer without printing its host', async () => {
  const base = await serve(goodApp);
  const selfHostedSetup = goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),');
  // An R2 endpoint carries the account id in its host; nothing check prints may contain it.
  const account = '0123456789abcdef0123456789abcdef';
  const env = { DATABASE_URL: 'x', S3_ENDPOINT: `https://${account}.r2.invalid`, S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };
  const out = await check({ baseUrl: base }, { cwd: project({ 'lib/filelayer.ts': selfHostedSetup }), env });
  assert.ok(out.findings.some((f) => f.id === 'bucket_unreachable'), JSON.stringify(out.findings));
  assert.ok(!JSON.stringify(out).includes(account), 'the account id stays out of the output');
});

// ------------------------------------------------------------------ init

test('init writes nothing without apply, and the Next.js and Clerk files with it', () => {
  const dir = project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', '@clerk/nextjs': '6.0.0' } }) });
  const dry = init({ mode: 'managed' }, { cwd: dir });
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.files.map((f) => [f.path, f.action]), [['lib/filelayer.ts', 'create'], ['app/api/filelayer/[...path]/route.ts', 'create'], ['.env.example', 'create']]);
  assert.equal(existsSync(join(dir, 'lib/filelayer.ts')), false, 'nothing written');
  // Managed with no key yet: apply also creates the project, so the next step names the region (N330).
  assert.ok(dry.next.some((l) => l.startsWith('Nothing was written. Run again with managed: true, apply: true and region eu or us')), dry.next.slice(0, 2).join('\n'));
  assert.ok(dry.env[0]!.startsWith('FILELAYER_API_KEY'));
  assert.ok(dry.next.some((l) => /Clerk Organizations/.test(l) && /401/.test(l) && /personal workspace/.test(l)), 'what happens without Clerk Organizations');
  const authjs = init({ mode: 'managed' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', 'next-auth': '5.0.0' } }) }) });
  assert.ok(authjs.next.some((l) => /currentWorkspace/.test(l) && /check the user is a member/.test(l)), 'authjs: write currentWorkspace, and check membership');
  for (const auth of ['authjs', 'custom']) {
    const setup = init({ mode: 'managed', auth: auth as 'authjs' | 'custom' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }) }) }).files.find((f) => f.path === 'lib/filelayer.ts')!;
    assert.match(setup.diff ?? "", /check the user is a\n?\+?\s*\/\/ member|check the user is a member/, `${auth}: the membership comment is in the setup file`);
  }
  const wet = init({ mode: 'managed', apply: true }, { cwd: dir });
  assert.equal(wet.applied, true);
  assert.match(readFileSync(join(dir, 'lib/filelayer.ts'), 'utf8'), /@clerk\/nextjs\/server/);
  assert.match(readFileSync(join(dir, 'app/api/filelayer/[...path]/route.ts'), 'utf8'), /fl\.handlers\.next/);
  // Run again: nothing to write, nothing overwritten.
  assert.deepEqual(init({ mode: 'managed', apply: true }, { cwd: dir }).files, []);
});

test('init writes the project\'s own import alias and the file its Auth.js auth() is in (create-t3-app)', () => {
  // create-t3-app: "~/*" for ./src/*, a commented tsconfig, auth() exported from src/server/auth/index.ts.
  const t3Tsconfig = '{\n  "compilerOptions": {\n    /* Bundled projects */\n    "moduleResolution": "Bundler",\n    // Path Aliases\n    "baseUrl": ".",\n    "paths": {\n      "~/*": ["./src/*"],\n    },\n  },\n}\n';
  const t3Auth = 'import NextAuth from "next-auth";\nimport { cache } from "react";\nimport { authConfig } from "./config";\n\nconst { auth: uncachedAuth, handlers, signIn, signOut } = NextAuth(authConfig);\n\nconst auth = cache(uncachedAuth);\n\nexport { auth, handlers, signIn, signOut };\n';
  const pkg = JSON.stringify({ dependencies: { next: '15.0.0', 'next-auth': '5.0.0-beta.25' } });
  const t3 = project({ 'package.json': pkg, 'tsconfig.json': t3Tsconfig, 'src/app/page.tsx': '', 'src/server/auth/index.ts': t3Auth });
  const out = init({ mode: 'selfHosted', apply: true }, { cwd: t3 });
  const setup = readFileSync(join(t3, 'src/lib/filelayer.ts'), 'utf8');
  assert.match(setup, /import \{ auth \} from "~\/server\/auth";\nimport \{ currentWorkspace \} from "~\/lib\/workspaces";/);
  assert.doesNotMatch(setup, /"@\//);
  for (const route of ['src/app/api/filelayer/[...path]/route.ts', 'src/app/api/cron/filelayer-jobs/route.ts']) {
    assert.match(readFileSync(join(t3, route), 'utf8'), /from "~\/lib\/filelayer"/, route);
  }
  assert.ok(!out.next.some((l) => /found no file that exports auth/.test(l)));

  // create-next-app: "@/*" for ./*, auth.ts at the root. What the docs show, unchanged.
  const plain = init({ mode: 'managed' }, { cwd: project({ 'package.json': pkg, 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }', 'auth.ts': 'export const { handlers, signIn, signOut, auth } = NextAuth({ providers: [] });\n' }) });
  assert.equal(plain.files.find((f) => f.path === 'lib/filelayer.ts')!.diff!.split('\n').map((l) => l.slice(1)).join('\n'), EXAMPLES['setupManaged']!['next']!['authjs']!.find((f) => f.path === 'lib/filelayer.ts')!.code);

  // A tsconfig with no alias for the app's root: relative imports, which resolve with no paths at all.
  const none = init({ mode: 'managed' }, { cwd: project({ 'package.json': pkg, 'tsconfig.json': '{ "compilerOptions": { "paths": { "#ui/*": ["./components/*"] } } }' }) });
  assert.match(none.files.find((f) => f.path === 'lib/filelayer.ts')!.diff!, /\+import \{ auth \} from "\.\.\/auth";/);
  assert.match(none.files.find((f) => f.path === 'lib/filelayer.ts')!.diff!, /\+import \{ currentWorkspace \} from "\.\/workspaces";/);
  assert.match(none.files.find((f) => f.path === 'app/api/filelayer/[...path]/route.ts')!.diff!, /\+import \{ fl \} from "\.\.\/\.\.\/\.\.\/\.\.\/lib\/filelayer";/);
  // No tsconfig at all, or one that cannot be read: relative imports too, never an alias nothing defines.
  for (const files of [{}, { 'tsconfig.json': '{ "compilerOptions": ' }]) {
    const out = init({ mode: 'managed' }, { cwd: project({ 'package.json': pkg, ...files }) });
    assert.match(out.files.find((f) => f.path === 'app/api/filelayer/[...path]/route.ts')!.diff!, /\+import \{ fl \} from "\.\.\/\.\.\/\.\.\/\.\.\/lib\/filelayer";/, JSON.stringify(files));
    assert.doesNotMatch(out.files.find((f) => f.path === 'lib/filelayer.ts')!.diff!, /"@\//);
  }
  // No file exports auth: said so, with the places looked at.
  assert.ok(none.next.some((l) => /found no file that exports auth \(auth\.ts, .*server\/auth\/index\.ts/.test(l)), none.next.join('\n'));
  // A destructured rename is not an export of auth.
  assert.equal(init({ mode: 'managed' }, { cwd: project({ 'package.json': pkg, 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }', 'auth.ts': 'export const { auth: base } = NextAuth({});\n' }) }).next.some((l) => /found no file that exports auth/.test(l)), true);
});

test('check calls the cron route with no secret and expects the route\'s own 401 (N21)', async () => {
  const cronFile = { 'app/api/cron/filelayer-jobs/route.ts': '// the route', 'lib/filelayer.ts': goodSetup };
  const at = (respond: () => Response) => serve(goodApp, {}, undefined, (r) => (r.url.startsWith('/api/cron/filelayer-jobs') ? respond() : null));
  const run = async (respond: () => Response) => check({ baseUrl: await at(respond) }, { cwd: project(cronFile), env: { FILELAYER_API_KEY: KEY } });
  const ids = (out: Awaited<ReturnType<typeof check>>) => out.findings.filter((f) => f.id.startsWith('cron_')).map((f) => [f.id, f.severity, f.message]);

  assert.deepEqual(ids(await run(() => new Response(null, { status: 401, headers: { 'x-filelayer-cron': 'refused' } }))), [], 'the route\'s own refusal');
  const redirected = ids(await run(() => new Response(null, { status: 307, headers: { location: '/sign-in?redirect_url=%2Fapi%2Fcron' } })));
  assert.equal(redirected.length, 1);
  assert.deepEqual(redirected[0]!.slice(0, 2), ['cron_route_behind_middleware', 'error']);
  assert.match(String(redirected[0]![2]), /redirect \(307 to \/sign-in\)/);
  assert.deepEqual(ids(await run(() => new Response('Unauthorized', { status: 401 }))).map((x) => x[0]), ['cron_route_behind_middleware'], 'a 401 that is not the route\'s');
  assert.deepEqual(ids(await run(() => Response.json({ purged: 0, expired: 0, orphans: 0 }))).map((x) => x.slice(0, 2)), [['cron_route_open', 'error']]);
  // No cron route in the project: nothing is asked.
  const none = await check({ baseUrl: await at(() => new Response(null, { status: 500 })) }, { cwd: project({ 'lib/filelayer.ts': goodSetup }), env: { FILELAYER_API_KEY: KEY } });
  assert.deepEqual(ids(none), []);
});

test('init self-hosted on Next.js writes the deploy-mode setup, the migrate script and the cron route; managed and Express do not', () => {
  const pkg = JSON.stringify({ dependencies: { next: '15.0.0' } });
  const self = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': pkg }) });
  assert.deepEqual(self.files.map((f) => f.path), ['lib/filelayer.ts', 'app/api/filelayer/[...path]/route.ts', 'scripts/filelayer-migrate.mts', 'app/api/cron/filelayer-jobs/route.ts', 'package.json', '.env.example']);
  assert.equal(self.files.find((f) => f.path === 'package.json')!.diff, '+    "migrate": "node --env-file-if-exists=.env.local scripts/filelayer-migrate.mts"');
  // A dry run says to install first: the files it would write import pg.
  assert.equal(self.next[0], 'Install first: npm i filelayer@next pg && npm i -D @types/pg. The setup file imports pg, so install it before --apply writes it.');
  assert.ok(self.next.indexOf(self.next[0]!) < self.next.findIndex((l) => l.startsWith('Nothing was written')));
  assert.match(self.files[0]!.diff ?? '', /\+  migrations: "deploy",/);
  assert.ok(self.env.some((e) => e.startsWith('CRON_SECRET')));
  assert.ok(self.next.some((l) => /vercel\.json/.test(l) && /filelayer-jobs/.test(l) && /"0 3 \* \* \*"/.test(l)), 'once a day by default');
  assert.ok(self.next.some((l) => /production builds only/.test(l) && /FILELAYER_MIGRATE_PREVIEW/.test(l)));
  assert.ok(!self.next.some((l) => /middleware/.test(l)), 'no auth middleware named for custom auth');
  const clerk = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', '@clerk/nextjs': '6.0.0' } }) }) });
  assert.ok(clerk.next.some((l) => /out of the Clerk middleware/.test(l) && /\/api\/cron\/filelayer-jobs/.test(l)));
  assert.ok(self.next.some((l) => /npm run migrate \(node scripts\/filelayer-migrate\.mts\)/.test(l) && /npm run migrate && next build/.test(l)));
  // With src/app, the app's files go under src/ and the script stays at the root, where the text says it is.
  const srcDir = project({ 'package.json': pkg, 'src/app/page.tsx': '' });
  const withSrc = init({ mode: 'selfHosted', apply: true }, { cwd: srcDir });
  assert.ok(withSrc.files.some((f) => f.path === 'src/app/api/cron/filelayer-jobs/route.ts'));
  assert.ok(withSrc.files.some((f) => f.path === 'scripts/filelayer-migrate.mts') && !withSrc.files.some((f) => f.path.startsWith('src/scripts/')), JSON.stringify(withSrc.files.map((f) => f.path)));
  assert.deepEqual(JSON.parse(readFileSync(join(srcDir, 'package.json'), 'utf8')), { dependencies: { next: '15.0.0' }, scripts: { migrate: 'node --env-file-if-exists=.env.local scripts/filelayer-migrate.mts' } });
  // A migrate script of the app's own is left alone, and said so.
  const own = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0' }, scripts: { migrate: 'prisma migrate deploy' } }) }) });
  assert.ok(!own.files.some((f) => f.path === 'package.json'));
  assert.ok(own.next.some((l) => l.includes('as the build command: node --env-file-if-exists=.env.local scripts/filelayer-migrate.mts && next build')), 'the build runs Filelayer\'s migration, not theirs');
  assert.ok(own.next.some((l) => /already has a "migrate" script/.test(l) && l.includes('node --env-file-if-exists=.env.local scripts/filelayer-migrate.mts')));
  // JavaScript has no @types.
  const js = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { express: '5.0.0' } }), 'src/index.js': '' }) });
  assert.ok(js.next[0]!.startsWith('Install first: npm i filelayer@next pg.'), js.next.join('\n'));

  const managed = init({ mode: 'managed' }, { cwd: project({ 'package.json': pkg }) });
  assert.ok(!managed.files.some((f) => /cron|migrate/.test(f.path)), 'managed runs both for you');
  assert.doesNotMatch(managed.files[0]!.diff ?? '', /migrations/);
  const express = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { express: '5.0.0' }, devDependencies: { typescript: '5.9.0' } }) }) });
  assert.deepEqual(express.files.map((f) => f.path), ['src/filelayer.ts', '.env.example']);
  assert.doesNotMatch(express.files[0]!.diff ?? '', /migrations/);
});

test('init self-hosted adds database, storage and publicUrl, and never overwrites a file of yours', () => {
  const dir = project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }), 'lib/filelayer.ts': '// mine\n' });
  const out = init({ mode: 'selfHosted', apply: true }, { cwd: dir });
  const setup = out.files.find((f) => f.path === 'lib/filelayer.ts')!;
  assert.equal(setup.action, 'modify');
  assert.equal(readFileSync(join(dir, 'lib/filelayer.ts'), 'utf8'), '// mine\n', 'left as it was');
  assert.match(setup.diff!, /database: new Pool/);
  assert.match(setup.diff!, /storage: s3\(/);
  assert.match(setup.diff!, /role: session\.role/);
  assert.ok(out.env.some((e) => e.startsWith('DATABASE_URL')));
  assert.ok(out.next.some((n) => n.includes('already exists')));
  assert.ok(out.next.some((n) => n.includes('scripts/filelayer-migrate.mts')) && out.next.some((n) => n.includes('CRON_SECRET')), 'the deploy-mode steps');
});

test('init for Express writes the setup file and mounts the handler in the TypeScript file that calls express()', () => {
  const app = 'import express from "express";\n\nexport const server = express();\nserver.use(express.json());\n';
  const dir = project({ 'package.json': JSON.stringify({ dependencies: { express: '5.0.0' } }), 'src/app.ts': app });
  const dry = init({ mode: 'managed' }, { cwd: dir });
  assert.deepEqual(dry.files.map((f) => [f.path, f.action]), [['src/filelayer.ts', 'create'], ['.env.example', 'create'], ['src/app.ts', 'modify']]);
  assert.equal(readFileSync(join(dir, 'src/app.ts'), 'utf8'), app, 'nothing written without apply');
  init({ mode: 'managed', apply: true }, { cwd: dir });
  assert.equal(readFileSync(join(dir, 'src/app.ts'), 'utf8'), 'import express from "express";\nimport { fl } from "./filelayer";\n\nexport const server = express();\nserver.use(fl.options.mount, fl.handlers.express); // Filelayer, after the session middleware\nserver.use(express.json());\n');
});

test('the setup example is the self-hosted setup init writes, and the docs show it with pg; Managed is setupManaged', () => {
  for (const framework of ['next', 'express'] as const) {
    for (const auth of ['clerk', 'authjs', 'custom'] as const) {
      const deps = { [framework]: '15.0.0', ...(auth === 'clerk' ? { [framework === 'next' ? '@clerk/nextjs' : '@clerk/express']: '6.0.0' } : auth === 'authjs' ? { [framework === 'next' ? 'next-auth' : '@auth/express']: '5.0.0' } : {}) };
      // A create-next-app tsconfig ("@/*" for the root): the docs' imports as they are.
      const out = init({ mode: 'selfHosted', framework, auth }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: deps }), 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }', 'auth.ts': 'export const { auth } = NextAuth({});\n' }) });
      const example = EXAMPLES['setup']![framework]![auth]!.find((f) => f.path.endsWith('filelayer.ts'))!;
      const written = out.files.find((f) => f.path.endsWith('filelayer.ts'))!;
      assert.equal(written.diff!.split('\n').map((l) => l.slice(1)).join('\n'), example.code, `${framework}/${auth}`);
      assert.match(example.code, /database: new Pool/);
      assert.match(EXAMPLES['setup']![framework]![auth]!.find((f) => f.path === '(shell)')!.code, /^npm i filelayer@next pg\n/);
      assert.doesNotMatch(EXAMPLES['setupManaged']![framework]![auth]!.find((f) => f.path.endsWith('filelayer.ts'))!.code, /database:/);
    }
  }
  const llms = readFileSync(join(import.meta.dirname, '..', 'llms-full.txt'), 'utf8');
  const nextClerk = llms.slice(llms.indexOf('### setup\n'), llms.indexOf('#### next, authjs'));
  assert.match(nextClerk, /npm i filelayer@next pg/);
  assert.match(nextClerk, /storage: s3\(/);
});

test('init names only what is not installed yet, before --apply when the files import pg', () => {
  const all = { next: '15.0.0', filelayer: '1.0.0-alpha.2', pg: '8.13.0' };
  const done = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: all, devDependencies: { '@types/pg': '8.11.0' } }) }) });
  assert.ok(!done.next.some((l) => /^Install/.test(l)), 'everything is installed: no install step');
  const noTypes = init({ mode: 'selfHosted' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: all }) }) });
  assert.equal(noTypes.next[0], 'Install first: npm i -D @types/pg');
  const applied = init({ mode: 'selfHosted', apply: true }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', filelayer: '1.0.0-alpha.2' } }) }) });
  assert.equal(applied.next[0], 'Install: npm i pg && npm i -D @types/pg. The setup file just written imports pg: the app does not build without it.');
  assert.ok(!applied.next.some((l) => l.startsWith('Nothing was written')));
  const managed = init({ mode: 'managed' }, { cwd: project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', filelayer: '1.0.0-alpha.2' } }) }) });
  assert.ok(!managed.next.some((l) => /^Install/.test(l)), 'Managed needs nothing more');
});

test('the docs and the Clerk setups agree on roles: the map, which roles it generates and why, and the upload\'s access', () => {
  const ref = readFileSync(join(import.meta.dirname, '..', 'docs', 'REFERENCE.md'), 'utf8');
  for (const task of ['setup', 'setupManaged'] as const) {
    for (const fw of ['next', 'express'] as const) {
      const code = EXAMPLES[task]![fw]!['clerk']!.find((f) => f.path.endsWith('filelayer.ts'))!.code;
      const map = /const ROLES: Record<string, ([^>]+)> = (\{[^}]*\})/.exec(code)!;
      assert.equal(map[1], '"viewer" | "member" | "admin" | "owner"', 'a custom role can be mapped to any of the four');
      const roles = Object.fromEntries([...map[2]!.matchAll(/"([^"]+)": "([^"]+)"/g)].map((m) => [m[1], m[2]]));
      assert.deepEqual(roles, { 'org:admin': 'admin', 'org:member': 'member' });
      assert.match(code, /viewer or owner/);
      for (const [clerk, role] of Object.entries(roles)) assert.ok(ref.includes(`\`${clerk}\` is ${role}`), `REFERENCE names ${clerk} as ${role}`);
    }
  }
  assert.match(ref, /generates no viewer and no owner/);
  assert.match(ref, /\| viewer \| visible \| no \|/);
  for (const fw of ['next', 'express'] as const) {
    const upload = Object.values(EXAMPLES['upload']![fw]!)[0]![0]!.code;
    assert.match(upload, /files\.upload\(file, \{ access: "workspace" \}\)/);
    assert.match(upload, /"private" \(the defaultAccess setting\)/);
  }
  const llms = readFileSync(join(import.meta.dirname, '..', 'llms-full.txt'), 'utf8');
  assert.match(llms, /A new file is private, seen only by its uploader, unless it is uploaded with access "workspace"/);
});

test('the init command prints a short summary, and everything with --json', async () => {
  const { execFileSync } = await import('node:child_process');
  const cli = join(import.meta.dirname, '..', 'src', 'cli.ts');
  const dir = project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', '@clerk/nextjs': '6.0.0', filelayer: '1.0.0-alpha.2' } }) });
  const text = execFileSync(process.execPath, [cli, 'init', '--mode', 'selfHosted'], { cwd: dir, encoding: 'utf8' });
  assert.ok(text.length < 6000, `${text.length} characters`);
  assert.match(text, /^filelayer init: would write \(nothing written yet\)\n  create  lib\/filelayer\.ts\n/);
  assert.match(text, /  modify  package\.json/);
  assert.match(text, /\n  1\. Install first: npm i pg && npm i -D @types\/pg\. /, 'filelayer is in package.json already: only pg');
  assert.match(text, /\n  2\. Nothing was written\. Run npx filelayer init --apply to write these files\.\n/);
  assert.doesNotMatch(text, /apply: true/);
  assert.match(text, /npx filelayer init --json \(add --apply to write them\)\n$/);
  assert.doesNotMatch(text, /^\+/m, 'no file contents');
  assert.match(text, /Set the environment variables listed above\./);
  assert.doesNotMatch(text, /listed in env/);
  const full = JSON.parse(execFileSync(process.execPath, [cli, 'init', '--mode', 'selfHosted', '--json'], { cwd: dir, encoding: 'utf8' })) as { files: Array<{ path: string; diff: string }> };
  assert.match(full.files.find((f) => f.path === 'lib/filelayer.ts')!.diff, /database: new Pool/);
  // Other tools still print JSON.
  assert.equal(JSON.parse(execFileSync(process.execPath, [cli, 'explain_error', 'not_found'], { encoding: 'utf8' })).code, 'not_found');
});

test('init refuses a folder with neither Next.js nor Express, saying what to pass', () => {
  assert.throws(() => init({}, { cwd: project({ 'package.json': '{}' }) }), /pass framework/);
});

test('the CLI takes prove_isolation\'s sessions from a file or the environment, and never shows them back (N26)', async () => {
  const { run, USAGE } = await import('../src/build-tools/cli.ts');
  assert.doesNotMatch(USAGE, /--a\b(?!-file)|--b\b(?!-file)/, 'the usage shows no session on the command line');
  const missing = await run('prove_isolation', { baseUrl: 'http://127.0.0.1:1' });
  const fix = JSON.stringify(missing.output);
  assert.equal(missing.ok, false);
  assert.match(fix, /--a-file/);
  assert.match(fix, /FILELAYER_A_HEADERS/);
  assert.doesNotMatch(fix, /--a '/);

  const dir = mkdtempSync(join(tmpdir(), 'fl-sessions-'));
  writeFileSync(join(dir, 'a.json'), JSON.stringify({ cookie: '__session=secret-a-cookie' }));
  const old = process.env['FILELAYER_B_HEADERS'];
  process.env['FILELAYER_B_HEADERS'] = JSON.stringify({ headers: { cookie: '__session=secret-b-cookie' } });
  try {
    const out = await run('prove_isolation', { baseUrl: 'http://127.0.0.1:1', 'a-file': join(dir, 'a.json') });
    const text = JSON.stringify(out.output);
    assert.doesNotMatch(text, /needs two sessions/, 'both sessions were read');
    assert.doesNotMatch(text, /secret-a-cookie|secret-b-cookie/, 'and neither is in the output');
  } finally {
    if (old === undefined) delete process.env['FILELAYER_B_HEADERS']; else process.env['FILELAYER_B_HEADERS'] = old;
  }
});

test('check names the bucket settings that are missing: an error when some are, config_missing when none are (N25)', async () => {
  const base = await serve(goodApp);
  const selfHosted = { 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),') };
  const some = await check({ baseUrl: base }, { cwd: project(selfHosted), env: { DATABASE_URL: 'x', S3_ENDPOINT: 'https://s3.test', S3_BUCKET: 'b' } });
  const f = some.findings.find((x) => x.id === 's3_settings_missing');
  assert.equal(f?.severity, 'error');
  assert.match(f!.message, /^S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY are not set/);
  const none = await check({ baseUrl: base }, { cwd: project(selfHosted), env: { DATABASE_URL: 'x' } });
  assert.equal(none.ok, false);
  assert.match(none.findings.find((x) => x.id === 'config_missing')!.message, /the bucket \(S3_ENDPOINT, S3_BUCKET/);
});

/** A project whose own `pg` is a stand-in that runs its queries on the given PGlite. */
function withPg(files: Record<string, string>, key: string): Record<string, string> {
  return {
    ...files,
    'package.json': '{"name":"app"}',
    'node_modules/pg/package.json': '{"name":"pg","main":"index.js"}',
    'node_modules/pg/index.js': `exports.Client = class { constructor(c) { this.url = c.connectionString; } async connect() { if (this.url === 'postgres://down') throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); } query(sql, params) { return globalThis[${JSON.stringify(key)}].query(sql, params); } async end() {} };`,
  };
}

test('check is never green without checking the database and the bucket: config_missing names what it could not check', async () => {
  const base = await serve(goodApp);
  const selfHosted = { 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),') };
  const out = await check({ baseUrl: base }, { cwd: project(selfHosted), env: {} });
  assert.equal(out.ok, false);
  const f = out.findings.find((x) => x.id === 'config_missing');
  assert.equal(f?.severity, 'error');
  assert.match(f!.message, /the database \(DATABASE_URL is not set\)/);
  assert.match(f!.message, /the bucket/);
  assert.match(f!.fix!, /\.env\.local/);
  // DATABASE_URL set but no pg in the project: still not a pass.
  const noPg = await check({ baseUrl: base }, { cwd: project({ ...selfHosted, 'package.json': '{"name":"app"}' }), env: { DATABASE_URL: 'postgres://u:secret-pw@h/db' } });
  assert.match(noPg.findings.find((x) => x.id === 'config_missing')!.message, /pg is not installed/);
  assert.ok(!JSON.stringify(noPg).includes('secret-pw'));
});

test('check reads the project\'s .env files, the process environment over them, and checks the database for real', async () => {
  const base = await serve(goodApp);
  const fresh = new PGlite();
  (globalThis as Record<string, unknown>)['__fl_check_db'] = fresh;
  const files = withPg({ 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),') }, '__fl_check_db');
  // Settings only in the files, the password in the one that wins; a bucket with a bad endpoint so the bucket is looked at.
  const dir = project({ ...files, '.env': 'DATABASE_URL=postgres://down\nS3_BUCKET=b\n', '.env.local': 'DATABASE_URL="postgres://u:secret-pw@h/db"\nS3_ENDPOINT=not a url\n', '.env.development.local': 'export S3_ACCESS_KEY_ID=k\nS3_SECRET_ACCESS_KEY=s # local\n' });
  const empty = await check({ baseUrl: base }, { cwd: dir, env: {} });
  assert.ok(!empty.findings.some((x) => x.id === 'config_missing'), JSON.stringify(empty.findings));
  assert.ok(empty.findings.some((x) => x.id === 's3_endpoint_invalid'), 'the bucket settings came from the files');
  assert.equal(empty.findings.find((x) => x.id === 'schema_missing')?.severity, 'error', JSON.stringify(empty.findings));
  assert.equal(empty.ok, false);
  assert.ok(!JSON.stringify(empty).includes('secret-pw'));
  await migrate(fresh as never);
  const migrated = await check({ baseUrl: base }, { cwd: dir, env: {} });
  assert.ok(!migrated.findings.some((x) => /^schema_|^database_/.test(x.id)), JSON.stringify(migrated.findings));
  // A database migrated by a newer version that does not say it accepts this one cannot pass (N318);
  // one that says it does is a warning, as the core uses it.
  await fresh.exec('INSERT INTO filelayer.schema_version (version) VALUES (999)');
  const ahead = (await check({ baseUrl: base }, { cwd: dir, env: {} })).findings.find((x) => x.id === 'schema_ahead');
  assert.equal(ahead?.severity, 'error');
  assert.match(ahead!.message, /at 999; it needs filelayer for schema 999 or later/);
  await fresh.exec(`UPDATE filelayer.schema_version SET min_reader = ${SCHEMA_VERSION} WHERE version = 999`);
  const accepts = await check({ baseUrl: base }, { cwd: dir, env: {} });
  assert.equal(accepts.findings.find((x) => x.id === 'schema_ahead')?.severity, 'warning', JSON.stringify(accepts.findings));
  assert.match(accepts.findings.find((x) => x.id === 'schema_ahead')!.message, /at 999, newer than this version's \d+, and says it can work with this version/);
  await fresh.exec('DELETE FROM filelayer.schema_version WHERE version = 999');
  await fresh.exec('UPDATE filelayer.schema_version SET version = 1');
  assert.match((await check({ baseUrl: base }, { cwd: dir, env: {} })).findings.find((x) => x.id === 'schema_behind')!.message, /at 1; this version needs/);
  // The process environment wins over the files.
  const down = await check({ baseUrl: base }, { cwd: dir, env: { DATABASE_URL: 'postgres://down' } });
  assert.match(down.findings.find((x) => x.id === 'database_unreachable')!.message, /ECONNREFUSED/);
});

test('check looks at the API key it can check offline: format and checksum, never its value in a message', async () => {
  const base = await serve(goodApp);
  const dir = project({ 'lib/filelayer.ts': goodSetup });
  const cut = KEY.slice(0, -1);
  const bad = await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: cut } });
  const f = bad.findings.find((x) => x.id === 'api_key_invalid');
  assert.equal(f?.severity, 'error');
  assert.equal(bad.ok, false);
  assert.ok(!JSON.stringify(bad).includes(cut));
  assert.ok(!(await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: KEY } })).findings.some((x) => x.id === 'api_key_invalid'));
  assert.ok(!(await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: 'fl2_abcdefgh12345678' } })).findings.some((x) => x.id === 'api_key_invalid'), 'a later format goes to the service');
});

test('check calls the bucket with the app\'s keys: wrong keys and a missing bucket are errors, never with a key in them', async () => {
  const base = await serve(goodApp);
  const fresh = new PGlite();
  await migrate(fresh as never);
  (globalThis as Record<string, unknown>)['__fl_check_db2'] = fresh;
  const s3 = createLocalS3({ accessKeyId: 'AKCHECK', secretAccessKey: 'right-secret-value', bucket: 'files' });
  await s3.listen(0);
  // In front: the CORS preflight the bucket would answer, then everything else to the signing store.
  const front = createServer((req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(200, { ...(req.headers.origin === base ? { 'access-control-allow-origin': base } : {}), 'access-control-allow-methods': 'PUT, GET, HEAD' }); res.end(); return; }
    s3.server.emit('request', req, res);
  });
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
  servers.push(front, s3.server);
  const endpoint = `http://127.0.0.1:${(front.address() as { port: number }).port}`;
  const dir = project(withPg({ 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),') }, '__fl_check_db2'));
  const env = { DATABASE_URL: 'postgres://h/db', S3_ENDPOINT: endpoint, S3_BUCKET: 'files', S3_ACCESS_KEY_ID: 'AKCHECK', S3_SECRET_ACCESS_KEY: 'right-secret-value', FILELAYER_PUBLIC_URL: base };
  const good = await check({ baseUrl: base }, { cwd: dir, env });
  assert.ok(!good.findings.some((x) => x.id.startsWith('bucket_')), JSON.stringify(good.findings));
  assert.ok(s3.requestLog.some((r) => r.method === 'GET' && 'uploads' in r.query), 'a signed request reached the store');
  // N323: a store that copies on an unsigned x-amz-copy-source is an error; one that refuses it is not;
  // a check that gets no answer is an error too, never a pass. The check leaves nothing in the bucket.
  assert.ok(!good.findings.some((x) => x.id === 'storage_unsafe'), JSON.stringify(good.findings));
  s3.setCopySource('copy');
  const copies = (await check({ baseUrl: base }, { cwd: dir, env })).findings.find((x) => x.id === 'storage_unsafe');
  assert.equal(copies?.severity, 'error');
  assert.match(copies!.message, /unsigned x-amz-copy-source/);
  s3.setCopySource('refuse');
  assert.ok(!(await check({ baseUrl: base }, { cwd: dir, env })).findings.some((x) => x.id === 'storage_unsafe' || x.id === 'bucket_copy_check_failed'));
  s3.setCopySource('ignore');
  s3.injectFault({ method: 'PUT', status: 500, code: 'InternalError' });
  assert.equal((await check({ baseUrl: base }, { cwd: dir, env })).findings.find((x) => x.id === 'bucket_copy_check_failed')?.severity, 'error');
  s3.clearFaults();
  assert.deepEqual([...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')), []);
  assert.equal(s3.uploads.size, 0);
  const wrongSecret = await check({ baseUrl: base }, { cwd: dir, env: { ...env, S3_SECRET_ACCESS_KEY: 'wrong-secret-value' } });
  const denied = wrongSecret.findings.find((x) => x.id === 'bucket_access_denied');
  assert.equal(denied?.severity, 'error', JSON.stringify(wrongSecret.findings));
  assert.match(denied!.message, /403 SignatureDoesNotMatch/);
  assert.equal(wrongSecret.ok, false);
  assert.ok(!JSON.stringify(wrongSecret).includes('secret-value') && !JSON.stringify(wrongSecret).includes('AKCHECK'));
  const noBucket = await check({ baseUrl: base }, { cwd: dir, env: { ...env, S3_BUCKET: 'filez' } });
  assert.match(noBucket.findings.find((x) => x.id === 'bucket_not_found')!.message, /404 NoSuchBucket/);
  // A redirect is the endpoint or the region, not the keys; a 401 is the keys.
  s3.injectFault({ key: '', method: 'GET', status: 301, code: 'PermanentRedirect' });
  const moved = await check({ baseUrl: base }, { cwd: dir, env });
  assert.match(moved.findings.find((x) => x.id === 'bucket_wrong_region')?.fix ?? JSON.stringify(moved.findings), /S3_ENDPOINT.*S3_REGION/);
  assert.ok(!moved.findings.some((x) => x.id === 'bucket_access_denied'));
  s3.clearFaults();
  s3.injectFault({ key: '', method: 'GET', status: 401, code: 'Unauthorized' });
  assert.match((await check({ baseUrl: base }, { cwd: dir, env })).findings.find((x) => x.id === 'bucket_access_denied')!.message, /401 Unauthorized/);
  s3.clearFaults();
});

/**
 * The CORS rule an S3 bucket applies to a preflight, as the S3 documentation says (read 30 Dec 2026):
 * https://docs.aws.amazon.com/AmazonS3/latest/userguide/cors.html, "How does Amazon S3 evaluate the CORS
 * configuration on a bucket?": "uses the first CORSRule rule that matches", where the Origin must match
 * AllowedOrigins, the Access-Control-Request-Method must match AllowedMethods, and "The headers listed in the
 * Access-Control-Request-Headers header in a pre-flight request must match the headers in the AllowedHeaders
 * element". https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html, "AllowedHeaders
 * element": "Each header name in the Access-Control-Request-Headers header must match a corresponding entry"
 * and "Each AllowedHeaders string ... can contain at most one * wildcard character. For example,
 * <AllowedHeader>x-amz-*</AllowedHeader> will enable all Amazon-specific headers." Origins here are exact or
 * "*"; the documentation's one-wildcard origins (http://*.example.com) are not modelled. Case: the pages do not
 * say; header names are compared lower-cased, as HTTP header names are case-insensitive.
 * filelayer check's split of info and warning (D194 C01) is tested against this, not against AWS or R2
 * (LIMITATIONS says so), so it is pinned by a test of its own.
 */
type Rule = { origins: string[]; methods: string[]; headers: string[]; expose?: string[]; credentials?: boolean; echo?: boolean };
function corsRuleFor(rules: Rule[], origin: string, method: string, asked: string[]): Rule | undefined {
  const header = (entry: string, h: string) => {
    const [head, tail] = entry.toLowerCase().split('*', 2) as [string, string | undefined];
    return tail === undefined ? h === head : h.length >= head.length + tail.length && h.startsWith(head) && h.endsWith(tail);
  };
  return rules.find((r) => (r.origins.includes('*') || r.origins.includes(origin)) && r.methods.includes(method) && asked.every((h) => r.headers.some((e) => header(e, h.toLowerCase()))));
}

test('the S3 stand-in picks a CORS rule as the S3 documentation says: the first whose origin, method and every header match', () => {
  const a: Rule = { origins: ['https://app.example'], methods: ['PUT'], headers: ['content-type'] };
  const b: Rule = { origins: ['*'], methods: ['GET', 'PUT'], headers: ['x-amz-*'] };
  assert.equal(corsRuleFor([a, b], 'https://app.example', 'PUT', ['content-type']), a, 'the first rule that matches');
  assert.equal(corsRuleFor([b, a], 'https://app.example', 'PUT', []), b, 'order decides, not how specific a rule is');
  assert.equal(corsRuleFor([a], 'https://other.example', 'PUT', ['content-type']), undefined, 'origin must match');
  assert.equal(corsRuleFor([a], 'https://app.example', 'DELETE', []), undefined, 'method must be listed');
  assert.equal(corsRuleFor([a], 'https://app.example', 'PUT', ['content-type', 'x-other']), undefined, 'every requested header must match an entry');
  assert.equal(corsRuleFor([a, b], 'https://app.example', 'PUT', ['content-type', 'x-other']), undefined, 'no rule then, not a partial one');
  assert.equal(corsRuleFor([b], 'https://x.example', 'GET', ['x-amz-meta-filelayer-check', 'X-Amz-Date']), b, 'x-amz-* matches every x-amz- header, in any case');
  assert.equal(corsRuleFor([b], 'https://x.example', 'GET', ['x-amz']), undefined, 'the wildcard stands after the prefix, not instead of it');
  const any: Rule = { ...b, headers: ['*'] };
  assert.equal(corsRuleFor([any], 'https://x.example', 'GET', ['anything']), any, '"*" alone matches any header');
  const mid: Rule = { ...b, headers: ['x-*-check'] };
  assert.equal(corsRuleFor([mid], 'https://x.example', 'GET', ['x-amz-meta-filelayer-check']), mid, 'a wildcard in the middle matches what lies between');
  assert.equal(corsRuleFor([mid], 'https://x.example', 'GET', ['x-check']), undefined, 'but the prefix and the suffix do not overlap');
});

test('check warns of a bucket open to anyone, a CORS rule for any origin and kept versions, and says what it could not read (D194)', async () => {
  const base = await serve(goodApp);
  const fresh = new PGlite();
  await migrate(fresh as never);
  (globalThis as Record<string, unknown>)['__fl_check_db3'] = fresh;
  const s3 = createLocalS3({ accessKeyId: 'AKCHECK', secretAccessKey: 'right-secret-value', bucket: 'files' });
  await s3.listen(0);
  // A bucket's CORS rules, answered by corsRuleFor (below, and its own test) the way the S3 documentation
  // describes. echo: answer the asking origin instead of "*" (R2 and others do).
  const appRule: Rule = { origins: [base], methods: ['PUT', 'GET', 'HEAD'], headers: ['content-type'], expose: ['etag'] };
  const uploadOnly: Rule = { origins: ['*'], methods: ['PUT'], headers: ['content-type'], expose: ['etag'] };
  // The rules the app should have: its own origin, and nothing for any other.
  let rules: Rule[] = [appRule];
  // hang: preflights from this origin get no answer, as a bucket that drops them; hangMethod, only those for it.
  let hang: string | null = null;
  let hangMethod: string | null = null;
  const front = createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      const origin = String(req.headers.origin);
      const method = String(req.headers['access-control-request-method']);
      if (origin === hang && (hangMethod === null || method === hangMethod)) return;
      const asked = String(req.headers['access-control-request-headers'] ?? '').toLowerCase().split(',').map((h) => h.trim()).filter(Boolean);
      const rule = corsRuleFor(rules, origin, method, asked);
      res.writeHead(rule ? 200 : 403, rule ? { 'access-control-allow-origin': rule.origins.includes('*') && !rule.echo ? '*' : origin, 'access-control-allow-methods': rule.methods.join(', '), 'access-control-allow-headers': asked.join(', '), ...(rule.expose ? { 'access-control-expose-headers': rule.expose.join(', ') } : {}), ...(rule.credentials ? { 'access-control-allow-credentials': 'true' } : {}) } : {});
      res.end(); return;
    }
    s3.server.emit('request', req, res);
  });
  await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
  servers.push(front, s3.server);
  const endpoint = `http://127.0.0.1:${(front.address() as { port: number }).port}`;
  const dir = project(withPg({ 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),') }, '__fl_check_db3'));
  const env = { DATABASE_URL: 'postgres://h/db', S3_ENDPOINT: endpoint, S3_BUCKET: 'files', S3_ACCESS_KEY_ID: 'AKCHECK', S3_SECRET_ACCESS_KEY: 'right-secret-value', FILELAYER_PUBLIC_URL: base };
  const ids = async () => (await check({ baseUrl: base }, { cwd: dir, env })).findings.filter((x) => x.id.startsWith('bucket_')).map((x) => `${x.id}:${x.severity}`).sort();
  const PAB = (v: boolean[]) => ({ body: `<PublicAccessBlockConfiguration><BlockPublicAcls>${v[0]}</BlockPublicAcls><IgnorePublicAcls>${v[1]}</IgnorePublicAcls><BlockPublicPolicy>${v[2]}</BlockPublicPolicy><RestrictPublicBuckets>${v[3]}</RestrictPublicBuckets></PublicAccessBlockConfiguration>` });
  const VERSIONED = { body: '<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>' };
  const EXPIRES = { body: '<LifecycleConfiguration><Rule><ID>old</ID><Status>Enabled</Status><NoncurrentVersionExpiration><NoncurrentDays>7</NoncurrentDays></NoncurrentVersionExpiration></Rule></LifecycleConfiguration>' };

  // A private bucket with a CORS rule for the app only, on a service without those settings (501): nothing.
  assert.deepEqual(await ids(), []);
  // The same with every setting right, as AWS answers them: nothing.
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: EXPIRES });
  assert.deepEqual(await ids(), []);

  // 06's N1: preflights from any origin that get no answer end in time, and say so; they are not a pass.
  hang = 'https://filelayer-check.invalid'; PREFLIGHT.ms = 300;
  try {
    const t0 = Date.now();
    assert.deepEqual(await ids(), ['bucket_cors_unchecked:warning']);
    assert.ok(Date.now() - t0 < 10_000, 'each preflight ends at its timeout');
    // The app's own origin unanswered is the endpoint not answering (08, 1 Jan): an error, in time too.
    hang = base; const t1 = Date.now();
    assert.deepEqual(await ids(), ['bucket_settings_unchecked:warning', 'bucket_unreachable:error'], 'and the checks after it say they were skipped');
    assert.ok(Date.now() - t1 < 10_000, 'the app origin preflight ends at its timeout');
  } finally { hang = null; PREFLIGHT.ms = 10_000; }

  // C01 (ROADMAP check-bucket-cors-wildcard), asked from an origin nobody owns. The upload-only rule for
  // every origin (PUT, content-type only, ETag only, no credentials) is information, not a problem.
  const anyOrigin = async () => (await check({ baseUrl: base }, { cwd: dir, env })).findings.filter((x) => x.id.startsWith('bucket_cors'));
  rules = [appRule, uploadOnly];
  assert.deepEqual((await anyOrigin()).map((x) => `${x.id}:${x.severity}`), ['bucket_cors_any_origin_uploads:info']);
  // 06's N1c: one preflight unanswered and a rule open to every origin: both are said.
  hang = 'https://filelayer-check.invalid'; hangMethod = 'DELETE'; PREFLIGHT.ms = 300;
  try {
    const both = await anyOrigin();
    assert.deepEqual(both.map((x) => `${x.id}:${x.severity}`), ['bucket_cors_unchecked:warning', 'bucket_cors_any_origin_uploads:info']);
    assert.match(both[0]!.message, /^1 of 6 CORS preflights/);
  } finally { hang = null; hangMethod = null; PREFLIGHT.ms = 10_000; }
  assert.equal((await check({ baseUrl: base }, { cwd: dir, env })).ok, true);
  // 06 (D194, point 2): severity info is not a problem wherever the output goes. run() is what both
  // consumers in this package read: the CLI's exit code (src/cli.ts, ok ? 0 : 1) and the MCP server's
  // isError (!ok). An output whose only finding is info is ok, and nothing in it is an error. run('check')
  // reads the folder and the environment of the process (src/build-tools/cli.ts), as the CLI and the MCP
  // server do, so they are set for the call and put back.
  const was = { cwd: process.cwd(), env: { ...process.env } };
  let viaRun: Awaited<ReturnType<typeof run>>;
  try {
    process.chdir(dir);
    Object.assign(process.env, env);
    viaRun = await run('check', { baseUrl: base });
  } finally {
    process.chdir(was.cwd);
    for (const k of Object.keys(env)) if (was.env[k] === undefined) delete process.env[k]; else process.env[k] = was.env[k];
  }
  const severities = (viaRun.output as { findings: Array<{ severity: string }> }).findings.map((f) => f.severity);
  assert.deepEqual([viaRun.ok, (viaRun.output as { ok: boolean }).ok, severities], [true, true, ['info']], JSON.stringify(viaRun.output));
  rules = [appRule, { ...uploadOnly, echo: true }];
  assert.deepEqual((await anyOrigin()).map((x) => `${x.id}:${x.severity}`), ['bucket_cors_any_origin_uploads:info'], 'echoing the origin is the same rule');
  // Any more than that is a warning, each saying what is more: "*" with GET; GET for every origin in a
  // rule of its own, with no PUT; credentials; any header; another exposed header; a rule that repeats
  // whatever origin asks.
  const warned = async (rule: Rule[]) => { rules = rule; const f = await anyOrigin(); assert.deepEqual(f.map((x) => `${x.id}:${x.severity}`), ['bucket_cors_any_origin:warning'], JSON.stringify(rule)); return f[0]!.message; };
  assert.match(await warned([appRule, { ...uploadOnly, methods: ['PUT', 'GET', 'HEAD'] }]), /GET, so any site can read.*other methods \(HEAD\)/);
  assert.match(await warned([appRule, { origins: ['*'], methods: ['GET'], headers: [] }]), /^(?!.*other methods).*GET, so any site can read/);
  assert.match(await warned([appRule, { ...uploadOnly, credentials: true }]), /credentials/);
  assert.match(await warned([appRule, { ...uploadOnly, headers: ['*'] }]), /headers beyond a closed list/);
  // 10: a wildcard inside a header name is no closed list either.
  assert.match(await warned([appRule, { ...uploadOnly, headers: ['content-type', 'x-amz-*'] }]), /headers beyond a closed list/);
  assert.match(await warned([appRule, { ...uploadOnly, headers: ['content-type', 'x-amz-meta-*'] }]), /headers beyond a closed list/);
  rules = [appRule, { ...uploadOnly, headers: ['content-type', 'x-app-*'] }];
  assert.deepEqual((await anyOrigin()).map((x) => x.severity), ['info'], 'a wildcard the made-up header does not match is not seen, as LIMITATIONS says');
  // 10: a rule for every origin with no PUT and no GET, only HEAD, POST or DELETE, is seen too.
  for (const m of ['HEAD', 'POST', 'DELETE']) assert.match(await warned([appRule, { origins: ['*'], methods: [m], headers: [] }]), new RegExp(`other methods \\(${m}\\)`));
  assert.match(await warned([appRule, { ...uploadOnly, expose: ['etag', 'x-amz-meta-owner'] }]), /exposed headers other than ETag \(x-amz-meta-owner\)/);
  assert.match(await warned([{ ...appRule, origins: ['*'], echo: true }]), /filelayer-check\.invalid, an origin made up/);
  // The question is asked whatever the app's own origin got: no PUT for the app (an error) does not hide
  // GET for everyone, and the bucket checks after it still run.
  rules = [{ origins: ['*'], methods: ['GET'], headers: [] }];
  s3.setAnonymous({ read: true });
  assert.deepEqual(await ids(), ['bucket_cors:error', 'bucket_cors_any_origin:warning', 'bucket_public_read:warning']);
  s3.setAnonymous({});
  rules = [appRule];

  // B01 and B04/B06: with no credentials, a read and a listing.
  s3.setAnonymous({ read: true });
  assert.deepEqual(await ids(), ['bucket_public_read:warning']);
  s3.setAnonymous({ list: true });
  assert.deepEqual(await ids(), ['bucket_public_list:warning']);
  s3.setAnonymous({});

  // B02: one setting off, or no block on the bucket at all.
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, false, true]), versioning: VERSIONED, lifecycle: EXPIRES });
  const off = (await check({ baseUrl: base }, { cwd: dir, env })).findings.find((x) => x.id === 'bucket_public_access_block_off');
  assert.match(off?.message ?? '', /BlockPublicPolicy off/);
  s3.setBucketSettings({ publicAccessBlock: { status: 404, code: 'NoSuchPublicAccessBlockConfiguration' }, versioning: VERSIONED, lifecycle: EXPIRES });
  assert.deepEqual(await ids(), ['bucket_public_access_block_off:warning']);

  // B08: versions kept with no rule expiring them, a rule that is disabled, and no rules at all.
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { body: EXPIRES.body.replace('<Status>Enabled</Status>', '<Status>Disabled</Status>') } });
  assert.deepEqual(await ids(), ['bucket_versions_kept:warning']);
  // A rule that is on but expires only current objects (06's T4): older versions are kept.
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { body: '<LifecycleConfiguration><Rule><ID>cur</ID><Status>Enabled</Status><Expiration><Days>30</Days></Expiration></Rule></LifecycleConfiguration>' } });
  assert.deepEqual(await ids(), ['bucket_versions_kept:warning'], 'an Expiration rule does not expire older versions');
  // A rule that expires older versions under one prefix, in a Filter or the older rule-level form, or for
  // some tag or size only (06's N2): the rest of the bucket keeps them.
  for (const narrow of ['<Filter><Prefix>logs/</Prefix></Filter>', '<Prefix>logs/</Prefix>', '<Filter><Tag><Key>k</Key><Value>v</Value></Tag></Filter>', '<Filter><ObjectSizeGreaterThan>1024</ObjectSizeGreaterThan></Filter>']) {
    s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { body: EXPIRES.body.replace('<Status>', `${narrow}<Status>`) } });
    assert.deepEqual(await ids(), ['bucket_versions_kept:warning'], `a rule narrowed by ${narrow} covers only part of the bucket`);
  }
  // A rule that keeps the newest N older versions (06's N4) keeps them with no end: a purged file's bytes stay.
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { body: EXPIRES.body.replace('</NoncurrentVersionExpiration>', '<NewerNoncurrentVersions>3</NewerNoncurrentVersions></NoncurrentVersionExpiration>') } });
  assert.deepEqual(await ids(), ['bucket_versions_kept:warning'], 'NewerNoncurrentVersions keeps the newest older versions with no end');
  // The same field in a transition of a rule that expires every older version changes nothing (08, 1 Jan).
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { body: EXPIRES.body.replace('<NoncurrentVersionExpiration>', '<NoncurrentVersionTransition><NoncurrentDays>1</NoncurrentDays><StorageClass>GLACIER</StorageClass><NewerNoncurrentVersions>2</NewerNoncurrentVersions></NoncurrentVersionTransition><NoncurrentVersionExpiration>') } });
  assert.deepEqual(await ids(), [], 'NewerNoncurrentVersions in a transition is not a kept version');
  // An empty prefix is the whole bucket.
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { body: EXPIRES.body.replace('<Status>', '<Filter><Prefix></Prefix></Filter><Status>') } });
  assert.deepEqual(await ids(), [], 'an empty prefix covers the whole bucket');
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { status: 404, code: 'NoSuchLifecycleConfiguration' } });
  assert.deepEqual(await ids(), ['bucket_versions_kept:warning']);
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: { body: '<VersioningConfiguration/>' } });
  assert.deepEqual(await ids(), [], 'never versioned: no lifecycle needed');

  // A setting these keys may not read is said, never a pass.
  s3.setBucketSettings({ publicAccessBlock: { status: 403, code: 'AccessDenied' }, versioning: { status: 403, code: 'AccessDenied' } });
  const denied = (await check({ baseUrl: base }, { cwd: dir, env })).findings.find((x) => x.id === 'bucket_settings_unchecked');
  assert.equal(denied?.severity, 'warning');
  assert.match(denied!.message, /public access block .*GetBucketPublicAccessBlock.*versioning .*GetBucketVersioning.*not a pass/);
  s3.setBucketSettings({ publicAccessBlock: PAB([true, true, true, true]), versioning: VERSIONED, lifecycle: { status: 403, code: 'AccessDenied' } });
  assert.match((await check({ baseUrl: base }, { cwd: dir, env })).findings.find((x) => x.id === 'bucket_settings_unchecked')?.message ?? '', /GetLifecycleConfiguration/);
  s3.setBucketSettings({});

  // Nothing is left in the bucket, and the warnings do not make check fail.
  assert.deepEqual([...s3.objects.keys()].filter((k) => k.startsWith('filelayer-probe/')), []);
  s3.setAnonymous({ read: true, list: true });
  rules = [{ ...appRule, origins: ['*'] }];
  const all = await check({ baseUrl: base }, { cwd: dir, env });
  assert.deepEqual(all.findings.filter((x) => x.id.startsWith('bucket_')).map((x) => x.id).sort(), ['bucket_cors_any_origin', 'bucket_public_list', 'bucket_public_read']);
  assert.ok(all.findings.every((x) => !x.id.startsWith('bucket_') || x.severity === 'warning'));
  assert.ok(!JSON.stringify(all).includes('right-secret-value') && !JSON.stringify(all).includes('AKCHECK'));
  s3.setAnonymous({});
  rules = [appRule];

  // 06: when the bucket acts on unsigned copy headers, check writes nothing more to it and skips these
  // checks; the output says so, since the files already in the bucket may still be readable.
  s3.setAnonymous({ read: true });
  s3.setCopySource('copy');
  const unsafe = await check({ baseUrl: base }, { cwd: dir, env });
  assert.deepEqual(unsafe.findings.filter((x) => x.id.startsWith('bucket_') || x.id === 'storage_unsafe').map((x) => `${x.id}:${x.severity}`).sort(), ['bucket_settings_unchecked:warning', 'storage_unsafe:error']);
  assert.match(unsafe.findings.find((x) => x.id === 'bucket_settings_unchecked')!.message, /no credentials.*storage_unsafe.*not a pass/);
  s3.setCopySource('ignore');
  s3.setAnonymous({});

  // 06 (D194, point 3): no CORS rule for the app (bucket_cors, an error) does not stop the checks after it,
  // since the app's own signed calls do not go through CORS. With keys that may not read the settings, they
  // come out unchecked, naming what was denied, and not as a pass; and an open bucket is still found.
  rules = [];
  s3.setBucketSettings({ publicAccessBlock: { status: 403, code: 'AccessDenied' }, versioning: { status: 403, code: 'AccessDenied' } });
  const noCors = await check({ baseUrl: base }, { cwd: dir, env });
  assert.deepEqual(noCors.findings.filter((x) => x.id.startsWith('bucket_')).map((x) => `${x.id}:${x.severity}`).sort(), ['bucket_cors:error', 'bucket_settings_unchecked:warning'], JSON.stringify(noCors.findings));
  assert.match(noCors.findings.find((x) => x.id === 'bucket_settings_unchecked')!.message, /GetBucketPublicAccessBlock.*GetBucketVersioning.*not a pass/);
  assert.equal(noCors.ok, false);
  s3.setAnonymous({ read: true });
  assert.deepEqual(await ids(), ['bucket_cors:error', 'bucket_public_read:warning', 'bucket_settings_unchecked:warning']);
  s3.setAnonymous({});
  s3.setBucketSettings({});
  rules = [appRule];
});

test('a refused S3 call says "failed with <status> <code>": the text check reads the answer from', async () => {
  const s3 = createLocalS3({ accessKeyId: 'AKTEXT', secretAccessKey: 'text-secret', bucket: 'files' });
  await s3.listen(0);
  servers.push(s3.server);
  const store = new S3Storage({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKTEXT', secretAccessKey: 'other-secret' });
  await assert.rejects(store.listOpenUploads('x/'), (e: Error) => /failed with 403 SignatureDoesNotMatch$/.test(e.message));
});

test('check without baseUrl tries PORT, and says which port it tried', async () => {
  const dir = project({ 'lib/filelayer.ts': goodSetup });
  const withPort = await check({}, { cwd: dir, env: { FILELAYER_API_KEY: KEY, PORT: '1' } });
  assert.match(withPort.findings.find((x) => x.id === 'app_not_running')!.message, /http:\/\/localhost:1 \(port from PORT\)/);
  const fromFile = await check({}, { cwd: project({ 'lib/filelayer.ts': goodSetup, '.env.local': 'PORT=2\n' }), env: { FILELAYER_API_KEY: KEY } });
  assert.match(fromFile.findings.find((x) => x.id === 'app_not_running')!.message, /localhost:2 /);
  assert.match(withPort.findings.find((x) => x.id === 'app_not_running')!.fix!, /--baseUrl/);
});

test('check warns when publicUrl is plain http outside this machine (N41)', async () => {
  const base = await serve(goodApp);
  const selfHosted = { 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ database: pool, storage: s3({}),') };
  const found = async (url: string) => (await check({ baseUrl: base }, { cwd: project(selfHosted), env: { DATABASE_URL: 'x', FILELAYER_PUBLIC_URL: url } })).findings.find((x) => x.id === 'public_url_not_https');
  for (const url of ['http://portal.example', 'http://10.0.0.5:3000']) {
    const f = await found(url);
    assert.equal(f?.severity, 'warning', url);
    assert.match(f!.fix!, /https/);
  }
  for (const url of ['https://portal.example', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) assert.equal(await found(url), undefined, url);
});

test('the CLI refuses a session in argv, unread: --a and --b, with a value or with =', async () => {
  const { parseArgs, run } = await import('../src/build-tools/cli.ts');
  for (const argv of [
    ['prove_isolation', '--baseUrl', 'http://127.0.0.1:1', '--a', '{"cookie":"__session=argv-secret-1"}', '--b-file', 'b.json'],
    ['prove_isolation', '--baseUrl', 'http://127.0.0.1:1', '--a-file', 'a.json', '--b={"cookie":"__session=argv-secret-2"}'],
    ['prove_isolation', '--a', '{not json argv-secret-3', '--b', 'argv-secret-4'],
  ]) {
    const { tool, input } = parseArgs(argv);
    assert.ok(!JSON.stringify(input).includes('argv-secret'), 'not kept in the parsed input');
    const out = await run(tool, input);
    assert.equal(out.ok, false);
    const text = JSON.stringify(out.output);
    assert.match(text, /puts a session on the command line/);
    assert.ok(!text.includes('argv-secret') && !text.includes('__session'), text);
  }
  // Other tools keep their --name value pairs.
  assert.deepEqual(parseArgs(['example', '--task', 'upload', '--framework', 'next']).input, { task: 'upload', framework: 'next' });
});

test('the CLI names a session source it cannot parse, and shows none of its content (N32)', async () => {
  const { run } = await import('../src/build-tools/cli.ts');
  const dir = mkdtempSync(join(tmpdir(), 'fl-sessions-'));
  const content = '{"cookie": "__session=topsecret-value-xyz", broken';
  writeFileSync(join(dir, 'a.json'), content);
  const old = process.env['FILELAYER_B_HEADERS'];
  process.env['FILELAYER_B_HEADERS'] = '["__session=other-secret-abc"]';
  try {
    for (const [input, source] of [[{ 'a-file': join(dir, 'a.json') }, '--a-file'], [{ a: { headers: {} } }, 'FILELAYER_B_HEADERS']] as const) {
      const out = await run('prove_isolation', { baseUrl: 'http://127.0.0.1:1', ...input });
      const text = JSON.stringify(out.output);
      assert.equal(out.ok, false);
      assert.match(text, new RegExp(`${source} is neither a JSON object of request headers nor header lines`));
      for (const piece of ['topsecret', 'xyz', 'other-secret', 'abc', '__session', 'broken']) assert.ok(!text.includes(piece), `${piece} in ${text}`);
    }
  } finally {
    if (old === undefined) delete process.env['FILELAYER_B_HEADERS']; else process.env['FILELAYER_B_HEADERS'] = old;
  }
});

test('init on Express: edits a TypeScript entry with two lines, with the import the project\'s style needs; never a .js or CommonJS one', () => {
  const pkg = (extra = {}) => JSON.stringify({ type: 'module', dependencies: { express: '5.0.0' }, ...extra });
  const entry = 'import express from "express";\nimport cors from "cors";\n\nconst app = express();\napp.use(express.json());\napp.listen(3000);\n';

  // TypeScript with NodeNext: ".js" on relative imports, the setup's own included.
  const nodenext = project({ 'package.json': pkg({ devDependencies: { typescript: '5.9.0' } }), 'tsconfig.json': '{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext" } }', 'src/index.ts': entry });
  const a = init({ mode: 'selfHosted', apply: true }, { cwd: nodenext });
  assert.deepEqual(a.files.map((f) => [f.path, f.action]), [['src/filelayer.ts', 'create'], ['.env.example', 'create'], ['src/index.ts', 'modify']]);
  const edited = readFileSync(join(nodenext, 'src/index.ts'), 'utf8');
  assert.equal(edited, 'import express from "express";\nimport cors from "cors";\nimport { fl } from "./filelayer.js";\n\nconst app = express();\napp.use(fl.options.mount, fl.handlers.express); // Filelayer, after the session middleware\napp.use(express.json());\napp.listen(3000);\n');
  assert.match(readFileSync(join(nodenext, 'src/filelayer.ts'), 'utf8'), /from "\.\/session\.js"/);
  // Run again: already mounted, left alone.
  const again = init({ mode: 'selfHosted', apply: true }, { cwd: nodenext });
  assert.ok(!again.files.some((f) => f.path === 'src/index.ts'));

  // Entry at the root, Node stripping the types (.ts imports): the import reaches into src/.
  const root = project({ 'package.json': pkg({ devDependencies: { typescript: '5.9.0' } }), 'tsconfig.json': '{ "compilerOptions": { "allowImportingTsExtensions": true, "noEmit": true } }', 'server.ts': entry.replace('const app', 'export const app') });
  init({ mode: 'managed', apply: true }, { cwd: root });
  assert.match(readFileSync(join(root, 'server.ts'), 'utf8'), /^import \{ fl \} from "\.\/src\/filelayer\.ts";$/m);
  assert.match(readFileSync(join(root, 'server.ts'), 'utf8'), /^export const app = express\(\);\napp\.use\(fl\.options\.mount, fl\.handlers\.express\);/m);

  // A JavaScript project: the setup as JavaScript, the .js entry printed, not edited.
  const js = project({ 'package.json': pkg(), 'src/index.js': entry });
  const c = init({ mode: 'selfHosted', apply: true }, { cwd: js });
  assert.deepEqual(c.files.map((f) => f.path), ['src/filelayer.js', '.env.example']);
  const setup = readFileSync(join(js, 'src/filelayer.js'), 'utf8');
  assert.doesNotMatch(setup, /: Request|import type|!,|!\)/, 'no TypeScript left');
  assert.match(setup, /from "\.\/session\.js"/);
  assert.equal(readFileSync(join(js, 'src/index.js'), 'utf8'), entry, 'the .js entry untouched');
  assert.ok(c.next.some((l) => /src\/index\.js is JavaScript/.test(l)));
  assert.ok(c.next.some((l) => l.trim() === 'import { fl } from "./filelayer.js";'));
  writeFileSync(join(js, 'check.mjs'), setup.replace(/^import .*$/gm, ''));
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', join(js, 'check.mjs')]), 'the JavaScript setup parses');

  // CommonJS in a .ts file: printed, not edited.
  const cjs = project({ 'package.json': pkg({ devDependencies: { typescript: '5.9.0' } }), 'src/index.ts': 'const express = require("express");\nconst app = express();\n' });
  const d = init({ mode: 'managed', apply: true }, { cwd: cjs });
  assert.ok(!d.files.some((f) => f.path === 'src/index.ts'));
  assert.ok(d.next.some((l) => /uses CommonJS/.test(l)));

  // An app created some other way: printed, not edited.
  const other = project({ 'package.json': pkg({ devDependencies: { typescript: '5.9.0' } }), 'src/index.ts': 'import express from "express";\nexport function make() { return express(); }\n' });
  const e = init({ mode: 'managed', apply: true }, { cwd: other });
  assert.ok(!e.files.some((f) => f.path === 'src/index.ts'));
  assert.ok(e.next.some((l) => /plain const app = express\(\)/.test(l)));
});

test('init on Express puts the mount after the session or auth middleware, and leaves an order it cannot read (E1)', () => {
  const pkg = (deps: Record<string, string>) => JSON.stringify({ type: 'module', dependencies: { express: '5.0.0', ...deps }, devDependencies: { typescript: '5.9.0' } });
  const withSession = 'import express from "express";\nimport session from "express-session";\nimport passport from "passport";\n\nconst app = express();\napp.use(express.json());\napp.use(session({ secret: "s" }));\napp.use(passport.initialize());\napp.use(passport.session());\napp.get("/", (_req, res) => res.send("ok"));\n';
  const a = project({ 'package.json': pkg({ 'express-session': '1.18.0', passport: '0.7.0' }), 'src/index.ts': withSession });
  init({ mode: 'managed', apply: true }, { cwd: a });
  const lines = readFileSync(join(a, 'src/index.ts'), 'utf8').split('\n');
  assert.equal(lines.findIndex((l) => l.includes('fl.handlers.express')), lines.findIndex((l) => l.includes('passport.session()')) + 1, 'right after the last session middleware');

  // Clerk: after clerkMiddleware().
  const clerk = 'import express from "express";\nimport { clerkMiddleware } from "@clerk/express";\n\nconst app = express();\napp.use(clerkMiddleware());\napp.use(express.json());\n';
  const b = project({ 'package.json': pkg({ '@clerk/express': '1.0.0' }), 'src/index.ts': clerk });
  init({ mode: 'managed', apply: true }, { cwd: b });
  assert.match(readFileSync(join(b, 'src/index.ts'), 'utf8'), /app\.use\(clerkMiddleware\(\)\);\napp\.use\(fl\.options\.mount, fl\.handlers\.express\);/);

  // Clerk without clerkMiddleware: getAuth(req) would throw, so the entry is left and the lines say why.
  const c = project({ 'package.json': pkg({ '@clerk/express': '1.0.0' }), 'src/index.ts': 'import express from "express";\n\nconst app = express();\n' });
  const out = init({ mode: 'managed', apply: true }, { cwd: c });
  assert.ok(!out.files.some((f) => f.path === 'src/index.ts'));
  assert.ok(out.next.some((l) => /does not use clerkMiddleware/.test(l)));

  // A session set up over several lines: the order cannot be read, so nothing is edited.
  const multi = 'import express from "express";\nimport session from "express-session";\n\nconst app = express();\napp.use(session({\n  secret: "s",\n}));\n';
  const d = project({ 'package.json': pkg({ 'express-session': '1.18.0' }), 'src/index.ts': multi });
  const out2 = init({ mode: 'managed', apply: true }, { cwd: d });
  assert.equal(readFileSync(join(d, 'src/index.ts'), 'utf8'), multi);
  assert.ok(out2.next.some((l) => /over several lines/.test(l)));
});

test('check warns when the address the app answers on is not an allowed origin (N36)', async () => {
  const files = { 'lib/filelayer.ts': goodSetup };
  const env = { FILELAYER_API_KEY: KEY };
  const fine = await check({ baseUrl: await serve(goodApp) }, { cwd: project(files), env });
  assert.ok(!fine.findings.some((f) => f.id === 'origin_not_allowed'), 'publicUrl is the address: nothing to say');
  const elsewhere = await check({ baseUrl: await serve(goodApp, {}, undefined, undefined, { publicUrl: 'https://portal.example' }) }, { cwd: project(files), env: { ...env, FILELAYER_PUBLIC_URL: 'https://portal.example' } });
  const f = elsewhere.findings.find((x) => x.id === 'origin_not_allowed');
  assert.equal(f?.severity, 'warning');
  assert.match(f!.message, /refuses changes from pages there \(this environment sets: https:\/\/portal\.example\)/);
  assert.match(f!.fix, /allowedOrigins/);
});

// ------------------------------------------------------------------ Clerk's middleware (P1, W50)

const clerkTemplate = `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

const isPublic = createRouteMatcher(["/", "/sign-in(.*)"]);

export default clerkMiddleware(async (auth, req) => {
  if (!isPublic(req)) await auth.protect();
});
`;
const clerkApp = (middleware: string) => project({
  'package.json': JSON.stringify({ dependencies: { next: '15.5.0', '@clerk/nextjs': '7.0.0' } }),
  'src/app/page.tsx': 'export default function Page() { return null; }\n',
  'src/middleware.ts': middleware,
});

test('init with Clerk adds the handler route to the routes Clerk leaves public, only with apply, once', () => {
  const dir = clerkApp(clerkTemplate);
  const dry = init({ mode: 'managed' }, { cwd: dir });
  const planned = dry.files.find((f) => f.path === 'src/middleware.ts');
  assert.equal(planned?.action, 'modify');
  assert.match(planned?.diff ?? '', /\+ {2}"\/api\/filelayer\/\(\.\*\)",/);
  assert.ok(dry.next.some((l) => /src\/middleware\.ts: adds "\/api\/filelayer\/\(\.\*\)"/.test(l) && /signed out/.test(l)), JSON.stringify(dry.next));
  assert.equal(readFileSync(join(dir, 'src/middleware.ts'), 'utf8'), clerkTemplate, 'nothing written without apply');
  init({ mode: 'managed', apply: true }, { cwd: dir });
  assert.match(readFileSync(join(dir, 'src/middleware.ts'), 'utf8'), /createRouteMatcher\(\["\/", "\/sign-in\(\.\*\)", "\/api\/filelayer\/\(\.\*\)"\]\)/);
  assert.equal(init({ mode: 'managed', apply: true }, { cwd: dir }).files.some((f) => f.path === 'src/middleware.ts'), false, 'run again: nothing to add');
  const selfHosted = init({ mode: 'selfHosted' }, { cwd: clerkApp(clerkTemplate) });
  assert.match(selfHosted.files.find((f) => f.path === 'src/middleware.ts')?.diff ?? '', /"\/api\/cron\/filelayer-jobs"/);
});

test('init with Clerk prints the change when it cannot make it: a protected list that covers the handler, or protect() for everything', () => {
  const covering = clerkApp(`import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
const isProtected = createRouteMatcher(["/dashboard(.*)", "/api(.*)"]);
export default clerkMiddleware(async (auth, req) => { if (isProtected(req)) await auth.protect(); });
`);
  const a = init({ mode: 'managed', apply: true }, { cwd: covering });
  assert.equal(a.files.some((f) => f.path === 'src/middleware.ts'), false);
  assert.ok(a.next.some((l) => /isProtected protects "\/api\(\.\*\)"/.test(l)), JSON.stringify(a.next));
  const all = init({ mode: 'managed' }, { cwd: clerkApp('import { clerkMiddleware } from "@clerk/nextjs/server";\nexport default clerkMiddleware(async (auth) => { await auth.protect(); });\n') });
  assert.ok(all.next.some((l) => /leave "\/api\/filelayer\/\(\.\*\)" out of auth\.protect\(\)/.test(l) && /createRouteMatcher/.test(l)), JSON.stringify(all.next));
  const open = init({ mode: 'managed' }, { cwd: clerkApp('import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";\nconst isProtected = createRouteMatcher(["/dashboard(.*)"]);\nexport default clerkMiddleware(async (auth, req) => { if (isProtected(req)) await auth.protect(); });\n') });
  assert.equal(open.next.some((l) => /middleware/.test(l) && /protect/.test(l)), false, 'a protected list that leaves the handler out needs nothing');
});

/** An app whose every answer is the given one: what an auth middleware in front of the handler gives. */
async function answering(status: number, headers: Record<string, string>): Promise<string> {
  const server = createServer((_req, res) => { res.writeHead(status, headers); res.end(status === 404 ? 'not found' : ''); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

test('check says when an auth middleware answers for the handler, with the change to make, instead of "not mounted"', async () => {
  const dir = clerkApp(clerkTemplate);
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'lib/filelayer.ts'), goodSetup);
  const clerk404 = await check({ baseUrl: await answering(404, { 'x-clerk-auth-status': 'signed-out', 'x-clerk-auth-reason': 'protect-rewrite' }) }, { cwd: dir, env: { FILELAYER_API_KEY: KEY } });
  const f = clerk404.findings.find((x) => x.id === 'handler_behind_auth_middleware');
  assert.ok(f, JSON.stringify(clerk404.findings));
  assert.equal(f.file, 'src/middleware.ts');
  assert.match(f.message, /Clerk's auth\.protect\(\)/);
  assert.match(f.fix, /add "\/api\/filelayer\/\(\.\*\)" to isPublic/);
  assert.equal(clerk404.findings.some((x) => x.id === 'handler_not_mounted'), false);
  const redirect = await check({ baseUrl: await answering(307, { location: '/sign-in?redirect_url=%2Fapi%2Ffilelayer%2Ffiles' }) }, { cwd: project({ 'lib/filelayer.ts': goodSetup }), env: { FILELAYER_API_KEY: KEY } });
  const r = redirect.findings.find((x) => x.id === 'handler_behind_auth_middleware');
  assert.ok(r, JSON.stringify(redirect.findings));
  assert.match(r.fix, /Leave \/api\/filelayer and everything under it out of the auth middleware/);
  const routeButPlain404 = project({ 'lib/filelayer.ts': goodSetup, 'app/api/filelayer/[...path]/route.ts': 'export const { GET } = fl.handlers.next;\n' });
  const plain = await check({ baseUrl: await answering(404, {}) }, { cwd: routeButPlain404, env: { FILELAYER_API_KEY: KEY } });
  const p = plain.findings.find((x) => x.id === 'handler_not_mounted');
  assert.ok(p, JSON.stringify(plain.findings));
  assert.match(p.message, /route\.ts exists, so the likely cause is a middleware in front of it/);
});

test('init lists the variables the setup reads in .env.example, with empty values, once (P1 W50)', () => {
  const next = { 'package.json': JSON.stringify({ dependencies: { next: '15.5.0', '@clerk/nextjs': '7.0.0' } }) };
  const fresh = project(next);
  const dry = init({ mode: 'managed' }, { cwd: fresh });
  assert.deepEqual(dry.files.find((f) => f.path === '.env.example'), { path: '.env.example', action: 'create', diff: '+# Filelayer (npx filelayer init)\n+FILELAYER_API_KEY=' });
  assert.equal(existsSync(join(fresh, '.env.example')), false, 'nothing written without apply');
  init({ mode: 'managed', apply: true }, { cwd: fresh });
  assert.equal(readFileSync(join(fresh, '.env.example'), 'utf8'), '# Filelayer (npx filelayer init)\nFILELAYER_API_KEY=\n');
  assert.equal(init({ mode: 'managed', apply: true }, { cwd: fresh }).files.some((f) => f.path === '.env.example'), false, 'run again: already listed');

  const theirs = project({ ...next, '.env.example': 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=\nCLERK_SECRET_KEY=' });
  init({ mode: 'managed', apply: true }, { cwd: theirs });
  assert.equal(readFileSync(join(theirs, '.env.example'), 'utf8'), 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=\nCLERK_SECRET_KEY=\n\n# Filelayer (npx filelayer init)\nFILELAYER_API_KEY=\n', 'appended after theirs, nothing of theirs changed');

  const listed = project({ ...next, '.env.example': 'export FILELAYER_API_KEY=fl_test_example\n' });
  assert.equal(init({ mode: 'managed', apply: true }, { cwd: listed }).files.some((f) => f.path === '.env.example'), false, 'listed already, even with export and a value');

  const selfHosted = project({ ...next, '.env.example': 'DATABASE_URL=\n' });
  const s = init({ mode: 'selfHosted' }, { cwd: selfHosted }).files.find((f) => f.path === '.env.example')!;
  assert.equal(s.action, 'modify');
  assert.deepEqual(s.diff!.split('\n').slice(1).map((l) => l.slice(1, -1)), ['S3_ENDPOINT', 'S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'FILELAYER_PUBLIC_URL', 'CRON_SECRET']);
});

test('every "npx filelayer <command>" the package tells people to run is a command the CLI has (P1 W50: keys create)', async () => {
  const { COMMANDS: TOOLS } = await import('../src/build-tools/cli.ts');
  const root = join(import.meta.dirname, '..');
  const texts: Record<string, string> = {
    'spec/filelayer.yaml': readFileSync(join(root, 'spec/filelayer.yaml'), 'utf8'),
    'README.md': readFileSync(join(root, 'README.md'), 'utf8'),
  };
  for (const dir of ['src', 'src/build-tools']) {
    for (const f of readdirSync(join(root, dir)).filter((n) => n.endsWith('.ts'))) texts[`${dir}/${f}`] = readFileSync(join(root, dir, f), 'utf8');
  }
  const unknown: string[] = [];
  for (const [path, text] of Object.entries(texts)) {
    // Two words name one tool (keys create is keys_create), as parseArgs reads them.
    for (const m of text.matchAll(/npx filelayer ([a-z_-]+)(?: ([a-z_-]+))?/g)) {
      if (!(TOOLS as readonly string[]).includes(m[1]!) && !(TOOLS as readonly string[]).includes(`${m[1]}_${m[2]}`)) unknown.push(`${path}: npx filelayer ${m[1]}${m[2] ? ` ${m[2]}` : ''}`);
    }
  }
  assert.deepEqual(unknown, []);
});

test('fl.actor() needs no Request when resolveActor reads the session without one, as in a Next.js Server Component (P1 W50)', async () => {
  const fl = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: 'http://localhost:3000', resolveActor: async () => ({ user: 'alice', workspace: 'acme', role: 'member' }) });
  assert.deepEqual(await fl.actor(), { user: 'alice', workspace: 'acme', role: 'member' });
  const page = await fl.files.list({ actor: await fl.actor() });
  assert.ok(Array.isArray(page.files));
  const fromRequest = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: 'http://localhost:3000', resolveActor: goodApp });
  assert.deepEqual(await fromRequest.actor(new Request('http://localhost/', { headers: { 'x-session': 'tok-b' } })), sessions['tok-b']);
  await assert.rejects(fromRequest.actor(new Request('http://localhost/')), (e: unknown) => (e as { code?: string }).code === 'unauthenticated');
});

test('prove_isolation takes its sessions as "Name: value" lines too, as DevTools copies them, and refuses a file that is half one (P1 W50)', async () => {
  const { run, headerLines } = await import('../src/build-tools/cli.ts');
  assert.deepEqual(headerLines('Cookie: a=1\r\nX-Session: tok-a\ncookie: b=2\n'), { cookie: 'a=1; b=2', 'x-session': 'tok-a' });
  assert.equal(headerLines('Cookie: a=1\nthis is not a header'), null);
  assert.equal(headerLines('   \n'), null);
  const app = await serve(goodApp);
  const dir = mkdtempSync(join(tmpdir(), 'fl-sessions-'));
  writeFileSync(join(dir, 'a.txt'), 'X-Session: tok-a\n');
  writeFileSync(join(dir, 'b.txt'), 'Accept: application/json\nX-Session: tok-b\n');
  const out = await run('prove_isolation', { baseUrl: app, 'a-file': join(dir, 'a.txt'), 'b-file': join(dir, 'b.txt') });
  assert.equal(out.ok, true, JSON.stringify(out.output).slice(0, 400));
  writeFileSync(join(dir, 'half.txt'), 'X-Session: tok-a\n{"cookie": "secret-half"}\n');
  const half = await run('prove_isolation', { baseUrl: app, 'a-file': join(dir, 'half.txt'), 'b-file': join(dir, 'b.txt') });
  assert.equal(half.ok, false);
  assert.match(JSON.stringify(half.output), /--a-file is neither a JSON object of request headers nor header lines/);
  assert.doesNotMatch(JSON.stringify(half.output), /secret-half|tok-a/);
});

test('init is self-hosted by default; managed with --managed, mode managed, or a FILELAYER_API_KEY already set', async () => {
  const pkg = JSON.stringify({ dependencies: { next: '15.5.0', '@clerk/nextjs': '7.0.0' } });
  const setup = (out: ReturnType<typeof init>) => out.files.find((f) => f.path === 'lib/filelayer.ts')!;
  const none = init({}, { cwd: project({ 'package.json': pkg }), env: {} });
  assert.ok(none.files.some((f) => f.path === 'scripts/filelayer-migrate.mts'), 'the self-hosted files');
  assert.ok(none.env.some((e) => e.startsWith('DATABASE_URL')) && !none.env.some((e) => e.startsWith('FILELAYER_API_KEY')), JSON.stringify(none.env));
  assert.equal(setup(none).action, 'create');
  const managed = (out: ReturnType<typeof init>) => out.env.some((e) => e.startsWith('FILELAYER_API_KEY')) && !out.files.some((f) => f.path === 'scripts/filelayer-migrate.mts');
  assert.ok(managed(init({ managed: true }, { cwd: project({ 'package.json': pkg }), env: {} })), '--managed');
  assert.ok(managed(init({ mode: 'managed' }, { cwd: project({ 'package.json': pkg }), env: {} })), 'mode managed');
  assert.ok(managed(init({}, { cwd: project({ 'package.json': pkg }), env: { FILELAYER_API_KEY: 'fl_test_x' } })), 'a key in the environment');
  assert.ok(managed(init({}, { cwd: project({ 'package.json': pkg, '.env.local': 'CLERK_SECRET_KEY=sk\nFILELAYER_API_KEY="fl_test_x"\n' }), env: {} })), 'a key in .env.local');
  assert.ok(!managed(init({}, { cwd: project({ 'package.json': pkg, '.env': 'FILELAYER_API_KEY=\n', '.env.example': 'FILELAYER_API_KEY=fl_test_example\n' }), env: { FILELAYER_API_KEY: ' ' } })), 'an empty key, and .env.example, do not count');
  assert.ok(!managed(init({ mode: 'selfHosted', managed: true }, { cwd: project({ 'package.json': pkg }), env: {} })), 'mode wins over the flag');
  const { parseArgs } = await import('../src/build-tools/cli.ts');
  assert.deepEqual(parseArgs(['init', '--managed', '--apply']).input, { managed: true, apply: true });
});

test('A1-1: init opens "/api/filelayer/(.*)", not "/api/filelayer(.*)", which also opened /api/filelayer-admin; an app with the broader one gets it replaced', async () => {
  const { patternMatches } = await import('../src/build-tools/middleware.ts');
  assert.equal(patternMatches('/api/filelayer/(.*)', '/api/filelayer/l/x'), true);
  assert.equal(patternMatches('/api/filelayer/(.*)', '/api/filelayer/files'), true);
  assert.equal(patternMatches('/api/filelayer/(.*)', '/api/filelayer-admin'), false);
  assert.equal(patternMatches('/api/filelayer/(.*)', '/api/filelayer-admin/users'), false);
  assert.equal(patternMatches('/api/filelayer(.*)', '/api/filelayer-admin'), true, 'why the old one is too broad');
  // The middleware P1's first run wrote by hand.
  const p1 = clerkTemplate.replace('createRouteMatcher(["/", "/sign-in(.*)"])', 'createRouteMatcher(["/", "/sign-in(.*)", "/api/filelayer(.*)"])');
  const dir = clerkApp(p1);
  const dry = init({ mode: 'managed' }, { cwd: dir });
  assert.ok(dry.next.some((l) => /replaces "\/api\/filelayer\(\.\*\)" with "\/api\/filelayer\/\(\.\*\)"/.test(l) && /filelayer-admin/.test(l)), JSON.stringify(dry.next));
  init({ mode: 'managed', apply: true }, { cwd: dir });
  const after = readFileSync(join(dir, 'src/middleware.ts'), 'utf8');
  assert.match(after, /createRouteMatcher\(\["\/", "\/sign-in\(\.\*\)", "\/api\/filelayer\/\(\.\*\)"\]\)/);
  assert.doesNotMatch(after, /"\/api\/filelayer\(\.\*\)"/);
  assert.equal(init({ mode: 'managed', apply: true }, { cwd: dir }).files.some((f) => f.path === 'src/middleware.ts'), false, 'run again: nothing to change');
});

test('check takes an answer whose code is named like a property of every object for an unknown code, with the generic fix', async () => {
  for (const code of ['constructor', '__proto__', 'toString']) {
    const server = createServer((_req, res) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code } })); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const out = await check({ baseUrl: base }, { cwd: project({ 'lib/filelayer.ts': goodSetup }), env: { FILELAYER_API_KEY: KEY } });
    const f = out.findings.find((x) => x.id === 'handler_unexpected');
    assert.ok(f, `${code}: ${JSON.stringify(out.findings.map((x) => x.id))}`);
    assert.equal(f!.fix, 'Look at the app\'s server log for this request.', code);
  }
});
