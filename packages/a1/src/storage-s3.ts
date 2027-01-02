// S3-compatible storage (AWS S3, R2 through its S3 API, MinIO): the browser uploads and downloads
// with signed URLs, so the bytes never pass through the app or the Worker. Signature Version 4, written
// against the AWS rules and verified by a local store that recomputes every signature
// (test/support/local-s3.mjs). Carried over from the 0.37 adapter, which is tested against live S3
// and R2.
import { createHash, createHmac } from 'node:crypto';
import { TooLarge, UploadGone, concat, type ByteRange, type SignedPut, type SigningStorage, type StoredObject, type UploadedPart } from './storage.ts';
import { FilelayerError } from './errors.ts';
import { s3CallTimeoutMs, addS3Used, S3_COMPLETE_TIMEOUT_MS } from './storage-timeout.ts';

export interface S3Options {
  /** e.g. https://<account>.r2.cloudflarestorage.com, or https://s3.eu-central-1.amazonaws.com. A path only for a service
   *  served under one (Supabase Storage: https://<project>.supabase.co/storage/v1/s3), and then pathStyle stays true. */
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

/** N325: the answers that count as a store refusing an unsigned x-amz-copy-source, and only those measured or
 *  documented: silo 2026-09-16 answers 400 AccessDenied (measured), R2 403 SignatureDoesNotMatch (measured in
 *  staging), AWS S3 403 AccessDenied with HeadersNotSigned (documented). Others, such as InvalidRequest, can
 *  mean "I do not understand that source" on a store that copies with another format, so they are no answer. */
const COPY_REFUSALS = new Set(['AccessDenied', 'SignatureDoesNotMatch']);
/** The copy check's answer per store (endpoint, bucket, key), shared by every instance in the process: an app
 *  with several filelayer instances, or Managed with one per project, asks each store once (06, N323). */
const copyChecks = new Map<string, Promise<boolean>>();
/** Where the copy check writes: two objects per run, removed when it ends, and runs older than ten minutes
 *  swept by the next check. A copy worker or reconciliation can skip this prefix. */
export const COPY_PROBE_PREFIX = 'filelayer-probe/';
/** Thrown when the copy check cannot read the store's answer; the message carries what the store answered. */
export class CopyCheckUnanswered extends Error {
  constructor(what: string, answer?: { status: number; code: string | null }) {
    const proxy = answer?.status === 403 && answer.code === null
      ? ' A 403 without an S3 error code is often a proxy in front of the store: it should remove x-amz-* headers that are not signed, or refuse with a 403 and an S3 AccessDenied error in XML.'
      : '';
    super(`${what}.${proxy}`);
  }
}
/** The whole check, sweep and probe, must finish within this. A store that hangs would otherwise hold every
 *  upload of the process on one pending answer (06: measured on both packages). Past it the pending answer is
 *  forgotten, so the next upload asks again, and this one is refused as unanswered. */
export const COPY_CHECK_LIMIT_MS = 15_000;
function withinCopyCheckLimit(check: Promise<boolean>): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new CopyCheckUnanswered(`the store did not finish the check within ${COPY_CHECK_LIMIT_MS / 1000} seconds`)),
      COPY_CHECK_LIMIT_MS,
    );
    (timer as { unref?: () => void }).unref?.();
    check.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
  });
}
function copyCheckCode(body: string): string | null { return /<Code>([A-Za-z]{1,40})<\/Code>/.exec(body)?.[1] ?? null; }
function refusesCopyHeader(a: { status: number; code: string | null }): boolean {
  return (a.status === 400 || a.status === 403) && a.code !== null && COPY_REFUSALS.has(a.code);
}
function same(a: Uint8Array, b: Uint8Array): boolean { return a.length === b.length && a.every((x, i) => x === b[i]); }

