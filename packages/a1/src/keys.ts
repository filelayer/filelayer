// The Managed API key format (design, section 10): fl_live_ or fl_test_, 32 random base62
// characters, then 6 base62 characters of CRC32 over everything before them. The checksum lets the
// SDK refuse a key that was copied wrong without calling the network, and lets a secret scanner
// drop false matches. No dependencies: the SDK validates with it and the service generates with it.
import { randomBytes } from 'node:crypto';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const API_KEY_PATTERN = /^fl_(live|test)_([0-9A-Za-z]{32})([0-9A-Za-z]{6})$/;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE), as zlib and PNG compute it. */
export function crc32(text: string): number {
  let c = 0xffffffff;
  for (const byte of Buffer.from(text, 'utf8')) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function base62(value: number, width: number): string {
  let out = '';
  for (let v = value; v > 0; v = Math.floor(v / 62)) out = BASE62[v % 62] + out;
  return out.padStart(width, '0');
}

/** The 6 checksum characters for a key's first part (prefix and random part). */
export function keyChecksum(body: string): string {
  return base62(crc32(body), 6);
}

/** live or test when the key has the right shape and checksum; null otherwise. Never says which part is wrong. */
export function parseApiKey(key: string): { environment: 'live' | 'test' } | null {
  const m = API_KEY_PATTERN.exec(key);
  if (!m) return null;
  return keyChecksum(`fl_${m[1]}_${m[2]}`) === m[3] ? { environment: m[1] as 'live' | 'test' } : null;
}

/** A new key. For the service, and for tests, which generate theirs on every run. */
export function generateApiKey(environment: 'live' | 'test'): string {
  let random = '';
  // Rejection sampling: 248 = 4 * 62, so each kept byte maps to base62 without bias.
  while (random.length < 32) for (const b of randomBytes(48)) if (b < 248 && random.length < 32) random += BASE62[b % 62];
  const body = `fl_${environment}_${random}`;
  return body + keyChecksum(body);
}
