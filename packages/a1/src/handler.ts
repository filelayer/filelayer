// The mounted handler: the spec's routes over Request and Response. It takes the actor from
// resolveActor and from nothing the browser sends, and answers errors in the spec's one shape.
import { randomBytes } from 'node:crypto';
import { ROUTES, type ActorContext, type OperationName } from './generated/api.ts';
import { SCHEMAS } from './generated/schemas.ts';
import { FilelayerError } from './errors.ts';
import { withS3Budget } from './storage-timeout.ts';
import type { Core, Delivery } from './core.ts';

/** What the handler needs from whatever answers the operations: the core (self-hosted) or the Managed client. */
export type HandlerCore = Pick<Core, 'mount' | 'allowedOrigins' | 'inRequest' | 'beforeRequest' | 'maybeRunJobs' | 'receive' | 'serveSigned' | 'uploads' | 'files' | 'shares' | 'links'> & {
  auditTrail: Pick<Core['auditTrail'], 'list'>;
  public: { content(fileId: unknown, range: string | null, method: 'GET' | 'HEAD', name?: string): Promise<Delivery> };
};
import { timing, serverTiming } from './timing.ts';

/**
 * Who is asking, from the app's own session. It receives the framework's request: a Request for
 * fl.handlers.fetch and fl.handlers.next, Express's req for fl.handlers.express.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the framework's own request type
export type ResolveActor = (request: any) => ActorContext | null | undefined | Promise<ActorContext | null | undefined>;

const BODY_READ_FIRST = 'fl.handlers.fetch: something read this request\'s body before the handler. Mount the Filelayer route before any middleware that reads the body (request.json(), request.text(), arrayBuffer(), formData()), or leave the handler\'s path out of it.';

const ASSERTION_HEADERS = ['filelayer-user', 'filelayer-workspace', 'filelayer-role'];

interface Route {
  op: OperationName;
  method: string;
  pattern: RegExp;
  names: string[];
}

/** Served by the mounted handler: the routes the spec gives it (ROUTES[op].handler). */
const SERVED: Route[] = (Object.entries(ROUTES) as [OperationName, (typeof ROUTES)[OperationName]][])
  .filter(([, r]) => r.handler)
  .map(([op, r]) => {
    const names: string[] = [];
    const source = r.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{(\w+)\\?\}/g, (_m, name: string) => {
      names.push(name);
      return '([^/]+)';
    });
    return { op, method: r.method, pattern: new RegExp(`^${source}$`), names };
  });

// One warning per refused origin per minute and core (N40): a page that keeps trying cannot fill the log.
const warned = new WeakMap<object, Map<string, number>>();
function warnNow(core: object, origin: string, now = Date.now()): boolean {
  let seen = warned.get(core);
  if (!seen) warned.set(core, (seen = new Map()));
  const last = seen.get(origin);
  if (last !== undefined && now - last < 60_000) return false;
  if (seen.size >= 1000) for (const [o, t] of seen) if (now - t >= 60_000) seen.delete(o);
  if (seen.size >= 1000) return false;
  seen.set(origin, now);
  return true;
}

/** The handler. `asker`, when given, is what resolveActor receives instead of the Request (Express's req). */
export function createFetchHandler(core: HandlerCore, resolveActor: ResolveActor): (request: Request, asker?: unknown) => Promise<Response> {
  return async (request, asker) => {
    // A body something read before the handler (a Hono or Next middleware calling request.json() or
    // arrayBuffer()) is gone. Said to the app, as the Express adapter says it (its error goes to the
    // framework's error handler and log), not answered as internal, which tells the caller nothing
    // about the request is wrong.
    if (request.bodyUsed || request.body?.locked) throw new Error(BODY_READ_FIRST);
    const resolve: ResolveActor = asker === undefined ? resolveActor : () => resolveActor(asker);
    const requestId = `req_${randomBytes(12).toString('base64url')}`;
    const t = { started: performance.now(), queries: 0, dbMs: 0 };
    return timing.run(t, async () => {
      let response: Response;
      try {
        // Managed: ready() first, in a transaction of its own, so what it writes does not depend on
        // whether this request commits. Self-hosted keeps calling it from each operation.
        await core.beforeRequest();
        // One whole-request budget covers all the store calls this request makes, inside the
        // transaction and after it, so a stalled store cannot hold the request -- and its database
        // connection -- open past the budget (N250-A). A background job or a direct call is not
        // wrapped here, so a long sweep keeps only the per-call ceiling.
        response = withId(await withS3Budget(() => core.inRequest(() => route(core, resolve, request), requestId)), requestId);
      } catch (e) {
        response = errorResponse(e, requestId, isVisitorRequest(core.mount, request));
      }
      // A refusal says nothing of the work behind it: its number of queries would tell a file that
      // exists from one that does not (N337), or a refused link, which is recorded, from a secret
      // that matches no link (N313). Nor does a link's answer, also when it is served.
      if (response.status < 400 && !isLinkRequest(core, request)) response.headers.set('server-timing', serverTiming(t));
      core.maybeRunJobs();
      return response;
    });
  };
}

