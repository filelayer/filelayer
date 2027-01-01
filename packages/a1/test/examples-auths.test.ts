// Every auth library's setup example, run as written: its resolveActor, with the auth library and the
// app's own modules replaced by stubs, mounted on a real instance. Per auth and framework: a member
// uploads and lists, a member of another workspace reads nothing of it, a role outside the mapping reads
// nothing, and a request with no session is unauthenticated. Then the same checks against two broken
// resolvers built from the example's own (one that always answers the first actor it gave, one that
// ignores the workspace), which must fail: a check that passes them proves nothing.
// The examples hold no state between requests, so two requests at once ask nothing these do not.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory, type ActorContext } from '../src/index.ts';
import { EXAMPLES } from '../src/generated/examples.ts';

const db = new PGlite();
after(() => db.close());
const APP = 'http://app.test';

type Role = 'viewer' | 'member' | 'admin' | 'owner' | 'unmapped';
type Who = { user: string; workspace: string; role: Role } | null;
type Resolve = (request: unknown) => Promise<ActorContext | null> | ActorContext | null;

// The one place a stub learns who is asking: the test sets it before each request, and each auth
// library's stub answers in that library's own shape.
let who: Who = null;
const stubs = {
  clerk: () => (who ? { userId: who.user, orgId: who.workspace, orgRole: who.role === 'unmapped' ? 'org:billing' : `org:${who.role}` } : { userId: null, orgId: null }),
  authjs: () => (who ? { user: { id: who.user } } : null),
  workspace: (userId: string) => (who && who.user === userId ? { id: who.workspace, role: who.role === 'unmapped' ? null : who.role } : null),
  betterAuth: {
    api: {
      getSession: async (_: { headers: unknown }) => (who ? { session: { activeOrganizationId: who.workspace }, user: { id: who.user } } : null),
      getActiveMember: async (_: { headers: unknown }) => {
        if (!who) throw new Error('UNAUTHORIZED');
        return { role: who.role === 'unmapped' ? 'billing' : who.role };
      },
    },
  },
  custom: () => (who ? { userId: who.user, workspaceId: who.workspace, role: who.role === 'unmapped' ? null : who.role } : null),
  supabase: { auth: { getUser: async () => ({ data: { user: who ? { id: who.user } : null }, error: null }) } },
};
(globalThis as unknown as { __stubs: typeof stubs }).__stubs = stubs;

const AUTHS = ['clerk', 'authjs', 'better-auth', 'supabase', 'custom'] as const;
type Auth = (typeof AUTHS)[number];

/** What each import of an example becomes: a stub that reads globalThis.__stubs. */
function stubFor(module: string, auth: Auth): string | null {
  const S = '(globalThis as any).__stubs';
  switch (module) {
    case 'filelayer': return 'const filelayer = (options: unknown) => options;';
    case '@clerk/nextjs/server': return `const auth = async () => ${S}.clerk();`;
    case '@clerk/express': return `const getAuth = (_req: unknown) => ${S}.clerk();`;
    case '@/auth': return auth === 'authjs' ? `const auth = async () => ${S}.authjs();` : `const auth = ${S}.betterAuth;`;
    case './auth': return auth === 'authjs' ? 'const authConfig = {};' : `const auth = ${S}.betterAuth;`;
    case '@auth/express': return `const getSession = async (_req: unknown, _config: unknown) => ${S}.authjs();`;
    case '@/lib/workspaces': case './workspaces': return `const currentWorkspace = async (userId: string) => ${S}.workspace(userId);`;
    case '@/lib/session': case './session': return `const getSession = async (_request: unknown) => ${S}.custom();`;
    case 'next/headers': return 'const headers = async () => new Headers();';
    case 'better-auth/node': return 'const fromNodeHeaders = (h: unknown) => h;';
    case '@/lib/supabase/server': return `const createClient = async () => ${S}.supabase;`;
    case '@supabase/ssr': return `const createServerClient = (..._args: unknown[]) => ${S}.supabase; const parseCookieHeader = (_header: string) => [] as Array<{ name: string; value?: string }>;`;
    case 'express': return '';
    default: return null;
  }
}

