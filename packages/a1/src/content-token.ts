// The delivery token of <project>.filelayercontent.com, contract v1. The core issues it in
// Managed; the content Worker verifies it. Same key derivation as the core's own tokens, with the
// delivery secret of version kid.
import { createHmac } from 'node:crypto';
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Checks a delivery configuration once, at start. */
export function checkDelivery(d: ContentDelivery): { domain: string; kid: string; secret: Buffer } {
  if (!/^[a-z0-9]{1,16}$/.test(d.kid)) throw new Error('filelayer: delivery kid must be 1 to 16 lower-case letters or digits');
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d.domain)) throw new Error(`filelayer: delivery domain ${JSON.stringify(d.domain)} is not a domain name`);
  const secret = typeof d.secret === 'string' ? Buffer.from(d.secret, 'base64url') : Buffer.from(d.secret);
  if (secret.length < 32) throw new Error('filelayer: the delivery secret must be 32 bytes or more');
  return { domain: d.domain, kid: d.kid, secret };
}

/** kid "." base64url(claims) "." base64url(HMAC-SHA256(projectKey, kid "." body)). */
export function issueContentToken(claims: ContentClaims, kid: string, secret: Uint8Array): string {
  if (!UUID.test(claims.p) || !REGION_ID.test(claims.r) || !claims.key.startsWith(`p/${claims.p}/`)) throw new Error('filelayer: a delivery token for another project or region');
  if (claims.exp - claims.iat > CONTENT_TOKEN_MAX_MS || claims.exp <= claims.iat) throw new Error('filelayer: a delivery token lives at most 5 minutes');
  // Claims in the contract's order; the MAC covers the bytes as sent, so the order is only for readers.
  const body = Buffer.from(JSON.stringify({ v: 1, k: 'dl', p: claims.p, r: claims.r, key: claims.key, t: claims.t, d: claims.d, n: claims.n, iat: claims.iat, exp: claims.exp })).toString('base64url');
  const projectKey = createHmac('sha256', secret).update(`filelayer-token\0${claims.p}`).digest();
  const mac = createHmac('sha256', projectKey).update(`${kid}.${body}`).digest('base64url');
  return `${kid}.${body}.${mac}`;
}

/** https://<project id without hyphens>.<domain>/<token>/<name> */
export function contentUrl(domain: string, projectId: string, token: string, name: string): string {
  return `https://${projectId.replaceAll('-', '')}.${domain}/${token}/${encodeURIComponent(name)}`;
}
