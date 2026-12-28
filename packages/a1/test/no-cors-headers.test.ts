// D194 (FR-C02, FR-P06). The mounted handler sends no CORS headers, and REFERENCE says so: a page on
// another origin cannot read what it answers, with or without credentials. A read from another origin is
// served (the browser hides the answer); a change from another origin is cross_site_request. If any answer
// gains an Access-Control-* header, a page anywhere could read it, and this test fails.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { MemoryStorage } from '../src/index.ts';
import { Core, migrate } from '../src/core.ts';
import { createFetchHandler } from '../src/handler.ts';

const APP = 'https://app.example';
const MOUNT = `${APP}/api/filelayer`;
const OTHER = 'https://elsewhere.example';

const resolve = () => ({ user: 'ana', workspace: 'acme', role: 'member' as const });
const cors = (r: Response) => { const h: string[] = []; r.headers.forEach((_, k) => { if (k.startsWith('access-control-')) h.push(k); }); return h; };

test('no answer of the mounted handler carries an Access-Control-* header: a read and an OPTIONS from another origin, a change from it and the same requests from the app (D194)', async () => {
  const db = new PGlite();
  await migrate(db);
  const handle = createFetchHandler(new Core({ database: db, storage: new MemoryStorage(), publicUrl: APP, signingSecret: 'no-cors-headers-signing-secret' }), resolve);
  const req = (method: string, path: string, origin: string | null, body?: unknown, extra: Record<string, string> = {}) =>
    handle(new Request(`${MOUNT}${path}`, { method, headers: { ...(origin ? { origin } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));

  const answers: Array<[string, Response]> = [];
  for (const origin of [OTHER, APP, null]) {
    answers.push([`GET /files from ${origin}`, await req('GET', '/files', origin)]);
    answers.push([`OPTIONS /uploads from ${origin}`, await req('OPTIONS', '/uploads', origin, undefined, { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' })]);
    answers.push([`POST /uploads from ${origin}`, await req('POST', '/uploads', origin, { name: 'a.txt', size: 1, contentType: 'text/plain' })]);
  }
  // A file's bytes (the handler serves them with MemoryStorage) and an empty answer (DELETE): the other two
  // ways the handler answers.
  const c = (await (await req('POST', '/uploads', null, { name: 'a.txt', size: 2, contentType: 'text/plain' })).json()) as { id: string; put: { url: string; headers: Record<string, string> } };
  const h = { ...c.put.headers };
  delete h['content-length'];
  answers.push(['PUT of the bytes', await handle(new Request(c.put.url, { method: 'PUT', headers: h, body: new Uint8Array([104, 105]) }))]);
  const file = (await (await req('POST', `/uploads/${c.id}/complete`, null, {})).json()) as { id: string };
  answers.push([`GET /files/{id}/content from ${OTHER}`, await req('GET', `/files/${file.id}/content`, OTHER)]);
  answers.push(['DELETE /files/{id} from the app', await req('DELETE', `/files/${file.id}`, APP)]);
  const bytes = answers.at(-2)![1];
  assert.ok(bytes.status === 200 || (bytes.status >= 300 && bytes.status < 400), `content answered ${bytes.status}`);
  assert.ok(answers.at(-1)![1].status < 300, `DELETE answered ${answers.at(-1)![1].status}`);
  for (const [what, r] of answers) assert.deepEqual(cors(r), [], `${what} answered ${r.status} with ${cors(r).join(', ')}`);

  // The read from another origin is served, not refused by origin; the change from it is refused.
  const read = answers[0]![1];
  assert.equal(read.status, 200);
  const change = answers[2]![1];
  assert.equal(change.status, 403);
  assert.match(await change.text(), /cross_site_request/);
});
