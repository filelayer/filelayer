// D167: npx filelayer export. 06's conditions on the design: objects go to objects/<fileId>, so a name a
// user typed (".." and "." are valid names) cannot write outside the folder or over it; files.csv makes spreadsheet formulas
// inert; no secret (a link's secret or its hash, the audit key, the signing secret, DATABASE_URL, the
// bucket's keys) appears anywhere in the output; the database part is one read-only transaction and
// every query names its columns; an object the bucket no longer holds is an error, never skipped; the
// closing message names the probe prefix and unfinished multipart uploads. On disk and on a local S3.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, DiskStorage } from '../src/index.ts';
import { S3Storage } from '../src/storage-s3.ts';
import { exportData, csvCell } from '../src/build-tools/export.ts';
import type { StorageAdapter } from '../src/storage.ts';
import { createLocalS3 } from './support/local-s3.mjs';
import { parse } from 'yaml';

/** The answer a build tool returns has the shape its spec declares: every key declared, every required key present, and with exact, every declared key returned. */
function assertDeclaredShape(tool: string, answer: object, { exact = false } = {}): void {
  const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { buildTools: Record<string, { output: { required?: string[]; properties: Record<string, unknown> } }> };
  const { required = [], properties } = spec.buildTools[tool]!.output;
  const keys = Object.keys(answer);
  assert.deepEqual(keys.filter((k) => !(k in properties)), [], `${tool} returns keys its output schema does not declare`);
  assert.deepEqual(required.filter((k) => !keys.includes(k)), [], `${tool} leaves out keys its output schema requires`);
  // export always answers every key, so a key it declares and never returns is a schema defect too.
  if (exact) assert.deepEqual(Object.keys(properties).filter((k) => !keys.includes(k)), [], `${tool} declares keys it never returns`);
}

const APP = 'https://app.example';
const BASE = `${APP}/api/filelayer`;
const SIGNING = 'export-test-signing-secret-0123456789abcdef';
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'fl-export-')); dirs.push(d); return d; };
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

