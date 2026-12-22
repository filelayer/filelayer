// Identifiers. A uuid in the database; in the API the same value with a prefix, written as 26
// characters of lower-case Crockford base32. New ids are UUIDv7, made here rather than in the
// database, so they are time-ordered on every Postgres and on PGlite.
import { randomBytes } from 'node:crypto';
import { FilelayerError } from './errors.ts';

export type IdKind = 'file' | 'upl' | 'shr' | 'wsp' | 'col' | 'ver' | 'loc' | 'prj' | 'act' | 'evt' | 'key' | 'ses';

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const DECODE = new Map([...ALPHABET].map((c, i) => [c, i]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A new UUIDv7: 48 bits of milliseconds, version 7, then random bits with the RFC 9562 variant. */
export function uuidv7(now: number = Date.now()): string {
  const b = randomBytes(16);
  let ms = BigInt(now);
  for (let i = 5; i >= 0; i--) { b[i] = Number(ms & 0xffn); ms >>= 8n; }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** uuid -> "<kind>_<26 characters>". */
export function encodeId(kind: IdKind, uuid: string): string {
  let n = BigInt(`0x${uuid.replaceAll('-', '')}`);
  let out = '';
  for (let i = 0; i < 26; i++) { out = ALPHABET[Number(n & 31n)] + out; n >>= 5n; }
  return `${kind}_${out}`;
}

/**
 * "<kind>_<26 characters>" -> uuid. An id of another kind, or one that is not an id, is
 * invalid_argument naming `param`: never not_found, so a typo is told apart from a missing file.
 */
export function decodeId(kind: IdKind, id: unknown, param: string): string {
  const prefix = `${kind}_`;
  if (typeof id !== 'string' || !id.startsWith(prefix) || id.length !== prefix.length + 26) {
    throw new FilelayerError('invalid_argument', `${param} must be a ${prefix} id.`, { param });
  }
  let n = 0n;
  for (const c of id.slice(prefix.length)) {
    const v = DECODE.get(c);
    if (v === undefined) throw new FilelayerError('invalid_argument', `${param} must be a ${prefix} id.`, { param });
    n = (n << 5n) | BigInt(v);
  }
  if (n >> 128n) throw new FilelayerError('invalid_argument', `${param} must be a ${prefix} id.`, { param });
  const h = n.toString(16).padStart(32, '0');
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  if (!UUID.test(uuid)) throw new FilelayerError('invalid_argument', `${param} must be a ${prefix} id.`, { param });
  return uuid;
}
