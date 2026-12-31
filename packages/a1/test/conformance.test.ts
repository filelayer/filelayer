// The conformance battery of slice A1. Part one runs every example of every operation in the spec
// against the self-hosted core, through the mounted handler, and compares the answer with the
// example. Part two holds the rules the examples cannot show: isolation between workspaces, the
// role table, links, public files, uploads and the trash. Every answer, in both parts, is checked
// against the spec: a success against the operation's output schema, an error against the codes
// the operation may answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { parse } from 'yaml';
import { filelayer, migrate, DiskStorage, S3Storage, type ActorContext, type Settings, type StorageAdapter } from '../src/index.ts';
import { createLocalS3, type LocalS3 } from './support/local-s3.mjs';
import { ROUTES, ERRORS, GLOBAL_ERRORS, type AuditExportEvent, type OperationName } from '../src/generated/api.ts';
import { SCHEMAS } from '../src/generated/schemas.ts';
import { matches } from './support/matches.ts';
import { decodeId } from '../src/ids.ts';
import { MULTIPART_UPLOAD_HOURS, ORPHAN_AGE_DEFAULT_SECONDS } from '../src/core.ts';
import { UploadGone } from '../src/storage.ts';
const decodeUpload = (id: string) => decodeId('upl', id, 'uploadId');

const SPEC = parse(readFileSync(new URL('../spec/filelayer.yaml', import.meta.url), 'utf8'), { maxAliasCount: -1 }) as {
  operations: Record<string, { internal?: boolean; examples: Example[] }>;
};
interface Example {
  name: string;
  request: { path?: Record<string, string>; query?: Record<string, unknown>; body?: Record<string, unknown> };
  response: { status: number; body?: unknown };
}

// The battery runs in process by default. With FILELAYER_A1_URL set it runs over HTTP against a
// deployed core instead (the Workers trial): the same tests, with the questions about the
// database and the bucket asked through the trial Worker's /_trial routes. The bearer secret is
// read from the file FILELAYER_A1_TRIAL_SECRET_FILE names and never printed.
const REMOTE = process.env['FILELAYER_A1_URL']?.replace(/\/+$/, '');
const TRIAL_SECRET = REMOTE ? readFileSync(process.env['FILELAYER_A1_TRIAL_SECRET_FILE'] ?? '', 'utf8').trim() : '';
// With FILELAYER_A1_MANAGED_API_URL set it runs against Filelayer Managed (staging in CI): the SDK in
// Managed mode, with the project API key read from the file FILELAYER_A1_MANAGED_KEY_FILE names, never
// printed. The questions about the audit trail are answered by audit.export; the few that need the
// database or the bucket themselves are skipped there, each with its reason, and none is about
// isolation or permissions.
const MANAGED = process.env['FILELAYER_A1_MANAGED_API_URL']?.replace(/\/+$/, '');
const MANAGED_KEY = MANAGED ? readFileSync(process.env['FILELAYER_A1_MANAGED_KEY_FILE'] ?? '', 'utf8').trim() : '';
/** The database and the store are in this process: the battery may look at them directly. */
const LOCAL = !REMOTE && !MANAGED;
const APP = REMOTE ?? 'http://app.test';
const RUN = LOCAL ? '' : `r${Math.random().toString(36).slice(2, 8)}_`;
let db: PGlite;
let dir: string;
// FILELAYER_A1_STORAGE=s3 runs the same battery on a signing store: a local S3 that verifies every
// signature. Uploads then go straight to the store and downloads are redirects to signed URLs.
// FILELAYER_A1_STORAGE=live runs it against a real bucket (R2 in CI) from the FILELAYER_TEST_S3_*
// variables, under a prefix of its own that the run deletes at the end.
const LIVE = process.env['FILELAYER_A1_STORAGE'] === 'live';
// Managed stores in R2: uploads go straight to a signing store, as with s3.
const S3 = process.env['FILELAYER_A1_STORAGE'] === 's3' || LIVE || Boolean(MANAGED);
let storage: StorageAdapter;
/** The bucket and key prefix the signing store writes under, for the copy-source source path (N323). */
let storeBucket = 'a1';
let storePrefix = '';
let localS3: LocalS3 | null = null;
let n = 0;
const covered = new Map<OperationName, Set<number>>();

type FL = ReturnType<typeof filelayer>;
interface Who { user: string; workspace: string; role?: ActorContext['role'] }

/** A handle on the deployed core with these settings: what instance() returns over HTTP. */
function remoteInstance(settings: Settings): FL {
  const fetchRemote = async (request: Request): Promise<Response> => {
    const headers = new Headers(request.headers);
    headers.set('authorization', `Bearer ${TRIAL_SECRET}`);
    headers.set('x-test-settings', JSON.stringify(settings));
    const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
    return fetch(request.url, { method: request.method, headers, ...(body ? { body } : {}) });
  };
  return { handlers: { fetch: fetchRemote }, options: { mount: '/api/filelayer' }, ready: async () => {} } as unknown as FL;
}

async function trial<T>(op: string, args: Record<string, string> = {}, body?: Uint8Array<ArrayBuffer>): Promise<T> {
  const url = new URL(`${REMOTE}/_trial/${op}`);
  for (const [k, v] of Object.entries(args)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${TRIAL_SECRET}`, ...(body ? { 'content-length': String(body.length) } : { 'content-type': 'application/json' }) },
    body: body ?? JSON.stringify(args),
  });
  assert.equal(res.status, 200, `/_trial/${op}`);
  return (await res.json()) as T;
}

/** The audit events of this run in Managed, from audit.export after the last event before the run. */
let exportFrom: string | undefined;
async function exported(): Promise<AuditExportEvent[]> {
  const out: AuditExportEvent[] = [];
  let after = exportFrom;
  for (;;) {
    const page: AuditExportEvent[] = [];
    for await (const e of instance().audit.export({ ...(after ? { after } : {}), limit: 100000 })) page.push(e);
    out.push(...page);
    if (page.length < 100000) return out;
    after = page.at(-1)!.id;
  }
}

/** What the battery asks of the store behind the API: in process, through the trial Worker, or (Managed) through audit.export. */
const backstage = {
  auditCount: async (action: string, decision: string, user: string): Promise<number> => MANAGED
    ? (await exported()).filter((e) => e.action === action && e.decision === decision && e.actor === user).length
    : REMOTE
    ? (await trial<{ n: number }>('audit-count', { action, decision, user })).n
    : (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.audit_event e JOIN filelayer.actor a ON a.id = e.actor_id WHERE e.action = $1 AND e.decision = $2 AND a.external_id = $3`, [action, decision, user])).rows[0]!.n,
  /** Needs the database (a retention hold is not set through the API): not in Managed. */
  holdWorkspace: async (workspace: string): Promise<void> => {
    if (REMOTE) await trial('hold-workspace', { workspace });
    else await db.query(`UPDATE filelayer.file SET retain_until = now() + interval '1 day' WHERE workspace_id = (SELECT id FROM filelayer.workspace WHERE external_id = $1)`, [workspace]);
  },
  /** Needs the database: not in Managed. */
  storageKey: async (workspace: string, name: string): Promise<string> => REMOTE
    ? (await trial<{ storage_key: string }>('storage-key', { workspace, name })).storage_key
    : (await db.query<{ storage_key: string }>(`SELECT v.storage_key FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id JOIN filelayer.workspace w ON w.id = f.workspace_id WHERE w.external_id = $1 AND f.name = $2`, [workspace, name])).rows[0]!.storage_key,
  /** Needs the bucket's own credentials: not in Managed. */
  putObject: async (key: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
    if (REMOTE) await trial('put-object', { key }, bytes);
    else await storage.write(key, new Blob([bytes]).stream(), 'application/octet-stream', bytes.length);
  },
  actions: async (): Promise<string[]> => MANAGED
    ? [...new Set((await exported()).map((e) => e.action))]
    : REMOTE
    ? trial<string[]>('actions')
    : (await db.query<{ action: string }>('SELECT DISTINCT action FROM filelayer.audit_event')).rows.map((r) => r.action),
  publicAuditCount: async (): Promise<number> => MANAGED
    ? (await exported()).filter((e) => e.action.startsWith('public')).length
    : REMOTE
    ? (await trial<{ n: number }>('public-audit-count')).n
    : (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action LIKE 'public%'`)).rows[0]!.n,
};
/** Why a step that needs the database or the bucket itself does not run in Managed. */
const NOT_IN_MANAGED = 'Managed: needs the database or the bucket directly, which the battery does not reach there';

/** The test app's actor: every role is stated; without the header the user is a member. */
function actorFromHeaders(request: Request): ActorContext | null {
  const user = request.headers.get('x-test-user');
  const workspace = request.headers.get('x-test-workspace');
  if (!user || !workspace) return null;
  const role = request.headers.get('x-test-role');
  return { user, workspace, role: role === 'none' ? null : ((role ?? 'member') as NonNullable<ActorContext['role']>) };
}

/** An instance with these settings and this resolveActor, in the mode the battery runs in. */
function make(settings: Settings, resolveActor: (request: Request) => ActorContext | null): FL {
  if (MANAGED) return filelayer({ apiKey: MANAGED_KEY, apiUrl: MANAGED, publicUrl: APP, settings, resolveActor });
  return filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'conformance-signing-secret', settings, resolveActor });
}

function instance(settings: Settings = {}): FL {
  if (REMOTE) return remoteInstance(settings);
  return make(settings, actorFromHeaders);
}

/** A workspace and its people, named uniquely so every test lives in its own. */
function team(): { ws: string; ana: Who; ben: Who; vic: Who; ada: Who; out: Who } {
  n += 1;
  const ws = `${RUN}org_${n}`;
  return {
    ws,
    ana: { user: `${RUN}ana_${n}`, workspace: ws },
    ben: { user: `${RUN}ben_${n}`, workspace: ws },
    vic: { user: `${RUN}vic_${n}`, workspace: ws, role: 'viewer' },
    ada: { user: `${RUN}ada_${n}`, workspace: ws, role: 'admin' },
    out: { user: `${RUN}out_${n}`, workspace: `${RUN}other_${n}` },
  };
}

interface Answer { status: number; headers: Headers; json: any; bytes: Uint8Array }

async function call(fl: FL, op: OperationName, req: { path?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; as?: Who; headers?: Record<string, string>; method?: string } = {}): Promise<Answer> {
  const r = ROUTES[op];
  const path = r.path.replace(/\{(\w+)\}/g, (_m, k: string) => encodeURIComponent(req.path?.[k] ?? ''));
  const url = new URL(`${APP}${fl.options.mount}${path}`);
  for (const [k, v] of Object.entries(req.query ?? {})) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { ...(req.headers ?? {}) };
  if (req.as) {
    headers['x-test-user'] = req.as.user;
    headers['x-test-workspace'] = req.as.workspace;
    if (req.as.role !== undefined) headers['x-test-role'] = req.as.role === null ? 'none' : req.as.role;
  }
  const method = req.method ?? r.method;
  const hasBody = method === 'POST' || method === 'PUT';
  if (hasBody) headers['content-type'] = 'application/json';
  const res = await fl.handlers.fetch(new Request(url, { method, headers, ...(hasBody ? { body: JSON.stringify(req.body ?? {}) } : {}) }));
  const bytes = new Uint8Array(await res.arrayBuffer());
  const type = res.headers.get('content-type') ?? '';
  const json = type.startsWith('application/json') && bytes.length ? JSON.parse(new TextDecoder().decode(bytes)) : null;
  conforms(op, method, res.status, json);
  // An error and a link's answer have none: the number of queries would tell what the answer does not (N313, N337).
  if (op === 'links.content' || res.status >= 400) assert.equal(res.headers.get('server-timing'), null, `${op} ${res.status}: no Server-Timing`);
  else assert.match(res.headers.get('server-timing') ?? '', /^total;dur=[\d.]+, db;dur=[\d.]+;desc="\d+ queries"$/, `${op}: Server-Timing`);
  if (!covered.has(op)) covered.set(op, new Set());
  covered.get(op)!.add(res.status);
  if (res.status === 302) {
    // A signing store: follow to the signed URL as a browser would, with its Range.
    assert.ok(S3, `${op}: a redirect from a store that cannot sign`);
    const range = headers['range'];
    const to = await fetch(res.headers.get('location')!, { method, ...(range ? { headers: { range } } : {}) });
    return { status: to.status, headers: to.headers, json: null, bytes: new Uint8Array(await to.arrayBuffer()) };
  }
  return { status: res.status, headers: res.headers, json, bytes };
}

/** Every answer against the spec: a success validates against the output schema, an error is one this operation may answer, in the one shape. */
function conforms(op: OperationName, method: string, status: number, json: any): void {
  const r = ROUTES[op];
  const successes: readonly number[] = typeof r.success === 'number' ? [r.success] : r.success;
  if (status < 400) {
    assert.ok(successes.includes(status), `${op}: ${status} is not one of its success statuses ${successes}`);
    const output = (SCHEMAS.operations as Record<string, { output: object | null }>)[op]!.output;
    if (output && method !== 'HEAD' && json !== null) {
      const v = matches(output, json);
      assert.ok(v.ok, `${op}: the answer does not match its output schema: ${v.errors.join('; ')}`);
    }
    return;
  }
  assert.ok(json && json.error, `${op}: error ${status} without the error body`);
  const e = json.error;
  const allowed: string[] = [...r.errors, ...GLOBAL_ERRORS];
  assert.ok(allowed.includes(e.code), `${op}: answered ${e.code}, which it does not list`);
  assert.equal(status, ERRORS[e.code as keyof typeof ERRORS].status, `${op}: ${e.code} with status ${status}`);
  // To a visitor with no session (spec errorBody.rule), no details and no fix, whatever the code.
  if (op === 'links.content' || op === 'public.content') {
    assert.deepEqual(Object.keys(e).filter((k) => k !== 'param').sort(), ['code', 'message', 'requestId'], `${op}: a visitor's error`);
    return;
  }
  assert.deepEqual(Object.keys(e).filter((k) => !['param', 'details'].includes(k)).sort(), ['code', 'fix', 'message', 'requestId']);
  assert.equal(e.fix, ERRORS[e.code as keyof typeof ERRORS].fix);
}

