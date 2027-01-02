// The delivery token of the content domain, as its contract v2 says (managed/docs/CONTENT-TOKEN-V2.md):
// the published vector byte for byte, a verifier written again from the contract with WebCrypto (as
// the Worker), and the URLs the core issues when it has a delivery configuration: no name, nothing
// readable.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { DiskStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';
import { checkDelivery, contentLabel, issueContentToken, projectOfLabel } from '../src/content-token.ts';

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

const VECTOR_TOKEN = '2.A256GCM.1.AAECAwQFBgcICQoL.3X6CAr-vggI5RGJj9rp2k4X1qWaDHp-uSIZaAr6dJMlOjjys1o9T_nKSs0M3ETqDF-hfScCCki-fMd20pb9VfnQsAFQoQEuQ8D-d85XnbK8SM0yNszCqtqhZECNgub8xZ5BuG2t9gTP6hk9GEqdOkgwNnOkBP73mMmDavNgPj8REpMNwVyUiSV8u0FQUSBOcybqiWnOCRQUZKTOuLcIggi9Dvb5KBIwbywd2IxidxRo0ROXVtlhQhB1RG2WPpkwLUWNtcAbusRL5O6eNJ_ME3Q_c4CIFe0Be3-5OfQkj3dVoHYyMyZmcFQ';
const VECTOR_JSON = '{"v":2,"k":"dl","p":"0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b","r":"eu","key":"p/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/w/ws1/f/f1/v/v1","t":"image/png","d":"inline","n":"photo.png","iat":1765180800000,"exp":1765181100000}';

/**
 * What the content Worker does, written again here from the contract with WebCrypto, not from the
 * issuer: the host's label gives p, p gives the key and the AAD, and anything off is null (a 404).
 */
async function verify(host: string, token: string, secret: Uint8Array): Promise<Record<string, unknown> | null> {
  const label = /^([^.]+)\./.exec(host)?.[1] ?? '';
  if (!/^[0-9a-f]{32}$/.test(label)) return null;
  const p = `${label.slice(0, 8)}-${label.slice(8, 12)}-${label.slice(12, 16)}-${label.slice(16, 20)}-${label.slice(20)}`;
  const parts = token.split('.');
  if (parts.length !== 5 || parts[0] !== '2' || parts[1] !== 'A256GCM' || !/^[a-z0-9]{1,16}$/.test(parts[2]!)) return null;
  const b64 = (t: string) => { const b = Buffer.from(t, 'base64url'); return /^[A-Za-z0-9_-]+$/.test(t) && b.toString('base64url') === t ? b : null; };
  const iv = b64(parts[3]!);
  const ct = b64(parts[4]!);
  if (!iv || !ct || iv.length !== 12 || ct.length < 17) return null;
  const s = globalThis.crypto.subtle;
  const ikm = await s.importKey('raw', Uint8Array.from(secret), 'HKDF', false, ['deriveKey']);
  const key = await s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(`filelayer-content-token\0v2\0${p}`) }, ikm, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  try {
    const plain = await s.decrypt({ name: 'AES-GCM', iv: Uint8Array.from(iv), additionalData: new TextEncoder().encode(`2.A256GCM.${parts[2]}.${p}`), tagLength: 128 }, key, Uint8Array.from(ct));
    const claims = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
    return claims['p'] === p ? claims : null;
  } catch {
    return null;
  }
}

