/**
 * TEST HARNESS -- NOT APPLICATION CODE. Excluded from all LOC counts.
 * Copied from packages/core/test for the A1 battery, with ListParts added.
 *
 * A local S3-protocol object store that performs REAL AWS Signature Version 4
 * verification of both header-signed and presigned requests, and implements
 * enough of the API surface that `S3Storage` can be exercised end to end
 * without credentials:
 *
 *   PUT / GET / HEAD / DELETE, ranged GET (206 + Content-Range, 416),
 *   ListObjectsV2 with continuation tokens,
 *   CreateMultipartUpload / UploadPart / CompleteMultipartUpload /
 *   AbortMultipartUpload,
 *   presigned GET including expiry, response-content-type and
 *   response-content-disposition overrides.
 *
 * WHAT MAKES IT WORTH ANYTHING. It recomputes the signature from the request as
 * RECEIVED -- the raw encoded path, the raw query string, the actual header
 * values named in SignedHeaders -- and returns 403 SignatureDoesNotMatch on any
 * mismatch. It also verifies that `x-amz-content-sha256` matches the body that
 * actually arrived. A client that signs one string and sends another fails here
 * exactly as it would fail against AWS.
 *
 * It also enforces the rules that bite in production and never bite in a mock:
 *   - every part except the last must be >= 5 MiB (EntityTooSmall)
 *   - completing with an ETag that does not match the stored part is InvalidPart
 *   - an unknown uploadId is NoSuchUpload
 *   - an expired presigned URL is AccessDenied
 *   - a request with no date or a skewed date is RequestTimeTooSkewed
 *
 * DERIVED FROM an earlier S3 test harness in this repository, which verified
 * presigned signatures only and stubbed header-signed ones. That gap is exactly
 * where our adapter's bugs were, so it is closed here.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const escapeXml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ALGO = 'AWS4-HMAC-SHA256';
const MIN_PART = 5 * 1024 * 1024;
const MAX_SKEW_MS = 15 * 60 * 1000;

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();
const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const signingKey = (secret, date, region, service) =>
  hmac(hmac(hmac(hmac('AWS4' + secret, date), region), service), 'aws4_request');

const rfc3986 = (s) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/** Sorted, re-encoded canonical query string, derived from the RAW query. */
function canonicalQuery(rawQuery) {
  if (!rawQuery) return '';
  return rawQuery
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf('=');
      const k = i < 0 ? pair : pair.slice(0, i);
      const v = i < 0 ? '' : pair.slice(i + 1);
      return [rfc3986(decodeURIComponent(k)), rfc3986(decodeURIComponent(v))];
    })
    .filter(([k]) => k !== 'X-Amz-Signature')
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function parseAmzDate(amzDate) {
  if (!/^\d{8}T\d{6}Z$/.test(amzDate)) return NaN;
  return Date.UTC(
    +amzDate.slice(0, 4),
    +amzDate.slice(4, 6) - 1,
    +amzDate.slice(6, 8),
    +amzDate.slice(9, 11),
    +amzDate.slice(11, 13),
    +amzDate.slice(13, 15),
  );
}