async function sendBytes(fl: FL, put: { url: string; headers: Record<string, string> }, bytes: Uint8Array): Promise<Response> {
  const headers = { ...put.headers };
  delete headers['content-length'];
  const request = new Request(put.url, { method: 'PUT', headers, body: new Uint8Array(bytes) });
  return put.url.startsWith(APP) ? fl.handlers.fetch(request) : fetch(request);
}

function bytesOf(size: number, seed = 7): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + seed) & 0xff;
  return b;
}

/** Upload a whole file the way a browser would: create, PUT, complete. */
async function upload(fl: FL, as: Who, name: string, bytes: Uint8Array, extra: Record<string, unknown> = {}): Promise<any> {
  const u = await call(fl, 'uploads.create', { as, body: { name, size: bytes.length, contentType: 'application/pdf', ...extra } });
  assert.equal(u.status, 201, JSON.stringify(u.json));
  if (u.json.strategy === 'single') {
    if (bytes.length) assert.equal((await sendBytes(fl, u.json.put, bytes)).status, 200);
    else assert.equal((await sendBytes(fl, u.json.put, bytes)).status, 200);
  } else {
    for (const part of u.json.parts) {
      const from = (part.partNumber - 1) * u.json.partSize;
      assert.equal((await sendBytes(fl, part.put, bytes.subarray(from, from + part.size))).status, 200);
    }
  }
  const done = await call(fl, 'uploads.complete', { as, path: { uploadId: u.json.id } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  return done.json;
}

async function link(fl: FL, as: Who, fileId: string, body: Record<string, unknown> = {}): Promise<{ id: string; secret: string; json: any }> {
  const s = await call(fl, 'shares.link', { as, path: { fileId }, body });
  assert.equal(s.status, 201, JSON.stringify(s.json));
  return { id: s.json.id, secret: s.json.url.split('/l/')[1], json: s.json };
}

const auditCount = backstage.auditCount;

before(async () => {
  if (REMOTE) return;
  if (MANAGED) {
    // Only this run's events: start after the last one the project already has.
    const before = await exported();
    exportFrom = before.at(-1)?.id;
    return;
  }
  dir = await mkdtemp(join(tmpdir(), 'filelayer-a1-'));
  if (LIVE) {
    const env = (k: string) => process.env[`FILELAYER_TEST_S3_${k}`];
    storeBucket = env('BUCKET')!;
    storePrefix = `${env('PREFIX') ?? ''}a1-battery/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}/`;
    storage = new S3Storage({
      endpoint: env('ENDPOINT')!, bucket: env('BUCKET')!, region: env('REGION')!, accessKeyId: env('ACCESS_KEY_ID')!, secretAccessKey: env('SECRET_ACCESS_KEY')!,
      ...(env('SESSION_TOKEN') ? { sessionToken: env('SESSION_TOKEN')! } : {}),
      pathStyle: env('PATH_STYLE') !== 'false',
      prefix: storePrefix,
    });
  } else if (S3) {
    localS3 = createLocalS3({ accessKeyId: 'AKIDA1TEST', secretAccessKey: 'a1-test-secret', bucket: 'a1' });
    await localS3.listen();
    storage = new S3Storage({ endpoint: localS3.endpoint(), bucket: 'a1', region: 'auto', accessKeyId: 'AKIDA1TEST', secretAccessKey: 'a1-test-secret' });
  } else storage = new DiskStorage(dir);
  db = new PGlite();
  await instance().ready();
});

after(async () => {
  if (!LOCAL) return;
  if (LIVE) {
    // Leave nothing in the shared bucket: open uploads aborted, every object deleted.
    const s3store = storage as S3Storage;
    const open = await db.query<{ storage_key: string; store_upload_id: string }>(`SELECT v.storage_key, u.store_upload_id FROM filelayer.upload_session u JOIN filelayer.file_version v ON v.id = u.version_id WHERE u.store_upload_id IS NOT NULL AND u.state <> 'completed'`);
    for (const r of open.rows) await s3store.abortMultipart(r.storage_key, r.store_upload_id).catch(() => {});
    // And any store upload under this run's prefix with no row (a test that stopped before its own cleanup).
    for (const u of await s3store.listOpenUploads()) await s3store.abortMultipart(u.key, u.uploadId).catch(() => {});
    const keys = await db.query<{ storage_key: string }>('SELECT storage_key FROM filelayer.file_version');
    for (const r of keys.rows) await s3store.delete(r.storage_key);
    // And prove it, from the store's own listings of this run's prefix.
    const left = await s3store.listKeys();
    const open2 = await s3store.listOpenUploads();
    console.log(`[a1-live] left under this run's prefix: ${left.length} object(s), ${open2.length} open upload(s)`);
    assert.deepEqual([left.length, open2.length], [0, 0], 'the run leaves nothing in the bucket');
    // Earlier runs that stopped before their cleanup: anything under a1-battery/ from a run that
    // started more than an hour ago is swept. A run still going (another CI job) is younger and kept.
    // FILELAYER_A1_LIVE_SWEEP=0 (the AWS job, 06's condition that a run deletes only its own prefix)
    // counts them and deletes nothing.
    const sweep = process.env['FILELAYER_A1_LIVE_SWEEP'] !== '0';
    const env = (k: string) => process.env[`FILELAYER_TEST_S3_${k}`];
    const parent = new S3Storage({ endpoint: env('ENDPOINT')!, bucket: env('BUCKET')!, region: env('REGION')!, accessKeyId: env('ACCESS_KEY_ID')!, secretAccessKey: env('SECRET_ACCESS_KEY')!, ...(env('SESSION_TOKEN') ? { sessionToken: env('SESSION_TOKEN')! } : {}), pathStyle: env('PATH_STYLE') !== 'false', prefix: env('PREFIX') ?? '' });
    const stale = (key: string) => { const started = parseInt(key.split('/')[1]?.split('-')[0] ?? '', 36); return Number.isFinite(started) && Date.now() - started > 3600_000; };
    let swept = 0;
    if (sweep) {
      for (const u of await parent.listOpenUploads('a1-battery/')) if (stale(u.key)) { await parent.abortMultipart(u.key, u.uploadId); swept += 1; }
      for (const k of await parent.listKeys('a1-battery/')) if (stale(k)) { await parent.delete(k); swept += 1; }
    }
    const everything = (await parent.listKeys('a1-battery/')).length + (await parent.listOpenUploads('a1-battery/')).length;
    if (sweep) console.log(`[a1-live] swept ${swept} left by earlier runs; under a1-battery/ now: ${everything} (runs still going, if any)`);
    else console.log(`[a1-live] not swept: under a1-battery/ now: ${everything} from other runs (still going, or stopped before their cleanup)`);
  }
  await localS3?.close();
  await db.close();
  await rm(dir, { recursive: true, force: true });
});

// ------------------------------------------------------------------ part one: the spec's examples

/** What the example's world needs before its request runs, and the ids it maps to real ones. */
type Fixture = (fl: FL, as: Who) => Promise<Record<string, string>>;
const EXAMPLE_IDS = { contract: 'file_01jdz3v8k5r3y8n0d6v7x1c2bf', logo: 'file_01jdz3v8k7t5a0q2f8x9z3e4dh', upload: 'upl_01jdz3v8k4q2x7m9c5t6w0b1ae', share: 'shr_01jdz3v8k6s4z9p1e7w8y2d3cg', secret: 'Jb2mQ0dY3n1c7Kx9T5vE8hR4wZ6aP0sUqL2gF1oNdXk' };
const contract = async (fl: FL, as: Who) => ({ [EXAMPLE_IDS.contract]: (await upload(fl, as, 'contract.pdf', bytesOf(48213))).id });
async function multipartThreeOfFive(fl: FL, as: Who): Promise<Record<string, string>> {
  const size = 37748736;
  const u = await call(fl, 'uploads.create', { as, body: { name: 'big.bin', size } });
  const bytes = bytesOf(size);
  for (const part of u.json.parts.filter((p: { partNumber: number }) => [1, 2, 4].includes(p.partNumber))) {
    const from = (part.partNumber - 1) * u.json.partSize;
    assert.equal((await sendBytes(fl, part.put, bytes.subarray(from, from + part.size))).status, 200);
  }
  return { [EXAMPLE_IDS.upload]: u.json.id, [EXAMPLE_IDS.contract]: u.json.fileId };
}
const FIXTURES: Record<string, Fixture> = {
  'uploads.create': async () => ({}),
  'uploads.get': multipartThreeOfFive,
  'uploads.signParts': multipartThreeOfFive,
  'uploads.complete': async (fl, as) => {
    const u = await call(fl, 'uploads.create', { as, body: { name: 'contract.pdf', size: 48213, contentType: 'application/pdf' } });
    assert.equal((await sendBytes(fl, u.json.put, bytesOf(48213))).status, 200);
    return { [EXAMPLE_IDS.upload]: u.json.id, [EXAMPLE_IDS.contract]: u.json.fileId };
  },
  'uploads.abort': async (fl, as) => ({ [EXAMPLE_IDS.upload]: (await call(fl, 'uploads.create', { as, body: { name: 'x', size: 3 } })).json.id }),
  'files.list': contract,
  'files.get': contract,
  'files.downloadUrl': contract,
  'files.content': contract,
  'files.delete': contract,
  'files.restore': async (fl, as) => {
    const ids = await contract(fl, as);
    assert.equal((await call(fl, 'files.delete', { as, path: { fileId: ids[EXAMPLE_IDS.contract]! } })).status, 204);
    return ids;
  },
  'files.setAccess': async (fl, as) => ({ [EXAMPLE_IDS.logo]: (await upload(fl, as, 'logo.png', bytesOf(12044), { contentType: 'image/png' })).id }),
  'public.content': async (fl, as) => {
    const id = (await upload(fl, as, 'logo.png', bytesOf(12044), { contentType: 'image/png', access: 'public' })).id;
    return { [EXAMPLE_IDS.logo]: id };
  },
  'shares.link': contract,
  'shares.list': contract,
  'shares.revoke': async (fl, as) => {
    const ids = await contract(fl, as);
    return { ...ids, [EXAMPLE_IDS.share]: (await link(fl, as, ids[EXAMPLE_IDS.contract]!)).id };
  },
  'links.content': async (fl, as) => {
    const ids = await contract(fl, as);
    return { ...ids, [EXAMPLE_IDS.secret]: (await link(fl, as, ids[EXAMPLE_IDS.contract]!)).secret };
  },
  // The reader is an admin (EXAMPLE_ROLES); user_9, a member, is refused the private contract twice,
  // so one page of one event has a next cursor.
  'audit.list': async (fl, as) => {
    const ids = await contract(fl, as);
    const nine: Who = { user: 'user_9', workspace: as.workspace };
    for (let i = 0; i < 2; i++) assert.equal((await call(fl, 'files.downloadUrl', { as: nine, path: { fileId: ids[EXAMPLE_IDS.contract]! }, body: {} })).status, 404);
    return ids;
  },
};
/** The role an example's caller needs, when member is not enough. */
const EXAMPLE_ROLES: Partial<Record<string, ActorContext['role']>> = { 'audit.list': 'admin' };

const VOLATILE_TIME = new Set(['createdAt', 'updatedAt', 'expiresAt', 'trashedAt', 'purgeAfter', 'at']);
const VOLATILE_URL = new Set(['url', 'publicUrl']);
// Values a run makes anew: an audit event's opaque id, its request id, a sealed cursor.
const VOLATILE_SHAPE: Record<string, RegExp> = { id: /^aud_[0-9a-hjkmnp-tv-z]{26}$/, requestId: /^req_/, nextCursor: /^c1\./ };
const ID = /^(file|upl|shr)_[0-9a-z]{26}$/;

/** The answer equals the example, up to what cannot be the same: times, signed URLs, and ids the example world did not fix. */
function sameAs(actual: unknown, example: unknown, map: Record<string, string>, at: string): void {
  if (Array.isArray(example)) {
    assert.ok(Array.isArray(actual), `${at}: not an array`);
    assert.equal(actual.length, example.length, `${at}: length`);
    example.forEach((e, i) => sameAs(actual[i], e, map, `${at}[${i}]`));
    return;
  }
  if (example && typeof example === 'object') {
    assert.ok(actual && typeof actual === 'object' && !Array.isArray(actual), `${at}: not an object`);
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(example).sort(), `${at}: keys`);
    for (const [k, e] of Object.entries(example)) {
      const a = (actual as Record<string, unknown>)[k];
      if (VOLATILE_TIME.has(k) && e !== null) assert.ok(typeof a === 'string' && !Number.isNaN(Date.parse(a)), `${at}.${k}: a time`);
      else if (VOLATILE_SHAPE[k] && typeof e === 'string' && (k !== 'id' || e.startsWith('aud_'))) assert.ok(typeof a === 'string' && VOLATILE_SHAPE[k]!.test(a), `${at}.${k}: ${a} is not of the shape ${VOLATILE_SHAPE[k]}`);
      else if (VOLATILE_URL.has(k)) assert.ok(typeof a === 'string' && URL.canParse(a), `${at}.${k}: a URL`);
      else sameAs(a, e, map, `${at}.${k}`);
    }
    return;
  }
  if (typeof example === 'string' && ID.test(example)) {
    if (map[example]) assert.equal(actual, map[example], `${at}: the id of the example's world`);
    else assert.ok(typeof actual === 'string' && actual.startsWith(example.split('_')[0]! + '_') && ID.test(actual), `${at}: an id of the same kind`);
    return;
  }
  assert.equal(actual, map[example as string] ?? example, `${at}`);
}

for (const [op, spec] of Object.entries(SPEC.operations)) {
  for (const ex of spec.examples) {
    test(`example ${op}: ${ex.name}`, async () => {
      const fl = instance({ allowPublic: true });
      if (!ROUTES[op as OperationName].handler) {
        // Operations the mounted handler does not serve (Managed-only, server-only) answer 404 there.
        const a = await call(fl, op as OperationName, { path: ex.request.path ?? {}, body: ex.request.body ?? {}, as: team().ana });
        assert.equal(a.status, 404);
        return;
      }
      const t = team();
      const as: Who = { user: 'user_ana', workspace: t.ws, ...(EXAMPLE_ROLES[op] !== undefined ? { role: EXAMPLE_ROLES[op] } : {}) };
      const map: Record<string, string> = { ...(await FIXTURES[op]!(fl, as)), org_acme: t.ws };
      const sub = (o: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, typeof v === 'string' ? map[v] ?? v : v]));
      const a = await call(fl, op as OperationName, { path: sub(ex.request.path) as Record<string, string>, query: sub(ex.request.query), body: sub(ex.request.body), as });
      const r = ROUTES[op as OperationName];
      if (Array.isArray(r.success)) {
        // A byte route: the example shows a redirect; a store that cannot sign answers the bytes. Both are success statuses of the spec.
        assert.ok((r.success as readonly number[]).includes(a.status), `${a.status}`);
        assert.ok(a.bytes.length > 0);
        return;
      }
      assert.equal(a.status, ex.response.status, JSON.stringify(a.json));
      if (ex.response.body !== undefined) sameAs(a.json, ex.response.body, map, op);
      else assert.equal(a.bytes.length, 0);
    });
  }
}