test('the contract\'s published vector, byte for byte, and opened as the Worker opens it', async () => {
  const token = issueContentToken({ p: P, r: 'eu', key: `p/${P}/w/ws1/f/f1/v/v1`, t: 'image/png', d: 'inline', n: 'photo.png', iat: 1765180800000, exp: 1765181100000 }, '1', SECRET, Uint8Array.from({ length: 12 }, (_, i) => i));
  assert.equal(token, VECTOR_TOKEN);
  const claims = await verify(`${P.replaceAll('-', '')}.filelayercontent.com`, VECTOR_TOKEN, SECRET);
  assert.equal(JSON.stringify(claims), VECTOR_JSON, 'the 216 bytes of the contract');
  // A byte changed anywhere, another kid, another project's label: nothing opens.
  const flip = (t: string, at: number) => t.slice(0, at) + (t[at] === 'A' ? 'B' : 'A') + t.slice(at + 1);
  for (const bad of [flip(VECTOR_TOKEN, 14), flip(VECTOR_TOKEN, VECTOR_TOKEN.length - 3), VECTOR_TOKEN.replace('2.A256GCM.1.', '2.A256GCM.2.'), VECTOR_TOKEN.replace('2.A256GCM', '3.A256GCM'), VECTOR_TOKEN.replace('A256GCM', 'A128GCM'), `${VECTOR_TOKEN}.x`]) {
    assert.equal(await verify(`${P.replaceAll('-', '')}.filelayercontent.com`, bad, SECRET), null, bad.slice(0, 20));
  }
  assert.equal(await verify(`${'0193a1b2c3d47e5f8a9b0c1d2e3f4a5c'}.filelayercontent.com`, VECTOR_TOKEN, SECRET), null, 'another project\'s host');
});

test('the host label and p: 32 lower-case hex characters, hyphens back at 8-4-4-4-12; anything else is no project', () => {
  assert.equal(contentLabel(P), '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b');
  assert.equal(projectOfLabel(contentLabel(P)), P);
  for (const bad of ['0193a1b2c3d47e5f8a9b0c1d2e3f4a5', '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b0', '0193A1B2C3D47E5F8A9B0C1D2E3F4A5B', '0193a1b2-c3d47e5f8a9b0c1d2e3f4a5', '0193a1b2c3d47e5f8a9b0c1d2e3f4a5g', '']) assert.equal(projectOfLabel(bad), null, bad);
  for (const bad of ['0193A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B', '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b']) assert.throws(() => contentLabel(bad), /lower-case uuid/);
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
  const check = async (url: string, d: string | null) => {
    // One path segment, the token: no name, and nothing of the file readable anywhere in the URL.
    const m = new RegExp(`^https://(${label}\\.filelayercontent\\.com)/([^/?#]+)$`).exec(url);
    assert.ok(m, url);
    // The token is random ciphertext, so a short word ("one", "pic") turns up in it by chance: the test
    // failed that way once. It holds instead what cannot happen by chance: the path is base64url only
    // (so the name "pic one.png" and "image/png" cannot be in it), and no value of 12 or more characters
    // (the project, the file id, a whole claim) is in it, as text or decoded.
    assert.match(m[2]!, /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/, 'the token is base64url parts only');
    for (const leak of [P, label.slice(0, 12), file.id, file.id.slice(5)]) assert.ok(!m[2]!.includes(leak), `${leak} in ${url}`);
    for (const part of m[2]!.split('.')) {
      const decoded = Buffer.from(part, 'base64url').toString('latin1');
      for (const claim of ['"n":"pic one.png"', `"p":"${P}"`, '"t":"image/png"', 'pic one.png', P, file.id]) assert.ok(!decoded.includes(claim), `a part decodes to ${claim}`);
    }
    const claims = (await verify(m[1]!, m[2]!, SECRET))!;
    assert.ok(claims, 'the Worker opens it');
    assert.equal(m[2]!.split('.')[2], '7');
    // And a token of this project does not open on another project's host.
    assert.equal(await verify(`0193a1b2c3d47e5f8a9b0c1d2e3f4a5c.filelayercontent.com`, m[2]!, SECRET), null);
    assert.equal(claims['v'], 2);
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
  await check(d.url, 'inline');
  assert.ok(Date.parse(d.expiresAt) - Date.now() <= 300_000);
  const s = (await (await handle(new Request(`${APP}/api/filelayer/files/${file.id}/shares`, { method: 'POST', headers: json, body: '{}' }))).json()) as { url: string };
  const link = await handle(new Request(s.url));
  assert.equal(link.status, 302);
  await check(link.headers.get('location')!, null);
  const pub = (await (await handle(new Request(`${APP}/api/filelayer/files/${file.id}/access`, { method: 'PUT', headers: json, body: JSON.stringify({ access: 'public' }) }))).json()) as { publicUrl: string };
  const p = await handle(new Request(pub.publicUrl));
  assert.equal(p.status, 302);
  await check(p.headers.get('location')!, null);
});
