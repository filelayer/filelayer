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
  const file = EXAMPLES['setupManaged']![framework]!['clerk']!.find((f) => f.path.endsWith('filelayer.ts'))!;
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

    const fl = filelayer({ database: db, storage: memory(), publicUrl: APP, signingSecret: 'examples-signing-secret', resolveActor });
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
  const file = EXAMPLES['deploy']!['next']!['custom']!.find((f) => f.path === 'scripts/filelayer-migrate.mts')!;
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
  (globalThis as unknown as { __fl: unknown }).__fl = filelayer({ database: db, storage: memory(), publicUrl: APP, signingSecret: 'examples-signing-secret', resolveActor: () => null });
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

test('publicUrl: checked when first needed, never taken from the request, and nothing is handed out without it (N31)', async () => {
  const old = process.env['FILELAYER_PUBLIC_URL'];
  delete process.env['FILELAYER_PUBLIC_URL'];
  const actor = () => ({ user: 'u-n31', workspace: 'org-n31', role: 'member' as const });
  const make = (publicUrl?: string) => filelayer({ database: db, storage: memory(), signingSecret: 'n31-signing-secret', resolveActor: actor, ...(publicUrl === undefined ? {} : { publicUrl }) });
  const call = async (fl: ReturnType<typeof make>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fl.handlers.fetch(new Request(`http://app.test${fl.options.mount}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }));
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : undefined };
  };
  try {
    // A file, made through an instance that has the address.
    const good = make('https://portal.example');
    const u = await call(good, 'POST', '/uploads', { name: 'a.txt', size: 3 });
    assert.equal((await good.handlers.fetch(new Request(u.json.put.url, { method: 'PUT', headers: u.json.put.headers, body: new TextEncoder().encode('abc') }))).status, 200);
    const file = (await call(good, 'POST', `/uploads/${u.json.id}/complete`)).json;

    for (const bad of [undefined, '', 'example.com', 'ftp://portal.example', 'https://portal.example/?next=x', 'https://portal.example/#x', 'javascript:alert(1)']) {
      const fl = make(bad);
      assert.equal((await call(fl, 'GET', '/files')).status, 200, `${bad}: what needs no address works`);
      for (const [method, path, body] of [['POST', `/files/${file.id}/shares`, {}], ['POST', `/files/${file.id}/download-url`, {}], ['POST', '/uploads', { name: 'b.txt', size: 3 }]] as const) {
        const r = await call(fl, method, path, body);
        assert.deepEqual([r.status, r.json?.error?.code], [500, 'config_public_url'], `${bad} ${path}: ${r.text}`);
        assert.doesNotMatch(r.text, /undefined/);
      }
    }
    const rows = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.file f JOIN filelayer.workspace w ON w.id = f.workspace_id WHERE w.external_id = 'org-n31'`);
    assert.equal(rows.rows[0]!.n, 1, 'no upload was written without the address');
    const grants = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer."grant" WHERE file_id = (SELECT id FROM filelayer.file f WHERE f.name = 'a.txt' AND f.workspace_id = (SELECT id FROM filelayer.workspace WHERE external_id = 'org-n31'))`);
    assert.equal(grants.rows[0]!.n, 0, 'nor a share link');

    // A forged Host or X-Forwarded-Host does not move the link (a foreign Origin is refused outright: N35).
    const link = await call(good, 'POST', `/files/${file.id}/shares`, {}, { host: 'evil.test', 'x-forwarded-host': 'evil.test', 'x-forwarded-proto': 'http' });
    assert.equal(link.status, 201, link.text);
    assert.ok(link.json.url.startsWith('https://portal.example/api/filelayer/l/'), link.json.url);
  } finally {
    if (old !== undefined) process.env['FILELAYER_PUBLIC_URL'] = old;
  }
});

test('the handler refuses a browser\'s change from another site, and lets a server\'s through (N35)', async () => {
  const fl = filelayer({ database: db, storage: memory(), publicUrl: 'https://portal.example', signingSecret: 'n35-signing-secret', resolveActor: () => ({ user: 'u-n35', workspace: 'org-n35', role: 'member' }) });
  const call = async (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => {
    const res = await fl.handlers.fetch(new Request(`https://portal.example${fl.options.mount}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
    const text = await res.text();
    return { status: res.status, code: text ? (JSON.parse(text) as { error?: { code?: string } }).error?.code : undefined, json: text ? JSON.parse(text) : undefined };
  };
  // A file to act on, from the app's own page.
  const own = { origin: 'https://portal.example', 'sec-fetch-site': 'same-origin' };
  const u = await call('POST', '/uploads', own, { name: 'n35.txt', size: 3 });
  assert.equal(u.status, 201);
  const put = await fl.handlers.fetch(new Request(u.json.put.url, { method: 'PUT', headers: { ...u.json.put.headers, ...own }, body: new TextEncoder().encode('abc') }));
  assert.equal(put.status, 200);
  const file = (await call('POST', `/uploads/${u.json.id}/complete`, own)).json;

  const crossSite = { 'sec-fetch-site': 'cross-site' };
  const foreign = { origin: 'https://evil.test' };
  for (const headers of [crossSite, foreign, { origin: 'null' }, { origin: 'https://portal.example.evil.test' }]) {
    for (const [method, path, body] of [['POST', `/files/${file.id}/shares`, {}], ['PUT', `/files/${file.id}/access`, { access: 'private' }], ['DELETE', `/files/${file.id}`, undefined], ['POST', '/uploads', { name: 'x', size: 1 }]] as const) {
      const r = await call(method, path, headers, body);
      assert.deepEqual([r.status, r.code], [403, 'cross_site_request'], `${JSON.stringify(headers)} ${method} ${path}`);
    }
  }
  // The byte route too.
  const u2 = await call('POST', '/uploads', {}, { name: 'n35b.txt', size: 3 });
  const crossPut = await fl.handlers.fetch(new Request(u2.json.put.url, { method: 'PUT', headers: { ...u2.json.put.headers, ...crossSite }, body: new TextEncoder().encode('abc') }));
  assert.equal(crossPut.status, 403);

  // Reads from another site still work (an img, a link), and so do a server's changes, which carry neither header.
  assert.equal((await call('GET', `/files/${file.id}`, crossSite)).status, 200);
  assert.equal((await call('POST', `/files/${file.id}/shares`, {}, {})).status, 201, 'no Origin, no Sec-Fetch-Site: not a browser');
  assert.equal((await call('POST', `/files/${file.id}/shares`, own, {})).status, 201, 'the app\'s own page');
  assert.equal((await call('POST', `/files/${file.id}/shares`, { 'sec-fetch-site': 'same-site', origin: 'https://portal.example' }, {})).status, 201);
});

test('allowedOrigins: the app\'s other origins pass, any other is refused with what was received and what is allowed; a bad entry fails closed (N36)', async () => {
  const make = (allowedOrigins?: string[]) => filelayer({ database: db, storage: memory(), publicUrl: 'https://portal.example', signingSecret: 'n36-signing-secret', resolveActor: () => ({ user: 'u-n36', workspace: 'org-n36', role: 'member' }), ...(allowedOrigins ? { allowedOrigins } : {}) });
  const post = async (fl: ReturnType<typeof make>, headers: Record<string, string>) => {
    const res = await fl.handlers.fetch(new Request(`https://portal.example${fl.options.mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ name: 'n36.txt', size: 1 }) }));
    return { status: res.status, body: await res.json() };
  };

  const both = make(['https://www.portal.example', 'https://portal.example/']);
  assert.equal((await post(both, { origin: 'https://www.portal.example', 'sec-fetch-site': 'same-site' })).status, 201);
  assert.equal((await post(both, { origin: 'https://portal.example' })).status, 201);
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
  let refused: Awaited<ReturnType<typeof post>>;
  try {
    refused = await post(both, { origin: 'https://evil.test', 'sec-fetch-site': 'cross-site' });
  } finally {
    console.warn = warn;
  }
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.body.error.details, { origin: 'https://evil.test' }, 'the browser learns only what it sent (N37)');
  assert.match(refused.body.error.fix, /allowedOrigins/);
  assert.ok(warned.some((w) => w.includes('https://evil.test') && w.includes('https://portal.example') && w.includes('https://www.portal.example')), 'the list is in the server log');

  // N40: one warning per origin and minute, however many refusals.
  warned.length = 0;
  console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
  try {
    for (let i = 0; i < 5; i++) assert.equal((await post(both, { origin: 'https://evil.test' })).status, 403);
    for (let i = 0; i < 3; i++) assert.equal((await post(both, { origin: 'https://other-evil.test' })).status, 403);
  } finally {
    console.warn = warn;
  }
  assert.equal(warned.filter((w) => w.includes('https://evil.test')).length, 0, 'already warned about this origin this minute');
  assert.equal(warned.filter((w) => w.includes('https://other-evil.test')).length, 1, 'a new origin is warned once');

  // O1: publicUrl's origin and the list, together.
  const extra = make(['https://www.portal.example']);
  assert.equal((await post(extra, { origin: 'https://portal.example' })).status, 201, 'publicUrl\'s origin stays allowed');
  assert.equal((await post(extra, { origin: 'https://www.portal.example' })).status, 201, 'and the extra one');

  // localhost and 127.0.0.1 are different sites to a browser; listed, both pass.
  const local = make(['http://localhost:3000', 'http://127.0.0.1:3000']);
  assert.equal((await post(local, { origin: 'http://127.0.0.1:3000', 'sec-fetch-site': 'cross-site' })).status, 201);
  // Without the option, only publicUrl's origin.
  assert.equal((await post(make(), { origin: 'https://www.portal.example' })).status, 403);

  // From the environment, comma-separated; set and empty is the same as not set (O2).
  const old = process.env['FILELAYER_ALLOWED_ORIGINS'];
  process.env['FILELAYER_ALLOWED_ORIGINS'] = 'https://preview-123.vercel.app';
  try {
    assert.equal((await post(make(), { origin: 'https://preview-123.vercel.app' })).status, 201);
    assert.equal((await post(make(), { origin: 'https://portal.example' })).status, 201);
    for (const empty of ['', '   ', ' , ,', ',']) {
      process.env['FILELAYER_ALLOWED_ORIGINS'] = empty;
      assert.equal((await post(make(), { origin: 'https://portal.example' })).status, 201, `${JSON.stringify(empty)}: publicUrl's origin passes`);
      assert.equal((await post(make(), { origin: 'https://evil.test' })).status, 403);
    }
  } finally {
    if (old === undefined) delete process.env['FILELAYER_ALLOWED_ORIGINS']; else process.env['FILELAYER_ALLOWED_ORIGINS'] = old;
  }

  // A bad entry: every change fails closed with config_allowed_origins; reads still work.
  for (const bad of ['https://portal.example/app', 'https://portal.example?x=1', 'https://portal.example#a', 'portal.example', 'ftp://portal.example', 'https://user:pw@portal.example', 'http://portal.example', 'http://10.0.0.5:3000']) {
    const fl = make(['https://portal.example', bad]);
    const r = await post(fl, { origin: 'https://portal.example' });
    assert.deepEqual([r.status, r.body.error.code], [500, 'config_allowed_origins'], bad);
    assert.equal((await fl.handlers.fetch(new Request(`https://portal.example${fl.options.mount}/files`))).status, 200, `${bad}: reads work`);
  }
  // Plain http is an origin only on this machine (N39).
  for (const local of ['http://localhost:3000', 'http://127.0.0.1:5173', 'http://[::1]:3000']) {
    assert.equal((await post(make([local]), { origin: local })).status, 201, local);
  }
});