export class S3Storage implements SigningStorage {
  readonly provider: string;
  readonly signs = true as const;
  readonly #given: S3Options;
  #checked: (Required<Pick<S3Options, 'endpoint' | 'bucket' | 'region' | 'accessKeyId' | 'secretAccessKey' | 'pathStyle' | 'prefix'>> & { sessionToken: string | undefined; basePath: string }) | null = null;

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
    // A path is the service's base path (Supabase Storage: /storage/v1/s3), kept in front of every object's path
    // and signed with it. Only path-style: a virtual-hosted endpoint with a path is not a thing any store serves.
    const pathStyle = options.pathStyle ?? true;
    const basePath = base.pathname.replace(/\/+$/, '');
    if (basePath && !pathStyle) throw new TypeError(`s3(): an endpoint with a path (${base.pathname}) needs pathStyle: true.`);
    if (base.search || base.hash) throw new TypeError('s3(): the endpoint must not carry a query or a fragment.');
    // N365: the commonest mistake is the bucket's own URL as the endpoint (R2's dashboard shows
    // https://<account>.r2.cloudflarestorage.com/<bucket>). Taken as a base path it would address
    // /<bucket>/<bucket>/key and fail far away with a 403 or 404 that names neither. R2 and AWS serve no base
    // path at all, and a path that ends in the bucket's name is that mistake on any host.
    if (basePath) {
      const last = decodeURIComponent(basePath.split('/').pop() ?? '');
      if (last === options.bucket || /(^|\.)r2\.cloudflarestorage\.com$|(^|\.)amazonaws\.com$/.test(base.hostname)) {
        throw new TypeError(`s3(): the endpoint carries a path (${base.pathname}) that looks like the bucket. Put the bucket name in bucket and the endpoint without it, such as ${base.origin}.`);
      }
    }
    this.#checked = { endpoint: options.endpoint, basePath, bucket: options.bucket, region: options.region, accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey, pathStyle, prefix: options.prefix ?? '', sessionToken: options.sessionToken };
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
   * N323. Does this store act on an UNSIGNED x-amz-copy-source sent with a signed part PUT (the PickBucket
   * class)? On one that does, whoever holds an upload URL can copy into their upload any object the signing
   * key can read, in this bucket or another. Asked once per store and process; the answer is kept, a failure
   * is not (the next call asks again). An answer that says nothing about the header throws
   * CopyCheckUnanswered, so an unknown is never taken for a no.
   */
  copiesOnUnsignedHeader(): Promise<boolean> {
    let id: string;
    try { id = `${this.#o.endpoint}\n${this.#o.bucket}\n${this.#o.accessKeyId}`; } catch (e) { return Promise.reject(e); }
    let check = copyChecks.get(id);
    if (!check) {
      check = withinCopyCheckLimit(this.probeCopyHeader());
      copyChecks.set(id, check);
      check.catch(() => { if (copyChecks.get(id) === check) copyChecks.delete(id); });
    }
    return check;
  }

