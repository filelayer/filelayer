/**
 * LIVE S3 / R2 INTEGRATION.
 *
 * SKIPPED unless real credentials are present in the environment. Present them
 * and it runs automatically -- in CI, in a local shell, anywhere -- with no flag
 * to remember and no separate command. That is deliberate: a suite you have to
 * opt into by name is a suite nobody runs.
 *
 * -----------------------------------------------------------------------------
 * WHAT A MAINTAINER MUST SET
 * -----------------------------------------------------------------------------
 *
 * The bucket, the token permissions and the exact secret names are specified in
 * ONE place -- `docs/LIVE-S3-TESTS.md` -- and this file deliberately does not
 * restate them. Two copies of a setup procedure drift, and the copy that drifts
 * is the one nobody followed most recently.
 *
 * What this file reads, and nothing more:
 *
 *   REQUIRED, all five or the suite skips:
 *     FILELAYER_TEST_S3_ENDPOINT, FILELAYER_TEST_S3_BUCKET,
 *     FILELAYER_TEST_S3_REGION, FILELAYER_TEST_S3_ACCESS_KEY_ID,
 *     FILELAYER_TEST_S3_SECRET_ACCESS_KEY
 *
 *   OPTIONAL:
 *     FILELAYER_TEST_S3_SESSION_TOKEN, FILELAYER_TEST_S3_PATH_STYLE,
 *     FILELAYER_TEST_S3_PREFIX, FILELAYER_TEST_S3_MULTIPART
 *
 * -----------------------------------------------------------------------------
 * WHY THIS FILE EXISTS EVEN THOUGH test/storage.test.ts PASSES
 * -----------------------------------------------------------------------------
 *
 * `test/storage.test.ts` proves the WIRE FORMAT against a server that verifies
 * every signature. It cannot prove anything about the counterparty: TLS, real
 * IAM evaluation, R2's divergences from S3, AWS's checksum requirements,
 * throttling and retry behaviour, read-after-write visibility, or the specific
 * error codes a real store returns. Those are the things that break a storage
 * adapter in production, and none of them can be simulated honestly. This suite
 * is where they get tested; until it has run against a real bucket, the adapter
 * is "wire-correct" and not "proven".
 */

import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { S3Storage, bytesToStream, collectStream } from '../src/storage.ts';
import { createTestDb } from '../src/db.ts';
import { Filelayer } from '../src/filelayer.ts';
import { REDIRECT_ACKNOWLEDGEMENT } from '../src/delivery.ts';
import { createHash, createHmac } from 'node:crypto';

const env = process.env;
const REQUIRED = [
  'FILELAYER_TEST_S3_ENDPOINT',
  'FILELAYER_TEST_S3_BUCKET',
  'FILELAYER_TEST_S3_REGION',
  'FILELAYER_TEST_S3_ACCESS_KEY_ID',
  'FILELAYER_TEST_S3_SECRET_ACCESS_KEY',
] as const;

const missing = REQUIRED.filter((k) => !env[k]);
const enabled = missing.length === 0;
const skip = enabled
  ? false
  : `live S3 credentials not present (missing: ${missing.join(', ')}); see docs/LIVE-S3-TESTS.md`;

