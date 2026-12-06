// The setup code init writes, run as written: its resolveActor, with the auth library replaced by a
// stub, mounted on a real instance. What a Clerk organization role outside the mapping can read.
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

type Clerk = { userId: string | null; orgId: string | null; orgRole?: string };
const stub = globalThis as unknown as { __clerk: Clerk };

/** The example's setup file, with filelayer() returning its options and Clerk answering the stub. */
async function exampleResolveActor(framework: 'next' | 'express'): Promise<(request: unknown) => Promise<ActorContext | null> | ActorContext | null> {
  const file = EXAMPLES['setup']![framework]!['clerk']!.find((f) => f.path.endsWith('filelayer.ts'))!;
  const code = file.code
    .replace('import { filelayer } from "filelayer";', 'const filelayer = (options: unknown) => options;')
    .replace('import { auth } from "@clerk/nextjs/server";', 'const auth = async () => (globalThis as any).__clerk;')
    .replace('import { getAuth } from "@clerk/express";', 'const getAuth = (_req: unknown) => (globalThis as any).__clerk;');
  assert.doesNotMatch(code, /from "@clerk/, 'every Clerk import was replaced');
  const dir = mkdtempSync(join(tmpdir(), 'fl-example-'));
  writeFileSync(join(dir, 'setup.ts'), code);
  const mod = await import(pathToFileURL(join(dir, 'setup.ts')).href) as { fl: { resolveActor: (r: unknown) => Promise<ActorContext | null> | ActorContext | null } };
  return mod.fl.resolveActor;
}

for (const framework of ['next', 'express'] as const) {
  test(`${framework}/clerk: a Clerk role outside the mapping reads nothing`, async () => {
    const resolveActor = await exampleResolveActor(framework);
    const org = `org_${framework}`;
    const as = (orgRole: string) => ({ userId: `user_${orgRole}`, orgId: org, orgRole });

    stub.__clerk = as('org:billing');
    assert.equal((await resolveActor({}))?.role, null, 'no role for a Clerk role it does not map');
    stub.__clerk = as('constructor');
    assert.equal((await resolveActor({}))?.role, null, 'nor for a name Object.prototype carries');

    const fl = filelayer({ database: db, storage: memory(), publicUrl: APP, signingSecret: 'examples', resolveActor });
    const at = (path: string) => `${APP}${fl.options.mount}${path}`;
    const json = (method: string, path: string, body?: unknown) => fl.handlers.fetch(new Request(at(path), { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));

    stub.__clerk = as('org:member');
    const u = await (await json('POST', '/uploads', { name: 'team.txt', size: 3, access: 'workspace' })).json();
    const put = await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: new TextEncoder().encode('abc') }));
    assert.equal(put.status, 200);
    const file = await (await json('POST', `/uploads/${u.id}/complete`)).json();
    assert.equal(file.access, 'workspace');
    assert.equal((await (await json('GET', '/files')).json()).files.length, 1, 'a member reads the workspace file');

    stub.__clerk = as('org:billing');
    const list = await json('GET', '/files');
    assert.equal(list.status, 404, 'the unmapped role is not a member: not_found');
    assert.equal((await list.json()).error.code, 'not_found');
    assert.equal((await json('GET', `/files/${file.id}`)).status, 404);
    assert.equal((await fl.handlers.fetch(new Request(at(`/files/${file.id}/content`)))).status, 404);
  });
}

/** The deploy example's cron route, with fl replaced by a stub that records how jobs.run is called. */
async function cronRoute(): Promise<{ GET: (request: Request) => Promise<Response>; path: string; code: string }> {
  const file = EXAMPLES['deploy']!['next']!['custom']!.find((f) => f.path.includes('/cron/'))!;
  const code = file.code.replace('import { fl } from "@/lib/filelayer";', 'const fl = { jobs: { run: (...args: any[]) => (globalThis as any).__fl.jobs.run(...args) } };');
  assert.notEqual(code, file.code, 'the import of fl was replaced');
  const dir = mkdtempSync(join(tmpdir(), 'fl-cron-'));
  writeFileSync(join(dir, 'route.ts'), code);
  const mod = await import(pathToFileURL(join(dir, 'route.ts')).href) as { GET: (request: Request) => Promise<Response> };
  return { GET: mod.GET, path: file.path, code: file.code };
}