// ------------------------------------------------------------------ part two: the rules

test('isolation: a file of another workspace is not found, with the same body as a file that does not exist', async () => {
  const fl = instance({ allowPublic: true });
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(100), { access: 'workspace' });
  const ghost = 'file_' + '0'.repeat(26);
  const strip = (j: any) => ({ ...j.error, requestId: undefined });
  for (const fileId of [f.id, ghost]) {
    for (const [op, body] of [['files.get', undefined], ['files.content', undefined], ['files.downloadUrl', {}], ['files.delete', undefined], ['files.restore', undefined],
      ['files.setAccess', { access: 'public' }], ['shares.link', {}], ['shares.list', undefined]] as const) {
      const a = await call(fl, op, { as: t.out, path: { fileId }, body });
      assert.equal(a.status, 404, `${op} on ${fileId}`);
      assert.deepEqual(strip(a.json), strip({ error: { code: 'not_found', message: ERRORS.not_found.meaning, fix: ERRORS.not_found.fix } }));
    }
  }
  const list = await call(fl, 'files.list', { as: t.out });
  assert.deepEqual(list.json.files, []);
  // The same external workspace name in another project cannot exist here; a second workspace that reuses a user's name sees nothing either.
  const sameUser = await call(fl, 'files.list', { as: { user: t.ana.user, workspace: t.out.workspace } });
  assert.deepEqual(sameUser.json.files, []);
  // Uploads and shares are workspace-scoped too.
  const u = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'b', size: 1 } });
  for (const op of ['uploads.get', 'uploads.complete', 'uploads.abort'] as const) assert.equal((await call(fl, op, { as: t.out, path: { uploadId: u.json.id } })).status, 404, op);
  assert.equal((await call(fl, 'uploads.signParts', { as: t.out, path: { uploadId: u.json.id }, body: { partNumbers: [1] } })).status, 404);
  const s = await link(fl, t.ana, f.id);
  assert.equal((await call(fl, 'shares.revoke', { as: t.out, path: { shareId: s.id } })).status, 404);
  assert.equal((await call(fl, 'links.content', { path: { secret: s.secret } })).status, 200);
});

test('isolation: a signed-in user who is not a member sees nothing, and the refusal is recorded', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(10), { access: 'workspace' });
  const gone: Who = { ...t.ben, role: null };
  assert.equal((await call(fl, 'files.list', { as: gone })).status, 404);
  assert.equal((await call(fl, 'files.get', { as: gone, path: { fileId: f.id } })).status, 404);
  assert.equal((await call(fl, 'uploads.create', { as: gone, body: { name: 'x', size: 1 } })).status, 404);
  assert.equal(await auditCount('file.get', 'deny', t.ben.user), 1);
  assert.equal(await auditCount('file.list', 'deny', t.ben.user), 1);
  // Membership follows what the app asserts: back as a member, the file is visible again.
  assert.equal((await call(fl, 'files.get', { as: t.ben, path: { fileId: f.id } })).status, 200);
});

test('roles: a viewer reads but does not upload, trash or share', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(10), { access: 'workspace' });
  assert.equal((await call(fl, 'files.get', { as: t.vic, path: { fileId: f.id } })).status, 200);
  const up = await call(fl, 'uploads.create', { as: t.vic, body: { name: 'x', size: 1 } });
  assert.equal(up.status, 403);
  assert.equal(up.json.error.details.reason, 'role_too_low');
  const del = await call(fl, 'files.delete', { as: t.vic, path: { fileId: f.id } });
  assert.equal(del.status, 403);
  assert.equal(del.json.error.details.reason, 'role_too_low');
  assert.equal((await call(fl, 'shares.link', { as: t.vic, path: { fileId: f.id }, body: {} })).status, 403);
});

test('roles: a member sees workspace files and not others\' private ones, and acts only on their own', async () => {
  const fl = instance();
  const t = team();
  const shared = await upload(fl, t.ana, 'shared.pdf', bytesOf(10), { access: 'workspace' });
  const mine = await upload(fl, t.ana, 'mine.pdf', bytesOf(10));
  assert.equal((await call(fl, 'files.get', { as: t.ben, path: { fileId: mine.id } })).status, 404);
  const listed = await call(fl, 'files.list', { as: t.ben });
  assert.deepEqual(listed.json.files.map((f: { id: string }) => f.id), [shared.id]);
  const del = await call(fl, 'files.delete', { as: t.ben, path: { fileId: shared.id } });
  assert.equal(del.status, 403);
  assert.equal(del.json.error.details.reason, 'not_owner');
  assert.equal((await call(fl, 'files.setAccess', { as: t.ben, path: { fileId: shared.id }, body: { access: 'private' } })).status, 403);
  assert.equal((await call(fl, 'shares.link', { as: t.ben, path: { fileId: shared.id }, body: {} })).status, 403);
  // linkSharing members lets any non-viewer link a workspace file, never a private one.
  const open = instance({ linkSharing: 'members' });
  assert.equal((await call(open, 'shares.link', { as: t.ben, path: { fileId: shared.id }, body: {} })).status, 201);
  assert.equal((await call(open, 'shares.link', { as: t.vic, path: { fileId: shared.id }, body: {} })).status, 403);
});

test('roles: admins act on files they see, and see private ones only when adminPrivateAccess is read', async () => {
  const fl = instance();
  const t = team();
  const shared = await upload(fl, t.ana, 'shared.pdf', bytesOf(10), { access: 'workspace' });
  const priv = await upload(fl, t.ana, 'priv.pdf', bytesOf(10));
  assert.equal((await call(fl, 'files.get', { as: t.ada, path: { fileId: priv.id } })).status, 404);
  assert.equal((await call(instance({ adminPrivateAccess: 'read' }), 'files.get', { as: t.ada, path: { fileId: priv.id } })).status, 200);
  assert.equal((await call(fl, 'files.delete', { as: t.ada, path: { fileId: shared.id } })).status, 204);
  assert.equal((await call(fl, 'files.restore', { as: t.ada, path: { fileId: shared.id } })).status, 200);
});

test('the actor comes from resolveActor only', async () => {
  const fl = instance();
  const t = team();
  assert.equal((await call(fl, 'files.list', {})).status, 401);
  const h = await call(fl, 'files.list', { as: t.ana, headers: { 'filelayer-workspace': t.out.workspace } });
  assert.equal(h.status, 400);
  assert.equal(h.json.error.param, 'filelayer-workspace');
  const b = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'x', size: 1, actor: t.out } });
  assert.equal(b.status, 400);
  assert.equal(b.json.error.param, 'body.actor');
});

test('links: the download limit, HEAD, revocation and the trash', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(1000));
  const s = await link(fl, t.ana, f.id, { maxDownloads: 2 });
  assert.equal(s.json.url, `${APP}/api/filelayer/l/${s.secret}`);
  assert.equal((await call(fl, 'links.content', { path: { secret: s.secret }, method: 'HEAD' })).status, 200);
  const first = await call(fl, 'links.content', { path: { secret: s.secret } });
  assert.equal(first.status, 200);
  assert.deepEqual(first.bytes, bytesOf(1000));
  assert.equal((await call(fl, 'links.content', { path: { secret: s.secret } })).status, 200);
  const used = await call(fl, 'links.content', { path: { secret: s.secret } });
  assert.equal(used.status, 404);
  const listed = await call(fl, 'shares.list', { as: t.ana, path: { fileId: f.id } });
  assert.equal(listed.json.shares[0].downloadCount, 2);
  assert.equal(listed.json.shares[0].active, false);
  assert.ok(!('url' in listed.json.shares[0]));

  const r = await link(fl, t.ana, f.id);
  assert.equal((await call(fl, 'shares.revoke', { as: t.ana, path: { shareId: r.id } })).status, 204);
  const revoked = await call(fl, 'links.content', { path: { secret: r.secret } });
  const unknown = await call(fl, 'links.content', { path: { secret: 'x'.repeat(43) } });
  assert.equal(revoked.status, 404);
  assert.deepEqual({ ...revoked.json.error, requestId: 0 }, { ...unknown.json.error, requestId: 0 });

  const k = await link(fl, t.ana, f.id);
  assert.equal((await call(fl, 'files.delete', { as: t.ana, path: { fileId: f.id } })).status, 204);
  assert.equal((await call(fl, 'links.content', { path: { secret: k.secret } })).status, 404);
  assert.equal((await call(fl, 'files.restore', { as: t.ana, path: { fileId: f.id } })).status, 200);
  assert.equal((await call(fl, 'links.content', { path: { secret: k.secret } })).status, 404, 'restoring brings the file back, not its links');
});

