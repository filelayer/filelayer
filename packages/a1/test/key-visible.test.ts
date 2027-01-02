// A key's visible part is not a secret (06, 31 Dec 2026): keys.list shows the first 8 of the 32
// random characters by design. What protects a key is the other 24, about 143 bits, never shown
// again. The 6-character checksum at the end is CRC32 over what comes before, which anyone can
// compute: it catches a key copied wrong and proves nothing. So a key made of a real key's visible
// part, 24 invented characters and a checksum computed for them passes every check the SDK makes
// locally, is sent, and is refused by the service with 401 unauthenticated, like any unknown key.
// Whether the real Managed service refuses it is Managed's to prove (its staging battery); this
// file proves the SDK's half: the checksum is not taken for authentication.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { filelayer } from '../src/index.ts';
import { API_KEY_PATTERN, apiKeyFormat, keyChecksum, parseApiKey } from '../src/keys.ts';
import { startManagedService, type ManagedService } from './support/managed-service.ts';

let api: ManagedService;
before(async () => { api = await startManagedService(); });
after(async () => { await api.close(); });

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const invented = (n: number) => Array.from({ length: n }, (_, i) => BASE62[(i * 7 + 3) % 62]).join('');

/** A real key's visible part with an invented rest and a checksum that matches it. */
function forge(realKey: string): string {
  const visible = realKey.slice(8, 16);
  const body = `fl_test_${visible}${invented(24)}`;
  return body + keyChecksum(body);
}

test('the checksum anyone can compute: a key forged from a real one\'s visible part has the right shape', () => {
  const real = api.keys.a;
  const forged = forge(real);
  assert.notEqual(forged, real);
  assert.equal(forged.slice(8, 16), real.slice(8, 16), 'the same visible part');
  assert.match(forged, API_KEY_PATTERN);
  assert.deepEqual(parseApiKey(forged), { environment: 'test' }, 'its checksum is valid');
  assert.equal(apiKeyFormat(forged), 1);
  // What the checksum is for: one character copied wrong is refused locally.
  const typo = forged.slice(0, 20) + (forged[20] === 'A' ? 'B' : 'A') + forged.slice(21);
  assert.equal(parseApiKey(typo), null);
});

test('a forged key is sent and refused with 401 unauthenticated, as an unknown key is', async () => {
  const fl = filelayer({ apiKey: forge(api.keys.a), apiUrl: api.url, publicUrl: 'https://app.example', resolveActor: () => ({ user: 'ana', workspace: 'acme', role: 'member' }) });
  const before = api.seen.length;
  const answer = await fl.handlers.fetch(new Request('https://app.example/api/filelayer/files', { headers: { 'x-app-user': 'ana' } }));
  assert.ok(api.seen.length > before, 'the SDK sent it: its format passed every local check');
  assert.equal(answer.status, 401);
  assert.equal(((await answer.json()) as { error: { code: string } }).error.code, 'unauthenticated');
});