test('deploy/next: the cron route answers only to the secret, passes nothing to jobs.run, and returns the counts alone', async () => {
  const { GET, path, code } = await cronRoute();
  const calls: unknown[][] = [];
  (globalThis as unknown as { __fl: unknown }).__fl = { jobs: { run: async (...args: unknown[]) => { calls.push(args); return { purged: 2, expired: 1, orphans: 0, extra: 'not for the answer' }; } } };
  const req = (auth?: string, url = 'http://app.test/api/cron/filelayer-jobs') => new Request(url, auth === undefined ? {} : { headers: { authorization: auth } });

  const old = process.env['CRON_SECRET'];
  try {
    delete process.env['CRON_SECRET'];
    assert.equal((await GET(req('Bearer '))).status, 401, 'no secret configured: nobody gets in');
    assert.equal((await GET(req('Bearer undefined'))).status, 401);
    process.env['CRON_SECRET'] = 's3cret-value-for-the-test';
    const refused = await GET(req());
    assert.equal(refused.status, 401, 'no header');
    assert.equal(refused.headers.get('x-filelayer-cron'), 'refused', 'the route marks its own 401 for check');
    assert.equal((await GET(req('Bearer s3cret-value-for-the-tesX'))).status, 401, 'a wrong secret of the same length');
    assert.equal((await GET(req('s3cret-value-for-the-test'))).status, 401, 'the secret without Bearer');
    assert.equal(calls.length, 0, 'jobs.run never ran for a refused request');

    const ok = await GET(req('Bearer s3cret-value-for-the-test', 'http://app.test/api/cron/filelayer-jobs?orphanAgeSeconds=0&limit=1'));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { purged: 2, expired: 1, orphans: 0 }, 'the counts and nothing else');
    assert.deepEqual(calls, [[]], 'jobs.run with no arguments, whatever the request carried');
  } finally {
    if (old === undefined) delete process.env['CRON_SECRET']; else process.env['CRON_SECRET'] = old;
  }
  assert.ok(!path.startsWith('app/api/filelayer/'), `outside the handler's mount: ${path}`);
  assert.doesNotMatch(code.replace(/\/\/.*$/gm, ''), /resolveActor|fl\.actor|handlers/, 'no session involved');
  // The comparison is timingSafeEqual over the two digests, and nothing compares the header with ===.
  const live = code.replace(/\/\/.*$/gm, '');
  assert.match(live, /timingSafeEqual\(given, digest\(`Bearer \$\{secret\}`\)\)/);
  assert.doesNotMatch(live, /(===|!==|==|!=)\s*`Bearer|`Bearer[^`]*`\s*(===|!==|==|!=)|authorization["']\)\s*(===|!==|==|!=)|\bgiven\s*(===|!==|==|!=)/);
});

test('deploy: the migrate script migrates production and unset builds, not a Vercel preview unless told', async () => {
  const file = EXAMPLES['deploy']!['next']!['custom']!.find((f) => f.path === 'scripts/filelayer-migrate.ts')!;
  const code = file.code
    .replace(/import \{ migrate \} from "[^"]+";/, 'const migrate = async (_db: unknown) => { (globalThis as any).__migrated += 1; };')
    .replace('import { Pool } from "pg";', 'class Pool { constructor(_o: unknown) {} async end() {} }');
  assert.doesNotMatch(code, /^import /m, 'both imports were replaced');
  const dir = mkdtempSync(join(tmpdir(), 'fl-migrate-'));
  const runWith = async (env: Record<string, string | undefined>, i: number) => {
    const saved = { VERCEL_ENV: process.env['VERCEL_ENV'], FILELAYER_MIGRATE_PREVIEW: process.env['FILELAYER_MIGRATE_PREVIEW'] };
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    (globalThis as unknown as { __migrated: number }).__migrated = 0;
    writeFileSync(join(dir, `m${i}.ts`), code);
    try {
      await import(pathToFileURL(join(dir, `m${i}.ts`)).href);
      return (globalThis as unknown as { __migrated: number }).__migrated;
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  };
  assert.equal(await runWith({ VERCEL_ENV: undefined, FILELAYER_MIGRATE_PREVIEW: undefined }, 1), 1, 'outside Vercel');
  assert.equal(await runWith({ VERCEL_ENV: 'production', FILELAYER_MIGRATE_PREVIEW: undefined }, 2), 1);
  assert.equal(await runWith({ VERCEL_ENV: 'preview', FILELAYER_MIGRATE_PREVIEW: undefined }, 3), 0, 'a preview shares the production database');
  assert.equal(await runWith({ VERCEL_ENV: 'preview', FILELAYER_MIGRATE_PREVIEW: '1' }, 4), 1, 'unless previews have their own');
});

test('deploy/next: the cron route against a real instance', async () => {
  const { GET } = await cronRoute();
  (globalThis as unknown as { __fl: unknown }).__fl = filelayer({ database: db, storage: memory(), publicUrl: APP, signingSecret: 'examples', resolveActor: () => null });
  process.env['CRON_SECRET'] = 'real-instance-secret';
  try {
    const res = await GET(new Request('http://app.test/api/cron/filelayer-jobs', { headers: { authorization: 'Bearer real-instance-secret' } }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ['expired', 'orphans', 'purged']);
    for (const v of Object.values(body)) assert.equal(typeof v, 'number');
  } finally {
    delete process.env['CRON_SECRET'];
  }
});
