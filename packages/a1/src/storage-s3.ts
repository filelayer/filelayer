// S3-compatible storage (AWS S3, R2, B2, MinIO): the browser uploads and downloads with URLs the
// core signs, so the bytes never pass through the app or the Worker. Signature Version 4, written
// against the AWS rules and verified by a local store that recomputes every signature
// (test/support/local-s3.mjs). Carried over from the 0.37 adapter, which is tested against live S3
// and R2.
import { createHash, createHmac } from 'node:crypto';
import { TooLarge, UploadGone, concat, type ByteRange, type SignedPut, type SigningStorage, type StoredObject, type UploadedPart } from './storage.ts';

export interface S3Options {
  /** e.g. https://<account>.r2.cloudflarestorage.com, or https://s3.eu-central-1.amazonaws.com. No path. */
  endpoint: string;
  bucket: string;
  /** "auto" for R2. */
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** https://host/<bucket>/<key> (default; what R2 uses) rather than https://<bucket>.host/<key>. */
  pathStyle?: boolean;
  /** What lands in storage_location.provider. Default: r2 for an R2 endpoint, otherwise s3. */
  provider?: string;
  /** Put every object under this prefix, for a bucket shared with other uses. */
  prefix?: string;
}

const MAX_PRESIGN_SECONDS = 7 * 24 * 3600;

/** N325: the answers a store that refuses an unsigned x-amz-copy-source gives. Measured: silo 2026-09-16
 *  400 AccessDenied; R2 403 in staging (code not recorded). */
const COPY_REFUSALS = new Set(['AccessDenied', 'SignatureDoesNotMatch', 'InvalidRequest', 'InvalidArgument']);
function copyCheckCode(body: string): string | null { return /<Code>([A-Za-z]{1,40})<\/Code>/.exec(body)?.[1] ?? null; }
function refusesCopyHeader(a: { status: number; code: string | null }): boolean {
  return ((a.status === 400 || a.status === 403) && a.code !== null && COPY_REFUSALS.has(a.code)) || (a.status === 501 && a.code === 'NotImplemented');
}
function same(a: Uint8Array, b: Uint8Array): boolean { return a.length === b.length && a.every((x, i) => x === b[i]); }

export class S3Storage implements SigningStorage {
  readonly provider: string;
  readonly signs = true as const;
  readonly #given: S3Options;
  #checked: (Required<Pick<S3Options, 'endpoint' | 'bucket' | 'region' | 'accessKeyId' | 'secretAccessKey' | 'pathStyle' | 'prefix'>> & { sessionToken: string | undefined }) | null = null;

  // The settings are checked on first use, not here: a framework that loads the module while it
  // builds (next build) has no bucket settings then, and must not fail for it. The first use fails
  // closed: a missing or malformed setting throws on every call, and nothing is signed or sent.
  constructor(options: S3Options) {
    this.#given = { ...options };
    let host = '';
    try { host = new URL(options?.endpoint ?? '').hostname; } catch { /* reported on first use */ }
    this.provider = options?.provider ?? (host.endsWith('.r2.cloudflarestorage.com') ? 'r2' : 's3');
  }

  get #o() {
    if (this.#checked) return this.#checked;
    const options = this.#given;
    for (const k of ['endpoint', 'bucket', 'region', 'accessKeyId', 'secretAccessKey'] as const) {
      if (!options?.[k]) throw new TypeError(`s3(): ${k} is required.`);
    }
    let base: URL;
    try { base = new URL(options.endpoint); } catch { throw new TypeError('s3(): the endpoint is not a URL.'); }
    if (base.pathname !== '/' && base.pathname !== '') throw new TypeError(`s3(): the endpoint must not carry a path (got ${base.pathname}).`);
    this.#checked = { endpoint: options.endpoint, bucket: options.bucket, region: options.region, accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey, pathStyle: options.pathStyle ?? true, prefix: options.prefix ?? '', sessionToken: options.sessionToken };
    return this.#checked;
  }

  // ---------------------------------------------------------------- signed for the browser

  signPut(key: string, size: number, contentType: string, expiresIn: number): SignedPut {
    if (!Number.isSafeInteger(size) || size < 0) throw new TypeError('signPut: size must be a non-negative integer');
    if (!contentType || /[\r\n]/.test(contentType)) throw new TypeError('signPut: contentType must be one non-empty line');
    // content-length is signed: the store refuses a body of any other size before keeping a byte.
    return this.#presign('PUT', key, expiresIn, {}, { 'content-length': String(size), 'content-type': contentType });
  }

  signPart(key: string, uploadId: string, partNumber: number, size: number, expiresIn: number): SignedPut {
    return this.#presign('PUT', key, expiresIn, { partNumber: String(partNumber), uploadId }, { 'content-length': String(size) });
  }