test('links: two requests cannot both take the last download', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(10));
  const s = await link(fl, t.ana, f.id, { maxDownloads: 1 });
  // Over the network, many at once: a real race. In process, a few are enough.
  const many = LOCAL ? 6 : 50;
  const answers = await Promise.all(Array.from({ length: many }, () => call(fl, 'links.content', { path: { secret: s.secret } })));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, ...Array(many - 1).fill(404)]);
});

test('links: lifetimes are bounded by linkLifetimeMax', async () => {
  const fl = instance({ linkLifetimeMax: '7d' });
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(10));
  const long = await call(fl, 'shares.link', { as: t.ana, path: { fileId: f.id }, body: { expiresIn: '8d' } });
  assert.equal(long.status, 400);
  assert.equal(long.json.error.param, 'body.expiresIn');
  const s = await link(fl, t.ana, f.id, { expiresIn: '1h' });
  assert.ok(Math.abs(Date.parse(s.json.expiresAt) - Date.now() - 3600_000) < 60_000);
});

test('public files: opt-in, a stable URL, taken back on the next request, never active content inline', async () => {
  const off = instance();
  const t = team();
  const f = await upload(off, t.ana, 'logo.svg', bytesOf(50), { contentType: 'image/svg+xml' });
  assert.equal((await call(off, 'files.setAccess', { as: t.ana, path: { fileId: f.id }, body: { access: 'public' } })).status, 403);
  assert.equal((await call(off, 'uploads.create', { as: t.ana, body: { name: 'x', size: 1, access: 'public' } })).json.error.code, 'public_access_disabled');

  const fl = instance({ allowPublic: true });
  const pub = await call(fl, 'files.setAccess', { as: t.ana, path: { fileId: f.id }, body: { access: 'public' } });
  assert.equal(pub.json.publicUrl, `${APP}/api/filelayer/p/${f.id}/logo.svg`);
  const served = await call(fl, 'public.content', { path: { fileId: f.id, name: 'anything' } });
  assert.equal(served.status, 200);
  assert.match(served.headers.get('content-disposition')!, /^attachment/);
  // Through the handler the answer also carries nosniff and a sandbox; a store's signed URL carries the disposition.
  if (!S3) assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await call(fl, 'files.get', { as: t.ben, path: { fileId: f.id } })).status, 200, 'public implies readable by the workspace');
  assert.equal((await call(fl, 'files.setAccess', { as: t.ana, path: { fileId: f.id }, body: { access: 'private' } })).json.publicUrl, undefined);
  assert.equal((await call(fl, 'public.content', { path: { fileId: f.id, name: 'logo.svg' } })).status, 404);
});

test('content types: one spelling at upload; inline only from an allow list, in /p and download-url (F1)', async () => {
  const fl = instance({ allowPublic: true });
  const t = team();
  // Refused at upload: whitespace before the type, or a parameter other than charset.
  for (const bad of [' text/html', '\ttext/html', 'text/html ', 'text/html; foo=bar', 'text/plain; charset=utf-8; x=1', 'text', 'text/', '/html']) {
    const r = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'x', size: 1, contentType: bad } });
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.json.error.code, 'invalid_argument');
    assert.equal(r.json.error.param, 'body.contentType');
  }
  // Stored in one spelling.
  const plain = await upload(fl, t.ana, 'notes.txt', bytesOf(10), { contentType: 'Text/Plain;Charset=UTF-8' });
  assert.equal(plain.contentType, 'text/plain; charset=utf-8');

  const fetchAny = (u: string) => (u.startsWith(APP) ? fl.handlers.fetch(new Request(u)) : fetch(u));
  const shown = async (fileId: string, name: string): Promise<[string, string]> => {
    assert.equal((await call(fl, 'files.setAccess', { as: t.ana, path: { fileId }, body: { access: 'public' } })).status, 200);
    const pub = await call(fl, 'public.content', { path: { fileId, name } });
    assert.equal(pub.status, 200);
    const url = await call(fl, 'files.downloadUrl', { as: t.ana, path: { fileId }, body: { disposition: 'inline' } });
    const got = await fetchAny(url.json.url);
    assert.equal(got.status, 200);
    await got.arrayBuffer();
    return [pub.headers.get('content-disposition')!.split(';')[0]!, got.headers.get('content-disposition')!.split(';')[0]!];
  };
  for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'video/mp4', 'audio/mpeg', 'application/pdf', 'text/plain; charset=utf-8']) {
    const f = await upload(fl, t.ana, 'shown', bytesOf(10), { contentType: type });
    assert.deepEqual(await shown(f.id, 'shown'), ['inline', 'inline'], type);
  }
  for (const type of ['application/rss+xml', 'application/atom+xml', 'text/xsl', 'text/html', 'image/svg+xml', 'text/plain', 'text/plain; charset=iso-8859-1', 'application/octet-stream']) {
    const f = await upload(fl, t.ana, 'feed', bytesOf(10), { contentType: type });
    assert.deepEqual(await shown(f.id, 'feed'), ['attachment', 'attachment'], type);
  }
  // A type stored before this check (a leading space or tab) is never shown inline either.
  // Needs the database (a stored type no upload can write now): in process only.
  for (const stored of LOCAL ? [' text/html', '\ttext/html'] : []) {
    const f = await upload(fl, t.ana, 'old', bytesOf(10), { contentType: 'image/png' });
    await db.query('UPDATE filelayer.file_version SET content_type = $2 WHERE file_id = $1', [decodeId('file', f.id, 'fileId'), stored]);
    assert.deepEqual(await shown(f.id, 'old'), ['attachment', 'attachment'], JSON.stringify(stored));
  }
});

test('delivery: ranges, and an inline image', async () => {
  const fl = instance({ allowPublic: true });
  const t = team();
  const f = await upload(fl, t.ana, 'p.png', bytesOf(1000), { contentType: 'image/png' });
  const part = await call(fl, 'files.content', { as: t.ana, path: { fileId: f.id }, headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 10-19/1000');
  assert.deepEqual(part.bytes, bytesOf(1000).subarray(10, 20));
  const tail = await call(fl, 'files.content', { as: t.ana, path: { fileId: f.id }, headers: { range: 'bytes=-5' } });
  assert.deepEqual(tail.bytes, bytesOf(1000).subarray(995));
  if (!S3) {
    // If-Range with a validator that cannot match (Filelayer sends none): the whole file, 200, also
    // by link. With S3 the redirect goes to the store, which answers If-Range itself.
    for (const ifRange of ['"nope"', 'Thu, 01 Jan 1970 00:00:00 GMT']) {
      const whole = await call(fl, 'files.content', { as: t.ana, path: { fileId: f.id }, headers: { range: 'bytes=10-19', 'if-range': ifRange } });
      assert.equal(whole.status, 200, ifRange);
      assert.equal(whole.headers.get('content-range'), null);
      assert.deepEqual(whole.bytes, bytesOf(1000));
    }
    const link = await call(fl, 'shares.link', { as: t.ana, path: { fileId: f.id }, body: {} });
    const viaLink = await fl.handlers.fetch(new Request(link.json.url, { headers: { range: 'bytes=0-4', 'if-range': '"nope"' } }));
    assert.equal(viaLink.status, 200);
    assert.equal((await viaLink.arrayBuffer()).byteLength, 1000);
  }
  const bad = await call(fl, 'files.content', { as: t.ana, path: { fileId: f.id }, headers: { range: 'bytes=5000-' } });
  assert.equal(bad.status, 416);
  if (!S3) assert.equal(bad.headers.get('content-range'), 'bytes */1000');
  const inline = await call(fl, 'files.content', { as: t.ana, path: { fileId: f.id }, query: { disposition: 'inline' } });
  assert.match(inline.headers.get('content-disposition')!, /^inline/);
  const url = await call(fl, 'files.downloadUrl', { as: t.ana, path: { fileId: f.id }, body: {} });
  const fetchAny = (u: string) => (u.startsWith(APP) ? fl.handlers.fetch(new Request(u)) : fetch(u));
  const got = await fetchAny(url.json.url);
  assert.equal(got.status, 200);
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), bytesOf(1000));
  if (S3) {
    // The store refuses a signed URL with any part of its signature changed.
    const sig = /X-Amz-Signature=([0-9a-f]+)/.exec(url.json.url)![1]!;
    for (const at of [0, 31, 63]) {
      const forged = await fetch(url.json.url.replace(sig, sig.slice(0, at) + (sig[at] === '0' ? '1' : '0') + sig.slice(at + 1)));
      assert.equal(forged.status, 403, `signature changed at ${at}`);
    }
    return;
  }
  // Every other spelling of the signature is refused, including the last character, whose spare bits base64url ignores.
  const token = url.json.url.split('/_get/')[1] as string;
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  for (const at of [0, token.indexOf('.') - 1, token.indexOf('.') + 1, token.length - 1]) {
    const v = B64.indexOf(token[at]!);
    // The three characters that differ from it only in the low two bits: the spare bits of a last character.
    for (const c of [B64[v ^ 1]!, B64[v ^ 2]!, B64[v ^ 3]!]) {
      const forged = await fetchAny(url.json.url.replace(token, token.slice(0, at) + c + token.slice(at + 1)));
      assert.equal(forged.status, 404, `changed at ${at} to ${c}`);
    }
  }
});

test('uploads: what storage holds decides, never what the client claims', async () => {
  const fl = instance();
  const t = team();
  const u = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'a', size: 100 } });
  const early = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
  assert.equal(early.status, 409);
  assert.equal(early.json.error.code, 'upload_incomplete');
  // The handler answers 409; a store refuses the size it did not sign with 403.
  const refused = S3 ? 403 : 409;
  assert.equal((await sendBytes(fl, u.json.put, bytesOf(99))).status, refused, 'fewer bytes than declared');
  assert.equal((await sendBytes(fl, u.json.put, bytesOf(101))).status, refused, 'more bytes than declared');
  assert.equal((await call(fl, 'files.get', { as: t.ana, path: { fileId: u.json.fileId } })).status, 404, 'not readable before complete');
  if (!S3) {
    // An object of the wrong size at the upload's key (written around the handler): complete reads it and refuses.
    await backstage.putObject(await backstage.storageKey(t.ws, 'a'), bytesOf(50));
    const short = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
    assert.equal(short.json.error.code, 'upload_size_mismatch');
    assert.deepEqual(short.json.error.details, { declared: 100, received: 50 });
  } else if (!MANAGED) {
    // An object at the key does not count: only the part the store recorded under this upload does.
    // (Not in Managed: writing to the key needs the bucket's own credentials, NOT_IN_MANAGED.)
    await backstage.putObject(await backstage.storageKey(t.ws, 'a'), bytesOf(100));
    const stillMissing = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
    assert.equal(stillMissing.json.error.code, 'upload_incomplete');
  }
  assert.equal((await sendBytes(fl, u.json.put, bytesOf(100))).status, 200);
  const done = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
  assert.equal(done.status, 200);
  const again = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
  assert.deepEqual(again.json, done.json, 'completing a completed upload returns the same file');
  assert.equal((await call(fl, 'uploads.abort', { as: t.ana, path: { uploadId: u.json.id } })).json.error.code, 'upload_closed');
  // Through the handler 409; on a store the upload no longer exists (404), so the URL cannot replace the bytes.
  assert.equal((await sendBytes(fl, u.json.put, bytesOf(100))).status, S3 ? 404 : 409, 'a closed upload takes no more bytes');
  // Another member cannot finish someone else's upload.
  const v = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'b', size: 1 } });
  assert.equal((await call(fl, 'uploads.complete', { as: t.ben, path: { uploadId: v.json.id } })).status, 404);
  // An aborted upload never appears.
  assert.equal((await call(fl, 'uploads.abort', { as: t.ana, path: { uploadId: v.json.id } })).status, 204);
  assert.equal((await call(fl, 'files.list', { as: t.ana })).json.files.length, 1);
});

