// npx filelayer dashboard: a read-only page of the Managed account, served on 127.0.0.1 from this
// process with the CLI's own session. The design 06 signed is v3 of 31 Dec 2026
// (ops/_scratch-p/02-dashboard-design-v3.md); what each guard is for:
//
// - It listens on 127.0.0.1 only, and every request must name exactly that host and port. A page
//   on another site that points a name of its own at 127.0.0.1 (DNS rebinding) is refused.
// - There is no cookie. Chrome sends a cookie for 127.0.0.1, __Host- included, to every port of
//   127.0.0.1 (measured 31 Dec 2026), so any other local server the user opens would receive it.
//   The link's token rides in the URL fragment, which no browser sends to any server; the page
//   swaps it at GET /session for a session it keeps in memory only, and sends that in
//   Authorization. Another origin cannot send that header: its preflight is answered 405 with no
//   Access-Control-* header, and without the header the answer is 401.
// - A token is good once and for 60 seconds. Checking it and spending it happen in the same turn of
//   the event loop, with no await between, so two requests with one token give one session.
// - GET and HEAD only. HEAD never spends a token: a prefetch or a preview cannot use one up.
// - /data is built field by field from a closed list (dashboardData). An answer of the API is never
//   forwarded, so a field the API adds later reaches the browser only when someone adds it here.
// - The account token is read from the credentials file on every /data, and never leaves this
//   process. After npx filelayer logout the next /data is 401.
// - It closes by itself after an hour without an authenticated request.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo, Socket } from 'node:net';
import { accountCall, readCredentials, apiUrlOf, type AccountOptions } from './account.ts';
import { FilelayerError } from '../errors.ts';

export const LINK_MS = 60_000;
export const IDLE_MS = 3_600_000;
export const LIVE_LINKS = 5;

const HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

const ASSETS: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/dashboard.css': { file: 'dashboard.css', type: 'text/css; charset=utf-8' },
  '/dashboard.js': { file: 'dashboard.js', type: 'text/javascript; charset=utf-8' },
  '/fonts/archivo.woff2': { file: 'fonts/archivo.woff2', type: 'font/woff2' },
  '/fonts/martian-mono.woff2': { file: 'fonts/martian-mono.woff2', type: 'font/woff2' },
};

export interface DashboardOptions extends AccountOptions {
  /** 0 or absent: a free port. A port in use is an error, never another port. */
  port?: number;
  /** The clock, for the tests. */
  now?: () => number;
  /** Where the page's files are; the package's dashboard/ folder unless a test says otherwise. */
  assets?: URL;
  /** The terminal: a link, or that it closed. */
  print?: (line: string) => void;
  /** Tests only: awaited when a /session request arrives, before its token is checked, so two can be made to arrive together. */
  arrived?: () => Promise<void>;
}

export interface Dashboard {
  port: number;
  /** A new link, good once and for 60 seconds. At most LIVE_LINKS are alive; a new one drops the oldest. */
  link(): string;
  /** Closes now if an hour has passed without an authenticated request; true when it closed. */
  checkIdle(): Promise<boolean>;
  close(): Promise<void>;
  closed: Promise<void>;
}

const digest = (s: string) => createHash('sha256').update(s).digest();
const secret = () => randomBytes(32).toString('base64url');

/** Whether a presented value matches one of the held digests, comparing each in constant time. */
function matchIn(held: Iterable<Buffer>, presented: string): Buffer | null {
  const d = digest(presented);
  let found: Buffer | null = null;
  for (const h of held) if (timingSafeEqual(h, d)) found = h;
  return found;
}