// `||`, not `??`: a workflow that forwards an unset repository variable hands
// us the EMPTY STRING, and `'' ?? default` is `''` -- which would root every
// test key at '/' instead of under the prefix that gets cleaned up.
const PREFIX = (env['FILELAYER_TEST_S3_PREFIX'] || 'filelayer-ci/').replace(/\/*$/, '/');
const RUN = `${PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}/`;
const MULTIPART = env['FILELAYER_TEST_S3_MULTIPART'] === '1';

/**
 * N323. A presigned UploadPart URL, signed as `filelayer` signs its parts (SigV4 in the query, only `host`
 * signed, UNSIGNED-PAYLOAD), so this suite can measure what the store answers on the request `filelayer`
 * uses. Written here rather than exported from S3Storage, which presigns no parts.
 */
function presignPart(key: string, uploadId: string, partNumber: number): string {
  const enc3986 = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const base = new URL(env['FILELAYER_TEST_S3_ENDPOINT']!);
  const bucket = env['FILELAYER_TEST_S3_BUCKET']!, region = env['FILELAYER_TEST_S3_REGION']!;
  const pathStyle = env['FILELAYER_TEST_S3_PATH_STYLE'] !== 'false';
  const host = pathStyle ? base.host : `${bucket}.${base.host}`;
  const path = '/' + (pathStyle ? [bucket, ...key.split('/')] : key.split('/')).map(enc3986).join('/');
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8), scope = `${day}/${region}/s3/aws4_request`;
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${env['FILELAYER_TEST_S3_ACCESS_KEY_ID']}/${scope}`,
    'X-Amz-Date': amzDate, 'X-Amz-Expires': '60', 'X-Amz-SignedHeaders': 'host', partNumber: String(partNumber), uploadId,
  };
  if (env['FILELAYER_TEST_S3_SESSION_TOKEN']) query['X-Amz-Security-Token'] = env['FILELAYER_TEST_S3_SESSION_TOKEN'];
  const qs = Object.keys(query).sort().map((k) => `${enc3986(k)}=${enc3986(query[k]!)}`).join('&');
  const canonical = ['PUT', path, qs, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  let k: Buffer = createHmac('sha256', `AWS4${env['FILELAYER_TEST_S3_SECRET_ACCESS_KEY']}`).update(day).digest();
  for (const part of [region, 's3', 'aws4_request']) k = createHmac('sha256', k).update(part).digest();
  const signature = createHmac('sha256', k).update(toSign).digest('hex');
  return `${base.protocol}//${host}${path}?${qs}&X-Amz-Signature=${signature}`;
}

function makeStorage(): S3Storage {
  return new S3Storage({
    endpoint: env['FILELAYER_TEST_S3_ENDPOINT']!,
    bucket: env['FILELAYER_TEST_S3_BUCKET']!,
    region: env['FILELAYER_TEST_S3_REGION']!,
    accessKeyId: env['FILELAYER_TEST_S3_ACCESS_KEY_ID']!,
    secretAccessKey: env['FILELAYER_TEST_S3_SECRET_ACCESS_KEY']!,
    ...(env['FILELAYER_TEST_S3_SESSION_TOKEN']
      ? { sessionToken: env['FILELAYER_TEST_S3_SESSION_TOKEN'] }
      : {}),
    ...(env['FILELAYER_TEST_S3_PATH_STYLE'] === 'false' ? { pathStyle: false } : {}),
    partSizeBytes: 5 * 1024 * 1024,
  });
}

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (u: Uint8Array) => new TextDecoder().decode(u);

