// The delivery token of the content domain, as its contract v1 says: the published vector byte
// for byte, and the URLs the core issues when it has a delivery configuration.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { DiskStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { checkDelivery, issueContentToken } from '../src/content-token.ts';

const APP = 'https://app.example';
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => i);
const P = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
let dir: string;
let db: PGlite;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'fl-ct-'));
  db = new PGlite();
  await migrate(db);
  await db.query("INSERT INTO filelayer.project (id, region) VALUES ($1, 'eu')", [P]);
});
after(async () => {
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

/** What the content Worker checks, written again here from the contract, not from the issuer. */
function verify(token: string, secret: Uint8Array): Record<string, unknown> {
  const [kid, body, mac] = token.split('.');
  const projectKeyFor = (p: string) => createHmac('sha256', secret).update(`filelayer-token\0${p}`).digest();
  const claims = JSON.parse(Buffer.from(body!, 'base64url').toString('utf8')) as Record<string, unknown>;
  assert.equal(Buffer.from(body!, 'base64url').toString('base64url'), body, 'one spelling of the body');
  assert.equal(createHmac('sha256', projectKeyFor(String(claims['p']))).update(`${kid}.${body}`).digest('base64url'), mac, 'MAC');
  return claims;
}

test('the contract\'s published vector, byte for byte', () => {
  const token = issueContentToken({ p: P, r: 'eu', key: `p/${P}/w/ws1/f/f1/v/v1`, t: 'image/png', d: 'inline', n: 'photo.png', iat: 1765180800000, exp: 1765181100000 }, '1', SECRET);
  assert.equal(token, '1.eyJ2IjoxLCJrIjoiZGwiLCJwIjoiMDE5M2ExYjItYzNkNC03ZTVmLThhOWItMGMxZDJlM2Y0YTViIiwiciI6ImV1Iiwia2V5IjoicC8wMTkzYTFiMi1jM2Q0LTdlNWYtOGE5Yi0wYzFkMmUzZjRhNWIvdy93czEvZi9mMS92L3YxIiwidCI6ImltYWdlL3BuZyIsImQiOiJpbmxpbmUiLCJuIjoicGhvdG8ucG5nIiwiaWF0IjoxNzY1MTgwODAwMDAwLCJleHAiOjE3NjUxODExMDAwMDB9.lVRScqNiTecdsIdK8vQm0pVpgZrLYr0UQL8CrbLnL-M');
});

test('the issuer refuses a token longer than 5 minutes, for another project or with a bad region', () => {
  const ok = { p: P, r: 'eu', key: `p/${P}/w/x`, t: 'image/png', d: 'inline' as const, n: 'a', iat: 1000, exp: 301000 };
  assert.ok(issueContentToken(ok, '1', SECRET));
  assert.throws(() => issueContentToken({ ...ok, exp: 301001 }, '1', SECRET), /5 minutes/);
  assert.throws(() => issueContentToken({ ...ok, exp: 1000 }, '1', SECRET), /5 minutes/);
  assert.throws(() => issueContentToken({ ...ok, key: 'p/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c/w/x' }, '1', SECRET), /another project/);
  assert.throws(() => issueContentToken({ ...ok, r: 'EU' }, '1', SECRET), /another project or region/);
  for (const bad of [{ kid: 'K', domain: 'filelayercontent.com', secret: SECRET }, { kid: '1', domain: 'filelayercontent', secret: SECRET }, { kid: '1', domain: 'filelayercontent.com', secret: SECRET.slice(0, 31) }]) {
    assert.throws(() => checkDelivery(bad));
  }
  assert.throws(() => new Core({ database: db, storage: new DiskStorage(dir), publicUrl: APP, delivery: { kid: '1', domain: 'filelayercontent.com', secret: SECRET } }), /needs a region/);
});

test('with a delivery configuration, downloads, links and public files point at <project>.<domain>', async () => {
  const core = new Core({
    database: db, storage: new DiskStorage(dir), publicUrl: APP, projectId: P, region: 'eu', signingSecret: 's-signing-secret',
    settings: { allowPublic: true, downloadUrlLifetime: '1h' },
    delivery: { kid: '7', domain: 'filelayercontent.com', secret: Buffer.from(SECRET).toString('base64url') },
  });
  const handle = createFetchHandler(core, () => ({ user: 'ana', workspace: 'acme', role: 'member' }));
  const json = { 'content-type': 'application/json' };
  const c = (await (await handle(new Request(`${APP}/api/filelayer/uploads`, { method: 'POST', headers: json, body: JSON.stringify({ name: 'pic one.png', size: 2, contentType: 'image/png' }) }))).json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const h = { ...c.put.headers };
  delete h['content-length'];
  assert.equal((await handle(new Request(c.put.url, { method: 'PUT', headers: h, body: new Uint8Array([1, 2]) }))).status, 200);
  const file = (await (await handle(new Request(`${APP}/api/filelayer/uploads/${c.id}/complete`, { method: 'POST', headers: json, body: '{}' }))).json()) as { id: string };

  const label = P.replaceAll('-', '');
  const check = (url: string, d: string | null) => {
    const m = new RegExp(`^https://${label}\\.filelayercontent\\.com/([^/]+)/pic%20one\\.png$`).exec(url);
    assert.ok(m, url);
    const claims = verify(m[1]!, SECRET);
    assert.equal(m[1]!.split('.')[0], '7');
    assert.equal(claims['v'], 1);
    assert.equal(claims['k'], 'dl');
    assert.equal(claims['p'], P);
    assert.equal(claims['r'], 'eu');
    assert.ok(String(claims['key']).startsWith(`p/${P}/`), 'the object is under the project prefix');
    assert.equal(claims['t'], 'image/png');
    assert.equal(claims['n'], 'pic one.png');
    if (d) assert.equal(claims['d'], d);
    else assert.ok(claims['d'] === 'inline' || claims['d'] === 'attachment');
    assert.equal(Number(claims['exp']) - Number(claims['iat']), 300_000, 'downloadUrlLifetime 1h, capped at 5 minutes');
  };
  const d = (await (await handle(new Request(`${APP}/api/filelayer/files/${file.id}/download-url`, { method: 'POST', headers: json, body: JSON.stringify({ disposition: 'inline' }) }))).json()) as { url: string; expiresAt: string };
  check(d.url, 'inline');
  assert.ok(Date.parse(d.expiresAt) - Date.now() <= 300_000);
  const s = (await (await handle(new Request(`${APP}/api/filelayer/files/${file.id}/shares`, { method: 'POST', headers: json, body: '{}' }))).json()) as { url: string };
  const link = await handle(new Request(s.url));
  assert.equal(link.status, 302);
  check(link.headers.get('location')!, null);
  const pub = (await (await handle(new Request(`${APP}/api/filelayer/files/${file.id}/access`, { method: 'PUT', headers: json, body: JSON.stringify({ access: 'public' }) }))).json()) as { publicUrl: string };
  const p = await handle(new Request(pub.publicUrl));
  assert.equal(p.status, 302);
  check(p.headers.get('location')!, null);
});
