// The A1 core in a Worker, for the trial of the core on Cloudflare Workers.
// It is not Managed: there are no API keys. The actor comes from x-test-* headers, accepted only
// with the trial's bearer secret, and the routes under /_trial answer the battery's questions
// about the database and the bucket. Delete this Worker when the trial ends.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Client } from 'pg';
import { filelayer, r2, signingSecretFrom, type ActorContext, type R2BucketLike, type Settings } from '../../src/index.ts';

export interface Env {
  BUCKET: R2BucketLike;
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
  TRIAL_SECRET: string;
  /** One key (kid 0), or leave it out and set SIGNING_KEYS and SIGNING_KID to rotate without a cut. */
  SIGNING_SECRET?: string;
  /** JSON object of key id to secret; SIGNING_KID names the one that signs. */
  SIGNING_KEYS?: string;
  SIGNING_KID?: string;
  PUBLIC_URL: string;
}

interface Ctx { waitUntil(p: Promise<unknown>): void }

/** One pg client per request (what Hyperdrive asks for), reached by the core through this object. */
const current = new AsyncLocalStorage<Client>();
const database = {
  query: (sql: string, params?: unknown[]) => client().query(sql, params as unknown[]),
  // A transaction runs on the request's own client; release is a no-op because the request ends it.
  connect: async () => ({ query: (sql: string, params?: unknown[]) => client().query(sql, params as unknown[]), release() {} }),
};
function client(): Client {
  const c = current.getStore();
  if (!c) throw new Error('no database client for this request');
  return c;
}

let instances: Map<string, ReturnType<typeof filelayer>> | null = null;

function trialAuth(request: Request, env: Env): boolean {
  const given = request.headers.get('authorization') ?? '';
  const want = `Bearer ${env.TRIAL_SECRET}`;
  if (given.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= given.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

function instance(env: Env, settings: string): ReturnType<typeof filelayer> {
  instances ??= new Map();
  let fl = instances.get(settings);
  if (!fl) {
    fl = filelayer({
      database,
      storage: r2(env.BUCKET),
      publicUrl: env.PUBLIC_URL,
      signingSecret: signingSecretFrom(env),
      settings: JSON.parse(settings) as Settings,
      resolveActor: (request): ActorContext | null => {
        if (!trialAuth(request, env)) return null;
        const user = request.headers.get('x-test-user');
        const workspace = request.headers.get('x-test-workspace');
        if (!user || !workspace) return null;
        const role = request.headers.get('x-test-role');
        return { user, workspace, role: role === 'none' ? null : ((role ?? 'member') as NonNullable<ActorContext['role']>) };
      },
    });
    instances.set(settings, fl);
  }
  return fl;
}

/** The battery's questions about state it cannot see through the API. Fixed queries only. */
async function trialRoute(op: string, request: Request, env: Env): Promise<Response> {
  const q = (sql: string, params: unknown[] = []) => client().query(sql, params).then((r) => r.rows);
  // put-object carries bytes; the others carry their arguments as JSON.
  const a = op === 'put-object' ? {} : ((await request.json().catch(() => ({}))) as Record<string, string>);
  const json = (v: unknown) => Response.json(v);
  switch (op) {
    case 'audit-count':
      return json((await q(`SELECT count(*)::int AS n FROM filelayer.audit_event e JOIN filelayer.actor x ON x.id = e.actor_id WHERE e.action = $1 AND e.decision = $2 AND x.external_id = $3`, [a['action'], a['decision'], a['user']]))[0]);
    case 'hold-workspace':
      await q(`UPDATE filelayer.file SET retain_until = now() + interval '1 day' WHERE workspace_id = (SELECT id FROM filelayer.workspace WHERE external_id = $1)`, [a['workspace']]);
      return json({ ok: true });
    case 'storage-key':
      return json((await q(`SELECT v.storage_key FROM filelayer.file_version v JOIN filelayer.file f ON f.id = v.file_id JOIN filelayer.workspace w ON w.id = f.workspace_id WHERE w.external_id = $1 AND f.name = $2`, [a['workspace'], a['name']]))[0] ?? null);
    case 'put-object': {
      const key = new URL(request.url).searchParams.get('key') ?? '';
      if (!/^w\/[0-9a-f-]{36}\//.test(key)) return json({ error: 'bad key' });
      return json({ written: await r2(env.BUCKET).write(key, request.body!, 'application/octet-stream', Number(request.headers.get('content-length'))) });
    }
    case 'actions':
      return json((await q('SELECT DISTINCT action FROM filelayer.audit_event')).map((r) => r['action']));
    case 'public-audit-count':
      return json((await q(`SELECT count(*)::int AS n FROM filelayer.audit_event WHERE action LIKE 'public%'`))[0]);
    default:
      return new Response('not found', { status: 404 });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const c = new Client({ connectionString: env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL });
    await c.connect();
    const response = await current.run(c, async () => {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/_trial/')) {
        if (!trialAuth(request, env)) return new Response('not found', { status: 404 });
        return trialRoute(url.pathname.slice('/_trial/'.length), request, env);
      }
      const settings = trialAuth(request, env) ? request.headers.get('x-test-settings') ?? '{}' : '{}';
      return instance(env, settings).handlers.fetch(request);
    });
    // The answer is complete as far as the database goes; bodies stream from R2.
    ctx.waitUntil(c.end());
    return response;
  },
};