/** An app with files named to cause trouble, a share link and a refusal in the trail. */
async function app(storage: StorageAdapter) {
  const database = new PGlite();
  let actor = { user: 'ana', workspace: 'acme', role: 'member' as 'member' | null };
  const fl = filelayer({ database, storage, publicUrl: APP, signingSecret: SIGNING, resolveActor: () => actor });
  const call = (method: string, path: string, body?: unknown) => fl.handlers.fetch(new Request(path.startsWith('http') ? path : `${BASE}${path}`, { method, headers: { 'content-type': 'application/json', origin: APP }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const uploaded = new Map<string, { name: string; bytes: Uint8Array }>();
  for (const [name, text] of [['..', 'parent as a name'], ['.', 'dot as a name'], ['=HYPERLINK("evil.example")', 'formula'], ['plan.pdf', 'the plan']] as const) {
    const bytes = new TextEncoder().encode(text);
    const create = await call('POST', '/uploads', { name, size: bytes.length, contentType: 'application/octet-stream' });
    assert.equal(create.status, 201, await create.clone().text());
    const u = (await create.json()) as { id: string; put: { url: string; method?: string; headers: Record<string, string> } };
    const h = { ...u.put.headers }; delete h['content-length'];
    const put = new URL(u.put.url).origin === APP ? await fl.handlers.fetch(new Request(u.put.url, { method: u.put.method ?? 'PUT', headers: h, body: bytes })) : await fetch(u.put.url, { method: u.put.method ?? 'PUT', headers: h, body: bytes });
    assert.ok(put.ok, `PUT ${put.status}`);
    const done = await call('POST', `/uploads/${u.id}/complete`, {});
    const id = ((await done.json()) as { id: string }).id;
    uploaded.set(id, { name, bytes });
  }
  const [first] = uploaded.keys();
  const link = (await (await call('POST', `/files/${first}/shares`, { expiresIn: '7d' })).json()) as { url: string };
  actor = { user: 'eve', workspace: 'acme', role: null };
  await call('GET', `/files/${first}`);
  actor = { user: 'ana', workspace: 'acme', role: 'member' };
  const secrets = {
    linkSecret: link.url.split('/l/')[1]!,
    linkHash: ((await database.query<{ h: string }>(`SELECT secret_hash AS h FROM filelayer."grant" WHERE subject_type = 'link'`)).rows[0]?.h) ?? '',
    auditKey: ((await database.query<{ k: string }>(`SELECT audit_key AS k FROM filelayer.project_secret`).catch(() => ({ rows: [] as Array<{ k: string }> }))).rows[0]?.k) ?? '',
  };
  return { database, fl, uploaded, secrets };
}

function everyByte(out: string): string {
  const parts: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else parts.push(readFileSync(p, 'latin1')); } };
  walk(out);
  return parts.join('\n');
}

const ENV = { DATABASE_URL: 'postgres://filelayer:db-password-1234@db.internal:5432/app', S3_ACCESS_KEY_ID: 'AKIAEXPORTTESTKEY000', S3_SECRET_ACCESS_KEY: 'export-test-secret-access-key' };

for (const kind of ['disk', 's3'] as const) {
  test(`D167 export (${kind}): every file to objects/<fileId> with the sha256 of the bytes uploaded, names only in files.jsonl, links and the trail, and no secret anywhere`, async () => {
    let storage: StorageAdapter; let close = async () => {}; let prefix: string | undefined;
    if (kind === 'disk') storage = new DiskStorage(temp());
    else {
      const local = createLocalS3({ accessKeyId: 'AKIAEXPORTLOCAL00000', secretAccessKey: 'local-secret', bucket: 'b' });
      await local.listen();
      local.setCopySource('refuse', { status: 403, code: 'AccessDenied' });
      prefix = 'app/';
      storage = new S3Storage({ endpoint: local.endpoint(), bucket: 'b', region: 'auto', accessKeyId: 'AKIAEXPORTLOCAL00000', secretAccessKey: 'local-secret', pathStyle: true, prefix });
      close = () => local.close();
    }
    try {
      const { database, uploaded, secrets } = await app(storage);
      const cwd = temp();
      const res = await exportData({ out: 'exp' }, { database, storage, ...(prefix ? { prefix } : {}) }, { cwd, env: ENV, version: '1.0.0-test' });
      assert.equal(res.ok, true, JSON.stringify(res.errors));
      assertDeclaredShape('export', res, { exact: true });
      assert.deepEqual(res.counts, { files: 4, links: 1, auditEvents: res.counts.auditEvents, objects: 4 });
      assert.ok(res.counts.auditEvents >= 6);
      const out = join(cwd, 'exp');
      assert.deepEqual(readdirSync(out).sort(), ['access.jsonl', 'audit.jsonl', 'files.csv', 'files.jsonl', 'links.jsonl', 'manifest.json', 'objects']);
      assert.deepEqual(readdirSync(cwd), ['exp'], 'nothing written outside the folder');
      const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as { sha256: Record<string, string>; schemaVersion: number; version: string };
      const files = readFileSync(join(out, 'files.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { id: string; name: string; object: string });
      assert.deepEqual(readdirSync(join(out, 'objects')).sort(), [...uploaded.keys()].sort());
      for (const f of files) {
        const u = uploaded.get(f.id)!;
        assert.equal(f.name, u.name, 'the real name, in files.jsonl');
        assert.equal(f.object, `objects/${f.id}`);
        assert.equal(manifest.sha256[f.object], sha(u.bytes), `${u.name}: the sha256 of the bytes uploaded`);
        assert.equal(sha(readFileSync(join(out, f.object))), sha(u.bytes));
      }
      for (const name of ['files.jsonl', 'access.jsonl', 'links.jsonl', 'audit.jsonl', 'files.csv']) assert.equal(manifest.sha256[name], sha(readFileSync(join(out, name))), name);
      assert.ok(manifest.schemaVersion > 0);
      const all = everyByte(out);
      for (const [what, value] of Object.entries({ ...secrets, signingSecret: SIGNING, ...ENV })) {
        if (value) assert.ok(!all.includes(value), `${what} is not in the export`);
      }
      assert.ok(secrets.linkSecret && secrets.linkHash, 'the test looked for a real secret and hash');
      const audit = readFileSync(join(out, 'audit.jsonl'), 'utf8');
      assert.match(audit, /"decision":"deny","reason":"not_found","actor":"eve"/);
      assert.ok(res.next.some((n) => n.includes(`${prefix ?? ''}filelayer-probe/`) && n.includes('multipart')), res.next.join(' | '));
    } finally {
      await close();
    }
  });
}

test('D167 export: files.csv makes a formula inert and quotes every cell', () => {
  for (const v of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) assert.ok(csvCell(v).startsWith(`"'`), JSON.stringify(v));
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell(null), '""');
});

test('D167 export: the database part is one read-only repeatable-read transaction, every statement a SELECT naming its columns', async () => {
  const storage = new DiskStorage(temp());
  const { database } = await app(storage);
  const seen: string[] = [];
  const spy = { query: async (sql: string, params?: unknown[]) => { seen.push(sql.replace(/\s+/g, ' ').trim()); return database.query(sql, params) as never; } };
  const res = await exportData({ out: 'exp' }, { database: spy, storage }, { cwd: temp() });
  assert.equal(res.ok, true);
  assert.equal(seen[0], 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(seen.at(-1), 'ROLLBACK');
  for (const s of seen.slice(1, -1)) {
    assert.match(s, /^SELECT /, s);
    assert.ok(!/SELECT \*|\.\*/.test(s), `names its columns: ${s.slice(0, 80)}`);
  }
  // And the database itself refuses a write inside such a transaction.
  await database.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await assert.rejects(database.query(`UPDATE filelayer.file SET name = 'x'`));
  await database.query('ROLLBACK');
});

test('D167 export: an object the bucket no longer holds is an error naming the file, never skipped, and nothing says it is ready to delete', async () => {
  const root = temp();
  const storage = new DiskStorage(root);
  const { database, uploaded } = await app(storage);
  const [gone] = uploaded.keys();
  const key = (await database.query<{ k: string }>(`SELECT v.storage_key AS k FROM filelayer.file f JOIN filelayer.file_version v ON v.id = f.current_version_id ORDER BY f.id LIMIT 1`)).rows[0]!.k;
  await storage.delete(key);
  const res = await exportData({ out: 'exp' }, { database, storage }, { cwd: temp() });
  assert.equal(res.ok, false);
  assert.equal(res.errors.length, 1);
  assert.equal(res.errors[0]!.fileId, gone);
  assert.ok(!res.next.some((n) => n.includes('DROP SCHEMA')), 'no delete instructions while something is missing');
});

test('D167 export: a folder that is not empty is refused and nothing is written; an error never carries DATABASE_URL', async () => {
  const storage = new DiskStorage(temp());
  const { database } = await app(storage);
  const cwd = temp();
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(cwd, 'exp'));
  writeFileSync(join(cwd, 'exp', 'keep.txt'), 'mine');
  await assert.rejects(exportData({ out: 'exp' }, { database, storage }, { cwd, env: ENV }), (e: unknown) => (e as { code?: string; param?: string }).code === 'invalid_argument' && (e as { param?: string }).param === 'out' && !String((e as Error).message).includes('db-password'));
  assert.deepEqual(readdirSync(join(cwd, 'exp')), ['keep.txt']);
});

test('D167 export from the CLI: without DATABASE_URL it says so and writes nothing; the help lists it', async () => {
  const { run } = await import('../src/build-tools/cli.ts');
  const cwd = temp();
  const res = await run('export', { out: 'exp' }, { cwd, env: {} });
  assert.equal(res.ok, false);
  assert.match(JSON.stringify(res.output), /DATABASE_URL is not set/);
  assert.deepEqual(readdirSync(cwd), []);
  const managed = await run('export', {}, { cwd, env: { FILELAYER_API_KEY: 'fl_live_x' } });
  assert.match(JSON.stringify(managed.output), /self-hosted apps only/);
  const noBucket = await run('export', {}, { cwd, env: { DATABASE_URL: ENV.DATABASE_URL } });
  assert.equal(noBucket.ok, false);
  assert.ok(!JSON.stringify(noBucket.output).includes('db-password'), 'DATABASE_URL never in the answer');
  assert.match(readFileSync(join(import.meta.dirname, '..', 'src', 'build-tools', 'cli.ts'), 'utf8'), /\n  export +self-hosted: /, 'the help lists it');
});

test('D167 export: a database that does not answer gives JSON with a code and a fix, redacted, and leaves no folder (06)', async () => {
  // The app's own pg, here one whose connect is refused with the URL in its message, as some drivers do.
  const cwd = temp();
  const { mkdirSync } = await import('node:fs');
  writeFileSync(join(cwd, 'package.json'), '{"name":"app","type":"commonjs"}');
  mkdirSync(join(cwd, 'node_modules', 'pg'), { recursive: true });
  writeFileSync(join(cwd, 'node_modules', 'pg', 'package.json'), '{"name":"pg","main":"index.js"}');
  writeFileSync(join(cwd, 'node_modules', 'pg', 'index.js'), `class Client { constructor(c) { this.url = c.connectionString; }
  connect() { const e = new Error('connect ECONNREFUSED 127.0.0.1:1 for ' + this.url); e.code = 'ECONNREFUSED'; return Promise.reject(e); }
  query() { return this.connect(); } end() { return Promise.resolve(); } }
module.exports = { Client };`);
  mkdirSync(join(cwd, 'bucket'));
  const { run } = await import('../src/build-tools/cli.ts');
  const env = { DATABASE_URL: 'postgres://filelayer:db-password-1234@127.0.0.1:1/app' };
  const res = await run('export', { out: 'o1', disk: 'bucket' }, { cwd, env });
  assert.equal(res.ok, false);
  const error = (res.output as { error: { code: string; message: string; fix: string } }).error;
  assert.equal(error.code, 'database_unreachable');
  assert.match(error.message, /ECONNREFUSED/);
  assert.ok(error.fix.length > 0);
  assert.ok(!JSON.stringify(res.output).includes('db-password'), 'the password is not in the answer');
  assert.ok(!existsSync(join(cwd, 'o1')), 'no folder is left behind');
  const again = await run('export', { out: 'o1', disk: 'bucket' }, { cwd, env });
  assert.equal((again.output as { error: { code: string } }).error.code, 'database_unreachable', 'the same --out works on the next try');
});
