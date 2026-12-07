// The package as an app installs it: built to dist, linked into an app's node_modules under its
// name, and loaded through its exports map ('.', './client', './build') and its bin. Runs once, on
// the disk pass: the build does not depend on the storage.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';

const skip = Boolean(process.env['FILELAYER_A1_STORAGE']);
const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name: string; exports: Record<string, unknown>; bin: Record<string, string> };
let work = '';
let pkg = '';
let app = '';

before(() => {
  if (skip) return;
  work = mkdtempSync(join(tmpdir(), 'fl-package-'));
  pkg = join(work, 'pkg');
  app = join(work, 'app');
  mkdirSync(pkg);
  execFileSync(process.execPath, [join(root, 'tools', 'build.mjs'), '--out', join(pkg, 'dist')], { stdio: 'pipe' });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify(manifest));
  symlinkSync(join(root, 'node_modules'), join(pkg, 'node_modules'), 'dir');
  const linked = join(app, 'node_modules', manifest.name);
  mkdirSync(dirname(linked), { recursive: true });
  symlinkSync(pkg, linked, 'dir');
  writeFileSync(join(app, 'package.json'), JSON.stringify({ type: 'module', dependencies: { next: '15.0.0' } }));
});
after(() => { if (work) rmSync(work, { recursive: true, force: true }); });

/** Run a module in the app, as the app would import the package. */
const inApp = (code: string) => execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: app, encoding: 'utf8' });

test('package: the exports map loads the server, the client and the build tools by name', { skip }, () => {
  assert.deepEqual(Object.keys(manifest.exports).sort(), ['.', './build', './client', './package.json']);
  const name = manifest.name;
  const out = JSON.parse(inApp(`
    const server = await import('${name}');
    const client = await import('${name}/client');
    const build = await import('${name}/build');
    console.log(JSON.stringify({ server: typeof server.filelayer, migrate: typeof server.migrate, createClient: typeof client.createClient, error: typeof client.FilelayerError, init: typeof build.init, check: typeof build.check, prove: typeof build.proveIsolation }));
  `));
  assert.deepEqual(out, { server: 'function', migrate: 'function', createClient: 'function', error: 'function', init: 'function', check: 'function', prove: 'function' });
  // FileObject is exported from the client entry too, for the browser code that holds one.
  assert.match(readFileSync(join(pkg, 'dist', 'client.d.ts'), 'utf8'), /export type \{[^}]*\bFileObject\b[^}]*\}/);
});

test('package: the client entry loads nothing of Node', { skip }, () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /from ["']node:|require\(["']node:|from ["'](fs|path|crypto|os|http|stream)["']/, `${file} imports Node`);
    for (const m of text.matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g)) visit(resolve(dirname(file), m[1]!));
  };
  visit(join(pkg, 'dist', 'client.js'));
  assert.ok(seen.size >= 3, [...seen].join(', '));
});

test('package: the bin runs init, check and explain_error', { skip }, () => {
  const bin = join(app, 'node_modules', manifest.name, manifest.bin['filelayer']!);
  assert.ok(existsSync(bin));
  const init = JSON.parse(execFileSync(process.execPath, [bin, 'init'], { cwd: app, encoding: 'utf8' }));
  assert.equal(init.applied, false);
  assert.deepEqual(init.files.map((f: { path: string }) => f.path), ['lib/filelayer.ts', 'app/api/filelayer/[...path]/route.ts']);
  const explained = JSON.parse(execFileSync(process.execPath, [bin, 'explain_error', 'not_found'], { cwd: app, encoding: 'utf8' }));
  assert.equal(explained.status, 404);
  // A tool that fails says so in its exit code: check with no app running.
  let code = 0;
  try { execFileSync(process.execPath, [bin, 'check', '--baseUrl', 'http://127.0.0.1:1'], { cwd: app, encoding: 'utf8', stdio: 'pipe' }); } catch (e) { code = (e as { status: number }).status; }
  assert.equal(code, 1);
  let none = 0;
  let noneOut = '';
  try { execFileSync(process.execPath, [bin], { cwd: app, stdio: 'pipe' }); } catch (e) { none = (e as { status: number }).status; noneOut = String((e as { stdout: Buffer }).stdout); }
  assert.equal(none, 1, 'no tool named: exit 1 with the usage');
  assert.match(noneOut, /^Usage: npx filelayer <tool>/);
  const help = execFileSync(process.execPath, [bin, '--help'], { cwd: app, encoding: 'utf8' });
  assert.match(help, /^Usage: npx filelayer <tool>/);
  assert.match(help, /prove_isolation/);
  assert.match(help, /Example:\n  npx filelayer init/);
});