// basePath: served under a path, as Supabase Storage is under /storage/v1/s3. The signature is checked over
// the path as received, base included; buckets and keys are read after it.
export function createLocalS3({ accessKeyId, secretAccessKey, bucket = 'test-bucket', now = Date.now, basePath = '' } = {}) {
  /** @type {Map<string, {body: Buffer, contentType: string, lastModified: Date}>} */
  const objects = new Map();
  /** @type {Map<string, {key: string, contentType: string, parts: Map<number,{body:Buffer,etag:string}>}>} */
  const uploads = new Map();
  const credentials = new Map([[accessKeyId, { secretAccessKey, active: true }]]);
  const requestLog = [];
  /** Faults the test can inject, e.g. { key: 'a/b', method: 'PUT', status: 500, code: 'InternalError' } */
  let faults = [];

  /** N323: 'ignore' | 'copy' | 'refuse' | 'mangle' (keeps neither the body nor the source), see the PUT handler. */
  let copySource = 'ignore';
  /** N325: what 'refuse' answers. silo 2026-09-16 answers 400 AccessDenied; R2 answered 403 in staging. */
  let refusal = { status: 400, code: 'AccessDenied' };
  /** D194: what a caller with NO credentials may do (a public bucket). Off by default: an unsigned request is 403. */
  let anonymous = { read: false, list: false };
  /** D194: the bucket's own settings, as a signed GET ?<name> answers them. A name not set answers 501
   *  NotImplemented, as R2 and MinIO do for the ones they lack, so check says nothing about it. */
  let settings = {};
  const etagOf = (buf) => `"${crypto.createHash('md5').update(buf).digest('hex')}"`;

  /** Recompute the signature over the request AS RECEIVED. */
  function verify(req, rawPath, rawQuery, body) {
    const q = new URLSearchParams(rawQuery);
    const presigned = q.has('X-Amz-Signature');

    let credential, amzDate, signedHeaders, signature, payloadHash;
    if (presigned) {
      credential = q.get('X-Amz-Credential') ?? '';
      amzDate = q.get('X-Amz-Date') ?? '';
      signedHeaders = q.get('X-Amz-SignedHeaders') ?? 'host';
      signature = q.get('X-Amz-Signature');
      payloadHash = 'UNSIGNED-PAYLOAD';
      if (q.get('X-Amz-Algorithm') !== ALGO) return { code: 'InvalidRequest', status: 400 };
    } else {
      const auth = String(req.headers.authorization ?? '');
      if (!auth.startsWith(ALGO + ' ')) return { code: 'AccessDenied', status: 403 };
      const cred = /Credential=([^,\s]+)/.exec(auth);
      const sh = /SignedHeaders=([^,\s]+)/.exec(auth);
      const sig = /Signature=([0-9a-f]+)/.exec(auth);
      if (!cred || !sh || !sig) return { code: 'AuthorizationHeaderMalformed', status: 400 };
      credential = cred[1];
      signedHeaders = sh[1];
      signature = sig[1];
      amzDate = String(req.headers['x-amz-date'] ?? '');
      payloadHash = String(req.headers['x-amz-content-sha256'] ?? '');
      if (!payloadHash) return { code: 'MissingSecurityHeader', status: 400 };
      // Real S3 rejects a body that does not match the declared payload hash.
      if (payloadHash !== 'UNSIGNED-PAYLOAD' && payloadHash !== sha256hex(body)) {
        return { code: 'XAmzContentSHA256Mismatch', status: 400 };
      }
    }

    const [keyId, dateStamp, credRegion, service] = String(credential).split('/');
    const c = credentials.get(keyId);
    if (!c || !c.active) return { code: 'InvalidAccessKeyId', status: 403 };

    const signedAt = parseAmzDate(amzDate);
    if (Number.isNaN(signedAt)) return { code: 'AuthorizationHeaderMalformed', status: 400 };
    if (presigned) {
      const expires = parseInt(q.get('X-Amz-Expires') ?? '0', 10);
      if (now() > signedAt + expires * 1000) return { code: 'AccessDenied', status: 403, expired: true };
    } else if (Math.abs(now() - signedAt) > MAX_SKEW_MS) {
      return { code: 'RequestTimeTooSkewed', status: 403 };
    }

    // `host` must be verified against what the client actually sent, because
    // that is what AWS does and it is how a virtual-host/path-style mix-up is
    // caught.
    const canonicalHeaders = String(signedHeaders)
      .split(';')
      .map((h) => `${h}:${String(req.headers[h] ?? '').trim().replace(/\s+/g, ' ')}\n`)
      .join('');

    const canonicalRequest = [
      req.method,
      rawPath,
      canonicalQuery(rawQuery),
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${credRegion}/${service}/aws4_request`;
    const stringToSign = [ALGO, amzDate, scope, sha256hex(canonicalRequest)].join('\n');
    const expected = crypto
      .createHmac('sha256', signingKey(c.secretAccessKey, dateStamp, credRegion, service))
      .update(stringToSign, 'utf8')
      .digest('hex');

    if (expected !== signature) {
      return { code: 'SignatureDoesNotMatch', status: 403, canonicalRequest, expected, got: signature };
    }
    return { ok: true, presigned, query: q };
  }

  const server = http.createServer((req, res) => {
    const qIndex = (req.url ?? '').indexOf('?');
    const rawPath = qIndex < 0 ? req.url : req.url.slice(0, qIndex);
    const rawQuery = qIndex < 0 ? '' : req.url.slice(qIndex + 1);

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      try {
        handle(req, res, rawPath, rawQuery, body);
      } catch (err) {
        xml(res, 500, 'InternalError', String(err && err.message));
      }
    });
  });

  function xml(res, status, code, message = '') {
    const b = Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`,
    );
    res.writeHead(status, { 'content-type': 'application/xml', 'content-length': String(b.length) });
    res.end(b);
  }

  function handle(req, res, rawPath, rawQuery, body) {
    // Path-style: /<bucket>/<key...>, after the base path if there is one.
    if (basePath && !rawPath.startsWith(`${basePath}/`)) return xml(res, 404, 'NoSuchBucket', 'outside the base path');
    const decodedPath = decodeURIComponent(rawPath.slice(basePath.length));
    const segs = decodedPath.replace(/^\//, '').split('/');
    const reqBucket = segs.shift();
    const key = segs.join('/');
    const q = new URLSearchParams(rawQuery);

    requestLog.push({
      method: req.method,
      key,
      query: Object.fromEntries(q.entries()),
      presigned: q.has('X-Amz-Signature'),
      at: now(),
    });

    const unsigned = !req.headers.authorization && !q.has('X-Amz-Signature');
    if (unsigned && req.method === 'GET' && reqBucket === bucket) {
      const listing = key === '' && q.get('list-type') === '2';
      if (listing ? !anonymous.list : key === '' || !anonymous.read) return xml(res, 403, 'AccessDenied', 'anonymous');
      if (!listing) {
        const o = objects.get(key);
        if (!o) return xml(res, 404, 'NoSuchKey', '');
        res.writeHead(200, { 'content-type': o.contentType ?? 'application/octet-stream', 'content-length': String(o.body.length) });
        return res.end(o.body);
      }
    }
    const v = unsigned && req.method === 'GET' && key === '' && q.get('list-type') === '2' && anonymous.list && reqBucket === bucket
      ? { ok: true, presigned: false, query: q } : verify(req, rawPath, rawQuery, body);
    if (!v.ok) {
      if (v.code === 'SignatureDoesNotMatch') {
        // Surfaced to the test runner, because a silent 403 in a signing test is
        // an afternoon lost.
        server.emit('sigfail', v);
      }
      return xml(res, v.status, v.code, v.canonicalRequest ? 'canonical request mismatch' : '');
    }
    if (reqBucket !== bucket) return xml(res, 404, 'NoSuchBucket', reqBucket ?? '');

    for (const f of faults) {
      if ((f.key === undefined || f.key === key) && (f.method === undefined || f.method === req.method)
        && (f.header === undefined || (f.header.startsWith('!') ? req.headers[f.header.slice(1)] === undefined : req.headers[f.header] !== undefined))
        && (f.presigned === undefined || f.presigned === q.has('X-Amz-Signature'))) {
        // `times`: a fault that passes after that many requests, as a passing error does (N325).
        if (f.times !== undefined && --f.times <= 0) faults = faults.filter((x) => x !== f);
        return xml(res, f.status ?? 500, f.code ?? 'InternalError', 'injected fault');
      }
    }

    for (const name of ['publicAccessBlock', 'versioning', 'lifecycle']) {
      if (req.method === 'GET' && key === '' && q.has(name)) {
        const set = settings[name];
        if (!set) return xml(res, 501, 'NotImplemented', name);
        if (set.code) return xml(res, set.status ?? 403, set.code, name);
        const b = Buffer.from(set.body);
        res.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(b.length) });
        return res.end(b);
      }
    }

    // N323: what a PUT carrying an UNSIGNED x-amz-copy-source does. 'ignore' (the default) keeps the body
    // sent; 'copy' acts on it as the vulnerable servers do (PickBucket: the named object, or the named
    // range of it on a part, replaces the body); 'refuse' answers as a fixed server does (400 AccessDenied by
    // default); 'mangle' stores bytes that are neither the body nor the source.
    const copyFrom = req.headers['x-amz-copy-source'];
    if (req.method === 'PUT' && copyFrom !== undefined && copySource !== 'ignore') {
      const signedList = (q.get('X-Amz-SignedHeaders') ?? /SignedHeaders=([^,\s]+)/.exec(String(req.headers.authorization ?? ''))?.[1] ?? '').split(';');
      if (!signedList.includes('x-amz-copy-source')) {
        if (copySource === 'refuse' && refusal.code === null) {
          // A plain 403 with no S3 error body, as a proxy in front of the store typically answers (06, N323).
          const page = Buffer.from('<html><body>Forbidden</body></html>');
          res.writeHead(refusal.status, { 'content-type': 'text/html', 'content-length': String(page.length) });
          return res.end(page);
        }
        if (copySource === 'refuse') return xml(res, refusal.status, refusal.code, 'unsigned x-amz-copy-source');
        if (copySource === 'mangle') { body = Buffer.alloc(body.length, 0xff); }
        else {
          const named = decodeURIComponent(String(copyFrom).split('?')[0]).replace(/^\//, '');
          const src = named.startsWith(`${bucket}/`) ? objects.get(named.slice(bucket.length + 1)) : undefined;
          if (!src) return xml(res, 404, 'NoSuchKey');
          const range = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers['x-amz-copy-source-range'] ?? ''));
          body = q.has('uploadId') && range ? src.body.subarray(Number(range[1]), Number(range[2]) + 1) : src.body;
        }
      }
    }

    // --- ListObjectsV2 ------------------------------------------------------
    // ListMultipartUploads, added for the A1 battery's cleanup check. No paging.
    if (req.method === 'GET' && key === '' && q.has('uploads')) {
      const prefix = q.get('prefix') ?? '';
      const list = [...uploads.entries()].filter(([, u]) => u.key.startsWith(prefix))
        .map(([id, u]) => `<Upload><Key>${escapeXml(u.key)}</Key><UploadId>${id}</UploadId><Initiated>${u.initiated.toISOString()}</Initiated></Upload>`).join('');
      const b = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><ListMultipartUploadsResult><Bucket>${bucket}</Bucket><IsTruncated>false</IsTruncated>${list}</ListMultipartUploadsResult>`);
      res.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(b.length) });
      return res.end(b);
    }

    if (req.method === 'GET' && key === '' && q.get('list-type') === '2') {
      const prefix = q.get('prefix') ?? '';
      const max = Math.min(Number(q.get('max-keys') ?? 1000), 1000);
      const after = q.get('continuation-token') ?? '';
      const all = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix) && k > after)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const page = all.slice(0, max);
      const truncated = all.length > max;
      const b = Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>` +
          `<Name>${bucket}</Name><Prefix>${prefix}</Prefix>` +
          `<KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys>` +
          `<IsTruncated>${truncated}</IsTruncated>` +
          (truncated ? `<NextContinuationToken>${page[page.length - 1][0]}</NextContinuationToken>` : '') +
          page
            .map(
              ([k, o]) =>
                `<Contents><Key>${k.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Key>` +
                `<LastModified>${o.lastModified.toISOString()}</LastModified>` +
                `<ETag>${etagOf(o.body).replace(/"/g, '&quot;')}</ETag>` +
                `<Size>${o.body.length}</Size></Contents>`,
            )
            .join('') +
          `</ListBucketResult>`,
      );
      res.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(b.length) });
      return res.end(b);
    }

    // --- Multipart ----------------------------------------------------------
    if (req.method === 'POST' && q.has('uploads')) {
      const uploadId = crypto.randomUUID();
      uploads.set(uploadId, {
        initiated: new Date(now()),
        key,
        contentType: String(req.headers['content-type'] ?? 'application/octet-stream'),
        parts: new Map(),
      });
      const b = Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult>` +
          `<Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${uploadId}</UploadId>` +
          `</InitiateMultipartUploadResult>`,
      );
      res.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(b.length) });
      return res.end(b);
    }

    if (req.method === 'PUT' && q.has('uploadId')) {
      const up = uploads.get(q.get('uploadId'));
      if (!up) return xml(res, 404, 'NoSuchUpload');
      const n = Number(q.get('partNumber'));
      if (!Number.isInteger(n) || n < 1 || n > 10000) return xml(res, 400, 'InvalidArgument');
      const etag = etagOf(body);
      up.parts.set(n, { body, etag });
      res.writeHead(200, { ETag: etag, 'content-length': '0' });
      return res.end();
    }

    // ListParts, added for the A1 core, which asks the store which parts arrived instead of
    // trusting the client. Paging is not implemented: every part comes back in one answer.
    if (req.method === 'GET' && q.has('uploadId')) {
      const up = uploads.get(q.get('uploadId'));
      if (!up) return xml(res, 404, 'NoSuchUpload');
      const parts = [...up.parts.entries()].sort((a, b) => a[0] - b[0])
        .map(([n, p]) => `<Part><PartNumber>${n}</PartNumber><ETag>${p.etag.replace(/"/g, '&quot;')}</ETag><Size>${p.body.length}</Size></Part>`).join('');
      const b = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><ListPartsResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${q.get('uploadId')}</UploadId><IsTruncated>false</IsTruncated>${parts}</ListPartsResult>`);
      res.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(b.length) });
      return res.end(b);
    }

    if (req.method === 'DELETE' && q.has('uploadId')) {
      uploads.delete(q.get('uploadId'));
      res.writeHead(204).end();
      return;
    }

    if (req.method === 'POST' && q.has('uploadId')) {
      const uploadId = q.get('uploadId');
      const up = uploads.get(uploadId);
      if (!up) return xml(res, 404, 'NoSuchUpload');
      const doc = body.toString('utf8');
      const listed = [...doc.matchAll(/<Part><PartNumber>(\d+)<\/PartNumber><ETag>(.*?)<\/ETag><\/Part>/g)].map(
        (m) => ({ n: Number(m[1]), etag: m[2].replace(/&quot;/g, '"') }),
      );
      if (listed.length === 0) return xml(res, 400, 'MalformedXML');
      for (let i = 1; i < listed.length; i++) {
        if (listed[i].n <= listed[i - 1].n) return xml(res, 400, 'InvalidPartOrder');
      }
      const buffers = [];
      for (let i = 0; i < listed.length; i++) {
        const p = up.parts.get(listed[i].n);
        if (!p) return xml(res, 400, 'InvalidPart', `part ${listed[i].n}`);
        if (p.etag !== listed[i].etag) return xml(res, 400, 'InvalidPart', 'etag mismatch');
        // The rule that only ever fires in production.
        if (i < listed.length - 1 && p.body.length < MIN_PART) {
          return xml(res, 400, 'EntityTooSmall', `part ${listed[i].n} is ${p.body.length} bytes`);
        }
        buffers.push(p.body);
      }
      const full = Buffer.concat(buffers);
      objects.set(up.key, { body: full, contentType: up.contentType, lastModified: new Date(now()) });
      uploads.delete(uploadId);
      const b = Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult>` +
          `<Location>http://localhost/${bucket}/${up.key}</Location><Bucket>${bucket}</Bucket>` +
          `<Key>${up.key}</Key><ETag>&quot;${crypto.createHash('md5').update(full).digest('hex')}-${listed.length}&quot;</ETag>` +
          `</CompleteMultipartUploadResult>`,
      );
      res.writeHead(200, { 'content-type': 'application/xml', 'content-length': String(b.length) });
      return res.end(b);
    }

    // --- Single-object operations ------------------------------------------
    if (req.method === 'PUT') {
      objects.set(key, {
        body,
        contentType: String(req.headers['content-type'] ?? 'application/octet-stream'),
        lastModified: new Date(now()),
      });
      res.writeHead(200, { ETag: etagOf(body), 'content-length': '0' });
      return res.end();
    }

    if (req.method === 'DELETE') {
      objects.delete(key);
      res.writeHead(204).end();
      return;
    }

    const obj = objects.get(key);
    if (!obj) return xml(res, 404, 'NoSuchKey', key);

    // Presigned response-header overrides: the store, not the client, decides.
    const ct = v.presigned ? (v.query.get('response-content-type') ?? obj.contentType) : obj.contentType;
    const cd = v.presigned ? v.query.get('response-content-disposition') : null;

    const range = String(req.headers.range ?? '');
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const total = obj.body.length;
      let start = m[1] === '' ? total - Number(m[2]) : Number(m[1]);
      let end = m[1] === '' ? total - 1 : m[2] === '' ? total - 1 : Number(m[2]);
      if (Number.isNaN(start) || start >= total || start < 0) {
        res.writeHead(416, { 'content-range': `bytes */${total}` });
        return res.end();
      }
      end = Math.min(end, total - 1);
      const slice = obj.body.subarray(start, end + 1);
      const headers = {
        'content-type': ct,
        'content-length': String(slice.length),
        'content-range': `bytes ${start}-${end}/${total}`,
        ETag: etagOf(obj.body),
        'last-modified': obj.lastModified.toUTCString(),
      };
      if (cd) headers['content-disposition'] = cd;
      res.writeHead(206, headers);
      return req.method === 'HEAD' ? res.end() : res.end(slice);
    }

    const headers = {
      'content-type': ct,
      'content-length': String(obj.body.length),
      ETag: etagOf(obj.body),
      'last-modified': obj.lastModified.toUTCString(),
      'accept-ranges': 'bytes',
    };
    if (cd) headers['content-disposition'] = cd;
    // Modelled on what the A1 battery met against R2 in CI: a text-like type, asked for without
    // accept-encoding: identity, comes back compressed and without content-length.
    if (/^(text\/|image\/svg\+xml|application\/(json|xml|javascript))/.test(ct) && req.headers['accept-encoding'] !== 'identity') {
      delete headers['content-length'];
      headers['content-encoding'] = 'gzip';
      res.writeHead(200, headers);
      return req.method === 'HEAD' ? res.end() : res.end(zlib.gzipSync(obj.body));
    }
    res.writeHead(200, headers);
    return req.method === 'HEAD' ? res.end() : res.end(obj.body);
  }

  return {
    server,
    objects,
    uploads,
    requestLog,
    listen: (port = 0) =>
      new Promise((r) => server.listen(port, '127.0.0.1', () => r(server.address().port))),
    close: () => new Promise((r) => server.close(r)),
    endpoint: () => `http://127.0.0.1:${server.address().port}${basePath}`,
    bucket,
    deactivateAccessKey: (id) => { credentials.get(id).active = false; },
    activateAccessKey: (id) => { credentials.get(id).active = true; },
    injectFault: (f) => { faults.push(f); },
    clearFaults: () => { faults = []; },
    setAnonymous: (a) => { anonymous = { read: false, list: false, ...a }; },
    /** { publicAccessBlock?, versioning?, lifecycle? }: each { body } (200) or { status, code } (an S3 error). */
    setBucketSettings: (x) => { settings = { ...x }; },
    setCopySource: (mode, answer) => { copySource = mode; refusal = answer ?? { status: 400, code: 'AccessDenied' }; },
  };
}