describe('S3Storage against LIVE object storage', { skip }, () => {
  let store: S3Storage;
  const written: string[] = [];
  const key = (name: string) => {
    const k = `${RUN}${name}`;
    written.push(k);
    return k;
  };

  before(() => {
    store = makeStorage();
  });

  // Best effort, and loud if it fails: a test suite that leaves objects in a
  // customer-shaped bucket is a test suite that costs money forever.
  after(async () => {
    if (!enabled) return;
    for (const k of written) {
      try {
        await store.delete(k);
      } catch (err) {
        console.error(`LEAKED TEST OBJECT ${k}: ${String(err)}`);
      }
    }
  });

  it('reports which provider it is', () => {
    assert.ok(['s3', 'r2'].includes(store.provider), `unexpected provider ${store.provider}`);
  });

  it('put / get / head / delete', async () => {
    const k = key('basic.txt');
    const r = await store.put(k, enc('live hello'), 'text/plain');
    assert.equal(r.bytes, 10);
    assert.ok(r.etag, 'a real store returns an ETag');

    assert.equal(dec((await store.get(k))!), 'live hello');

    const h = await store.head(k);
    assert.equal(h!.size, 10);
    // R2 and S3 both echo the content type; if this fails the adapter is not
    // sending it on the PUT, which the local harness cannot detect because it
    // stores whatever it is given.
    assert.equal(h!.contentType, 'text/plain');
    assert.ok(h!.lastModified instanceof Date && !Number.isNaN(h!.lastModified.getTime()));

    await store.delete(k);
    assert.equal(await store.get(k), null);
    assert.equal(await store.head(k), null);
  });

  it('a missing key is null, not a thrown error', async () => {
    assert.equal(await store.get(`${RUN}definitely-absent`), null);
    assert.equal(await store.head(`${RUN}definitely-absent`), null);
    assert.equal(await store.stream(`${RUN}definitely-absent`), null);
  });

  it('deleting an absent key succeeds', async () => {
    await store.delete(`${RUN}also-absent`);
  });

  it('survives keys with characters that break naive URL construction', async () => {
    // The exact class of key that made the previous adapter write to the wrong
    // object. Worth running against a real store because S3 and R2 disagree
    // with each other about some of these.
    for (const name of ['a#b.txt', 'a b.txt', 'a+b.txt', "a'b(c).txt", 'ünï-Ω.txt', 'a,b;c@d.txt']) {
      const k = key(name);
      await store.put(k, enc(`v:${name}`), 'application/octet-stream');
      assert.equal(dec((await store.get(k))!), `v:${name}`, name);
    }
    // A '?' in a key is legal in S3 but several proxies mangle it, so it is
    // asserted separately and its failure is informative rather than fatal to
    // the rest of the suite.
    const q = key('a?b.txt');
    await store.put(q, enc('q'), 'application/octet-stream');
    assert.equal(dec((await store.get(q))!), 'q');
  });

  it('streams, and honours ranges', async () => {
    const k = key('range.bin');
    await store.put(k, enc('abcdefghij'), 'application/octet-stream');

    const whole = (await store.stream(k))!;
    assert.equal(dec(await collectStream(whole.body)), 'abcdefghij');
    assert.equal(whole.size, 10);

    const part = (await store.stream(k, { range: { start: 2, end: 5 } }))!;
    assert.equal(dec(await collectStream(part.body)), 'cdef');
    assert.deepEqual(part.range, { start: 2, end: 5, total: 10 });

    const tail = (await store.stream(k, { range: { start: 8 } }))!;
    assert.equal(dec(await collectStream(tail.body)), 'ij');
  });

  it('lists with a prefix', async () => {
    const a = key('list/1');
    const b = key('list/2');
    await store.put(a, enc('1'), 'text/plain');
    await store.put(b, enc('2'), 'text/plain');
    const page = await store.list(`${RUN}list/`);
    const keys = page.entries.map((e) => e.key).sort();
    assert.deepEqual(keys, [a, b].sort());
    assert.ok(page.entries[0]!.lastModified instanceof Date, 'orphan collection needs this');
    assert.equal(page.entries[0]!.size, 1);
  });

  it('presigns a GET the real store honours, with pinned response headers', async () => {
    const k = key('presigned.html');
    await store.put(k, enc('<b>hi</b>'), 'text/html');
    const url = await store.presignGet(k, {
      expiresInSeconds: 60,
      responseContentType: 'application/octet-stream',
      responseContentDisposition: 'attachment; filename="x.html"',
    });
    const res = await fetch(url);
    const body = await res.text();
    assert.equal(res.status, 200, body);
    // If this fails, redirect delivery would serve user-uploaded HTML as HTML.
    assert.equal(res.headers.get('content-type'), 'application/octet-stream');
    assert.match(res.headers.get('content-disposition') ?? '', /^attachment/);
    assert.equal(body, '<b>hi</b>');
  });

  it('a presigned URL expires, and a tampered one is refused', async () => {
    const k = key('expiring.txt');
    await store.put(k, enc('x'), 'text/plain');

    // TWO URLS, NOT ONE, AND THE REASON IS A RACE THIS TEST USED TO LOSE.
    //
    // It presigned with `expiresInSeconds: 1` and then asserted 200 on the very
    // next line. AWS measures the window from `X-Amz-Date`, which is a whole
    // second, so a URL signed at .950 is already dead by .100 of the next one --
    // and a first request to S3 from a cold runner spends more than 150 ms on
    // DNS and TLS alone. The assertion was a coin flip on where in the wall
    // clock second the signing landed. It came up heads for runs 70 and 71 and
    // tails for 72, on a commit that changed nothing in this path.
    //
    // The test was asserting two independent facts through one URL. Split, each
    // gets a window it cannot lose: a generous TTL for "a fresh URL works", and
    // a 1-second TTL slept well past for "an expired URL is refused". Waiting
    // longer can only make the second more true, so there is no race left in
    // either direction.
    const live = await store.presignGet(k, { expiresInSeconds: 60 });
    assert.equal((await fetch(live)).status, 200, 'a fresh presigned URL must work');

    const shortLived = await store.presignGet(k, { expiresInSeconds: 1 });
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal((await fetch(shortLived)).status, 403, 'the real store must enforce the expiry');

    const fresh = await store.presignGet(k, { expiresInSeconds: 60 });
    const tampered = fresh.replace('expiring.txt', 'something-else.txt');
    assert.ok([403, 404].includes((await fetch(tampered)).status));
  });

  it('a presigned PUT with a signed content-length is enforced by the real store', async () => {
    // THE ONE CLAIM IN THIS LIBRARY THAT CANNOT BE VERIFIED AGAINST OUR OWN
    // HARNESS, AND THE REASON IS CIRCULARITY.
    //
    // `test/local-s3.mjs` recomputes the signature using the same canonical
    // request construction `S3Storage` uses. If both got it wrong in the same
    // way they would agree, and the agreement would prove nothing. Direct
    // upload's entire safety argument is "the object store rejects a body of
    // the wrong size", so the store doing the rejecting has to be a real one.
    //
    // It also settles a disagreement in our own documentation. The private
    // uploads guide said S3 does not enforce `Content-Length` on a PUT. That is
    // true of a DECLARED length on a URL that did not sign it, and false once
    // the header is in `X-Amz-SignedHeaders` -- the signature then covers its
    // value. This test is which of those two sentences gets to stay.
    const k = key('signed-length.bin');
    const body = enc('exactly twenty bytes');
    const up = await store.presignPut(k, {
      expiresInSeconds: 120,
      contentLength: body.byteLength,
      contentType: 'application/octet-stream',
    });
    assert.equal(up.via, 'storage');

    // The honest upload succeeds.
    const ok = await fetch(up.url, { method: 'PUT', headers: up.headers, body });
    assert.equal(ok.status, 200, await ok.text());
    const head = await store.head(k);
    assert.equal(head?.size, body.byteLength);
    assert.equal(head?.contentType, 'application/octet-stream');

    // THE ATTACK. The client does not repeat the signed length; it sends a much
    // larger body with the real one. Against a presigned PUT that signed only
    // the key, this is accepted and billed.
    const huge = new Uint8Array(32 * 1024);
    const refused = await fetch(up.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: huge,
    });
    assert.equal(refused.status, 403, 'the real store accepted an unsigned body size');
    assert.match(await refused.text(), /SignatureDoesNotMatch|AccessDenied/);

    // And the object is still the honest one, not the big one.
    assert.equal((await store.head(k))?.size, body.byteLength);

    // Swapping the content type is refused the same way, which is what stops an
    // uploader storing text/html under a key the application will serve.
    const asHtml = await fetch(up.url, {
      method: 'PUT',
      headers: { 'content-length': String(body.byteLength), 'content-type': 'text/html' },
      body,
    });
    assert.equal(asHtml.status, 403);
    assert.equal((await store.head(k))?.contentType, 'application/octet-stream');
  });

  // N323/N325. On a store that acts on an UNSIGNED x-amz-copy-source sent with a presigned PUT, an upload URL
  // could copy another file into the upload, and createUpload() refuses such a store. What R2 and AWS answer
  // was not measured here before: R2 refused with 403 SignatureDoesNotMatch in staging, and AWS documents
  // 403 AccessDenied with HeadersNotSigned. This logs the store's answer (status and S3 code only: an error
  // body can carry the signed request) and fails if the store copies, or if the check cannot read its answer
  // -- which would leave every createUpload() on this store refused.
  it('refuses an unsigned x-amz-copy-source on a presigned PUT, and the copy check reads that as a refusal (N323)', async () => {
    const src = key('copy-canary.txt'), dst = key('copy-target.txt');
    const canary = enc('copy-check canary');
    await store.put(src, canary, 'text/plain');
    try {
      const up = await store.presignPut(dst, { contentLength: canary.length, contentType: 'text/plain', expiresInSeconds: 60 });
      const answer = await fetch(up.url, {
        method: 'PUT',
        headers: { ...(up.headers ?? {}), 'x-amz-copy-source': `/${env['FILELAYER_TEST_S3_BUCKET']}/${src}` },
        body: new Uint8Array(canary.length),
      });
      const code = /<Code>([A-Za-z]{1,40})<\/Code>/.exec(await answer.text())?.[1] ?? '-';
      console.log(`[s3-live] ${store.provider}: a presigned PUT with an unsigned x-amz-copy-source answered ${answer.status} ${code}`);
      const got = await store.get(dst);
      assert.ok(!(got && got.length === canary.length && got.every((b, i) => b === canary[i])), `${store.provider} copied the canary into the upload`);
      assert.equal(await store.copiesOnUnsignedHeader(), false, 'the copy check reads this store as one that does not copy');
    } finally {
      await store.delete(dst).catch(() => undefined);
      await store.delete(src).catch(() => undefined);
    }
  });

  // N323. The same question on UploadPart, which is what `filelayer` (packages/a1) signs for every upload,
  // with a range as the attack uses. `filelayer` reads a refusal only with AccessDenied or
  // SignatureDoesNotMatch; any other answer would leave every upload of a safe store refused, so this fails
  // on one. A store that accepts the part fails it too: that answer has not been measured on it.
  it('refuses an unsigned x-amz-copy-source on a presigned UploadPart, with a code filelayer reads as a refusal (N323)', async () => {
    const src = key('part-canary.txt'), dst = key('part-target.bin');
    const canary = enc('copy-check canary, part');
    await store.put(src, canary, 'text/plain');
    const internals = store as unknown as {
      createMultipartUpload(key: string, contentType: string): Promise<string>;
      abortMultipartUpload(key: string, uploadId: string): Promise<void>;
    };
    const uploadId = await internals.createMultipartUpload(dst, 'application/octet-stream');
    try {
      const answer = await fetch(presignPart(dst, uploadId, 1), {
        method: 'PUT',
        headers: { 'x-amz-copy-source': `/${env['FILELAYER_TEST_S3_BUCKET']}/${src}`, 'x-amz-copy-source-range': `bytes=0-${canary.length - 1}` },
        body: new Uint8Array(canary.length),
      });
      const code = /<Code>([A-Za-z]{1,40})<\/Code>/.exec(await answer.text())?.[1] ?? null;
      console.log(`[s3-live] ${store.provider}: a presigned UploadPart with an unsigned x-amz-copy-source answered ${answer.status} ${code ?? '-'}`);
      assert.ok([400, 403].includes(answer.status) && code !== null && ['AccessDenied', 'SignatureDoesNotMatch'].includes(code), `${store.provider} answered ${answer.status} ${code ?? 'with no S3 code'}, which filelayer does not read as a refusal`);
      // The same part without the header is stored: the refusal is about the header, not the URL.
      const control = await fetch(presignPart(dst, uploadId, 1), { method: 'PUT', body: new Uint8Array(canary.length) });
      await control.arrayBuffer();
      assert.ok(control.ok, `the same part without the header answered ${control.status}`);
    } finally {
      await internals.abortMultipartUpload(dst, uploadId).catch(() => undefined);
      await store.delete(src).catch(() => undefined);
    }
  });

  it('surfaces a real error code rather than a bare status', async () => {
    const bad = new S3Storage({
      endpoint: env['FILELAYER_TEST_S3_ENDPOINT']!,
      bucket: env['FILELAYER_TEST_S3_BUCKET']!,
      region: env['FILELAYER_TEST_S3_REGION']!,
      accessKeyId: env['FILELAYER_TEST_S3_ACCESS_KEY_ID']!,
      secretAccessKey: `${env['FILELAYER_TEST_S3_SECRET_ACCESS_KEY']}-wrong`,
    });
    await assert.rejects(
      () => bad.get(`${RUN}whatever`),
      /SignatureDoesNotMatch|InvalidAccessKeyId|AccessDenied/,
    );
  });

  it(
    'multipart: uploads a stream larger than one part, byte-exactly',
    { skip: MULTIPART ? false : 'set FILELAYER_TEST_S3_MULTIPART=1 (uploads ~11 MB)' },
    async () => {
      const k = key('multipart.bin');
      const total = 5 * 1024 * 1024 * 2 + 1234;
      const src = new Uint8Array(total);
      let x = 0x9e3779b9;
      for (let i = 0; i < total; i++) {
        x = (x * 1664525 + 1013904223) >>> 0;
        src[i] = x & 0xff;
      }
      const r = await store.put(k, bytesToStream(src), 'application/octet-stream');
      assert.equal(r.bytes, total);
      assert.equal((await store.head(k))!.size, total);
      const back = await collectStream((await store.stream(k))!.body);
      assert.deepEqual(Buffer.from(back), Buffer.from(src));
    },
  );
});

