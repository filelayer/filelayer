// One helper, two uses (Director, 13 Dec): the content token of Managed (contract v2) and the
// core's own signed URLs (format f2). HKDF-SHA256 with no salt and an info per use gives a 32-byte
// key; AES-256-GCM with a 12-byte iv and the 16-byte tag after the ciphertext seals the claims, so
// a URL carries nothing readable (Cloudflare and app logs keep request paths).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/** HKDF-SHA256(ikm = secret, salt = empty, info), 32 bytes. */
export function sealKey(secret: Uint8Array, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), Buffer.from(info, 'utf8'), 32));
}

/** base64url(iv) "." base64url(ciphertext || tag). iv only for a published vector: fresh random bytes otherwise. */
export function seal(key: Uint8Array, aad: string, plaintext: string, iv: Uint8Array = randomBytes(12)): string {
  if (iv.length !== 12) throw new Error('filelayer: the iv is 12 bytes');
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'ascii'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${Buffer.from(iv).toString('base64url')}.${ct.toString('base64url')}`;
}

/**
 * The plaintext, or null for anything that is not exactly what seal makes: an iv of 12 bytes, a
 * ciphertext of at least 1 byte plus the tag, one spelling of base64url, and a tag that holds.
 */
export function open(key: Uint8Array, aad: string, ivText: string, ctText: string): string | null {
  const iv = canonical(ivText);
  const ct = canonical(ctText);
  if (!iv || !ct || iv.length !== 12 || ct.length < 17) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'ascii'));
    decipher.setAuthTag(ct.subarray(ct.length - 16));
    return Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** base64url that decodes and spells back the same, else null. */
function canonical(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const bytes = Buffer.from(text, 'base64url');
  return bytes.toString('base64url') === text ? bytes : null;
}