test('package: init edits an Express app in TypeScript, and the app it leaves starts and serves the handler', { skip }, async () => {
  const dir = join(work, 'express-app');
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'node_modules', 'pg'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module', dependencies: { express: '^5.0.0' } }));
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', allowImportingTsExtensions: true, noEmit: true } }));
  writeFileSync(join(dir, 'src', 'index.ts'), [
    'import express from "express";',
    '',
    'const app = express();',
    'app.use(express.json());',
    'app.get("/", (_req, res) => { res.send("the app"); });',
    'const server = app.listen(Number(process.env.PORT), "127.0.0.1", () => console.log(`listening ${(server.address() as { port: number }).port}`));',
    '',
  ].join('\n'));
  // The session lookup init's setup imports: the app's own.
  writeFileSync(join(dir, 'src', 'session.ts'), 'export async function getSession(req: { headers: Record<string, string | string[] | undefined> }) {\n  return req.headers["x-test-user"] ? { userId: "u1", workspaceId: "w1", role: "member" as const } : null;\n}\n');
  // The installed packages: express from this repository, the built package, and pg as a stub (no database is reached).
  symlinkSync(join(root, 'node_modules', 'express'), join(dir, 'node_modules', 'express'), 'dir');
  // Under the name the setup imports, which is the package's published name.
  symlinkSync(pkg, join(dir, 'node_modules', 'filelayer'), 'dir');
  writeFileSync(join(dir, 'node_modules', 'pg', 'package.json'), JSON.stringify({ name: 'pg', type: 'module', main: 'index.js' }));
  writeFileSync(join(dir, 'node_modules', 'pg', 'index.js'), 'export class Pool { async query() { throw new Error("no database in this test"); } }\n');

  const bin = join(pkg, manifest.bin['filelayer']!);
  const out = JSON.parse(execFileSync(process.execPath, [bin, 'init', '--mode', 'selfHosted', '--apply'], { cwd: dir, encoding: 'utf8' }));
  assert.deepEqual(out.files.map((f: { path: string; action: string }) => [f.path, f.action]), [['src/filelayer.ts', 'create'], ['src/index.ts', 'modify']]);

  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [join(dir, 'src', 'index.ts')], { cwd: dir, env: { ...process.env, PORT: '0', FILELAYER_PUBLIC_URL: 'http://127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const port = await new Promise<number>((resolvePort, reject) => {
      let err = '';
      child.stdout.on('data', (d: Buffer) => { const m = /listening (\d+)/.exec(String(d)); if (m) resolvePort(Number(m[1])); });
      child.stderr.on('data', (d: Buffer) => { err += String(d); });
      child.on('exit', (code) => reject(new Error(`the app exited (${code}): ${err}`)));
      setTimeout(() => reject(new Error(`the app did not start: ${err}`)), 15_000);
    });
    const base = `http://127.0.0.1:${port}`;
    assert.equal(await (await fetch(`${base}/`)).text(), 'the app', 'the app\'s own route');
    const anonymous = await fetch(`${base}/api/filelayer/files`);
    assert.equal(anonymous.status, 401, 'the handler answers under the mount');
    assert.equal((await anonymous.json()).error.code, 'unauthenticated');
  } finally {
    child.kill();
  }
});