  /** What a probe cut short left (a process that stopped half way): runs older than ten minutes, by the time
   *  in their name, so a probe running at this moment in another process is left alone. Best effort: a store
   *  that does not list leaves them, and the probe goes on. */
  async #sweepCopyProbes(): Promise<void> {
    const before = Date.now() - 10 * 60_000;
    const old = (key: string) => { const t = Number(/^(\d{13})-/.exec(key.slice(COPY_PROBE_PREFIX.length))?.[1]); return Number.isFinite(t) && t < before; };
    try {
      for (const key of await this.listKeys(COPY_PROBE_PREFIX)) if (old(key)) await this.delete(key);
      for (const u of await this.listOpenUploads(COPY_PROBE_PREFIX)) if (old(u.key)) await this.abortMultipart(u.key, u.uploadId);
    } catch { /* best effort */ }
  }

  /** The probe itself, asked every time: a canary object, a part signed for another key sent with the header
   *  (and a range) naming the canary, then the bytes it stored. Everything it writes is removed. */
  async probeCopyHeader(): Promise<boolean> {
    await this.#sweepCopyProbes();
    const run = `${COPY_PROBE_PREFIX}${Date.now()}-${crypto.randomUUID()}`; const src = `${run}/canary`, dst = `${run}/upload`;
    const canary = crypto.getRandomValues(new Uint8Array(16)); const sent = new Uint8Array(canary.length);
    await this.write(src, new Blob([canary]).stream(), 'application/octet-stream', canary.length);
    let uploadId: string | null = null;
    try {
      uploadId = await this.createMultipart(dst, 'application/octet-stream');
      const from = this.#objectUrl(src);
      // The copy source names /bucket/key, never the endpoint's base path.
      const source = this.#o.pathStyle ? from.canonicalUri.slice(this.#o.basePath.length) : `/${rfc3986(this.#o.bucket)}${from.canonicalUri}`;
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
          throw new CopyCheckUnanswered('the probe upload holds neither the bytes sent nor the canary');
        }
        if (!refusesCopyHeader(a)) throw new CopyCheckUnanswered(`the store answered ${a.status} ${a.code ?? 'with no S3 error code'}, which is not a refusal it can read`, a);
      }
      const control = await send(false);
      if (!control.ok || (await holds()) !== 'sent') throw new CopyCheckUnanswered(`the store refused the header, but the same part without it answered ${control.status} ${control.code ?? 'with no S3 error code'}`, control);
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
    // A 404 means the store holds no upload under this id. R2 answers 404 NoSuchUpload to a complete
    // for an upload it has already completed (measured 29 Dec 2026). A complete beside this one may
    // have finished it, so core decides, not this.
    if (res.status === 404) throw new UploadGone(`s3: CompleteMultipartUpload: no upload ${uploadId.slice(0, 24)}`);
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

  /** For filelayer check (D194): what the bucket gives a caller with no credentials at all. Writes a canary
   *  under filelayer-probe/ (the copy probe's prefix, so a run cut short is swept the same way), asks for it
   *  and for a listing without signing, and removes it. The two statuses are returned as answered. */
  async anonymousAccess(): Promise<{ read: number; list: number }> {
    await this.#sweepCopyProbes();
    const key = `${COPY_PROBE_PREFIX}${Date.now()}-${crypto.randomUUID()}/public`;
    const canary = crypto.getRandomValues(new Uint8Array(16));
    await this.write(key, new Blob([canary]).stream(), 'application/octet-stream', canary.length);
    const ask = async (url: URL) => {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
      await r.body?.cancel().catch(() => undefined);
      return r.status;
    };
    try {
      const list = this.#objectUrl('').url; list.search = 'list-type=2&max-keys=1';
      return { read: await ask(this.#objectUrl(key).url), list: await ask(list) };
    } finally {
      await this.delete(key).catch(() => undefined);
    }
  }

  /** For filelayer check (D194): one of the bucket's own settings, read with a signed GET ?<name>. The
   *  status, the S3 error code if any, and the body, as answered: a service without the setting answers
   *  an error, and the caller decides what that means. */
  async bucketSetting(name: 'publicAccessBlock' | 'versioning' | 'lifecycle'): Promise<{ status: number; code: string | null; xml: string }> {
    const res = await this.#fetch('GET', '', { [name]: '' });
    const xml = await readText(res);
    return { status: res.status, code: res.ok ? null : xmlTag(xml, 'Code') ?? null, xml };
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
    const path = this.#o.basePath + '/' + (this.#o.pathStyle ? [rfc3986(this.#o.bucket), ...segments] : segments).join('/') + (key === '' && this.#o.pathStyle ? '/' : '');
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
    // Never follow a redirect: the signature covers this request, not wherever a 3xx points. 'manual'
    // hands the 3xx back as an answer that is not ok, and every caller turns that into its error
    // ("failed with 301 ..."). Not 'error': on Node 22 a fetch made with redirect 'error' stops acting on
    // its signal once the garbage collector has run while its body is read, so a stalled body was not
    // cut and its connection stayed open until the store gave up, about 300 s. Measured on Node
    // 22.23.5, 5 runs of 5 against 0 with 'manual' or without the option; Node 24 and 26 cut it with all three.
    try {
      const res = await fetch(cqs ? `${url.origin}${canonicalUri}?${cqs}` : `${url.origin}${canonicalUri}`, {
        method,
        headers: wire,
        redirect: 'manual',
        ...(signal ? { signal } : {}),
        ...(body && method !== 'GET' && method !== 'HEAD' ? { body: body as unknown as BodyInit } : {}),
      });
      if (timeoutMs !== undefined) BODY_DEADLINES.set(res, start + timeoutMs);
      return res;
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
  const deadline = BODY_DEADLINES.get(res);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (deadline === undefined) return await res.text();
    // The read has a limit of its own, not only the signal's: on Node 22 the signal of a fetch made
    // with redirect 'error' stopped acting once the garbage collector ran while the body was read, and
    // a stalled body then hung until the socket gave up, about 300 s (reproduced with a forced GC, 5 runs
    // of 5; 0 on Node 26). #fetch no longer uses 'error'; this limit stays so that no fault of the kind
    // can hold a request past its deadline again.
    // The timer holds itself; at the deadline the body is cancelled and the call is storage_unavailable.
    const cut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        res.body?.cancel().catch(() => {});
        reject(new FilelayerError('storage_unavailable', 'Storage did not answer within the time limit.'));
      }, Math.max(0, deadline - Date.now()));
    });
    return await Promise.race([res.text(), cut]);
  } catch (e) {
    if (e instanceof FilelayerError) throw e;
    if (isStoreTimeout(e)) throw new FilelayerError('storage_unavailable', 'Storage did not answer within the time limit.');
    throw e;
  } finally {
    // Count the body-read time toward the request's budget too, even when it is cut: #fetch counted
    // only up to the headers (fetch resolves there), so a slow body -- above all many pages of it --
    // would otherwise escape the budget and hold the request, and in Managed its database connection,
    // open (N293). No double count: #fetch's span ends at the headers, this one begins at the body. A
    // byte transfer's error body is off the budget, like the transfer itself.
    if (timer !== undefined) clearTimeout(timer);
    if (!opts.noDeadline) addS3Used(Date.now() - start);
  }
}

/** When each control call's response must be read by: #fetch's start plus its limit. A byte transfer has none. */
const BODY_DEADLINES = new WeakMap<Response, number>();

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
