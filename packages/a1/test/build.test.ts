// init, check and prove_isolation, each against real files and a real running app: the handler
// behind node:http, with sessions as the app would have them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, type ActorContext } from '../src/index.ts';
import { init, check, proveIsolation } from '../src/build-tools/index.ts';

type ResolveActor = (request: Request) => ActorContext | null;
const db = new PGlite();
const servers: Server[] = [];

/** The app: the Filelayer handler at /api/filelayer, anything else 404, served by node:http. */
async function serve(resolveActor: ResolveActor, settings = {}): Promise<string> {
  let fl: ReturnType<typeof filelayer> | null = null;
  let base = '';
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const method = req.method ?? 'GET';
    const body = chunks.length && method !== 'GET' && method !== 'HEAD' ? new Uint8Array(Buffer.concat(chunks)) : null;
    const request = new Request(`${base}${req.url}`, { method, headers: req.headers as Record<string, string>, body });
    const answer = req.url?.startsWith('/api/filelayer/') ? await fl!.handlers.fetch(request) : new Response('not here', { status: 404 });
    res.writeHead(answer.status, Object.fromEntries(answer.headers as unknown as Iterable<[string, string]>));
    res.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fl = filelayer({ database: db, storage: new MemoryStorage(), publicUrl: base, resolveActor, settings });
  return base;
}

const sessions: Record<string, ActorContext> = {
  'tok-a': { user: 'alice', workspace: 'acme', role: 'member' },
  'tok-b': { user: 'bob', workspace: 'globex', role: 'member' },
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
  const out = await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: 'set' } });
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
  const out = await check({ baseUrl: base }, { cwd: dir, env: { FILELAYER_API_KEY: 'set' } });
  assert.equal(out.ok, false);
  const fromRequest = out.findings.find((f) => f.id === 'resolve_actor_from_request');
  assert.equal(fromRequest?.line, 5);
  assert.equal(fromRequest?.file, 'lib/filelayer.ts');
  assert.ok(out.findings.some((f) => f.id === 'resolve_actor_role'));
});

test('check finds a handler that is not mounted, an app that is not running, an actor for no session, and a missing key', async () => {
  const dir = project({ 'lib/filelayer.ts': goodSetup });
  const notMounted = await serve(goodApp);
  const off = await check({ baseUrl: notMounted.replace(/:\d+$/, ':1') }, { cwd: dir, env: {} });
  assert.ok(off.findings.some((f) => f.id === 'app_not_running'));
  assert.ok(off.findings.some((f) => f.id === 'api_key_missing'));
  const always = await serve(() => ({ user: 'x', workspace: 'w', role: 'member' }));
  const loose = await check({ baseUrl: always }, { cwd: dir, env: { FILELAYER_API_KEY: 'set' } });
  assert.ok(loose.findings.some((f) => f.id === 'resolve_actor_without_session'), JSON.stringify(loose.findings));
  const empty = project({ 'lib/filelayer.ts': goodSetup.replace('filelayer({', 'filelayer({ mount: "/elsewhere",') });
  const unmounted = await check({ baseUrl: notMounted }, { cwd: empty, env: { FILELAYER_API_KEY: 'set' } });
  assert.ok(unmounted.findings.some((f) => f.id === 'handler_not_mounted'), JSON.stringify(unmounted.findings));
  const none = await check({ baseUrl: notMounted }, { cwd: project({ 'README.md': 'x' }), env: {} });
  assert.ok(none.findings.some((f) => f.id === 'setup_missing'));
});

// ------------------------------------------------------------------ init

test('init writes nothing without apply, and the Next.js and Clerk files with it', () => {
  const dir = project({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', '@clerk/nextjs': '6.0.0' } }) });
  const dry = init({}, { cwd: dir });
  assert.equal(dry.applied, false);
  assert.deepEqual(dry.files.map((f) => [f.path, f.action]), [['lib/filelayer.ts', 'create'], ['app/api/filelayer/[...path]/route.ts', 'create']]);
  assert.equal(existsSync(join(dir, 'lib/filelayer.ts')), false, 'nothing written');
  assert.ok(dry.next[0]!.startsWith('Nothing was written'));
  assert.ok(dry.env[0]!.startsWith('FILELAYER_API_KEY'));
  const wet = init({ apply: true }, { cwd: dir });
  assert.equal(wet.applied, true);
  assert.match(readFileSync(join(dir, 'lib/filelayer.ts'), 'utf8'), /@clerk\/nextjs\/server/);
  assert.match(readFileSync(join(dir, 'app/api/filelayer/[...path]/route.ts'), 'utf8'), /fl\.handlers\.next/);
  // Run again: nothing to write, nothing overwritten.
  assert.deepEqual(init({ apply: true }, { cwd: dir }).files, []);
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
});

test('init for Express mounts the handler in the app file, after express(), before the body parser it finds', () => {
  const dir = project({
    'package.json': JSON.stringify({ dependencies: { express: '5.0.0' } }),
    'src/app.ts': 'import express from "express";\n\nexport const server = express();\nserver.use(express.json());\n',
  });
  const out = init({ apply: true }, { cwd: dir });
  assert.deepEqual(out.files.map((f) => [f.path, f.action]), [['src/filelayer.ts', 'create'], ['src/app.ts', 'modify']]);
  const app = readFileSync(join(dir, 'src/app.ts'), 'utf8').split('\n');
  assert.equal(app[1], 'import { fl } from "./filelayer";');
  const mountAt = app.findIndex((l) => l.includes('server.use(fl.options.mount, fl.handlers.express)'));
  assert.ok(mountAt > 0 && mountAt < app.findIndex((l) => l.includes('express.json()')), app.join('\n'));
  assert.deepEqual(init({ apply: true }, { cwd: dir }).files, [], 'run twice, changed once');
});

test('init refuses a folder with neither Next.js nor Express, saying what to pass', () => {
  assert.throws(() => init({}, { cwd: project({ 'package.json': '{}' }) }), /pass framework/);
});
