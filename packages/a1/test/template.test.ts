// The A1 template in examples/a1-portal stays what init writes: its Filelayer files are init's
// output for Next.js with Clerk, self-hosted, byte for byte; its middleware leaves the cleanup
// route alone; its schedule and build command are the ones init prints. The full build (install,
// typecheck, next build) is examples/a1-portal/verify.mjs, which needs the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { init } from '../src/build-tools/index.ts';

const template = resolve(import.meta.dirname, '..', '..', '..', 'examples', 'a1-portal');
const read = (path: string) => readFileSync(join(template, path), 'utf8');

test('template: its Filelayer files are what init writes for Next.js with Clerk, self-hosted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fl-template-'));
  writeFileSync(join(dir, 'package.json'), read('package.json'));
  // Its tsconfig too: init writes imports in the project's own alias ("@/*" here), relative without one.
  writeFileSync(join(dir, 'tsconfig.json'), read('tsconfig.json'));
  const out = init({ mode: 'selfHosted', apply: true }, { cwd: dir });
  assert.deepEqual(out.files.map((f) => f.path), ['lib/filelayer.ts', 'app/api/filelayer/[...path]/route.ts', 'scripts/filelayer-migrate.mts', 'app/api/cron/filelayer-jobs/route.ts', '.env.example']);
  for (const f of out.files.filter((x) => x.path !== '.env.example')) assert.equal(read(f.path), readFileSync(join(dir, f.path), 'utf8'), `${f.path} differs from init's output: run init again and copy it`);
  // The template's .env.example has the app's own variables too: it must list every one init lists.
  const listed = (text: string) => [...text.matchAll(/^([A-Z_]+)=/gm)].map((m) => m[1]);
  for (const name of listed(readFileSync(join(dir, '.env.example'), 'utf8'))) assert.ok(listed(read('.env.example')).includes(name), `the template's .env.example lacks ${name}`);
});

test('template: the Clerk middleware leaves the cleanup route alone, and nothing else', () => {
  const source = read('middleware.ts');
  const matchers = [...source.matchAll(/^\s*"(\/[^"]+)",?$/gm)].map((m) => JSON.parse(`"${m[1]}"`) as string);
  assert.equal(matchers.length, 2, source);
  // Next.js compiles these with path-to-regexp; as written they are plain regular expressions too.
  const covered = (path: string) => matchers.some((m) => new RegExp(`^${m}$`).test(path));
  assert.equal(covered('/api/cron/filelayer-jobs'), false, 'the scheduler reaches the route with no session');
  for (const path of ['/', '/files', '/api/filelayer/files', '/api/filelayer/uploads/upl_x/complete', '/api/cron/other', '/api/cron/filelayer-jobs-report', '/api/cron/filelayer-jobs/x']) assert.ok(covered(path), `${path} goes through Clerk`);
  assert.equal(covered('/_next/static/chunk.js'), false);
});

test('template: the schedule and the build are the ones init prints', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fl-template-'));
  writeFileSync(join(dir, 'package.json'), read('package.json'));
  const printed = init({ mode: 'selfHosted' }, { cwd: dir }).next.join('\n');
  const vercel = JSON.parse(read('vercel.json')) as { crons: Array<{ path: string; schedule: string }> };
  assert.deepEqual(vercel.crons, [{ path: '/api/cron/filelayer-jobs', schedule: '0 3 * * *' }]);
  assert.ok(printed.includes('"path": "/api/cron/filelayer-jobs"') && printed.includes('"schedule": "0 3 * * *"'), printed);
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string>; dependencies: Record<string, string> };
  assert.equal(pkg.scripts['build'], 'npm run migrate && next build');
  assert.equal(pkg.scripts['migrate'], 'node --env-file-if-exists=.env.local scripts/filelayer-migrate.mts', 'the command init adds');
  assert.ok(printed.includes(pkg.scripts['build']!));
  assert.match(read('app/files.tsx'), /from "filelayer\/client"/);
  assert.ok(pkg.dependencies['filelayer'], 'the package by the name init imports');
  for (const name of ['CRON_SECRET', 'DATABASE_URL', 'S3_ENDPOINT', 'FILELAYER_PUBLIC_URL', 'CLERK_SECRET_KEY']) assert.match(read('.env.example'), new RegExp(`^${name}=`, 'm'));
});

test('template: with .env.example as it is, a change from publicUrl\'s origin passes (O2)', async () => {
  const { filelayer, memory } = await import('../src/index.ts');
  const { PGlite } = await import('@electric-sql/pglite');
  // The example's values as they are; nothing else filled in, since the bucket and database are replaced here.
  const example = Object.fromEntries(read('.env.example').split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  assert.equal(example['FILELAYER_ALLOWED_ORIGINS'], '', 'the example leaves it empty');
  const saved = { FILELAYER_PUBLIC_URL: process.env['FILELAYER_PUBLIC_URL'], FILELAYER_ALLOWED_ORIGINS: process.env['FILELAYER_ALLOWED_ORIGINS'] };
  process.env['FILELAYER_PUBLIC_URL'] = example['FILELAYER_PUBLIC_URL'];
  process.env['FILELAYER_ALLOWED_ORIGINS'] = example['FILELAYER_ALLOWED_ORIGINS'];
  const db = new PGlite();
  try {
    const fl = filelayer({ database: db, storage: memory(), resolveActor: () => ({ user: 'u', workspace: 'w', role: 'member' }) });
    const origin = new URL(example['FILELAYER_PUBLIC_URL']!).origin;
    const res = await fl.handlers.fetch(new Request(`${origin}${fl.options.mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ name: 'a.txt', size: 1 }) }));
    assert.equal(res.status, 201, await res.clone().text());
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await db.close();
  }
});
