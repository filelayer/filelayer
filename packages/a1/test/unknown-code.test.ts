// P4 of 06's freeze list (1 Jan 2027): from 1.0 a client treats an error code it does not know, because a
// later version added it, as the HTTP status that came with it. So the SDK keeps that status, and the code
// it could not name, instead of turning every unknown answer into a 500 internal. Both ways an answer
// reaches an app: the browser client (createClient) and Managed (filelayer({ apiKey })).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../src/client.ts';
import { FilelayerError } from '../src/index.ts';
import { ManagedCore } from '../src/managed.ts';
import { generateApiKey } from '../src/keys.ts';
import { errorResponse } from '../src/handler.ts';

const answer = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? {} : { 'content-type': 'application/json' } });

async function viaClient(status: number, body: unknown, reply: () => Response = () => answer(status, body)): Promise<FilelayerError> {
  const was = globalThis.fetch;
  globalThis.fetch = (async () => reply()) as typeof fetch;
  try {
    await createClient({ baseUrl: 'https://app.example/api/filelayer' }).get('file_01jdz3v8k4q2x7m9c5t6w0b1ae');
  } catch (e) {
    return e as FilelayerError;
  } finally {
    globalThis.fetch = was;
  }
  throw new Error('no error');
}

async function viaManaged(status: number, body: unknown): Promise<FilelayerError> {
  const fl = new ManagedCore({ apiKey: generateApiKey('test'), apiUrl: 'https://api.example', publicUrl: 'https://app.example', mount: '/api/filelayer', fetch: (async () => answer(status, body)) as typeof fetch });
  try {
    await (fl.files.get as (id: string, o: unknown) => Promise<unknown>)('file_01jdz3v8k4q2x7m9c5t6w0b1ae', { actor: { user: 'u', workspace: 'w', role: 'owner' } });
  } catch (e) {
    return e as FilelayerError;
  }
  throw new Error('no error');
}

for (const [way, call] of [['the browser client', viaClient], ['Managed', viaManaged]] as const) {
  test(`${way}: a code this version does not know keeps the answer's status and the code, and retries as that status does (P4)`, async () => {
    const e = await call(409, { error: { code: 'brand_new_conflict', message: 'From a later version.' } });
    assert.ok(e instanceof FilelayerError);
    assert.equal(e.code, 'internal');
    assert.equal(e.status, 409, 'the status of the answer, not 500');
    assert.equal(e.unknownCode, 'brand_new_conflict');
    assert.equal(e.retry, false, 'a 409 is not retried: no code with that status is');
    // 429: every code with that status is retried.
    const busy = await call(429, { error: { code: 'brand_new_slow_down' } });
    assert.equal(busy.status, 429);
    assert.equal(busy.retry, true);
  });

  test(`${way}: a status with one code alone does not name an unknown code after it (08, 1 Jan)`, async () => {
    // 404 is not_found only and 503 storage_unavailable only: the code that came is still unknown.
    const gone = await call(404, { error: { code: 'brand_new_gone' } });
    assert.deepEqual([gone.code, gone.status, gone.unknownCode, gone.retry], ['internal', 404, 'brand_new_gone', false]);
    const down = await call(503, { error: { code: 'brand_new_down' } });
    assert.deepEqual([down.code, down.status, down.unknownCode, down.retry], ['internal', 503, 'brand_new_down', true]);
  });

  test(`${way}: a code it knows is unchanged, and has no unknownCode`, async () => {
    const e = await call(404, { error: { code: 'not_found', message: 'No such file.' } });
    assert.equal(e.code, 'not_found');
    assert.equal(e.status, 404);
    assert.equal(e.unknownCode, undefined);
  });
}

for (const [way, call] of [['the browser client', viaClient], ['Managed', viaManaged]] as const) {
  test(`${way}: a 502 with no body, as a proxy gives, keeps 502 and is retried, as an unknown answer always was`, async () => {
    const e = await call(502, undefined);
    assert.equal(e.code, 'internal');
    assert.equal(e.status, 502);
    assert.equal(e.retry, true);
    assert.equal(e.unknownCode, undefined);
  });
}

test('Managed: an answer with no body, as a HEAD gives, is still named after a status with one code (N338)', async () => {
  const e = await viaManaged(404, undefined);
  assert.deepEqual([e.code, e.unknownCode], ['not_found', undefined]);
});

test('end to end: Managed answers 404 with a code this version does not know, and the browser sees 404 and that code, not not_found', async () => {
  const sent = errorResponse(await viaManaged(404, { error: { code: 'brand_new_gone' } }), 'req_p4b');
  assert.equal(sent.status, 404);
  assert.equal(((await sent.clone().json()) as { error: { code: string } }).error.code, 'brand_new_gone');
  const inBrowser = await viaClient(0, null, () => sent);
  assert.deepEqual([inBrowser.code, inBrowser.status, inBrowser.unknownCode], ['internal', 404, 'brand_new_gone']);
});

test('end to end: Managed answers 409 with a code this version does not know, the mounted handler passes it on, and the browser sees 409, the code and retry false', async () => {
  const fromManaged = await viaManaged(409, { error: { code: 'brand_new_conflict', message: 'From a later version.' } });
  const sent = errorResponse(fromManaged, 'req_p4');
  assert.equal(sent.status, 409);
  const body = await sent.clone().json() as { error: { code: string } };
  assert.equal(body.error.code, 'brand_new_conflict', 'the body carries the code as it came');
  const inBrowser = await viaClient(0, null, () => sent);
  assert.equal(inBrowser.code, 'internal');
  assert.equal(inBrowser.status, 409);
  assert.equal(inBrowser.unknownCode, 'brand_new_conflict');
  assert.equal(inBrowser.retry, false);
});
