// A local stand-in for the Managed API, for the SDK's tests (M2). Test-only: it lives in
// test/support, which the package never ships (test/managed.test.ts checks), listens on 127.0.0.1
// on a port the system picks, generates its keys on every run, and refuses to start with
// NODE_ENV=production. The real service is chat 09's; this one follows the same contract:
//
//   Authorization: Bearer <key>                  the only place the key is read
//   Filelayer-User, -Workspace, -Role            the actor (role "none" is null)
//   PUT /v1/settings/sha256-<hex>                settings.register: the settings in the body and
//     with Filelayer-Public-Base                 publicUrl + mount of the app, kept per project and
//                                                hash, lowered to the plan; the hash is sha256 of
//                                                both (S1).
//   Filelayer-Settings-Hash: sha256-<hex>        on every other call: the settings it runs with.
//                                                Missing or malformed is a 400; a hash the project
//                                                has not registered is a 409 settings_not_registered,
//                                                and the SDK registers again.
//   /v1 + the spec's routes and bodies           without the app's mount
//   GET /v1/audit/export                         the project's trail as NDJSON, with the key alone:
//                                                actor headers ignored, no-store and nosniff (C12)
//
// It runs the open core per project, as filelayer_app under row security (M1), on PGlite, with
// the local S3 as the bucket: every store URL is signed, as with R2.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../../src/core.ts';
import { createFetchHandler } from '../../src/handler.ts';
import { generateApiKey } from '../../src/keys.ts';
import { settingsHash } from '../../src/managed.ts';
import { coreInRegion, regionList, type Region } from '../../src/regions.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import { S3Storage } from '../../src/storage-s3.ts';
import { createLocalS3 } from './local-s3.mjs';
import type { ActorContext, Settings } from '../../src/generated/api.ts';

export interface ManagedService {
  url: string;
  keys: { a: string; b: string };
  projects: { a: string; b: string };
  /** The headers each API request arrived with, lower-cased, without the key's value. */
  seen: { method: string; path: string; search: string; headers: Record<string, string> }[];
  /** As after a restart of the service: the registered settings are gone. */
  forgetSettings(): void;
  close(): Promise<void>;
}