/** The page's data: the closed list of fields (03's DATA.md). Nothing else from the API reaches the browser. */
export function dashboardData(plan: any, projects: any, keysByProject: Map<string, any>, sessions: any): unknown {
  const counts = (o: any) => {
    const out: Record<string, number | null> = {};
    if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (/^[A-Za-z]{1,40}$/.test(k) && (v === null || Number.isInteger(v))) out[k] = v as number | null;
    return out;
  };
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const usageOf = new Map<string, any>((Array.isArray(plan?.projects) ? plan.projects : []).map((p: any) => [p?.id, p?.usage]));
  return {
    plan: str(plan?.plan),
    periodStart: str(plan?.periodStart),
    periodEnd: str(plan?.periodEnd),
    limits: counts(plan?.limits),
    usage: counts(plan?.usage),
    projects: (Array.isArray(projects?.projects) ? projects.projects : []).map((p: any) => ({
      id: str(p?.id),
      name: str(p?.name),
      region: str(p?.region),
      environment: str(p?.environment),
      createdAt: str(p?.createdAt),
      usage: counts(usageOf.get(p?.id)),
      keys: (Array.isArray(keysByProject.get(p?.id)?.keys) ? keysByProject.get(p?.id).keys : []).map((k: any) => ({
        id: str(k?.id),
        name: str(k?.name),
        environment: str(k?.environment),
        visible: str(k?.visible),
        createdAt: str(k?.createdAt),
        lastUsedAt: str(k?.lastUsedAt),
        revokedAt: str(k?.revokedAt),
      })),
    })),
    sessions: (Array.isArray(sessions?.sessions) ? sessions.sessions : []).map((s: any) => ({
      client: str(s?.client),
      createdAt: str(s?.createdAt),
      lastUsedAt: str(s?.lastUsedAt),
      expiresAt: str(s?.expiresAt),
      current: s?.current === true,
    })),
  };
}