/**
 * A request any visitor may send, with no session: a share link, a public file, or a byte URL the
 * handler serves for a store that cannot sign its own. Its errors say nothing meant for the app's
 * developer (spec errorBody.rule).
 */
export function isVisitorRequest(mount: string, request: Request): boolean {
  const path = new URL(request.url).pathname;
  if (!path.startsWith(`${mount}/`)) return false;
  const rest = path.slice(mount.length);
  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (/^\/_get\/[^/]+$/.test(rest)) return true;
  const op = matchRoute('GET', rest)?.op;
  return op === 'links.content' || op === 'public.content';
}

function isLinkRequest(core: HandlerCore, request: Request): boolean {
  const path = new URL(request.url).pathname;
  return path.startsWith(`${core.mount}/`) && matchRoute('GET', path.slice(core.mount.length))?.op === 'links.content';
}

async function route(core: HandlerCore, resolveActor: ResolveActor, request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${core.mount}/`)) throw new FilelayerError('not_found');
  const path = url.pathname.slice(core.mount.length);
  const method = request.method.toUpperCase();
  // RFC 9110 13.1.5: with If-Range, Range applies only when the validator matches. Filelayer sends
  // no ETag nor Last-Modified when it serves the bytes itself, so none can match: the whole file
  // (200). A redirect to a signed URL is not changed by this: the browser sends Range and If-Range
  // to that URL, and what it answers is up to whoever serves it.
  const range = request.headers.has('if-range') ? null : request.headers.get('range');

  for (const h of ASSERTION_HEADERS) {
    if (request.headers.has(h)) {
      throw new FilelayerError('invalid_argument', `The ${h} header is not accepted by the mounted handler; resolveActor says who is asking.`, { param: h });
    }
  }

  // A browser's change from a page whose origin is not allowed is refused. With Origin and a known
  // list (allowedOrigins, by default publicUrl's origin), the list decides, so an allowed origin on
  // another site (localhost and 127.0.0.1) passes. Otherwise Sec-Fetch-Site: cross-site refuses. A
  // request with neither header is not a browser's (a server, curl).
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const origin = request.headers.get('origin');
    const allowed = core.allowedOrigins();
    const refused = origin !== null && allowed !== null ? !allowed.includes(origin) : request.headers.get('sec-fetch-site') === 'cross-site';
    if (refused) {
      // The allowed list goes to the server's log, not to the browser that was refused.
      if (warnNow(core, origin ?? '')) console.warn(`[filelayer] cross_site_request: a change from ${origin ?? 'a cross-site page with no Origin'}; allowed: ${allowed ? allowed.join(', ') : 'unknown (no publicUrl)'}`);
      throw new FilelayerError('cross_site_request', undefined, { details: { origin } });
    }
  }

  // The byte routes of stores that cannot sign their own URLs.
  const put = /^\/_put\/([^/]+)$/.exec(path);
  if (put && method === 'PUT') {
    await core.receive(put[1]!, request.body, request.headers.get('content-type'), request.headers.get('content-length'));
    return empty(200);
  }
  const get = /^\/_get\/([^/]+)$/.exec(path);
  if (get && (method === 'GET' || method === 'HEAD')) return deliver(await core.serveSigned(get[1]!, range), method);

  const match = matchRoute(method === 'HEAD' ? 'GET' : method, path);
  if (!match) throw new FilelayerError('not_found');
  const { op, params } = match;

  // Routes anyone may call: the actor is not asked for.
  if (op === 'links.content') return deliver(await core.links.resolve(params['secret']!, method as 'GET' | 'HEAD', range), method);
  if (op === 'public.content') return deliver(await core.public.content(params['fileId'], range, method as 'GET' | 'HEAD', params['name']), method);

  const actor = await resolveActor(request);
  if (!actor) throw new FilelayerError('unauthenticated');
  // The app's answer must say the role. A missing one is a configuration error on the server, never
  // a member: assuming one is how an app that takes the workspace from the URL opens every workspace.
  if (typeof actor === 'object' && !('role' in actor && actor.role !== undefined)) throw new FilelayerError('actor_role_missing');
  const query = coerceQuery(op, url.searchParams);
  const body = ['POST', 'PUT'].includes(method) ? await readJson(request) : {};
  const meta = { ...(request.headers.get('idempotency-key') ? { idempotencyKey: request.headers.get('idempotency-key')! } : {}) };
  const options = { ...query, ...body, actor };
  const success = ROUTES[op].success;
  const status = typeof success === 'number' ? success : 200;

  switch (op) {
    case 'uploads.create': return json(status, await core.uploads.create(options, meta));
    case 'uploads.get': return json(status, await core.uploads.get(params['uploadId'], options));
    case 'uploads.signParts': return json(status, await core.uploads.signParts(params['uploadId'], options));
    case 'uploads.complete': return json(status, await core.uploads.complete(params['uploadId'], options));
    case 'uploads.abort': await core.uploads.abort(params['uploadId'], options); return empty(status);
    case 'files.list': return json(status, await core.files.list(options));
    case 'files.get': return json(status, await core.files.get(params['fileId'], options));
    case 'files.downloadUrl': return json(status, await core.files.downloadUrl(params['fileId'], options));
    case 'files.content': return deliver(await core.files.content(params['fileId'], options, range), method);
    case 'files.delete': await core.files.delete(params['fileId'], options); return empty(status);
    case 'files.restore': return json(status, await core.files.restore(params['fileId'], options));
    case 'files.setAccess': return json(status, await core.files.setAccess(params['fileId'], options));
    case 'shares.link': return json(status, await core.shares.link(params['fileId'], options, meta));
    case 'shares.list': return json(status, await core.shares.list(params['fileId'], options));
    case 'shares.revoke': await core.shares.revoke(params['shareId'], options); return empty(status);
    case 'audit.list': return json(status, await core.auditTrail.list(options));
    default: throw new FilelayerError('not_found');
  }
}

/**
 * What a request's body is to the handler: a file's bytes (the /_put route), a JSON body (an API
 * route with one), or nothing. Adapters use it to know which bodies they may rebuild and which they
 * must never touch.
 */
export function bodyKind(mount: string, method: string, pathname: string): 'bytes' | 'json' | 'none' {
  if (!pathname.startsWith(`${mount}/`)) return 'none';
  const path = pathname.slice(mount.length);
  const m = method.toUpperCase();
  if (/^\/_put\/[^/]+$/.test(path) && m === 'PUT') return 'bytes';
  if (m !== 'POST' && m !== 'PUT') return 'none';
  return matchRoute(m, path) ? 'json' : 'none';
}

function matchRoute(method: string, path: string): { op: OperationName; params: Record<string, string> } | null {
  for (const r of SERVED) {
    if (r.method !== method) continue;
    const m = r.pattern.exec(path);
    if (!m) continue;
    const params: Record<string, string> = {};
    r.names.forEach((name, i) => {
      params[name] = safeDecode(m[i + 1]!);
    });
    return { op: r.op, params };
  }
  return null;
}

/** Query values arrive as strings; the spec's types say which ones are numbers or booleans. */
function coerceQuery(op: OperationName, search: URLSearchParams): Record<string, unknown> {
  const schema = (SCHEMAS.operations as Record<string, { query: { properties?: Record<string, { type?: string }> } | null }>)[op]?.query;
  const out: Record<string, unknown> = {};
  for (const [k, v] of search) {
    const type = schema?.properties?.[k]?.type;
    if (type === 'integer' || type === 'number') out[k] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    else if (type === 'boolean') out[k] = v === 'true' ? true : v === 'false' ? false : v;
    else out[k] = v;
  }
  return out;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new FilelayerError('invalid_argument', 'The body is not JSON.', { param: 'body' });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new FilelayerError('invalid_argument', 'The body must be a JSON object.', { param: 'body' });
  if ('actor' in value) throw new FilelayerError('invalid_argument', 'actor is not a known field: resolveActor says who is asking.', { param: 'body.actor' });
  return value as Record<string, unknown>;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

function empty(status: number): Response {
  return new Response(null, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

function deliver(d: Delivery, method: string): Response {
  const response = new Response(method === 'HEAD' ? null : d.body, { status: d.status, headers: d.headers });
  response.headers.set('x-content-type-options', 'nosniff');
  return response;
}

function withId(response: Response, requestId: string): Response {
  response.headers.set('x-request-id', requestId);
  return response;
}

const VISITOR_UNAVAILABLE = 'This file is not available right now.';

export function errorResponse(e: unknown, requestId: string, visitor = false): Response {
  const error = e instanceof FilelayerError ? e : new FilelayerError('internal');
  if (!(e instanceof FilelayerError)) console.error(`[filelayer] ${requestId}`, e);
  const headers: Record<string, string> = { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-request-id': requestId };
  if (error.code === 'range_not_satisfiable' && typeof error.details['size'] === 'number') headers['content-range'] = `bytes */${error.details['size']}`;
  // A 429 the SDK forwarded carries the service's Retry-After: pass it to the client so it waits the
  // right time rather than guessing. This handler does not wait itself; the client is the one layer
  // that retries (N256).
  if (error.retryAfter !== undefined) headers['retry-after'] = error.retryAfter;
  // A visitor (a share link, a public file) gets no details and no fix, whatever the code: both are
  // written for the app's developer, and a 402 of Managed's would tell an account's plan and figures
  // to anyone holding a link. FilelayerError always fills fix from the catalog, so it is taken out
  // here, where the body is written, and not where each error is raised.
  const body = error.toJSON(requestId);
  if (visitor) {
    delete body.error['details'];
    delete body.error['fix'];
    // The spec's words for it (links.content, public.content). The catalog's meaning, which the SDK
    // falls back to when the service sends no body, names the plan and its limits.
    if (error.code === 'plan_limit_reached') body.error['message'] = VISITOR_UNAVAILABLE;
  }
  return new Response(JSON.stringify(body), { status: error.status ?? 500, headers });
}