describe('Filelayer end to end against LIVE object storage', { skip }, () => {
  it('uploads, authorizes, delivers, redirects and deletes', async () => {
    const storage = makeStorage();
    const { db } = await createTestDb();
    const fl = new Filelayer(db, storage, {
      baseUrl: 'https://files.test',
      redirectDelivery: {
        acknowledgeRevocationWindow: REDIRECT_ACKNOWLEDGEMENT,
        ttlSeconds: 60,
      },
    });
    const alice = (await fl.createActor('live-alice')).id;
    const org = (await fl.createOrg('live-org', 'Live', { ownerActorId: alice })).id;

    const file = await fl.upload({ actorId: alice }, org, {
      name: 'live.txt',
      contentType: 'text/plain',
      body: enc('end to end'),
    });
    // The whole point of defect #1: the row must name the store the bytes are
    // actually in.
    assert.equal(file.storageProvider, storage.provider);
    const { rows } = await db.query<{ storage_provider: string }>(
      `SELECT storage_provider FROM file WHERE id = $1`,
      [file.id],
    );
    assert.equal(rows[0]!.storage_provider, storage.provider);

    assert.equal(dec((await fl.read({ actorId: alice }, file.id)).body), 'end to end');

    await fl.share({ actorId: alice }, file.id, { subject: { type: 'anonymous' } });
    const d = await fl.readStream({ actorId: null }, file.id, { mode: 'auto' });
    assert.equal(d.mode, 'redirect', 'an anonymous grant is eligible for redirect delivery');
    if (d.mode === 'redirect') {
      const res = await fetch(d.url);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'end to end');
    }

    await fl.delete({ actorId: alice }, file.id);
    assert.equal(await storage.get(file.storageKey), null, 'the bytes are really gone');
    assert.equal((await fl.store.verifyAuditChain(org)).valid, true);
  });
});

if (!enabled) {
  // One line, so a CI log makes it obvious the suite did not run and why. A
  // silent skip is how a suite stays skipped for a year.
  console.error(`[s3-live] SKIPPED -- ${skip}`);
}
