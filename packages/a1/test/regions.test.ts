// Managed regions (Director, 8 Dec): a project's files and metadata stay in its region. Regions
// are a list (id, Postgres, bucket); a third, made-up region works with no change to the code.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, mkdir, copyFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { DiskStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { managedGrantsSql } from '../src/schema.ts';
import { coreInRegion, regionList, type Region } from '../src/regions.ts';

const APP = 'https://app.example';
const here = dirname(fileURLToPath(import.meta.url));
let dir: string;
const dbs = new Map<string, PGlite>();
const dirs = new Map<string, string>();
let regions: ReadonlyMap<string, Region>;
// One project per region, and one id that (by a mistake in the service) exists in two of them.
const P = { eu: crypto.randomUUID(), us: crypto.randomUUID(), 'xx-test-3': crypto.randomUUID(), twin: crypto.randomUUID() };

async function asOwner<T>(db: PGlite, fn: () => Promise<T>): Promise<T> {
  await db.exec('RESET ROLE');
  try {
    return await fn();
  } finally {
    await db.exec('SET ROLE filelayer_app');
  }
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fl-regions-'));
  const list: Region[] = [];
  for (const id of ['eu', 'us', 'xx-test-3']) {
    const db = new PGlite();
    await migrate(db);
    await db.exec('CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;');
    for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
    await db.query('INSERT INTO filelayer.project (id, region) VALUES ($1, $2)', [P[id as keyof typeof P], id]);
    if (id !== 'xx-test-3') await db.query('INSERT INTO filelayer.project (id, region) VALUES ($1, $2)', [P.twin, id]);
    await db.exec('SET ROLE filelayer_app');
    const d = join(dir, id);
    dbs.set(id, db);
    dirs.set(id, d);
    list.push({ id, database: db, storage: new DiskStorage(d) });
  }
  regions = regionList(list);
});

after(async () => {
  for (const db of dbs.values()) await db.close();
  await rm(dir, { recursive: true, force: true });
});

const handlerFor = (projectId: string, region: string) =>
  createFetchHandler(coreInRegion(regions, { id: projectId, region }, { publicUrl: APP, signingSecret: 'one-secret-everywhere' }), () => ({ user: 'ana', workspace: 'acme', role: 'member' }));

async function upload(handle: ReturnType<typeof handlerFor>, name: string): Promise<string> {
  const json = { 'content-type': 'application/json' };
  const c = await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name, size: 2, contentType: 'text/plain' }) }));
  assert.equal(c.status, 201, await c.clone().text());
  const u = (await c.json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const headers = { ...u.put.headers };
  delete headers['content-length'];
  assert.equal((await handle(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2]) }))).status, 200);
  const d = await handle(new Request(`${APP}/api/filelayer/uploads/${u.id}/complete`, { method: 'POST', headers: json, body: '{}' }));
  assert.equal(d.status, 200, await d.clone().text());
  return ((await d.json()) as { id: string }).id;
}

test('each region serves its own project, the made-up third one included, with no change to the code', async () => {
  for (const region of ['eu', 'us', 'xx-test-3']) {
    const handle = handlerFor(P[region as keyof typeof P], region);
    const id = await upload(handle, `${region}.txt`);
    const d = (await (await handle(new Request(`${APP}/api/filelayer/files/${id}/download-url`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).json()) as { url: string };
    assert.equal((await handle(new Request(d.url))).status, 200, region);
  }
});

test("a project's rows and bytes are only in its region's database and bucket", async () => {
  for (const [region, db] of dbs) {
    const rows = await asOwner(db, async () => (await db.query<{ project_id: string; name: string }>('SELECT project_id, name FROM filelayer.file')).rows);
    assert.deepEqual(rows.map((r) => r.name), [`${region}.txt`], region);
    assert.ok(rows.every((r) => r.project_id === P[region as keyof typeof P]));
    const prefixes = await readdir(join(dirs.get(region)!, 'p'));
    assert.deepEqual(prefixes, [P[region as keyof typeof P]], `${region}: only its project's prefix in the bucket`);
  }
});

test('a core never serves a project from a region it is not in, and never creates one', async () => {
  // The eu project on the us region: not there.
  await assert.rejects(coreInRegion(regions, { id: P.eu, region: 'us' }, { publicUrl: APP, signingSecret: 's-signing-secret' }).ready(), /is not in region us/);
  const us = dbs.get('us')!;
  assert.equal((await asOwner(us, () => us.query('SELECT 1 FROM filelayer.project WHERE id = $1', [P.eu]))).rows.length, 0, 'not created');
  // A stale copy of the eu project's row in us, still marked eu: refused.
  await asOwner(us, () => us.query("INSERT INTO filelayer.project (id, region) VALUES ($1, 'eu')", [P.eu]));
  await assert.rejects(coreInRegion(regions, { id: P.eu, region: 'us' }, { publicUrl: APP, signingSecret: 's-signing-secret' }).ready(), /it is in eu/);
  await asOwner(us, () => us.query('DELETE FROM filelayer.project WHERE id = $1', [P.eu]));
});

test("a token signed in one region is refused by another, even for the same project id and secret", async () => {
  const eu = handlerFor(P.twin, 'eu');
  const us = handlerFor(P.twin, 'us');
  const id = await upload(eu, 'twin.txt');
  const d = (await (await eu(new Request(`${APP}/api/filelayer/files/${id}/download-url`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).json()) as { url: string };
  assert.equal((await eu(new Request(d.url))).status, 200);
  // Even if the same bytes were in the other region's bucket under the same key (a copy by
  // mistake), the other region's core refuses the token.
  const eudb = dbs.get('eu')!;
  const key = (await asOwner(eudb, () => eudb.query<{ storage_key: string }>('SELECT v.storage_key FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id WHERE f.name = $1', ['twin.txt']))).rows[0]!.storage_key;
  await mkdir(dirname(join(dirs.get('us')!, ...key.split('/'))), { recursive: true });
  await copyFile(join(dirs.get('eu')!, ...key.split('/')), join(dirs.get('us')!, ...key.split('/')));
  assert.equal((await us(new Request(d.url))).status, 404);
});

test('region ids come from the list: malformed, repeated or unknown ids are refused', () => {
  const r = regions.get('eu')!;
  for (const bad of ['EU', 'eu west', '', '-eu', 'eu-', 'é']) {
    assert.throws(() => regionList([{ ...r, id: bad }]), /not lower-case/, JSON.stringify(bad));
    assert.throws(() => new Core({ database: r.database, storage: r.storage, publicUrl: APP, region: bad }), /not a region id/, JSON.stringify(bad));
  }
  assert.throws(() => regionList([r, r]), /listed twice/);
  assert.throws(() => regionList([]), /empty/);
  assert.throws(() => coreInRegion(regions, { id: P.eu, region: 'ap-southeast-2' }, { publicUrl: APP }), /not in the list/);
});

test('no region id is written into the code or the spec', () => {
  const root = join(here, '..');
  const files = [
    ...readdirSync(join(root, 'src'), { recursive: true }).map((f) => join(root, 'src', String(f))).filter((f) => /\.(ts|js)$/.test(f)),
    join(root, 'spec', 'filelayer.yaml'),
    join(root, 'openapi.yaml'),
  ];
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /['"](eu|us|eu-west-\d|us-east-\d)['"]|\benum:.*\b(eu|us)\b/, f);
});