test('uploads: multipart, resumed', async () => {
  const fl = instance({ multipartThresholdBytes: 5 * 1024 * 1024 });
  const t = team();
  const bytes = bytesOf(9 * 1024 * 1024, 3);
  const u = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'big.bin', size: bytes.length } });
  assert.equal(u.json.strategy, 'multipart');
  assert.equal(u.json.partCount, 2);
  const [p1] = u.json.parts;
  assert.equal((await sendBytes(fl, p1.put, bytes.subarray(0, p1.size))).status, 200);
  const state = await call(fl, 'uploads.get', { as: t.ana, path: { uploadId: u.json.id } });
  assert.deepEqual(state.json.received, [1]);
  const missing = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
  assert.deepEqual(missing.json.error.details.missingParts, [2]);
  const signed = await call(fl, 'uploads.signParts', { as: t.ana, path: { uploadId: u.json.id }, body: { partNumbers: [2] } });
  assert.equal((await sendBytes(fl, signed.json.parts[0].put, bytes.subarray(p1.size))).status, 200);
  const done = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } });
  assert.equal(done.json.size, bytes.length);
  const got = await call(fl, 'files.content', { as: t.ana, path: { fileId: done.json.id } });
  assert.deepEqual(got.bytes, bytes);
});

test('uploads: settings are enforced at create, and idempotency keys replay or refuse', async () => {
  const fl = instance({ maxUploadBytes: 1000, allowedContentTypes: ['image/*', 'application/pdf'] });
  const t = team();
  const big = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'a', size: 1001, contentType: 'application/pdf' } });
  assert.equal(big.json.error.code, 'payload_too_large');
  assert.equal(big.json.error.details.limit, 1000);
  assert.equal((await call(fl, 'uploads.create', { as: t.ana, body: { name: 'a', size: 1, contentType: 'text/html' } })).json.error.code, 'unsupported_media_type');
  assert.equal((await call(fl, 'uploads.create', { as: t.ana, body: { name: 'a', size: 1, contentType: 'image/png' } })).status, 201);
  const key = { 'idempotency-key': `k-${n}` };
  const a = await call(fl, 'uploads.create', { as: t.ana, headers: key, body: { name: 'a', size: 1, contentType: 'image/png' } });
  const b = await call(fl, 'uploads.create', { as: t.ana, headers: key, body: { name: 'a', size: 1, contentType: 'image/png' } });
  assert.equal(b.json.id, a.json.id);
  const c = await call(fl, 'uploads.create', { as: t.ana, headers: key, body: { name: 'other', size: 1, contentType: 'image/png' } });
  assert.equal(c.json.error.code, 'idempotency_key_reused');
  const bad = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'a', size: 1, colour: 'red' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.param, 'body.colour');
});

test('trash: out of the list, into the trash list, restorable; retention holds', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(10));
  assert.equal((await call(fl, 'files.delete', { as: t.ana, path: { fileId: f.id } })).status, 204);
  assert.equal((await call(fl, 'files.list', { as: t.ana })).json.files.length, 0);
  assert.equal((await call(fl, 'files.get', { as: t.ana, path: { fileId: f.id } })).status, 404);
  const trash = await call(fl, 'files.list', { as: t.ana, query: { state: 'trashed' } });
  assert.equal(trash.json.files[0].state, 'trashed');
  assert.ok(trash.json.files[0].purgeAfter);
  assert.equal((await call(fl, 'files.delete', { as: t.ana, path: { fileId: f.id } })).status, 404, 'trashing twice');
  assert.equal((await call(fl, 'files.restore', { as: t.ana, path: { fileId: f.id } })).json.state, 'ready');

  // A retention hold is set in the database, not through the API: not in Managed (NOT_IN_MANAGED).
  if (!MANAGED) {
    const held = await upload(fl, t.ana, 'held.pdf', bytesOf(10));
    const raw = held.id.slice(5);
    await backstage.holdWorkspace(t.ws);
    const refused = await call(fl, 'files.delete', { as: t.ana, path: { fileId: held.id } });
    assert.equal(refused.json.error.code, 'retention_hold', raw);
  }
});

test('lists: pages and cursors', async () => {
  const fl = instance();
  const t = team();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await upload(fl, t.ana, `f${i}.pdf`, bytesOf(5))).id);
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await call(fl, 'files.list', { as: t.ana, query: { limit: 2, ...(cursor ? { cursor } : {}) } });
    seen.push(...page.json.files.map((f: { id: string }) => f.id));
    cursor = page.json.nextCursor ?? undefined;
  } while (cursor);
  assert.deepEqual(seen, [...ids].reverse(), 'newest first, each once');
  assert.equal((await call(fl, 'files.list', { as: t.ana, query: { cursor: 'not-a-cursor' } })).json.error.code, 'bad_cursor');
  assert.equal((await call(fl, 'files.list', { as: t.ana, query: { limit: 0 } })).status, 400);
});

test('uploads: a name with NUL, a control character or a lone surrogate is refused before anything is written', async () => {
  const fl = instance();
  const t = team();
  const openBefore = localS3 ? localS3.uploads.size : 0;
  // The last is a lone (unpaired) surrogate: malformed text the name pattern alone does not catch,
  // and it must be a named invalid_argument (body.name), never a 500 (N244).
  for (const name of ['a\u0000b.pdf', 'a\u0007b.pdf', 'a/b.pdf', 'a\ud800b.pdf']) {
    const a = await call(fl, 'uploads.create', { as: t.ana, body: { name, size: 10 } });
    assert.equal(a.status, 400, JSON.stringify(name));
    assert.equal(a.json.error.param, 'body.name');
  }
  // A lone surrogate in a metadata KEY (not just a value) is the same named invalid_argument, never a
  // 500: the key is encoded on the way to the store, where the schema's value pattern cannot see it (N259).
  const key = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'ok.pdf', size: 10, metadata: { 'a\ud800b': 'v' } } });
  assert.equal(key.status, 400, 'a metadata key with a lone surrogate is refused');
  assert.equal(key.json.error.code, 'invalid_argument');
  assert.ok(String(key.json.error.param).startsWith('body.metadata.'), key.json.error.param);
  assert.equal((await call(fl, 'files.list', { as: t.ana })).json.files.length, 0);
  if (localS3) assert.equal(localS3.uploads.size, openBefore, 'no upload was opened in the store');
});

// alpha.7: invisible formatting characters that can make a name display as another are refused, as a
// slash or a control is (06, 27 Dec: the ranges it signs, joiners and variation selectors allowed). Each
// range is tried at both ends; a name already stored with one of them still lists and downloads.
const REFUSED_FORMAT = [
  ['U+202E, the example', 'invoice\u202efdp.exe'],
  ['U+061C', 'a\u061cb.pdf'], ['U+200B', 'a\u200bb.pdf'], ['U+200E', 'a\u200eb.pdf'], ['U+200F', 'a\u200fb.pdf'],
  ['U+202A', 'a\u202ab.pdf'], ['U+202D', 'a\u202db.pdf'], ['U+2060', 'a\u2060b.pdf'], ['U+2064', 'a\u2064b.pdf'],
  ['U+2066', 'a\u2066b.pdf'], ['U+2069', 'a\u2069b.pdf'], ['U+FEFF', '\ufeffa.pdf'], ['U+FFF9', 'a\ufff9b.pdf'], ['U+FFFB', 'a\ufffbb.pdf'],
  ['U+E0001, a tag outside the BMP', 'a\u{e0001}b.pdf'], ['U+E007F', 'flag\u{e007f}.png'],
] as const;
const ALLOWED_NAMES = [
  ['Persian with U+200C', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645.pdf'],
  ['a family emoji with U+200D', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}.png'],
  ['an emoji with U+FE0F', '\u2764\ufe0f.txt'],
  ['accents', 'Caf\u00e9 r\u00e9sum\u00e9.pdf'], ['CJK', '\u5831\u544a\u66f8.pdf'],
  ['Arabic', '\u062a\u0642\u0631\u064a\u0631.pdf'], ['Hebrew', '\u05d3\u05d5\u05d7.pdf'],
  ['a soft hyphen', 'co\u00adop.pdf'], ['U+180E', 'a\u180eb.pdf'], ['U+2065, unassigned between two ranges', 'a\u2065b.pdf'],
] as const;

test('uploads: a name with an invisible formatting character is refused before anything is written; joiners and emoji are not', async () => {
  const fl = instance();
  const t = team();
  const openBefore = localS3 ? localS3.uploads.size : 0;
  for (const [what, name] of REFUSED_FORMAT) {
    const a = await call(fl, 'uploads.create', { as: t.ana, body: { name, size: 10 } });
    assert.equal(a.status, 400, `${what} is refused`);
    assert.equal(a.json.error.code, 'invalid_argument', what);
    assert.equal(a.json.error.param, 'body.name', what);
  }
  assert.equal((await call(fl, 'files.list', { as: t.ana })).json.files.length, 0);
  if (localS3) assert.equal(localS3.uploads.size, openBefore, 'no upload was opened in the store');
  // An Upload carries no name, so each allowed name is uploaded to the end and read back as STORED:
  // a server that dropped the joiners on the way in would pass a check on the create answer alone.
  for (const [what, name] of ALLOWED_NAMES) {
    const a = await call(fl, 'uploads.create', { as: t.ana, body: { name, size: 10 } });
    assert.equal(a.status, 201, `${what} is accepted (${JSON.stringify(a.json.error ?? null)})`);
    const f = await upload(fl, t.ana, name, bytesOf(10));
    const got = await call(fl, 'files.get', { as: t.ana, path: { fileId: f.id } });
    assert.equal(got.status, 200, what);
    assert.equal(got.json.name, name, `${what} is stored as sent`);
  }
  const listed = (await call(fl, 'files.list', { as: t.ana })).json.files.map((x: { name: string }) => x.name).sort();
  assert.deepEqual(listed, ALLOWED_NAMES.map(([, name]) => name).sort(), 'every allowed name lists as sent');
});

test('a file stored before alpha.7 with a name the pattern now refuses still lists, reads and downloads', { skip: !LOCAL }, async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'before.pdf', bytesOf(64));
  const old = 'invoice\u202efdp.exe';
  await db.query('UPDATE filelayer.file SET name = $1 WHERE id = $2', [old, decodeId('file', f.id, 'fileId')]);
  const listed = (await call(fl, 'files.list', { as: t.ana })).json.files.find((x: { id: string }) => x.id === f.id);
  assert.equal(listed?.name, old, 'listed with its stored name');
  const got = await call(fl, 'files.get', { as: t.ana, path: { fileId: f.id } });
  assert.equal(got.status, 200); assert.equal(got.json.name, old);
  const url = await call(fl, 'files.downloadUrl', { as: t.ana, path: { fileId: f.id }, body: {} });
  assert.equal(url.status, 200, 'a download URL is issued');
});

test('the role is never assumed: an actor without one is refused', { skip: Boolean(REMOTE) }, async () => {
  // The integration this exists for: an app that takes the workspace from the URL and leaves the role out.
  const fromUrl = make({}, ((request: Request) => ({ user: 'mallory', workspace: new URL(request.url).searchParams.get('ws') ?? 'none' })) as never);
  const t = team();
  const fl = instance();
  await upload(fl, t.ana, 'a.pdf', bytesOf(10), { access: 'workspace' });
  const answer = await fromUrl.handlers.fetch(new Request(`${APP}/api/filelayer/files?ws=${t.ws}`));
  assert.equal(answer.status, 500);
  const body = (await answer.json()) as { error: { code: string; fix: string } };
  assert.equal(body.error.code, 'actor_role_missing');
  assert.equal(body.error.fix, ERRORS.actor_role_missing.fix);
  assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
  // From the SDK, the same omission is the same code.
  await assert.rejects(fl.files.list({ actor: { user: t.ana.user, workspace: t.ws } } as never), (e: { code?: string }) => e.code === 'actor_role_missing');
  // A role that is there but wrong is an invalid argument naming the field.
  await assert.rejects(fl.files.list({ actor: { user: t.ana.user, workspace: t.ws, role: 'boss' } } as never), (e: { code?: string; param?: string }) => e.code === 'invalid_argument' && e.param === 'actor.role');
  // A lone (unpaired) surrogate in an actor id is malformed text the AppId pattern misses (it is no
  // control character); it could fold two distinct users or workspaces into one and leak a private
  // file, so it is invalid_argument, the field named, the value in neither message nor logs. This
  // is the self-hosted path; managed.test.ts covers the same on the Managed path (N244).
  for (const [param, actor] of [
    ['actor.user', { user: 'a\ud800b', workspace: t.ws, role: 'member' }],
    ['actor.workspace', { user: t.ana.user, workspace: 'w\udc00', role: 'member' }],
  ] as const) {
    await assert.rejects(
      fl.files.list({ actor } as never),
      (e: { code?: string; param?: string; message?: string }) => e.code === 'invalid_argument' && e.param === param && !/[\ud800-\udfff]/.test(e.message ?? ''),
      param,
    );
  }
});