/** Starts the server. Without a session for this API it refuses before any port is opened. */
export async function startDashboard(options: DashboardOptions = {}): Promise<Dashboard> {
  const env = options.env ?? process.env;
  const apiUrl = apiUrlOf(options);
  if (!readCredentials(env, apiUrl)) {
    throw new FilelayerError('unauthenticated', 'No session for this API. Run npx filelayer login first.', { details: { reason: 'account_token_required' } });
  }
  const now = options.now ?? Date.now;
  const assets = options.assets ?? new URL('../../dashboard/', import.meta.url);
  const files = new Map(Object.entries(ASSETS).map(([path, a]) => [path, { body: readFileSync(new URL(a.file, assets)), type: a.type }]));
  const links = new Map<Buffer, number>(); // digest of a link's token -> when it stops working
  const sessions = new Set<Buffer>(); // digests of the sessions handed out
  let lastAuthenticated = now();
  let port = 0;
  const sockets = new Set<Socket>();

  const send = (res: ServerResponse, status: number, body: string | Buffer, type = 'text/plain; charset=utf-8', extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...HEADERS, 'content-type': type, ...extra });
    res.end(res.req.method === 'HEAD' ? undefined : body);
  };
  const bearer = (req: IncomingMessage) => {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    return m ? m[1]! : null;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, 'Open the link the terminal printed, with 127.0.0.1 as it is.\n');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'This page only reads.\n', undefined, { allow: 'GET, HEAD' });
    const path = (req.url ?? '/').split('?')[0]!;
    const asset = files.get(path);
    if (asset) return send(res, 200, asset.body, asset.type);
    if (path !== '/session' && path !== '/data') return send(res, 404, 'Not found.\n');
    const site = req.headers['sec-fetch-site'];
    const origin = req.headers.origin;
    if ((site !== undefined && site !== 'same-origin') || (origin !== undefined && origin !== `http://127.0.0.1:${port}`)) return send(res, 403, 'Only this page may ask.\n');
    const presented = bearer(req);

    if (path === '/session') {
      if (req.method === 'HEAD') return send(res, 405, 'A link is spent with GET only.\n', undefined, { allow: 'GET' });
      if (options.arrived) await options.arrived();
      // Check and spend in this turn of the loop: no await between, so a token gives one session.
      const t = now();
      for (const [h, until] of links) if (until <= t) links.delete(h);
      const held = presented === null ? null : matchIn(links.keys(), presented);
      if (!held) return send(res, 403, 'This link has been used already or is more than 60 seconds old.\n');
      links.delete(held);
      const s = secret();
      sessions.add(digest(s));
      lastAuthenticated = t;
      return send(res, 200, JSON.stringify({ session: s }), 'application/json');
    }

    if (presented === null || !matchIn(sessions, presented)) return send(res, 401, JSON.stringify({ error: 'unauthenticated' }), 'application/json');
    lastAuthenticated = now();
    const c = readCredentials(env, apiUrl);
    if (!c) return send(res, 401, JSON.stringify({ error: 'unauthenticated' }), 'application/json');
    const call = <T>(op: Parameters<typeof accountCall>[0], path?: Record<string, string>) => accountCall<T>(op, { ...(path ? { path } : {}) }, { ...options, token: c.accountToken });
    try {
      const [plan, projects, sess] = await Promise.all([call<any>('account.plan'), call<any>('projects.list'), call<any>('auth.sessions')]);
      const ids: string[] = (Array.isArray(projects?.projects) ? projects.projects : []).map((p: any) => p?.id).filter((id: unknown): id is string => typeof id === 'string');
      const keys = new Map(await Promise.all(ids.map(async (id) => [id, await call<any>('keys.list', { projectId: id })] as const)));
      return send(res, 200, JSON.stringify(dashboardData(plan, projects, keys, sess)), 'application/json');
    } catch (e) {
      if (e instanceof FilelayerError && e.code === 'unauthenticated') return send(res, 401, JSON.stringify({ error: 'unauthenticated' }), 'application/json');
      return send(res, 502, JSON.stringify({ error: e instanceof FilelayerError ? e.code : 'internal' }), 'application/json');
    }
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => { if (!res.headersSent) send(res, 500, 'Internal error.\n'); else res.destroy(); });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: options.port ?? 0, exclusive: true }, () => { server.off('error', reject); resolve(); });
  });
  port = (server.address() as AddressInfo).port;

  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  let closing: Promise<void> | null = null;
  const close = () => {
    closing ??= new Promise<void>((r) => {
      server.close(() => r());
      for (const s of sockets) s.destroy();
    }).then(() => { links.clear(); sessions.clear(); resolveClosed(); });
    return closing;
  };

  return {
    port,
    closed,
    close,
    link() {
      const t = now();
      for (const [h, until] of links) if (until <= t) links.delete(h);
      while (links.size >= LIVE_LINKS) links.delete(links.keys().next().value!);
      const token = secret();
      links.set(digest(token), t + LINK_MS);
      return `http://127.0.0.1:${port}/#t=${token}`;
    },
    async checkIdle() {
      if (now() - lastAuthenticated < IDLE_MS) return false;
      options.print?.('Closed after an hour without use. Run npx filelayer dashboard again to open it.');
      await close();
      return true;
    },
  };
}

/** The command: start, print a link, a new one on each Enter, and close on Ctrl+C or after an idle hour. */
export async function runDashboard(input: Record<string, unknown>, options: AccountOptions = {}): Promise<number> {
  const print = (line: string) => process.stdout.write(`${line}\n`);
  const raw = input['port'];
  const port = raw === undefined ? 0 : Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) { process.stderr.write('--port is a number from 1 to 65535.\n'); return 1; }
  let d: Dashboard;
  try {
    d = await startDashboard({ ...options, port, print });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    process.stderr.write(code === 'EADDRINUSE' ? `Port ${port} is in use. Choose another with --port, or leave it out for a free one.\n` : `${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
  print('Filelayer dashboard: read-only, on this computer only. Open this link within 60 seconds; it works once:');
  print(`  ${d.link()}`);
  print('Press Enter for a new link (each tab needs its own). Ctrl+C closes it; close it when you are done.');
  const onLine = () => print(`  ${d.link()}`);
  process.stdin.on('data', onLine);
  const timer = setInterval(() => { void d.checkIdle(); }, 60_000);
  timer.unref();
  const stop = () => { void d.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await d.closed;
  clearInterval(timer);
  process.stdin.off('data', onLine);
  process.stdin.pause();
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  return 0;
}
