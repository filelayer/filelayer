// A local stand-in for the Managed API, for the SDK's tests (M2). Test-only: it lives in
// test/support, which the package never ships (test/managed.test.ts checks), listens on 127.0.0.1
// on a port the system picks, generates its keys on every run, and refuses to start with
// NODE_ENV=production. The real service is chat 09's; this one follows the same contract:
//
//   Authorization: Bearer <key>                  the only place the key is read
//   Filelayer-User, -Workspace, -Role            the actor (role "none" is null)
//   Filelayer-Public-Base                        publicUrl + mount of the app, for links
//   Filelayer-Settings                           base64url JSON of the app's settings, if any
//   paths and bodies                             the spec's routes, without the mount
//
// It runs the open core per project, as filelayer_app under row security (M1), on PGlite, with
// the local S3 as the bucket: every store URL is signed, as with R2.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { Core, migrate } from '../../src/core.ts';
import { createFetchHandler } from '../../src/handler.ts';
import { generateApiKey } from '../../src/keys.ts';
import { projectScoped } from '../../src/project-scope.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import { S3Storage } from '../../src/storage-s3.ts';
import { createLocalS3 } from './local-s3.mjs';
import type { ActorContext, Settings } from '../../src/generated/api.ts';

export interface ManagedService {
  url: string;
  keys: { a: string; b: string };
  projects: { a: string; b: string };
  /** The headers each API request arrived with, lower-cased, without the key's value. */
  seen: { method: string; path: string; headers: Record<string, string> }[];
  close(): Promise<void>;
}

export async function startManagedService(): Promise<ManagedService> {
  if (process.env['NODE_ENV'] === 'production') throw new Error('the local Managed service is for tests and does not start with NODE_ENV=production');
  const s3Secret = `managed-${crypto.randomUUID()}`;
  const s3 = createLocalS3({ accessKeyId: 'AKIDMANAGED', secretAccessKey: s3Secret, bucket: 'managed' });
  await s3.listen();
  const storage = new S3Storage({ endpoint: s3.endpoint(), bucket: 'managed', region: 'auto', accessKeyId: 'AKIDMANAGED', secretAccessKey: s3Secret });
  const db = new PGlite();
  await migrate(db);
  await db.exec('CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;');
  for (const sql of managedGrantsSql('filelayer_app', 'filelayer_maintenance')) await db.query(sql);
  const projects = { a: crypto.randomUUID(), b: crypto.randomUUID() };
  await db.query('INSERT INTO filelayer.project (id) VALUES ($1), ($2)', [projects.a, projects.b]);
  await db.exec('SET ROLE filelayer_app');
  const keys = { a: generateApiKey('test'), b: generateApiKey('test') };
  const projectOf = new Map([[keys.a, projects.a], [keys.b, projects.b]]);
  const secret = `delivery-${crypto.randomUUID()}`;
  const cores = new Map<string, ReturnType<typeof createFetchHandler>>();
  const seen: ManagedService['seen'] = [];

  const unauthenticated = () => new Response(JSON.stringify({ error: { code: 'unauthenticated', message: 'A Filelayer API key is needed in Authorization.' } }), { status: 401, headers: { 'content-type': 'application/json' } });

  async function answer(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    request.headers.forEach((v, k) => { headers[k] = k === 'authorization' ? 'Bearer <key>' : v; });
    seen.push({ method: request.method, path: url.pathname, headers });
    // The key only in Authorization; anywhere else, as if it were missing.
    const m = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '');
    const projectId = m ? projectOf.get(m[1]!) : undefined;
    if (!projectId) return unauthenticated();
    const base = request.headers.get('filelayer-public-base') ?? '';
    const settingsHeader = request.headers.get('filelayer-settings');
    const cacheKey = `${projectId} ${base} ${settingsHeader ?? ''}`;
    let handle = cores.get(cacheKey);
    if (!handle) {
      const settings = settingsHeader ? (JSON.parse(Buffer.from(settingsHeader, 'base64url').toString('utf8')) as Settings) : undefined;
      const core = new Core({ database: projectScoped(db, projectId), storage, publicUrl: base, mount: '', signingSecret: secret, migrations: 'deploy', ...(settings ? { settings } : {}) });
      // The actor arrives as the asker, read from the headers below.
      handle = createFetchHandler(core, (asker) => asker as ActorContext | null);
      cores.set(cacheKey, handle);
    }
    const user = request.headers.get('filelayer-user');
    const workspace = request.headers.get('filelayer-workspace');
    const role = request.headers.get('filelayer-role');
    const actor: ActorContext | null = user && workspace && role ? { user, workspace, role: role === 'none' ? null : (role as 'member') } : null;
    // The open handler refuses Filelayer-* headers (they are the service's, never a browser's).
    const inner = new Headers(request.headers);
    const names: string[] = [];
    inner.forEach((_v, k) => names.push(k));
    for (const h of names) if (h.startsWith('filelayer-') || h === 'authorization') inner.delete(h);
    return handle(new Request(request, { headers: inner }), actor);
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
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await s3.close();
      await db.close();
    },
  };
}