test('jobs: trashed bytes are removed after purgeAfter, expired uploads are closed, orphans aborted', { skip: REMOTE ? true : MANAGED ? 'Managed: the service runs the jobs, not the app; needs the database' : false }, async () => {
  const fl = instance({ allowPublic: true });
  const t = team();
  const wsId = async () => (await db.query<{ id: string }>('SELECT id FROM filelayer.workspace WHERE external_id = $1', [t.ws])).rows[0]!.id;

  // A trashed public file with a link, past its purgeAfter.
  const f = await upload(fl, t.ana, 'old.pdf', bytesOf(64), { access: 'public' });
  const s = await link(fl, t.ana, f.id);
  const key = await backstage.storageKey(t.ws, 'old.pdf');
  assert.ok(await storage.head(key));
  assert.equal((await call(fl, 'files.delete', { as: t.ana, path: { fileId: f.id } })).status, 204);
  await db.query(`UPDATE filelayer.file SET purge_after = now() - interval '1 second' WHERE workspace_id = $1 AND name = 'old.pdf'`, [await wsId()]);

  // An upload that expired open, with its bytes already in the store.
  const u = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'late.bin', size: 32 } });
  assert.equal((await sendBytes(fl, u.json.put, bytesOf(32))).status, 200);
  const lateKey = await backstage.storageKey(t.ws, 'late.bin');
  await db.query(`UPDATE filelayer.upload_session SET expires_at = now() - interval '1 second' WHERE workspace_id = $1 AND file_id = (SELECT id FROM filelayer.file WHERE workspace_id = $1 AND name = 'late.bin')`, [await wsId()]);

  // A store upload with nothing behind it.
  // On a signing store (the local S3, or R2 in the live run) the store's own list of open uploads is the witness.
  const signing = S3 ? (storage as S3Storage) : null;
  // Uploads are told apart by key: R2 lists an upload under a different id than the one its create returned (seen in CI).
  const openKeys = async () => new Set((await signing!.listOpenUploads()).map((x) => x.key));
  // R2 lists a new multipart upload only after a moment (seen in CI): wait for the listing to agree.
  const settle = async (want: (keys: Set<string>) => boolean) => {
    for (let i = 0; i < 20; i++) { const keys = await openKeys(); if (want(keys)) return keys; await new Promise((r) => setTimeout(r, 500)); }
    return openKeys();
  };
  // An orphan that holds bytes (one part), which is the one that costs storage.
  const orphanKey = `w/${await wsId()}/f/orphan/v/orphan`;
  const orphan = signing ? await signing.createMultipart(orphanKey, 'text/plain') : null;
  if (signing) {
    const part = signing.signPart(orphanKey, orphan!, 1, 5, 60);
    const res = await fetch(part.url, { method: 'PUT', body: new TextEncoder().encode('bytes') });
    assert.equal(res.status, 200, 'a part of the orphan upload');
  }

  // The default orphan age is a day: this run does the purge and the expiry, and leaves the orphan.
  const first = await fl.jobs.run();
  assert.ok(first.purged >= 1 && first.expired >= 1 && first.orphans === 0, JSON.stringify(first));
  if (signing) {
    const seen = await settle((keys) => keys.has(orphanKey));
    // On failure, say what the store did list, to tell a listing delay from two spellings of one id.
    const listed = (await signing.listOpenUploads()).map((u) => `${u.key} ${u.uploadId.slice(0, 24)}`).join('; ');
    assert.ok(seen.has(orphanKey), `a store upload younger than the orphan age is left alone. Created ${orphanKey} ${orphan!.slice(0, 24)}; listed: ${listed || 'nothing'}`);
  }

  assert.equal(await storage.head(key), null, 'the trashed bytes are gone');
  assert.equal((await call(fl, 'files.restore', { as: t.ana, path: { fileId: f.id } })).status, 404, 'a purged file cannot be restored');
  assert.equal((await call(fl, 'files.list', { as: t.ana, query: { state: 'trashed' } })).json.files.length, 0);
  assert.equal((await call(fl, 'links.content', { path: { secret: s.secret } })).status, 404);
  assert.equal((await call(fl, 'public.content', { path: { fileId: f.id, name: 'old.pdf' } })).status, 404);

  assert.equal((await call(fl, 'uploads.get', { as: t.ana, path: { uploadId: u.json.id } })).json.state, 'expired');
  assert.equal((await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } })).json.error.code, 'upload_expired');
  assert.equal(await storage.head(lateKey), null, 'what the expired upload received is gone');
  if (signing) {
    assert.ok(!(await settle((keys) => !keys.has(lateKey))).has(lateKey), 'and its upload in the store is aborted');
  }
  assert.equal((await call(fl, 'files.list', { as: t.ana })).json.files.length, 0);

  assert.ok(await backstage.auditCount('file.purge', 'allow', t.ana.user) === 0, 'the system purges, not the user');
  const again = await fl.jobs.run({ orphanAgeSeconds: 0 });

  assert.deepEqual([again.purged, again.expired], [0, 0], 'nothing twice');
  if (signing) assert.ok(again.orphans >= 1 && !(await settle((keys) => !keys.has(orphanKey))).has(orphanKey), 'past the orphan age, the store upload is aborted');
});

test('store uploads: aborting with the id the store lists ends the upload its create returned', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) || !S3 }, async () => {
  // R2 lists an upload under another id than its create returned. This proves both name one upload:
  // abort under the listed id, then a part sent under the created id must answer NoSuchUpload.
  const signing = storage as S3Storage;
  const t = team();
  await call(instance(), 'files.list', { as: t.ana });
  const ws = (await db.query<{ id: string }>('SELECT id FROM filelayer.workspace WHERE external_id = $1', [t.ws])).rows[0]!.id;
  const key = `w/${ws}/f/same/v/same`;
  const created = await signing.createMultipart(key, 'text/plain');
  let listed: string[] = [];
  for (let i = 0; i < 20; i++) {
    listed = (await signing.listOpenUploads(`w/${ws}/`)).filter((u) => u.key === key).map((u) => u.uploadId);
    if (listed.length) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(listed.length, 1, `one upload listed under ${key}, got ${listed.length}`);
  await signing.abortMultipart(key, listed[0]!);
  // UploadPart, since the adapter's listParts reads a gone upload as one with no parts.
  const part = signing.signPart(key, created, 1, 5, 60);
  const res = await fetch(part.url, { method: 'PUT', body: new TextEncoder().encode('bytes') });
  const text = await res.text();
  assert.ok(res.status === 404 && text.includes('NoSuchUpload'), `the created id ${created.slice(0, 24)} names the upload listed as ${listed[0]!.slice(0, 24)}: UploadPart answered ${res.status} ${text.slice(0, 200)}`);
});

