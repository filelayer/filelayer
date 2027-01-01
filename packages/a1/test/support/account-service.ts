// A local stand-in for Managed's account operations (M4), for the CLI's tests. Test-only, like
// managed-service.ts: 127.0.0.1, a port the system picks, tokens and keys generated on every run.
// It follows the spec's contract; the real service, its approval page and its limits are chat 09's.
// approve(userCode, email) and deny(userCode) stand for the person on the approval page.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { encodeId, uuidv7 } from '../../src/ids.ts';
import { generateAccountToken, generateApiKey, isAccountToken, parseApiKey } from '../../src/keys.ts';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

interface Device { userCode: string; client: string; expires: number; interval: number; lastPoll: number; state: 'pending' | 'approved' | 'denied' | 'used'; email?: string }
interface Session { id: string; account: string; client: string; created: string; lastUsed: string; expires: string; revoked: boolean }
interface Project { id: string; account: string; name: string; region: string; environment: 'live' | 'test'; createdAt: string }
interface Key { id: string; projectId: string; name: string | null; environment: 'live' | 'test'; key: string; visible: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }

export interface AccountService {
  url: string;
  approve(userCode: string, email: string): void;
  deny(userCode: string): void;
  /** Every request: method, path and the Authorization header's scheme and kind, never its value. */
  seen: { method: string; path: string; auth: string; query: string }[];
  keys: Map<string, Key>;
  /** Each spend-limit request's body, as the service received it. */
  spendBodies: string[];
  /** A request as the service would have recorded it, for diagnostics.request. */
  record(projectId: string, r: { requestId: string; operation: string | null; status: number; code: string | null }): void;
  close(): Promise<void>;
}