export async function startManagedService(): Promise<ManagedService> {
  if (process.env['NODE_ENV'] === 'production') throw new Error('the local Managed service is for tests and does not start with NODE_ENV=production');
  // Two regions, each with its own Postgres and bucket, as the service's list will have.
  const projects = { a: crypto.randomUUID(), b: crypto.randomUUID() };
  const closers: (() => Promise<void>)[] = [];
  const makeRegion = async (id: string, projectIds: string[]): Promise<Region> => {
    const s3Secret = `managed-${crypto.randomUUID()}`;
    const s3 = createLocalS3({ accessKeyId: 'AKIDMANAGED', secretAccessKey: s3Secret, bucket: `managed-${id}` });
    await s3.listen();
    const db = new PGlite();
    await migrate(db);
    await db.exec('CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;');
    for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
    for (const p of projectIds) await db.query('INSERT INTO filelayer.project (id, region) VALUES ($1, $2)', [p, id]);
    await db.exec('SET ROLE filelayer_app');
    closers.push(() => s3.close(), () => db.close());
    return { id, database: db, storage: new S3Storage({ endpoint: s3.endpoint(), bucket: `managed-${id}`, region: 'auto', accessKeyId: 'AKIDMANAGED', secretAccessKey: s3Secret }) };
  };
  const regions = regionList([await makeRegion('eu', [projects.a]), await makeRegion('us', [projects.b])]);
  const keys = { a: generateApiKey('test'), b: generateApiKey('test') };
  // The key's format carries no region: the service looks the project and its region up.
  const projectOf = new Map([[keys.a, { id: projects.a, region: 'eu' }], [keys.b, { id: projects.b, region: 'us' }]]);
  const secret = `delivery-${crypto.randomUUID()}`;
  const cores = new Map<string, ReturnType<typeof createFetchHandler>>();
  const coreObjects = new Map<string, ReturnType<typeof coreInRegion>>();
  const seen: ManagedService['seen'] = [];

  const unauthenticated = () => new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'A Filelayer API key is needed in Authorization.' } }), { status: 401, headers: { 'content-type': 'application/json' } });

  // What a plan allows: the test plan caps uploads at 1 GiB, whatever the code asks for.
  const PLAN_MAX_UPLOAD = 1024 ** 3;
  // By project and settings hash (S1): two deployments of one project with different settings each get their own.
  const registered = new Map<string, { hash: string; publicBase: string; settings: Settings }>();
  const problem = (status: number, code: string, message: string) => new Response(JSON.stringify({ error: { code, message } }), { status, headers: { 'content-type': 'application/json' } });

  async function answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => { headers[k] = k === 'authorization' ? 'Bearer <key>' : v; });
    seen.push({ method: request.method, path: url.pathname, search: url.search, headers });
    // The key only in Authorization; anywhere else, as if it were missing.
    const m = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '');
    const project = m ? projectOf.get(m[1]!) : undefined;
    if (!project) return unauthenticated();
    if (!url.pathname.startsWith('/v1/')) return problem(404, 'not_found', 'Not an API route.');
    const path = url.pathname.slice(3);
    const reg = /^\/settings\/(sha256-[0-9a-f]{64})$/.exec(path);
    if (reg && request.method === 'PUT') {
      const publicBase = request.headers.get('filelayer-public-base') ?? '';
      const settings = (await request.json()) as Settings;
      if (settingsHash(publicBase, settings) !== reg[1]) return problem(400, 'invalid_argument', 'The hash is not the hash of these settings.');
      const kept = { ...settings, maxUploadBytes: Math.min(settings.maxUploadBytes ?? PLAN_MAX_UPLOAD, PLAN_MAX_UPLOAD) };
      registered.set(`${project.id} ${reg[1]!}`, { hash: reg[1]!, publicBase, settings: kept });
      return new Response(null, { status: 204 });
    }
    const named = request.headers.get('filelayer-settings-hash');
    if (named === null || !/^sha256-[0-9a-f]{64}$/.test(named)) return problem(400, 'invalid_argument', 'Filelayer-Settings-Hash, the hash settings.register took, goes with every call.');
    const config = registered.get(`${project.id} ${named}`);
    if (!config) return problem(409, 'settings_not_registered', 'Register the settings first (settings.register).');
    const cacheKey = `${project.id} ${config.hash}`;
    let handle = cores.get(cacheKey);
    if (!handle) {
      const core = coreInRegion(regions, project, { publicUrl: config.publicBase, mount: '', signingSecret: secret, settings: config.settings });
      // The actor arrives as the asker, read from the headers below.
      handle = createFetchHandler(core, (asker) => asker as ActorContext | null);
      cores.set(cacheKey, handle);
      coreObjects.set(cacheKey, core);
    }
    if (path === '/audit/export' && request.method === 'GET') {
      // The key alone: any actor header is ignored. Streamed, one event per line.
      const core = coreObjects.get(cacheKey)!;
      const query = Object.fromEntries([...url.searchParams].map(([k, v]) => [k, k === 'limit' ? Number(v) : v]));
      const events = core.auditTrail.export(query)[Symbol.asyncIterator]();
      let first: IteratorResult<unknown>;
      try { first = await events.next(); } catch (e) { return problem(400, (e as { code?: string }).code ?? 'invalid_argument', (e as Error).message); }
      const enc = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          let r = first;
          while (!r.done) { controller.enqueue(enc.encode(`${JSON.stringify(r.value)}\n`)); r = await events.next(); }
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
    }
    // The two delivery routes keep no secret and no file name in the path (the service logs paths):
    // GET /l with the secret in Filelayer-Link-Secret, and GET /p/{fileId}. Old paths are refused.
    let target = path;
    if (/^\/l\//.test(path) || /^\/p\/[^/]+\/[^/]+$/.test(path)) return problem(404, 'not_found', 'Not an API route.');
    if (path === '/l') {
      const linkSecret = request.headers.get('filelayer-link-secret');
      if (linkSecret === null || !/^[A-Za-z0-9_-]{43}$/.test(linkSecret)) return problem(400, 'invalid_argument', 'The link secret goes in Filelayer-Link-Secret.');
      target = `/l/${linkSecret}`;
    }
    const pub = /^\/p\/([^/]+)$/.exec(path);
    // The handler's route takes a name segment it does not use; the disposition comes from the stored name.
    if (pub) target = `/p/${pub[1]}/file`;
    const user = request.headers.get('filelayer-user');
    const workspace = request.headers.get('filelayer-workspace');
    const role = request.headers.get('filelayer-role');
    const actor: ActorContext | null = user && workspace && role ? { user, workspace, role: role === 'none' ? null : (role as 'member') } : null;
    // The open handler refuses Filelayer-* headers (they are the service's, never a browser's).
    const inner = new Headers(request.headers);
    const names: string[] = [];
    inner.forEach((_v, k) => names.push(k));
    for (const h of names) if (h.startsWith('filelayer-') || h === 'authorization') inner.delete(h);
    return handle(new Request(`http://127.0.0.1${target}${url.search}`, { method: request.method, headers: inner, ...(request.body ? { body: request.body, duplex: 'half' } : {}) } as RequestInit), actor);
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : (Readable.toWeb(req) as ReadableStream<Uint8Array>);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const request = new Request(`http://127.0.0.1${req.url}`, { method: req.method!, headers, ...(body ? { body, duplex: 'half' } : {}) } as RequestInit);
    answer(request).then(async (response) => {
      const out: Record<string, string> = {};
      // No cookies and no CORS, ever: a browser has no business calling the API.
      response.headers.forEach((v, k) => { if (k !== 'set-cookie' && !k.startsWith('access-control-')) out[k] = v; });
      res.writeHead(response.status, out);
      if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk);
      res.end();
    }, (e) => {
      res.writeHead(500);
      res.end(String(e));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    keys,
    projects,
    seen,
    forgetSettings: () => registered.clear(),
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      for (const c of closers) await c();
    },
  };
}