/** The storage as given, counting every store upload created through it (key and id). */
function countingStorage(inner: StorageAdapter): { storage: StorageAdapter; created: Array<{ key: string; id: string }> } {
  const created: Array<{ key: string; id: string }> = [];
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'createMultipart') {
        return async (key: string, contentType: string) => {
          const id = await (target as S3Storage).createMultipart(key, contentType);
          created.push({ key, id });
          return id;
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { storage, created };
}

/** A database that fails the statement that writes a new upload's rows: before it runs, or after it ran. */
function failingCreate(when: 'before' | 'after') {
  const isCreate = (sql: string) => sql.trimStart().startsWith('WITH s AS (INSERT INTO filelayer.upload_session');
  return {
    query: async (sql: string, params?: unknown[]) => {
      if (!isCreate(sql)) return db.query(sql, params);
      if (when === 'after') await db.query(sql, params);
      throw new Error(`refused ${when} the row, for the test`);
    },
    ...(typeof (db as { transaction?: unknown }).transaction === 'function' ? { transaction: (fn: (tx: unknown) => Promise<unknown>) => (db as unknown as { transaction: (f: typeof fn) => Promise<unknown> }).transaction(fn) } : {}),
    ...(typeof (db as { connect?: unknown }).connect === 'function' ? { connect: () => (db as unknown as { connect: () => Promise<unknown> }).connect() } : {}),
  };
}

/** A part sent under this store upload id: 200 when the store holds the upload, 404 NoSuchUpload when not. */
async function sendPart(key: string, id: string, bytes: Uint8Array<ArrayBuffer>): Promise<{ status: number; text: string }> {
  const part = (storage as S3Storage).signPart(key, id, 1, bytes.length, 60);
  const res = await fetch(part.url, { method: 'PUT', body: bytes });
  return { status: res.status, text: await res.text() };
}

test('store uploads: a replayed create makes no second store upload, and a create whose row fails aborts its own', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) }, async () => {
  // Counted at the adapter, not read from the store's listing, which R2 updates late.
  const t = team();
  const { storage: counted, created } = countingStorage(storage);
  const as = (user: string) => ({ user, workspace: t.ws, role: 'member' as const });
  const make = (database: unknown, user: string) => filelayer({ database: database as never, storage: counted, publicUrl: APP, signingSecret: 'conformance-signing-secret', resolveActor: () => as(user) });
  const post = (fl: FL, headers: Record<string, string> = {}) => fl.handlers.fetch(new Request(`${APP}${fl.options.mount}${ROUTES['uploads.create'].path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ name: 'once.bin', size: 4 }) }));
  const per = S3 ? 1 : 0;

  const fl = make(db, t.ana.user);
  const headers = { 'idempotency-key': `once-${n}` };
  const a = await (await post(fl, headers)).json();
  const b = await (await post(fl, headers)).json();
  assert.equal(b.id, a.id, 'the replay answers the same upload');
  assert.equal(created.length, per, 'one create and its replay make one store upload');

  const refused = await post(make(failingCreate('before'), t.ben.user));
  assert.equal(refused.status, 500);
  assert.equal(created.length, 2 * per, 'the refused create made its own store upload');
  if (S3) {
    const sent = await sendPart(created[1]!.key, created[1]!.id, bytesOf(4));
    assert.ok(sent.status === 404 && sent.text.includes('NoSuchUpload'), `and aborted it: UploadPart answered ${sent.status}`);
  }
});

test('store uploads: a create whose row was written before the error keeps its upload for the retry (N14)', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) }, async () => {
  const t = team();
  const { storage: counted, created } = countingStorage(storage);
  const make = (database: unknown) => filelayer({ database: database as never, storage: counted, publicUrl: APP, signingSecret: 'conformance-signing-secret', resolveActor: () => ({ user: t.ana.user, workspace: t.ws, role: 'member' }) });
  const headers = { 'content-type': 'application/json', 'idempotency-key': `n14-${n}` };
  const body = JSON.stringify({ name: 'kept.bin', size: 4 });
  const url = (fl: FL) => `${APP}${fl.options.mount}${ROUTES['uploads.create'].path}`;
  const lost = make(failingCreate('after'));
  assert.equal((await lost.handlers.fetch(new Request(url(lost), { method: 'POST', headers, body }))).status, 500, 'the answer was lost');
  if (S3) {
    const sent = await sendPart(created[0]!.key, created[0]!.id, bytesOf(4));
    assert.equal(sent.status, 200, `the store upload is still there: UploadPart answered ${sent.status} ${sent.text.slice(0, 120)}`);
  }
  const fl = make(db);
  const retry = await (await fl.handlers.fetch(new Request(url(fl), { method: 'POST', headers, body }))).json();
  assert.equal(retry.state, 'open', 'the retry gets the upload the lost answer was about');
  if (!S3) assert.equal((await sendBytes(fl, retry.put, bytesOf(4))).status, 200);
  const done = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: retry.id } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(created.length, S3 ? 1 : 0, 'and no second store upload was made');
});

test('store uploads: when the store no longer holds an upload, get and complete read the session again', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) || !S3 }, async () => {
  const t = team();
  const fl = instance();
  const signing = storage as S3Storage;
  const storeOf = async (uploadId: string) => (await db.query<{ store_upload_id: string; storage_key: string }>(
    `SELECT u.store_upload_id, v.storage_key FROM filelayer.upload_session u JOIN filelayer.file_version v ON v.id = u.version_id WHERE u.id = $1`, [decodeUpload(uploadId)])).rows[0]!;

  // Removed outside Filelayer: upload_lost, from get and from complete.
  const big = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'big.bin', size: 17 * 1024 * 1024 } });
  const s1 = await storeOf(big.json.id);
  await signing.abortMultipart(s1.storage_key, s1.store_upload_id);
  const got = await call(fl, 'uploads.get', { as: t.ana, path: { uploadId: big.json.id } });
  assert.deepEqual([got.status, got.json.error?.code], [410, 'upload_lost']);
  const lost = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: big.json.id } });
  assert.deepEqual([lost.status, lost.json.error?.code], [410, 'upload_lost'], 'not "every part is missing"');

  // Completed in the store by a request beside this one, the session not yet updated: complete finishes it.
  const small = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'small.bin', size: 4 } });
  assert.equal((await sendBytes(fl, small.json.put, bytesOf(4))).status, 200);
  const s2 = await storeOf(small.json.id);
  await signing.completeMultipart(s2.storage_key, s2.store_upload_id, await signing.listParts(s2.storage_key, s2.store_upload_id));
  const done = await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: small.json.id } });
  assert.deepEqual([done.status, done.json.state], [200, 'ready'], JSON.stringify(done.json));
  assert.equal((await call(fl, 'uploads.get', { as: t.ana, path: { uploadId: small.json.id } })).json.state, 'completed');
});

/** The storage as given, with listParts answered by a function of the call count. */
function listPartsBy(inner: StorageAdapter, answer: (call: number, real: () => Promise<unknown>) => Promise<unknown>): { storage: StorageAdapter; calls: () => number } {
  let calls = 0;
  const storage = new Proxy(inner, {
    get(target, prop) {
      if (prop === 'listParts') return (key: string, id: string) => answer(++calls, () => (target as S3Storage).listParts(key, id));
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { storage, calls: () => calls };
}

test('store uploads: a store that says once it holds no upload is asked again, and a session row that is gone is not_found', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) || !S3 }, async () => {
  const t = team();
  const make = (st: StorageAdapter) => filelayer({ database: db, storage: st, publicUrl: APP, signingSecret: 'conformance-signing-secret', resolveActor: () => ({ user: t.ana.user, workspace: t.ws, role: 'member' }) });
  const complete = (fl: FL, id: string) => fl.handlers.fetch(new Request(`${APP}${fl.options.mount}${ROUTES['uploads.complete'].path.replace('{uploadId}', id)}`, { method: 'POST' }));

  // 404 the first time, the parts the second: complete finishes.
  const late = listPartsBy(storage, (n, real) => (n === 1 ? Promise.reject(new UploadGone('late listing, for the test')) : real()));
  const fl = make(late.storage);
  const u = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'late.bin', size: 4 } });
  assert.equal((await sendBytes(fl, u.json.put, bytesOf(4))).status, 200);
  const done = await complete(fl, u.json.id);
  assert.equal(done.status, 200, await done.clone().text());
  assert.equal((await done.json()).state, 'ready');
  assert.equal(late.calls(), 2, 'asked twice');

  // The store says it holds no upload, and the session row is gone too: not_found, not a 500.
  const v = await call(instance(), 'uploads.create', { as: t.ana, body: { name: 'gone.bin', size: 4 } });
  const id = decodeUpload(v.json.id);
  const gone = listPartsBy(storage, async () => {
    await db.query('DELETE FROM filelayer.upload_session WHERE id = $1', [id]);
    throw new UploadGone('no upload, for the test');
  });
  const flGone = make(gone.storage);
  const res = await complete(flGone, v.json.id);
  assert.deepEqual([res.status, (await res.json()).error?.code], [404, 'not_found']);
});

test('store uploads: uploads.get of a multipart upload the store already completed shows every part received', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) || !S3 }, async () => {
  const t = team();
  const fl = instance();
  const signing = storage as S3Storage;
  const size = 17 * 1024 * 1024;
  const u = await call(fl, 'uploads.create', { as: t.ana, body: { name: 'big.bin', size } });
  assert.equal(u.json.strategy, 'multipart');
  const bytes = bytesOf(size);
  for (const part of u.json.parts) {
    const from = (part.partNumber - 1) * u.json.partSize;
    assert.equal((await sendBytes(fl, part.put, bytes.subarray(from, from + part.size))).status, 200);
  }
  const row = (await db.query<{ store_upload_id: string; storage_key: string }>(
    `SELECT u.store_upload_id, v.storage_key FROM filelayer.upload_session u JOIN filelayer.file_version v ON v.id = u.version_id WHERE u.id = $1`, [decodeUpload(u.json.id)])).rows[0]!;
  await signing.completeMultipart(row.storage_key, row.store_upload_id, await signing.listParts(row.storage_key, row.store_upload_id));
  const got = await call(fl, 'uploads.get', { as: t.ana, path: { uploadId: u.json.id } });
  assert.equal(got.status, 200, JSON.stringify(got.json));
  assert.deepEqual(got.json.received, u.json.parts.map((p: { partNumber: number }) => p.partNumber), 'every part received, read from the object');
  assert.equal((await call(fl, 'uploads.complete', { as: t.ana, path: { uploadId: u.json.id } })).json.state, 'ready');
});

test('the default orphan age leaves room past the longest an upload can stay open', () => {
  const longest = MULTIPART_UPLOAD_HOURS * 3600;
  assert.ok(ORPHAN_AGE_DEFAULT_SECONDS >= longest + 12 * 3600, `orphan age ${ORPHAN_AGE_DEFAULT_SECONDS}s against an upload lifetime of ${longest}s`);
  const text = (SPEC as unknown as { sdk: { jobs: { summary: string } } }).sdk.jobs.summary.replace(/\s+/g, ' ');
  assert.ok(text.includes(`default ${ORPHAN_AGE_DEFAULT_SECONDS / 3600} hours`), 'the spec states the default the code uses');
  assert.ok(text.includes(`stay open, ${MULTIPART_UPLOAD_HOURS} hours`), 'and the upload lifetime it is derived from');
});

test('migrations: deploy mode refuses a database that was not migrated, and runs after migrate()', { skip: MANAGED ? NOT_IN_MANAGED : Boolean(REMOTE) }, async () => {
  const fresh = new PGlite();
  const make = () => filelayer({ database: fresh, storage, publicUrl: APP, migrations: 'deploy', resolveActor: () => ({ user: 'u', workspace: 'w', role: 'member' }) });
  const fl = make();
  await assert.rejects(fl.ready(), /run migrate\(database\) at deploy time/);
  const listed = await fl.handlers.fetch(new Request(`${APP}/api/filelayer/files`));
  assert.equal(listed.status, 500);
  await migrate(fresh);
  assert.equal((await fl.handlers.fetch(new Request(`${APP}/api/filelayer/files`))).status, 200, 'the same instance, once the database is migrated');
  const queries: string[] = [];
  const watched = { query: (sql: string, params?: unknown[]) => { queries.push(sql); return fresh.query(sql, params as unknown[]); } };
  const again = filelayer({ database: watched as never, storage, publicUrl: APP, migrations: 'deploy', resolveActor: () => ({ user: 'u', workspace: 'w', role: 'member' }) });
  await again.ready();
  assert.ok(!queries.some((q) => /CREATE|ALTER/i.test(q)), 'deploy mode never changes the schema');
  await fresh.close();
});

// ------------------------------------------------------------------ the audit trail (W51 B)

const events = async (fl: FL, as: Who, query: Record<string, unknown> = {}) => {
  const a = await call(fl, 'audit.list', { as, query });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  return a.json as { events: any[]; nextCursor: string | null };
};

test('audit.list: admins and owners only; a viewer or member is refused, someone not in the workspace is not found', async () => {
  const fl = instance();
  const t = team();
  for (const [as, status, code] of [[t.vic, 403, 'forbidden'], [t.ana, 403, 'forbidden'], [{ ...t.ana, role: null }, 404, 'not_found']] as const) {
    const a = await call(fl, 'audit.list', { as });
    assert.equal(a.status, status);
    assert.equal(a.json.error.code, code);
  }
  await events(fl, t.ada);
  await events(fl, { ...t.ada, role: 'owner' });
  assert.ok((await auditCount('audit.list', 'deny', t.ana.user)) >= 1, 'a refused read of the trail is itself an event');
});

test('audit.list: only the actor\'s workspace; another workspace\'s ids are null; no event of no workspace', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'a.pdf', bytesOf(10), { access: 'workspace' });
  // Someone of another workspace asks for this file: the event is theirs, about a file not of their workspace.
  assert.equal((await call(fl, 'files.get', { as: t.out, path: { fileId: f.id } })).status, 404);
  const outAdmin: Who = { ...t.out, user: `${t.out.user}_admin`, role: 'admin' };
  const theirs = await events(fl, outAdmin);
  const attempt = theirs.events.find((e) => e.action === 'file.get' && e.actor === t.out.user)!;
  assert.ok(attempt, JSON.stringify(theirs.events));
  assert.equal(attempt.fileId, null, 'a file of another workspace is never named');
  assert.equal(attempt.workspace, t.out.workspace);
  for (const e of theirs.events) assert.equal(e.workspace, t.out.workspace);
  // A row of their workspace that names a file, share or upload of ours (as a refusal could) never shows our ids.
  if (LOCAL) {
    await db.query(`INSERT INTO filelayer.audit_event (project_id, workspace_id, action, decision, reason, file_id) SELECT w.project_id, w.id, 'file.get', 'deny', 'not_found', $2 FROM filelayer.workspace w WHERE w.external_id = $1`, [t.out.workspace, decodeId('file', f.id, 'fileId')]);
    const planted = (await events(fl, outAdmin, { decision: 'deny', action: 'file.get' })).events[0]!;
    assert.deepEqual([planted.fileId, planted.shareId, planted.uploadId], [null, null, null]);
  }
  const ours = await events(fl, t.ada);
  assert.ok(ours.events.every((e) => e.workspace === t.ws));
  assert.ok(!ours.events.some((e) => e.actor === t.out.user), 'their attempt is not in this workspace\'s trail');
  assert.ok(!ours.events.some((e) => ['audit.export', 'audit.retention', 'settings.register'].includes(e.action)));
  assert.equal(ours.events.find((e) => e.action === 'upload.complete')?.fileId, f.id, 'a file of this workspace is named');
});

test('audit.list: another member\'s private file is private, without ids, unless adminPrivateAccess is read; filters tell nothing apart', async () => {
  const fl = instance();
  const t = team();
  const secret = await upload(fl, t.ana, 'secret.pdf', bytesOf(10));
  const open = await upload(fl, t.ana, 'open.pdf', bytesOf(10), { access: 'workspace' });
  assert.equal((await call(fl, 'files.get', { as: t.ben, path: { fileId: secret.id } })).status, 404);
  assert.equal((await call(fl, 'files.get', { as: t.ben, path: { fileId: open.id } })).status, 200);
  const all = await events(fl, t.ada, { user: t.ben.user });
  const refused = all.events.find((e) => e.action === 'file.get' && e.decision === 'deny')!;
  assert.deepEqual([refused.private, refused.fileId, refused.shareId, refused.uploadId, refused.actor, refused.reason], [true, null, null, null, t.ben.user, 'not_found']);
  const read = all.events.find((e) => e.action === 'file.get' && e.decision === 'allow')!;
  assert.deepEqual([read.private, read.fileId], [false, open.id], 'a file the admin may read keeps its id');
  // Searching by the private file's id finds nothing, like an id of another workspace or one that does not exist.
  for (const fileId of [secret.id, `file_${'0'.repeat(26)}`]) assert.deepEqual((await events(fl, t.ada, { fileId })).events, []);
  assert.ok((await events(fl, t.ada, { fileId: open.id })).events.length > 0);
  // The uploader sees her own file's events with their ids.
  const own = await events(fl, { ...t.ana, role: 'owner' }, { fileId: secret.id });
  assert.ok(own.events.some((e) => e.fileId === secret.id && e.private === false));
  // With adminPrivateAccess read the admin may read it: the ids come back.
  const reads = instance({ adminPrivateAccess: 'read' });
  const seen = await events(reads, t.ada, { user: t.ben.user, decision: 'deny' });
  assert.equal(seen.events.find((e) => e.action === 'file.get')?.fileId, secret.id);
  // A window that closes before it opens is empty, not an error.
  assert.deepEqual((await events(fl, t.ada, { since: '2026-12-14T10:00:00Z', until: '2026-12-14T09:00:00Z' })).events, []);
});

test('AU-3: an attempt on a file from another workspace is in the file\'s trail, external, with nothing of its origin; the answer does not change', async () => {
  const fl = instance();
  const t = team();
  const f = await upload(fl, t.ana, 'b.pdf', bytesOf(10), { access: 'workspace' });
  const missing = `file_${'7'.repeat(26)}`;
  // The same answer for a file of another workspace and a file that does not exist.
  // Everything but the request's own id and the date; a refusal carries no server-timing (N337).
  const strip = (h: Headers) => { const out: string[] = []; h.forEach((v, k) => { if (!['date', 'x-request-id'].includes(k)) out.push(`${k}: ${v.replace(/dur=[0-9.]+/g, 'dur=*')}`); }); return out.sort(); };
  const body = async (r: Response) => (await r.text()).replace(/"requestId":"[^"]*"/, '"requestId":"*"');
  const hit = await fl.handlers.fetch(new Request(`${APP}${fl.options.mount}/files/${f.id}`, { headers: { 'x-test-user': t.out.user, 'x-test-workspace': t.out.workspace, 'x-test-role': 'member', 'x-request-id': 'req_from_out' } }));
  const miss = await fl.handlers.fetch(new Request(`${APP}${fl.options.mount}/files/${missing}`, { headers: { 'x-test-user': t.out.user, 'x-test-workspace': t.out.workspace, 'x-test-role': 'member' } }));
  assert.equal(hit.status, 404);
  assert.deepEqual([hit.status, await body(hit), strip(hit.headers)], [miss.status, await body(miss), strip(miss.headers)]);
  // The file's workspace sees it: external, no actor, its own file id, no request id.
  const ours = (await events(fl, t.ada, { decision: 'deny' })).events.filter((e) => e.external);
  assert.equal(ours.length, 1, JSON.stringify(ours));
  assert.deepEqual([ours[0].actor, ours[0].workspace, ours[0].fileId, ours[0].action, ours[0].reason, ours[0].requestId, ours[0].private], [null, t.ws, f.id, 'file.get', 'not_found', null, false]);
  assert.ok(!JSON.stringify(ours).includes(t.out.user) && !JSON.stringify(ours).includes(t.out.workspace));
  // The asker's workspace has its own two refusals, of no file, and nothing external.
  const theirs = (await events(fl, { ...t.out, user: `${t.out.user}_adm`, role: 'admin' }, { decision: 'deny', action: 'file.get' })).events;
  assert.equal(theirs.length, 2);
  assert.ok(theirs.every((e) => e.fileId === null && e.external === false && e.actor === t.out.user));
  // The export has the pair: one per workspace.
  const all: any[] = [];
  for await (const e of fl.audit.export({ limit: 100000 })) all.push(e);
  assert.equal(all.filter((e) => e.external && e.fileId === f.id && e.workspace === t.ws).length, 1);
});

test('audit.list: ids are opaque and stable, never the counter; the cursor holds to its workspace and filters', async () => {
  const fl = instance();
  const t = team();
  for (let i = 0; i < 3; i++) await upload(fl, t.ana, `f${i}.pdf`, bytesOf(10), { access: 'workspace' });
  const page1 = await events(fl, t.ada, { action: 'upload.complete', limit: 2 });
  assert.equal(page1.events.length, 2);
  for (const e of page1.events) assert.match(e.id, /^aud_[0-9a-hjkmnp-tv-z]{26}$/);
  // Not the counter in any spelling: an HMAC, so letters appear, and two consecutive events do not share a prefix that counts.
  for (const e of page1.events) assert.doesNotMatch(e.id, /^aud_[0-9]+$/, 'no event counter shows through');
  assert.notEqual(page1.events[0].id.slice(0, 20), page1.events[1].id.slice(0, 20));
  // Stable: another instance over the same database gives the same ids.
  assert.deepEqual((await events(instance(), t.ada, { action: 'upload.complete', limit: 2 })).events.map((e) => e.id), page1.events.map((e) => e.id));
  const page2 = await events(fl, t.ada, { action: 'upload.complete', limit: 2, cursor: page1.nextCursor });
  assert.equal(page2.events.length, 1);
  assert.equal(page2.nextCursor, null);
  assert.ok(!page2.events.some((e) => page1.events.some((x) => x.id === e.id)));
  // The same cursor with other filters, from another workspace, or altered: bad_cursor.
  const other: Who = { ...t.out, user: `${t.out.user}_a`, role: 'admin' };
  // Flip a character in the MIDDLE of the cursor, not the last two: in base64url the final
  // characters are padding bits, so e.g. ...AA and ...AB decode to the same bytes and the
  // cursor would be unchanged -- a 200, not the bad_cursor we mean to assert. A middle
  // character is real data, so changing it always changes the decoded bytes.
  const mid = Math.floor(page1.nextCursor!.length / 2);
  const altered = page1.nextCursor!.slice(0, mid) + (page1.nextCursor![mid] === 'A' ? 'B' : 'A') + page1.nextCursor!.slice(mid + 1);
  for (const [as, query] of [[t.ada, { action: 'upload.create', limit: 2, cursor: page1.nextCursor }], [other, { action: 'upload.complete', limit: 2, cursor: page1.nextCursor }],
    [t.ada, { action: 'upload.complete', limit: 2, cursor: altered }], [t.ada, { cursor: 'eyJhIjoxODQxfQ' }]] as const) {
    const a = await call(fl, 'audit.list', { as, query });
    assert.equal(a.status, 400, JSON.stringify(a.json));
    assert.equal(a.json.error.code, 'bad_cursor');
  }
});

test('audit.export: never through the mounted handler; from the server, the whole project oldest first, resumable', async () => {
  const fl = instance();
  const t = team();
  await upload(fl, t.ana, 'x.pdf', bytesOf(10), { access: 'workspace' });
  await call(fl, 'files.list', { as: t.out });
  for (const as of [t.ada, t.ana, undefined]) {
    const r = await fl.handlers.fetch(new Request(`${APP}${fl.options.mount}/audit/export`, { headers: as ? { 'x-test-user': as.user, 'x-test-workspace': as.workspace, 'x-test-role': as.role ?? 'member' } : {} }));
    assert.equal(r.status, 404, 'the handler does not serve the export');
    assert.doesNotMatch(await r.text(), /aud_/);
  }
  const first: any[] = [];
  for await (const e of fl.audit.export({ limit: 1000 })) first.push(e);
  assert.ok(first.length > 3);
  const numbers = first.map((e) => Number(e.id.slice(4)));
  assert.deepEqual(numbers, [...numbers].sort((a, b) => a - b), 'oldest first');
  assert.ok(new Set(first.map((e) => e.workspace)).has(t.out.workspace) && new Set(first.map((e) => e.workspace)).has(t.ws), 'every workspace');
  for (const e of first) assert.ok(matches({ $ref: "#/$defs/AuditExportEvent" }, e).ok, JSON.stringify(e));
  // Resumed after an event: the rest, each once; the export itself is an event of no workspace.
  const mid = first[Math.floor(first.length / 2)];
  const rest: any[] = [];
  for await (const e of fl.audit.export({ after: mid.id, limit: 100000 })) rest.push(e);
  assert.deepEqual(rest.slice(0, first.length - first.indexOf(mid) - 1).map((e) => e.id), first.slice(first.indexOf(mid) + 1).map((e) => e.id));
  assert.ok(rest.some((e) => e.action === 'audit.export' && e.workspace === null && e.actor === null));
  // An after no event can have is a plain refusal (N47).
  await assert.rejects(async () => { for await (const _ of fl.audit.export({ after: 'aud_9999999999999999999' })) void _; }, (e: { code?: string }) => e.code === 'invalid_argument');
  // limit holds.
  const two: any[] = [];
  for await (const e of fl.audit.export({ limit: 2 })) two.push(e);
  assert.equal(two.length, 2);
});

// N323 on the store this battery runs on (06, 20 Dec: the copy-source case against AWS, with its control).
// The probe that guards every upload says the store does not copy, and the same question asked by hand
// shows on what answer: a signed part sent with an UNSIGNED x-amz-copy-source is refused, or stored with
// the bytes sent; it never holds the object the header names. When it is refused, the same signed part
// without the header is the control: it is stored. On the local store the check is shown to see a store
// that copies, so a pass here is not a check that cannot fail.
test('store: an unsigned x-amz-copy-source on a signed part never copies, and the same part without it is stored (N323)', { skip: !LOCAL || !S3 }, async () => {
  const s3store = storage as S3Storage;
  assert.equal(await s3store.probeCopyHeader(), false, 'the probe says this store does not copy');
  const source = (key: string) => `/${encodeURIComponent(storeBucket)}/${(storePrefix + key).split('/').map(encodeURIComponent).join('/')}`;
  const ask = async () => {
    const run = `n323-check/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const src = `${run}/canary`, dst = `${run}/upload`;
    const canary = crypto.getRandomValues(new Uint8Array(16)); const sent = new Uint8Array(16);
    const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
    await s3store.write(src, new Blob([canary]).stream(), 'application/octet-stream', canary.length);
    let uploadId: string | null = await s3store.createMultipart(dst, 'application/octet-stream');
    try {
      const put = async (header: boolean) => {
        const part = s3store.signPart(dst, uploadId!, 1, sent.length, 60);
        const r = await fetch(part.url, { method: 'PUT', headers: header ? { 'x-amz-copy-source': source(src), 'x-amz-copy-source-range': `bytes=0-${canary.length - 1}` } : {}, body: sent });
        return { ok: r.ok, status: r.status, code: /<Code>([^<]+)<\/Code>/.exec(await r.text())?.[1] ?? null };
      };
      const stored = async () => {
        await s3store.completeMultipart(dst, uploadId!, await s3store.listParts(dst, uploadId!)); uploadId = null;
        const got = new Uint8Array(await new Response(await s3store.read(dst)).arrayBuffer());
        return same(got, canary) ? 'the canary' : same(got, sent) ? 'the bytes sent' : 'other bytes';
      };
      const withHeader = await put(true);
      if (withHeader.ok) return { withHeader, holds: await stored(), control: null };
      const control = await put(false);
      return { withHeader, holds: control.ok ? await stored() : null, control };
    } finally {
      if (uploadId) await s3store.abortMultipart(dst, uploadId).catch(() => undefined);
      await s3store.delete(dst).catch(() => undefined);
      await s3store.delete(src).catch(() => undefined);
    }
  };
  if (localS3) {
    localS3.setCopySource('copy');
    try { assert.equal((await ask()).holds, 'the canary', 'the check sees a store that copies'); } finally { localS3.setCopySource('ignore'); }
  }
  const a = await ask();
  if (a.withHeader.ok) assert.equal(a.holds, 'the bytes sent', 'a part the store accepted with the header holds the bytes sent, not the object named');
  else {
    assert.ok(a.withHeader.code === 'AccessDenied' || a.withHeader.code === 'SignatureDoesNotMatch', `the store refuses the header as a fixed store does (answered ${a.withHeader.status} ${a.withHeader.code})`);
    assert.ok(a.control?.ok, `the control, the same part without the header, is stored (answered ${a.control?.status} ${a.control?.code})`);
    assert.equal(a.holds, 'the bytes sent', 'the control holds the bytes sent');
  }
  const said = a.withHeader.ok ? `${a.withHeader.status}, stored ${a.holds}` : `${a.withHeader.status} ${a.withHeader.code}; the same part without it: ${a.control!.status}, stored ${a.holds}`;
  console.log(`[a1-live] copy header (N323): ${said}`);
});

test('every operation is exercised, and the audit records what the spec says it records', async () => {
  const served = (Object.keys(ROUTES) as OperationName[]).filter((op) => ROUTES[op].handler);
  for (const op of served) assert.ok(covered.has(op), `${op} was never called`);
  const recorded = new Set(await backstage.actions());
  for (const op of served) {
    const audit = ROUTES[op].audit;
    if (audit) assert.ok(recorded.has(audit), `${op}: ${audit} was never recorded`);
  }
  assert.equal(await backstage.publicAuditCount(), 0, 'public downloads are not audited per request');
});