export async function startAccountService(options: { interval?: number; expiresIn?: number; liveProjects?: number; liveKeys?: number; testProjects?: number; plan?: 'free' | 'pro'; spent?: number; maxSpend?: number } = {}): Promise<AccountService> {
  // D166: the spend limit each account set, in cents (pro only).
  const spendLimits = new Map<string, number>();
  // D245: the highest limit an account may set, in cents (Managed's cap; 300 USD today).
  const maxSpend = options.maxSpend ?? 30000;
  // Each spend-limit request's body as it arrived, to show the CLI and MCP send the cents unchanged.
  const spendBodies: string[] = [];
  if (process.env['NODE_ENV'] === 'production') throw new Error('the account stand-in is for tests');
  const interval = options.interval ?? 5;
  const devices = new Map<string, Device>();
  const byUserCode = new Map<string, string>();
  const tokens = new Map<string, Session>();
  const accounts = new Map<string, string>(); // email -> act_ id
  const projects = new Map<string, Project>();
  const keys = new Map<string, Key>();
  const seen: AccountService['seen'] = [];
  const requests = new Map<string, { projectId: string; requestId: string; operation: string | null; status: number; code: string | null; region: string; at: string }>();
  const now = () => new Date().toISOString();

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const error = (res: ServerResponse, status: number, code: string, details?: Record<string, unknown>, param?: string) => send(res, status, { error: { code, message: code, ...(param ? { param } : {}), ...(details ? { details } : {}), fix: '' } });

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const auth = req.headers['authorization'] ?? '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    seen.push({ method: req.method ?? '', path: url.pathname, query: url.search, auth: !bearer ? 'none' : isAccountToken(bearer) ? 'account' : parseApiKey(bearer) ? 'key' : 'other' });
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const route = `${req.method} ${url.pathname}`;

    if (route === 'POST /v1/auth/device') {
      if (typeof body.client !== 'string' || !/^[A-Za-z0-9 ._()+/-]{1,60}$/.test(body.client)) return error(res, 400, 'invalid_argument');
      const deviceCode = `dvc_${randomBytes(30).toString('base64url')}`;
      let userCode = '';
      for (const b of randomBytes(8)) userCode += LETTERS[b % LETTERS.length];
      userCode = `${userCode.slice(0, 4)}-${userCode.slice(4)}`;
      devices.set(deviceCode, { userCode, client: body.client, expires: Date.now() + (options.expiresIn ?? 600) * 1000, interval, lastPoll: 0, state: 'pending' });
      byUserCode.set(userCode, deviceCode);
      const page = `http://${req.headers.host}/device`;
      return send(res, 200, { deviceCode, userCode, verificationUri: page, verificationUriComplete: `${page}?code=${userCode}`, expiresIn: options.expiresIn ?? 600, interval });
    }
    if (route === 'POST /v1/auth/device/token') {
      const d = devices.get(body.deviceCode);
      if (!d || d.state === 'used' || Date.now() > d.expires) return error(res, 400, 'expired_token');
      if (d.state === 'denied') return error(res, 400, 'access_denied');
      if (d.lastPoll && Date.now() - d.lastPoll < d.interval * 1000) {
        d.interval += 5;
        d.lastPoll = Date.now();
        return error(res, 400, 'slow_down', { interval: d.interval });
      }
      d.lastPoll = Date.now();
      if (d.state === 'pending') return error(res, 400, 'authorization_pending');
      d.state = 'used';
      let account = accounts.get(d.email!);
      if (!account) accounts.set(d.email!, (account = encodeId('act', uuidv7())));
      const token = generateAccountToken();
      const expires = new Date(Date.now() + 30 * 86400_000).toISOString();
      tokens.set(token, { id: encodeId('ses', uuidv7()), account, client: d.client, created: now(), lastUsed: now(), expires, revoked: false });
      return send(res, 200, { accountToken: token, expiresAt: expires, account: { id: account, email: d.email } });
    }

    // diagnostics.request: the project key, that project's requests only; another's is not_found.
    const dm = /^GET \/v1\/requests\/([^/]+)$/.exec(route);
    if (dm) {
      const k = [...keys.values()].find((x) => x.key === bearer && !x.revokedAt);
      if (!k) return error(res, 401, 'unauthenticated');
      const rec = requests.get(decodeURIComponent(dm[1]!));
      if (!rec || rec.projectId !== k.projectId) return error(res, 404, 'not_found');
      const { projectId: _p, ...out } = rec;
      return send(res, 200, out);
    }
    // Every other route is an account operation: the account token, in Authorization only.
    if (!isAccountToken(bearer)) return error(res, 401, 'unauthenticated', { reason: 'account_token_required' });
    const s = tokens.get(bearer);
    if (!s || s.revoked || Date.parse(s.expires) < Date.now()) return error(res, 401, 'unauthenticated');
    s.lastUsed = now();
    const own = (p: Project | undefined) => (p && p.account === s.account ? p : undefined);

    if (route === 'POST /v1/auth/logout') { s.revoked = true; return send(res, 204); }
    if (route === 'GET /v1/auth/sessions') {
      return send(res, 200, { sessions: [...tokens.entries()].filter(([, t]) => t.account === s.account && !t.revoked).map(([tok, t]) => ({ id: t.id, client: t.client, createdAt: t.created, lastUsedAt: t.lastUsed, expiresAt: t.expires, current: tok === bearer })) });
    }
    let m = /^DELETE \/v1\/auth\/sessions\/([^/]+)$/.exec(route);
    if (m) {
      const t = [...tokens.values()].find((x) => x.id === m![1] && x.account === s.account);
      if (!t) return error(res, 404, 'not_found');
      t.revoked = true;
      return send(res, 204);
    }
    if (route === 'POST /v1/projects') {
      const environment = body.environment ?? 'test';
      const live = [...projects.values()].filter((p) => p.account === s.account && p.environment === 'live').length;
      if (environment === 'live' && live >= (options.liveProjects ?? 2)) return error(res, 402, 'plan_limit_reached', { limit: 'projects', used: live, max: options.liveProjects ?? 2 });
      const tests = [...projects.values()].filter((p) => p.account === s.account && p.environment === 'test').length;
      if (environment === 'test' && tests >= (options.testProjects ?? 20)) return error(res, 402, 'plan_limit_reached', { limit: 'testProjects', used: tests, max: options.testProjects ?? 20 });
      const p: Project = { id: encodeId('prj', uuidv7()), account: s.account, name: body.name, region: body.region ?? 'standin', environment, createdAt: now() };
      projects.set(p.id, p);
      const { account: _a, ...out } = p;
      return send(res, 201, out);
    }
    if (route === 'GET /v1/projects') return send(res, 200, { projects: [...projects.values()].filter((p) => p.account === s.account).map(({ account: _a, ...p }) => p) });
    m = /^(POST|GET) \/v1\/projects\/([^/]+)\/keys$/.exec(route);
    if (m) {
      const p = own(projects.get(m[2]!));
      if (!p) return error(res, 404, 'not_found');
      if (m[1] === 'GET') return send(res, 200, { keys: [...keys.values()].filter((k) => k.projectId === p.id).map(({ key: _k, ...k }) => k) });
      const alive = [...keys.values()].filter((k) => k.projectId === p.id && !k.revokedAt).length;
      if (alive >= (options.liveKeys ?? 10)) return error(res, 402, 'plan_limit_reached', { limit: 'keys', used: alive, max: options.liveKeys ?? 10 });
      const key = generateApiKey(p.environment);
      const k: Key = { id: encodeId('key', uuidv7()), projectId: p.id, name: body.name ?? null, environment: p.environment, key, visible: key.slice(8, 16), createdAt: now(), lastUsedAt: null, revokedAt: null };
      keys.set(k.id, k);
      return send(res, 201, k);
    }
    m = /^DELETE \/v1\/keys\/([^/]+)$/.exec(route);
    if (m) {
      const k = keys.get(m[1]!);
      if (!k || !own(projects.get(k.projectId))) return error(res, 404, 'not_found');
      k.revokedAt = now();
      return send(res, 204);
    }
    const plan = options.plan ?? 'free', spent = options.spent ?? 0;
    if (route === 'GET /v1/account/plan') {
      return send(res, 200, plan === 'free'
        ? { plan, periodStart: now(), periodEnd: now(), limits: { projects: options.liveProjects ?? 2 }, usage: {}, projects: [] }
        : { plan, periodStart: now(), periodEnd: now(), limits: { spend: spendLimits.get(s.account) ?? 0, maxSpend, downloadsAfterLimit: 200000 }, usage: { spend: spent, downloadsAfterLimit: 0 }, projects: [] });
    }
    if (route === 'PUT /v1/account/plan/spend-limit') {
      if (plan !== 'pro') return error(res, 400, 'invalid_argument', undefined, 'cents');
      spendBodies.push(raw);
      if (!Number.isInteger(body.cents) || body.cents < 0) return error(res, 400, 'invalid_argument', undefined, 'cents');
      // D245: Managed caps the limit per account (limits.maxSpend); above it, the limit stays as it was.
      if (body.cents > maxSpend) return error(res, 400, 'invalid_argument', undefined, 'cents');
      spendLimits.set(s.account, body.cents);
      return send(res, 200, { spend: body.cents, spent, periodEnd: now() });
    }
    return error(res, 404, 'not_found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    approve(userCode, email) { const d = devices.get(byUserCode.get(userCode) ?? ''); if (d) { d.state = 'approved'; d.email = email; } },
    deny(userCode) { const d = devices.get(byUserCode.get(userCode) ?? ''); if (d) d.state = 'denied'; },
    seen,
    keys,
    spendBodies,
    record(projectId, r) { requests.set(r.requestId, { projectId, ...r, region: 'standin', at: new Date().toISOString() }); },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
