// The delivery token of <project>.filelayercontent.com, contract v2 (managed/docs/CONTENT-TOKEN-V2.md,
// agreed by 02 and 09 on 13 Dec). The core issues it in Managed; the content Worker opens it. The
// URL carries no file name and the claims are encrypted: Cloudflare keeps request paths 30 days.
import { seal, sealKey } from './seal.ts';
import { REGION_ID } from './core.ts';

export interface ContentClaims {
  p: string;
  r: string;
  key: string;
  t: string;
  d: 'inline' | 'attachment';
  n: string;
  iat: number;
  exp: number;
}

export interface ContentDelivery {
  /** The registrable domain, e.g. filelayercontent.com: never a subdomain of the API's. */
  domain: string;
  /** Version of the delivery secret: [a-z0-9]{1,16}. */
  kid: string;
  /** The delivery secret of that version, 32 bytes or more (or its base64url). */
  secret: Uint8Array | string;
}

/** Longest life of a delivery token: the Worker refuses anything longer. */
export const CONTENT_TOKEN_MAX_MS = 300_000;

/** Checks a delivery configuration once, at start. */
export function checkDelivery(d: ContentDelivery): { domain: string; kid: string; secret: Buffer } {
  if (!/^[a-z0-9]{1,16}$/.test(d.kid)) throw new Error('filelayer: delivery kid must be 1 to 16 lower-case letters or digits');
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d.domain)) throw new Error(`filelayer: delivery domain ${JSON.stringify(d.domain)} is not a domain name`);
  const secret = typeof d.secret === 'string' ? Buffer.from(d.secret, 'base64url') : Buffer.from(d.secret);
  if (secret.length < 32) throw new Error('filelayer: the delivery secret must be 32 bytes or more');
  return { domain: d.domain, kid: d.kid, secret };
}

const P_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The host label of a project: its id in lower case without hyphens, 32 hex characters. */
export function contentLabel(p: string): string {
  if (!P_UUID.test(p)) throw new Error('filelayer: a project id is a lower-case uuid');
  return p.replaceAll('-', '');
}

/** The project of a host label, or null: exactly 32 lower-case hex characters, hyphens put back at 8-4-4-4-12. */
export function projectOfLabel(label: string): string | null {
  if (!/^[0-9a-f]{32}$/.test(label)) return null;
  return `${label.slice(0, 8)}-${label.slice(8, 12)}-${label.slice(12, 16)}-${label.slice(16, 20)}-${label.slice(20)}`;
}

/** The project's content key: HKDF-SHA256(secret[kid], no salt, "filelayer-content-token\0v2\0" + p), 32 bytes. */
export function contentKey(secret: Uint8Array, p: string): Buffer {
  return sealKey(secret, `filelayer-content-token\0v2\0${p}`);
}

/**
 * "2" "." "A256GCM" "." kid "." base64url(iv) "." base64url(ciphertext || tag), with AAD
 * "2.A256GCM." + kid + "." + p. The claims' JSON in the contract's order. iv is for the contract's
 * vector only: every real token takes 12 fresh random bytes.
 */
export function issueContentToken(claims: ContentClaims, kid: string, secret: Uint8Array, iv?: Uint8Array): string {
  if (!P_UUID.test(claims.p) || !REGION_ID.test(claims.r) || !claims.key.startsWith(`p/${claims.p}/`)) throw new Error('filelayer: a delivery token for another project or region');
  if (claims.exp - claims.iat > CONTENT_TOKEN_MAX_MS || claims.exp <= claims.iat) throw new Error('filelayer: a delivery token lives at most 5 minutes');
  if (!/^[a-z0-9]{1,16}$/.test(kid)) throw new Error('filelayer: a delivery token needs a kid of 1 to 16 lower-case letters or digits');
  const json = JSON.stringify({ v: 2, k: 'dl', p: claims.p, r: claims.r, key: claims.key, t: claims.t, d: claims.d, n: claims.n, iat: claims.iat, exp: claims.exp });
  return `2.A256GCM.${kid}.${seal(contentKey(secret, claims.p), `2.A256GCM.${kid}.${claims.p}`, json, iv)}`;
}

/** https://<label>.<domain>/<token>: no name; the Worker puts it in Content-Disposition from the claims. */
export function contentUrl(domain: string, projectId: string, token: string): string {
  return `https://${contentLabel(projectId)}.${domain}/${token}`;
}