  signGet(key: string, expiresIn: number, response: { contentType: string; disposition: string }): string {
    return this.#presign('GET', key, expiresIn, { 'response-content-type': response.contentType, 'response-content-disposition': response.disposition }, {}).url;
  }

  #presign(method: 'PUT' | 'GET', key: string, expiresIn: number, extra: Record<string, string>, signed: Record<string, string>): SignedPut {
    if (!Number.isFinite(expiresIn)) throw new TypeError('presign: expiresIn must be a finite number of seconds');
    const expires = Math.max(1, Math.min(Math.floor(expiresIn), MAX_PRESIGN_SECONDS));
    const { url, canonicalUri } = this.#objectUrl(key);
    const amzDate = amzDateOf(new Date());
    const scope = `${amzDate.slice(0, 8)}/${this.#o.region}/s3/aws4_request`;
    const headers = { ...signed, host: url.host };
    const names = Object.keys(headers).sort();
    const query: Record<string, string> = {
      ...extra,
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.#o.accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expires),
      'X-Amz-SignedHeaders': names.join(';'),
    };
    if (this.#o.sessionToken) query['X-Amz-Security-Token'] = this.#o.sessionToken;
    const canonical = [method, canonicalUri, canonicalQueryString(query), names.map((h) => `${h}:${headerValue(headers[h as keyof typeof headers]!)}\n`).join(''), names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
    query['X-Amz-Signature'] = this.#sign(amzDate, scope, canonical);
    return {
      method,
      url: `${url.origin}${canonicalUri}?${canonicalQueryString(query)}`,
      headers: signed,
      expiresAt: new Date(Date.now() + expires * 1000).toISOString(),
    };
  }

  /**
   * N323 (proof of concept, reserved). Does this store act on an UNSIGNED x-amz-copy-source sent with a
   * signed part PUT (the PickBucket class)? A store that does lets whoever holds an upload URL copy any
   * object the signing key can read into their upload. Tried on the store itself: a canary object, a part
   * signed for another key sent with the header (and a range) naming the canary, then whether the part holds
   * the canary's bytes. Six requests; everything it writes is removed. Throws if the store does not answer,
   * so an unknown is never taken for a no.
   */
  async copiesOnUnsignedHeader(): Promise<boolean> {
    const run = `filelayer-probe/${crypto.randomUUID()}`; const src = `${run}/canary`, dst = `${run}/upload`;
    const canary = crypto.getRandomValues(new Uint8Array(16)); const sent = new Uint8Array(canary.length);
    await this.write(src, new Blob([canary]).stream(), 'application/octet-stream', canary.length);
    let uploadId: string | null = null;
    try {
      uploadId = await this.createMultipart(dst, 'application/octet-stream');
      const from = this.#objectUrl(src);
      const source = this.#o.pathStyle ? from.canonicalUri : `/${rfc3986(this.#o.bucket)}${from.canonicalUri}`;
      const send = async (header: boolean) => {
        const part = this.signPart(dst, uploadId!, 1, sent.length, 60);
        const answer = await fetch(part.url, { method: 'PUT', headers: header ? { 'x-amz-copy-source': source, 'x-amz-copy-source-range': `bytes=0-${canary.length - 1}` } : {}, body: sent });
        return { ok: answer.ok, status: answer.status, code: copyCheckCode(await answer.text().catch(() => '')) };
      };
      // Read back by bytes, not by ETag: a store that encrypts at rest gives ETags that are not an MD5 (N325).
      const holds = async () => {
        await this.completeMultipart(dst, uploadId!, await this.listParts(dst, uploadId!)); uploadId = null;
        const got = new Uint8Array(await new Response(await this.read(dst)).arrayBuffer());
        return same(got, canary) ? 'canary' : same(got, sent) ? 'sent' : 'other';
      };
      // N325: only two answers decide. The part stored the canary (copies), or stored the bytes sent (does
      // not). Or the header is refused the way a fixed store refuses it, twice, while the same part without
      // it is stored. Any other answer -- a 429, a 5xx, a 403 with no refusal code, bytes that are neither --
      // says nothing about the header, so it throws and the next upload asks again.
      for (let i = 0; i < 2; i++) {
        const a = await send(true);
        if (a.ok) {
          const h = await holds();
          if (h === 'canary') return true;
          if (h === 'sent') return false;
          throw new Error('copy check: the probe upload holds neither the bytes sent nor the canary, so it cannot tell');
        }
        if (!refusesCopyHeader(a)) throw new Error(`copy check: the probe PUT answered ${a.status}${a.code ? ` ${a.code}` : ''}, which says nothing about the header`);
      }
      const control = await send(false);
      if (!control.ok || (await holds()) !== 'sent') throw new Error(`copy check: the same part without the header was not stored (${control.status}), so the refusal cannot be read as one`);
      return false;
    } finally {
      if (uploadId) await this.abortMultipart(dst, uploadId).catch(() => undefined);
      await this.delete(dst).catch(() => undefined);
      await this.delete(src).catch(() => undefined);
    }
  }

  async createMultipart(key: string, contentType: string): Promise<string> {
    const res = await this.#fetch('POST', key, { uploads: '' }, undefined, { 'content-type': contentType });
    if (!res.ok) throw await s3Error('CreateMultipartUpload', res);
    // Unescaped here and in the listing alike, so the two spellings of one id compare equal.
    const raw = xmlTag(await res.text(), 'UploadId');
    const id = raw === null ? null : unescapeXml(raw);
    if (!id) throw new Error('s3: CreateMultipartUpload answered no UploadId');
    return id;
  }

  async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
    const parts: UploadedPart[] = [];
    let marker = '';
    for (;;) {
      const res = await this.#fetch('GET', key, { uploadId, ...(marker ? { 'part-number-marker': marker } : {}) });
      if (res.status === 404) throw new UploadGone(`s3: ListParts: no upload ${uploadId.slice(0, 24)}`);
      if (!res.ok) throw await s3Error('ListParts', res);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
        const p = m[1]!;
        parts.push({ partNumber: Number(xmlTag(p, 'PartNumber')), size: Number(xmlTag(p, 'Size')), etag: unescapeXml(xmlTag(p, 'ETag') ?? '') });
      }
      if (xmlTag(xml, 'IsTruncated') !== 'true') return parts;
      marker = xmlTag(xml, 'NextPartNumberMarker') ?? '';
      if (!marker) return parts;
    }
  }

  async completeMultipart(key: string, uploadId: string, parts: UploadedPart[]): Promise<void> {
    const body = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
    const res = await this.#fetch('POST', key, { uploadId }, new TextEncoder().encode(body), { 'content-type': 'application/xml' });
    const text = await res.text();
    // S3 can answer 200 with an error inside the body.
    if (!res.ok || /<Error>/.test(text)) throw new Error(`s3: CompleteMultipartUpload failed: ${xmlTag(text, 'Code') ?? res.status}`);
  }

  async abortMultipart(key: string, uploadId: string): Promise<void> {
    const res = await this.#fetch('DELETE', key, { uploadId });
    if (!res.ok && res.status !== 404) throw await s3Error('AbortMultipartUpload', res);
  }

  // ---------------------------------------------------------------- the server's own calls

  async write(key: string, body: ReadableStream<Uint8Array>, contentType: string, limit: number): Promise<number> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > limit) throw new TooLarge();
      chunks.push(chunk);
    }
    const res = await this.#fetch('PUT', key, {}, concat(chunks), { 'content-type': contentType });
    if (!res.ok) throw await s3Error('PutObject', res);
    return size;
  }

  async head(key: string): Promise<StoredObject | null> {
    const res = await this.#fetch('HEAD', key);
    if (res.status === 404) return null;
    if (!res.ok) throw await s3Error('HeadObject', res);
    const length = res.headers.get('content-length');
    if (length === null || !/^\d+$/.test(length)) throw new Error('s3: HeadObject answered no content-length');
    return { size: Number(length), contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  }

  async read(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const res = await this.#fetch('GET', key, {}, undefined, range ? { range: `bytes=${range.start}-${range.end}` } : {});
    if (!res.ok || !res.body) throw await s3Error('GetObject', res);
    return res.body;
  }

  async delete(key: string): Promise<void> {
    const res = await this.#fetch('DELETE', key);
    if (!res.ok && res.status !== 404) throw await s3Error('DeleteObject', res);
  }

  /** Keys under a prefix of this store (after its own prefix). For checks and cleanup, not for serving. */
  async listKeys(prefix = ''): Promise<string[]> {
    const keys: string[] = [];
    let token = '';
    for (;;) {
      const res = await this.#fetch('GET', '', { 'list-type': '2', prefix: this.#o.prefix + prefix, ...(token ? { 'continuation-token': token } : {}) });
      if (!res.ok) throw await s3Error('ListObjectsV2', res);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.push(unescapeXml(m[1]!).slice(this.#o.prefix.length));
      token = xmlTag(xml, 'NextContinuationToken') ?? '';
      if (xmlTag(xml, 'IsTruncated') !== 'true' || !token) return keys;
    }
  }

  /** Multipart uploads still open under a prefix of this store. For checks and cleanup. */
  async listOpenUploads(prefix = ''): Promise<Array<{ key: string; uploadId: string; initiated: Date }>> {
    const out: Array<{ key: string; uploadId: string; initiated: Date }> = [];
    let keyMarker = '';
    let idMarker = '';
    for (;;) {
      const res = await this.#fetch('GET', '', { uploads: '', prefix: this.#o.prefix + prefix, ...(keyMarker ? { 'key-marker': keyMarker, 'upload-id-marker': idMarker } : {}) });
      if (!res.ok) throw await s3Error('ListMultipartUploads', res);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Upload>([\s\S]*?)<\/Upload>/g)) {
        out.push({ key: unescapeXml(xmlTag(m[1]!, 'Key') ?? '').slice(this.#o.prefix.length), uploadId: unescapeXml(xmlTag(m[1]!, 'UploadId') ?? ''), initiated: new Date(xmlTag(m[1]!, 'Initiated') ?? Number.NaN) });
      }
      keyMarker = xmlTag(xml, 'NextKeyMarker') ?? '';
      idMarker = xmlTag(xml, 'NextUploadIdMarker') ?? '';
      if (xmlTag(xml, 'IsTruncated') !== 'true' || !keyMarker) return out;
    }
  }

  // ---------------------------------------------------------------- SigV4

  #objectUrl(key: string): { url: URL; canonicalUri: string } {
    const base = new URL(this.#o.endpoint);
    const segments = key === '' ? [] : (this.#o.prefix + key).split('/').map(rfc3986);
    const host = this.#o.pathStyle ? base.host : `${this.#o.bucket}.${base.host}`;
    const path = '/' + (this.#o.pathStyle ? [rfc3986(this.#o.bucket), ...segments] : segments).join('/') + (key === '' && this.#o.pathStyle ? '/' : '');
    return { url: new URL(`${base.protocol}//${host}${path}`), canonicalUri: path };
  }

  #sign(amzDate: string, scope: string, canonicalRequest: string): string {
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    let k: Uint8Array = new TextEncoder().encode(`AWS4${this.#o.secretAccessKey}`);
    for (const part of [amzDate.slice(0, 8), this.#o.region, 's3', 'aws4_request']) k = createHmac('sha256', k).update(part).digest();
    return createHmac('sha256', k).update(toSign).digest('hex');
  }

  async #fetch(method: string, key: string, query: Record<string, string> = {}, body?: Uint8Array, extra: Record<string, string> = {}): Promise<Response> {
    const { url, canonicalUri } = this.#objectUrl(key);
    const amzDate = amzDateOf(new Date());
    const scope = `${amzDate.slice(0, 8)}/${this.#o.region}/s3/aws4_request`;
    const payload = sha256Hex(body ?? new Uint8Array());
    const headers: Record<string, string> = { host: url.host, 'x-amz-content-sha256': payload, 'x-amz-date': amzDate };
    if (this.#o.sessionToken) headers['x-amz-security-token'] = this.#o.sessionToken;
    for (const [k, v] of Object.entries(extra)) headers[k.toLowerCase()] = v;
    const names = Object.keys(headers).sort();
    const cqs = canonicalQueryString(query);
    const canonical = [method, canonicalUri, cqs, names.map((h) => `${h}:${headerValue(headers[h]!)}\n`).join(''), names.join(';'), payload].join('\n');
    headers['authorization'] = `AWS4-HMAC-SHA256 Credential=${this.#o.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${this.#sign(amzDate, scope, canonical)}`;
    const { host: _host, ...wire } = headers;
    // Ask for the bytes as stored. Without this, an edge that compresses text-like types (R2 with an
    // SVG, measured in CI) answers a HEAD without content-length, and the size reads as 0.
    wire['accept-encoding'] = 'identity';
    // Never follow a redirect: the signature covers this request, not wherever a 3xx points.
    return fetch(cqs ? `${url.origin}${canonicalUri}?${cqs}` : `${url.origin}${canonicalUri}`, {
      method,
      headers: wire,
      redirect: 'error',
      ...(body && method !== 'GET' && method !== 'HEAD' ? { body: body as unknown as BodyInit } : {}),
    });
  }
}

/** The storage adapter for an S3-compatible bucket. */
export const s3 = (options: S3Options): SigningStorage => new S3Storage(options);

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
function amzDateOf(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
function rfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}
function canonicalQueryString(query: Record<string, string>): string {
  return Object.entries(query)
    .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}
function headerValue(v: string): string {
  return v.trim().replace(/\s+/g, ' ');
}
function xmlTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? m[1]! : null;
}
function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function unescapeXml(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#34;/g, '"').replace(/&amp;/g, '&');
}
async function s3Error(op: string, res: Response): Promise<Error> {
  const text = await res.text().catch(() => '');
  return new Error(`s3: ${op} failed with ${res.status} ${xmlTag(text, 'Code') ?? ''}`.trim());
}
