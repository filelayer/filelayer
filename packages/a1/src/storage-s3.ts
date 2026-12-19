// S3-compatible storage (AWS S3, R2, B2, MinIO): the browser uploads and downloads with URLs the
// core signs, so the bytes never pass through the app or the Worker. Signature Version 4, written
// against the AWS rules and verified by a local store that recomputes every signature
// (test/support/local-s3.mjs). Carried over from the 0.37 adapter, which is tested against live S3
// and R2.
import { createHash, createHmac } from 'node:crypto';
import { TooLarge, UploadGone, concat, type ByteRange, type SignedPut, type SigningStorage, type StoredObject, type UploadedPart } from './storage.ts';
import { FilelayerError } from './errors.ts';
import { s3CallTimeoutMs, addS3Used, S3_COMPLETE_TIMEOUT_MS } from './storage-timeout.ts';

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

  // ---------------------------------------------------------------- multipart

  async createMultipart(key: string, contentType: string): Promise<string> {
    const res = await this.#fetch('POST', key, { uploads: '' }, undefined, { 'content-type': contentType });
    if (!res.ok) throw await s3Error('CreateMultipartUpload', res);
    // Unescaped here and in the listing alike, so the two spellings of one id compare equal.
    const raw = xmlTag(await readText(res), 'UploadId');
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
      const xml = await readText(res);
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
    // A larger ceiling than an ordinary call: assembling a big multipart can take minutes (N286).
    const res = await this.#fetch('POST', key, { uploadId }, new TextEncoder().encode(body), { 'content-type': 'application/xml' }, { perCallMs: S3_COMPLETE_TIMEOUT_MS });
    const text = await readText(res);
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
    // No fixed deadline: this is the file's own bytes going up, and a big one is slow for a good
    // reason. A no-progress limit belongs here instead, and is kept for later (N250-A).
    const res = await this.#fetch('PUT', key, {}, concat(chunks), { 'content-type': contentType }, { noDeadline: true });
    if (!res.ok) throw await s3Error('PutObject', res, { noDeadline: true });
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
    // No fixed deadline: the body is the file's bytes, streamed to the caller over as long as the
    // download takes; a fixed limit would cut a large one mid-stream (N250-A).
    const res = await this.#fetch('GET', key, {}, undefined, range ? { range: `bytes=${range.start}-${range.end}` } : {}, { noDeadline: true });
    if (!res.ok || !res.body) throw await s3Error('GetObject', res, { noDeadline: true });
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
      const xml = await readText(res);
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
      const xml = await readText(res);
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

  async #fetch(method: string, key: string, query: Record<string, string> = {}, body?: Uint8Array, extra: Record<string, string> = {}, opts: { noDeadline?: boolean; perCallMs?: number } = {}): Promise<Response> {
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
    // A time limit on the call, unless the caller opts out (a byte transfer -- write, read -- whose
    // length is the file's, not the store's slowness; those need a no-progress limit, not a fixed one,
    // kept for later). A control call that does not answer in time, or a transport failure, is
    // storage_unavailable: retryable, not an internal fault, so a stalled store does not hold the
    // request (and in Managed its database connection) open (N250-A).
    // s3CallTimeoutMs may throw storage_unavailable here (the budget is already spent): that is the
    // right answer and must propagate before any time is counted, so it is outside the try below.
    const timeoutMs = opts.noDeadline ? undefined : s3CallTimeoutMs(opts.perCallMs);
    const signal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    const start = Date.now();
    // Never follow a redirect: the signature covers this request, not wherever a 3xx points.
    try {
      return await fetch(cqs ? `${url.origin}${canonicalUri}?${cqs}` : `${url.origin}${canonicalUri}`, {
        method,
        headers: wire,
        redirect: 'error',
        ...(signal ? { signal } : {}),
        ...(body && method !== 'GET' && method !== 'HEAD' ? { body: body as unknown as BodyInit } : {}),
      });
    } catch (e) {
      // Only our own time limit turns into storage_unavailable: the store did not answer in time, so
      // repeating is safe. Every other failure -- a redirect (a wrong region), a transport error --
      // is passed on unchanged, so the diagnostics tool can still tell them apart and the message is
      // not lost (N250-A).
      if (signal?.aborted || isStoreTimeout(e)) {
        throw new FilelayerError('storage_unavailable', 'Storage did not answer within the time limit.');
      }
      throw e;
    } finally {
      // Count only the time a store call took toward the request's budget -- never the wall clock
      // around it -- so a slow database cannot spend it (N285). A byte transfer is off the budget: a
      // big upload or download is slow for a good reason and would otherwise eat the whole budget.
      if (!opts.noDeadline) addS3Used(Date.now() - start);
    }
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
/**
 * True when an error is our own time limit firing: an abort by the per-call deadline or the budget.
 * A body-read abort can arrive as a DOMException, as a plain Error named AbortError, or wrapped with
 * the abort as its `cause`, so all three are checked.
 */
function isStoreTimeout(e: unknown): boolean {
  const named = (x: unknown): boolean =>
    typeof x === 'object' && x !== null && 'name' in x &&
    ((x as { name: unknown }).name === 'TimeoutError' || (x as { name: unknown }).name === 'AbortError');
  return named(e) || named((e as { cause?: unknown } | null | undefined)?.cause);
}

/**
 * Read a response's body as text, turning our own time limit into storage_unavailable. The body is
 * read AFTER fetch resolves (fetch resolves on the headers), so a store that sends the headers and
 * then stalls the body aborts here, outside #fetch's own try -- without this, that abort would escape
 * raw as a 500 instead of the retryable storage_unavailable the limit is meant to give (N250-A/N278).
 */
async function readText(res: Response, opts: { noDeadline?: boolean } = {}): Promise<string> {
  const start = Date.now();
  try {
    return await res.text();
  } catch (e) {
    if (isStoreTimeout(e)) throw new FilelayerError('storage_unavailable', 'Storage did not answer within the time limit.');
    throw e;
  } finally {
    // Count the body-read time toward the request's budget too, even when it is cut: #fetch counted
    // only up to the headers (fetch resolves there), so a slow body -- above all many pages of it --
    // would otherwise escape the budget and hold the request, and in Managed its database connection,
    // open (N293). No double count: #fetch's span ends at the headers, this one begins at the body. A
    // byte transfer's error body is off the budget, like the transfer itself.
    if (!opts.noDeadline) addS3Used(Date.now() - start);
  }
}

async function s3Error(op: string, res: Response, opts: { noDeadline?: boolean } = {}): Promise<Error> {
  // A stall reading even an error body is the time limit; let readText map it to storage_unavailable.
  let text: string;
  try {
    text = await readText(res, opts);
  } catch (e) {
    if (e instanceof FilelayerError) return e;
    text = '';
  }
  return new Error(`s3: ${op} failed with ${res.status} ${xmlTag(text, 'Code') ?? ''}`.trim());
}