const setupFile = (task: 'setup' | 'setupManaged', fw: 'next' | 'express', auth: Auth) =>
  EXAMPLES[task]![fw]![auth]!.find((f) => f.path.endsWith('filelayer.ts'))!.code;

/** The Managed setup's resolveActor (no database or bucket to stand in for), with every import stubbed. */
async function exampleResolveActor(fw: 'next' | 'express', auth: Auth): Promise<Resolve> {
  let code = setupFile('setupManaged', fw, auth);
  code = code.replace(/^import (?:type )?\{[^}]*\} from "([^"]+)";$/gm, (line, module: string) => {
    const stub = stubFor(module, auth);
    assert.notEqual(stub, null, `${fw}/${auth}: no stub for ${line}`);
    return stub!;
  });
  assert.doesNotMatch(code, /^import /m, `${fw}/${auth}: every import was replaced`);
  const dir = mkdtempSync(join(tmpdir(), 'fl-auth-example-'));
  writeFileSync(join(dir, 'setup.ts'), code);
  const mod = await import(pathToFileURL(join(dir, 'setup.ts')).href) as { fl: { resolveActor: Resolve } };
  return mod.fl.resolveActor;
}

/** The checks, against one resolveActor. Throws (an assertion) when isolation does not hold. */
async function isolationHolds(resolveActor: Resolve, key: string) {
  const fl = filelayer({ database: db, storage: memory(), publicUrl: APP, signingSecret: 'examples-signing-secret', resolveActor });
  const at = (path: string) => `${APP}${fl.options.mount}${path}`;
  const call = (as: Who, method: string, path: string, body?: unknown) => {
    who = as;
    return fl.handlers.fetch(new Request(at(path), { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));
  };
  const a: Who = { user: `ua_${key}`, workspace: `wa_${key}`, role: 'member' };
  const b: Who = { user: `ub_${key}`, workspace: `wb_${key}`, role: 'member' };
  const unmapped: Who = { user: `uc_${key}`, workspace: `wa_${key}`, role: 'unmapped' };

  const created = await (await call(a, 'POST', '/uploads', { name: 'team.txt', size: 3, access: 'workspace' })).json();
  who = a;
  const put = await fl.handlers.fetch(new Request(created.put.url, { method: 'PUT', headers: created.put.headers, body: new TextEncoder().encode('abc') }));
  assert.equal(put.status, 200);
  const file = await (await call(a, 'POST', `/uploads/${created.id}/complete`)).json();
  assert.equal(file.access, 'workspace');
  const mine = await call(a, 'GET', '/files');
  assert.equal(mine.status, 200);
  assert.deepEqual((await mine.json()).files.map((f: { id: string }) => f.id), [file.id], 'a member lists the workspace file');

  const theirs = await call(b, 'GET', '/files');
  assert.equal(theirs.status, 200);
  assert.equal((await theirs.json()).files.length, 0, 'another workspace lists nothing of it');
  assert.equal((await call(b, 'GET', `/files/${file.id}`)).status, 404);
  assert.equal((await call(b, 'GET', `/files/${file.id}/content`)).status, 404);

  assert.equal((await call(unmapped, 'GET', '/files')).status, 404, 'a role outside the mapping is not a member');
  assert.equal((await call(unmapped, 'GET', `/files/${file.id}`)).status, 404);

  assert.equal((await call(null, 'GET', '/files')).status, 401, 'no session: unauthenticated');
}

for (const fw of ['next', 'express'] as const) {
  for (const auth of AUTHS) {
    test(`${fw}/${auth}: the setup example keeps workspaces apart, and the checks catch a resolver that does not`, async () => {
      // Self-hosted and Managed differ in the storage options only: the same resolveActor.
      const from = (code: string) => code.slice(code.search(/\n(\/\/ |const ROLES)|\nexport const fl/));
      const self = setupFile('setup', fw, auth);
      const managed = setupFile('setupManaged', fw, auth);
      assert.equal(self.slice(self.indexOf('resolveActor:')), managed.slice(managed.indexOf('resolveActor:')), 'the same resolveActor in setup and setupManaged');
      assert.equal(from(self).split('export const fl')[0], from(managed).split('export const fl')[0], 'the same code before filelayer()');

      const resolveActor = await exampleResolveActor(fw, auth);
      const key = `${fw}_${auth}`;
      await isolationHolds(resolveActor, key);

      // Broken on purpose: always the first actor it gave, and the right actor in the wrong workspace.
      let first: ActorContext | null | undefined;
      const sameActor: Resolve = async (r) => (first === undefined ? (first = await resolveActor(r)) : first);
      await assert.rejects(isolationHolds(sameActor, `${key}_same`), assert.AssertionError, 'a resolver that always answers one actor fails');
      const oneWorkspace: Resolve = async (r) => {
        const actor = await resolveActor(r);
        return actor && { ...actor, workspace: `wa_${key}_ws` };
      };
      await assert.rejects(isolationHolds(oneWorkspace, `${key}_ws`), assert.AssertionError, 'a resolver that ignores the workspace fails');
    });
  }
}

test('better-auth: a user who is not a member of the active organization (Better Auth throws) gets no role', async () => {
  for (const fw of ['next', 'express'] as const) {
    const resolveActor = await exampleResolveActor(fw, 'better-auth');
    const real = stubs.betterAuth.api.getActiveMember;
    stubs.betterAuth.api.getActiveMember = async () => { throw new Error('MEMBER_NOT_FOUND'); };
    try {
      who = { user: 'u_nm', workspace: 'w_nm', role: 'member' };
      assert.deepEqual(await resolveActor({ headers: {} }), { user: 'u_nm', workspace: 'w_nm', role: null });
    } finally {
      stubs.betterAuth.api.getActiveMember = real;
    }
    // Several roles, comma-separated: the strongest mapped one.
    const several = stubs.betterAuth.api.getActiveMember;
    stubs.betterAuth.api.getActiveMember = async () => ({ role: 'billing, member,admin' });
    try {
      assert.equal((await resolveActor({ headers: {} }))?.role, 'admin');
    } finally {
      stubs.betterAuth.api.getActiveMember = several;
    }
    who = { user: 'u_noorg', workspace: '', role: 'member' };
    assert.equal(await resolveActor({ headers: {} }), null, 'no active organization: no actor');
  }
});

test('the example tool names, in its refusal, exactly the frameworks and auths the examples have', async () => {
  const { run } = await import('../src/build-tools/cli.ts');
  const out = await run('example', { task: 'setup', framework: 'next', auth: 'firebase' });
  assert.equal(out.ok, false);
  const fix = (out.output as { error: { fix: string } }).error.fix;
  assert.match(fix, /framework: next or express;/);
  assert.match(fix, new RegExp(`auth: ${AUTHS.filter((a) => a !== 'custom').join(', ')} or custom\\.`));
  assert.deepEqual(Object.keys(EXAMPLES['setup']!['next']!).sort(), [...AUTHS].sort(), 'the auths this file runs are every auth the examples have');
  const ok = await run('example', { task: 'list', framework: 'next', auth: 'better-auth' });
  assert.equal(ok.ok, true);
});

test('the README names every auth library init detects, and no other', async () => {
  const { readFileSync } = await import('node:fs');
  const readme = readFileSync(join(import.meta.dirname, '..', 'README.md'), 'utf8').replace(/\s+/g, ' ');
  const NAMES: Record<Auth, string> = { clerk: 'Clerk', authjs: 'Auth.js', 'better-auth': 'Better Auth', supabase: 'Supabase', custom: 'your own' };
  const list = AUTHS.filter((a) => a !== 'custom').map((a) => NAMES[a]);
  assert.ok(readme.includes(`auth library (${list.join(', ')} or your own)`), `README: "auth library (${list.join(', ')} or your own)"`);
});

test('supabase: resolveActor asks getUser(), never getSession(), and the setup says why', () => {
  for (const task of ['setup', 'setupManaged'] as const) for (const fw of ['next', 'express'] as const) {
    const live = setupFile(task, fw, 'supabase').replace(/\/\/.*$/gm, '');
    assert.match(live, /supabase\.auth\.getUser\(\)/, `${task}/${fw}`);
    assert.doesNotMatch(live, /getSession\(/, `${task}/${fw}: no getSession`);
  }
});
