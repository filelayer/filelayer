// The account operations from a terminal or an agent (M4): sign in with the device flow, keep the
// account token in a file of the user's own, and set up a Managed project with its key. The token
// is never printed, never returned, never put in argv: it goes from the answer of
// auth.deviceToken to the credentials file (mode 600) and from there to the Authorization header.
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { FilelayerError } from '../errors.ts';
import { ERRORS, ROUTES, type ErrorCode, type OperationName } from '../generated/api.ts';
import { isAccountToken } from '../keys.ts';

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
export const DEFAULT_API_URL = 'https://api.filelayer.dev';

export interface AccountOptions {
  /** Default: FILELAYER_API_URL, else https://api.filelayer.dev. */
  apiUrl?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** For tests: waits between polls. */
  sleep?: (ms: number) => Promise<void>;
}

export interface Credentials {
  apiUrl: string;
  accountToken: string;
  expiresAt: string;
  account: { id: string; email: string };
}

/** ~/.config/filelayer/credentials, or FILELAYER_CREDENTIALS. */
export function credentialsPath(env: Record<string, string | undefined> = process.env): string {
  return env['FILELAYER_CREDENTIALS'] || join(env['HOME'] || homedir(), '.config', 'filelayer', 'credentials');
}

/** The API's base, checked like the SDK's: https, or plain http to this machine only. */
export function apiUrlOf(options: AccountOptions): string {
  const env = options.env ?? process.env;
  const api = (options.apiUrl ?? env['FILELAYER_API_URL'] ?? DEFAULT_API_URL).replace(/\/+$/, '');
  const u = URL.canParse(api) ? new URL(api) : null;
  if (!u || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.includes(u.hostname)))) throw new FilelayerError('config_api_url');
  return api;
}

/** The saved session, or null when there is none, it is for another API, or it has expired. */
export function readCredentials(env: Record<string, string | undefined> = process.env, apiUrl?: string): Credentials | null {
  const path = credentialsPath(env);
  if (!existsSync(path)) return null;
  let c: Credentials;
  try { c = JSON.parse(readFileSync(path, 'utf8')) as Credentials; } catch { return null; }
  if (!c || typeof c.accountToken !== 'string' || !isAccountToken(c.accountToken)) return null;
  if (apiUrl && c.apiUrl !== apiUrl) return null;
  if (!(Date.parse(c.expiresAt) > Date.now())) return null;
  return c;
}

/**
 * Writes the session where only this user can read it: the folder 700, the file 600 from the moment
 * it exists (created with that mode, then renamed over the old one), never readable by others even
 * for an instant.
 */
export function writeCredentials(c: Credentials, env: Record<string, string | undefined> = process.env): string {
  const path = credentialsPath(env);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, 'wx', 0o600);
  try { writeSync(fd, `${JSON.stringify(c, null, 2)}\n`); } finally { closeSync(fd); }
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  return path;
}

export function removeCredentials(env: Record<string, string | undefined> = process.env): boolean {
  const path = credentialsPath(env);
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}

/** The mode bits of the credentials file, for check and for tests. */
export function credentialsMode(env: Record<string, string | undefined> = process.env): number | null {
  const path = credentialsPath(env);
  return existsSync(path) ? statSync(path).mode & 0o777 : null;
}

/** One account operation over HTTPS. A token is sent only in Authorization. Errors keep the spec's code. */
export async function accountCall<T = unknown>(op: OperationName, request: { path?: Record<string, string>; body?: unknown }, options: AccountOptions & { token?: string }): Promise<T> {
  const r = ROUTES[op];
  if (r.credential === 'projectKey') throw new Error(`${op} is not an account operation`);
  if (r.credential === 'accountToken' && !options.token) throw new FilelayerError('unauthenticated', 'Sign in first: npx filelayer login.', { details: { reason: 'account_token_required' } });
  const path = r.path.replace(/\{([a-zA-Z]+)\}/g, (_m, name: string) => encodeURIComponent(request.path?.[name] ?? ''));
  const headers: Record<string, string> = { accept: 'application/json' };
  if (r.credential === 'accountToken') headers['authorization'] = `Bearer ${options.token}`;
  const hasBody = r.method !== 'GET' && r.method !== 'DELETE';
  if (hasBody) headers['content-type'] = 'application/json';
  const res = await (options.fetch ?? fetch)(`${apiUrlOf(options)}/v1${path}`, { method: r.method, headers, ...(hasBody ? { body: JSON.stringify(request.body ?? {}) } : {}), redirect: 'manual' });
  if (res.status === r.success) return (res.status === 204 ? undefined : await res.json()) as T;
  let body: { error?: { code?: string; message?: string; details?: Record<string, unknown>; param?: string } } = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  const code = body.error?.code;
  if (code && code in ERRORS) throw new FilelayerError(code as ErrorCode, body.error?.message, { details: body.error?.details ?? {}, ...(body.error?.param ? { param: body.error.param } : {}) });
  throw new FilelayerError('internal', `${op}: the API answered ${res.status}.`);
}

export interface LoginResult {
  account: { id: string; email: string };
  expiresAt: string;
  credentials: string;
}

/**
 * The device flow (RFC 8628). notify gets the page and the code to show the person; the token goes
 * straight to the credentials file. Polls every interval seconds, slower after slow_down, and stops
 * at expiry or when the person declines.
 */
export async function login(options: AccountOptions & { client?: string; notify: (page: string, userCode: string) => void }): Promise<LoginResult> {
  const apiUrl = apiUrlOf(options);
  const env = options.env ?? process.env;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = await accountCall<{ deviceCode: string; userCode: string; verificationUriComplete: string; expiresIn: number; interval: number }>('auth.deviceStart', { body: { client: options.client ?? `filelayer-cli ${process.platform}` } }, { ...options, apiUrl });
  options.notify(start.verificationUriComplete, start.userCode);
  let interval = Math.max(1, start.interval);
  const deadline = Date.now() + start.expiresIn * 1000;
  for (;;) {
    await sleep(interval * 1000);
    if (Date.now() > deadline) throw new FilelayerError('expired_token');
    try {
      const t = await accountCall<{ accountToken: string; expiresAt: string; account: { id: string; email: string } }>('auth.deviceToken', { body: { deviceCode: start.deviceCode } }, { ...options, apiUrl });
      if (!isAccountToken(t.accountToken)) throw new FilelayerError('internal', 'The API answered a token that is not an account token. Nothing was saved.');
      const credentials = writeCredentials({ apiUrl, accountToken: t.accountToken, expiresAt: t.expiresAt, account: t.account }, env);
      return { account: t.account, expiresAt: t.expiresAt, credentials };
    } catch (e) {
      if (!(e instanceof FilelayerError)) throw e;
      if (e.code === 'authorization_pending') continue;
      if (e.code === 'slow_down') {
        const next = Number(e.details['interval']);
        interval = Number.isInteger(next) && next > interval ? next : interval + 5;
        continue;
      }
      throw e;
    }
  }
}

/** Revokes the saved token at the API and removes the file. Without a session, only says so. */
export async function logout(options: AccountOptions): Promise<{ loggedOut: boolean }> {
  const env = options.env ?? process.env;
  const c = readCredentials(env);
  if (c) {
    try { await accountCall('auth.logout', {}, { ...options, apiUrl: c.apiUrl, token: c.accountToken }); } catch (e) {
      // An expired or revoked token is already logged out; the file goes either way.
      if (!(e instanceof FilelayerError) || e.code !== 'unauthenticated') throw e;
    }
  }
  return { loggedOut: removeCredentials(env) };
}

/** .env listed in .gitignore before any key is written next to it. Returns whether it added the line. */
export function ensureGitignored(cwd: string, name = '.env'): boolean {
  const path = join(cwd, '.gitignore');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l === name || l === `/${name}` || l === `${name}*` || l === '.env*' || l === '*.env')) return false;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  const fd = openSync(path, 'a');
  try { writeSync(fd, `${sep}${name}\n`); } finally { closeSync(fd); }
  return true;
}

/** FILELAYER_API_KEY=<key> in .env (or file): replaces an empty or old line, keeps every other line. Mode 600 when it creates the file. */
export function writeEnvKey(cwd: string, key: string, file = '.env'): void {
  const path = join(cwd, file);
  const line = `FILELAYER_API_KEY=${key}`;
  if (!existsSync(path)) {
    const fd = openSync(path, 'wx', 0o600);
    try { writeSync(fd, `${line}\n`); } finally { closeSync(fd); }
    return;
  }
  const text = readFileSync(path, 'utf8');
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^\s*(export\s+)?FILELAYER_API_KEY\s*=/.test(l));
  if (at >= 0) lines[at] = line;
  else {
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push(line, '');
  }
  const tmp = `${path}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, 'wx', statSync(path).mode & 0o777);
  try { writeSync(fd, lines.join('\n')); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

export interface ProvisionResult {
  project: { id: string; name: string; region: string; environment: 'live' | 'test' };
  key: { id: string; visible: string };
  gitignore: 'added' | 'already';
  env: '.env';
}

/**
 * init --managed: a project and a key for this app, the key in .env, .env in .gitignore first. Needs
 * a session (npx filelayer login). The key is written to .env and never returned.
 */
export async function provisionManaged(input: { cwd: string; name: string; region?: string; live?: boolean }, options: AccountOptions): Promise<ProvisionResult> {
  const env = options.env ?? process.env;
  const apiUrl = apiUrlOf(options);
  const c = readCredentials(env, apiUrl);
  if (!c) throw new FilelayerError('unauthenticated', 'No session for this API. Run npx filelayer login first.', { details: { reason: 'account_token_required' } });
  // .env is ignored by git before anything is created: if that fails, no project, no key, no file.
  const added = ensureGitignored(input.cwd);
  const project = await accountCall<ProvisionResult['project']>('projects.create', { body: { name: input.name.slice(0, 100) || 'app', ...(input.region ? { region: input.region } : {}), environment: input.live ? 'live' : 'test' } }, { ...options, apiUrl, token: c.accountToken });
  const key = await createKeyInto({ cwd: input.cwd, projectId: project.id, name: 'init' }, options);
  return { project, key: { id: key.id, visible: key.visible }, gitignore: added ? 'added' : 'already', env: '.env' };
}

/** The session of login for this API, or the error that says to sign in. */
export function session(options: AccountOptions): Credentials {
  const apiUrl = apiUrlOf(options);
  const c = readCredentials(options.env ?? process.env, apiUrl);
  if (!c) throw new FilelayerError('unauthenticated', 'No session for this API. Run npx filelayer login first.', { details: { reason: 'account_token_required' } });
  return c;
}

/** The file stays inside the app's folder: no absolute path, no "..". */
function envFileOf(file: string | undefined): string {
  const f = file ?? '.env';
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(f) || f.split('/').some((p) => p === '..' || p === '.')) throw new FilelayerError('invalid_argument', 'envFile is a path inside the app\'s folder, such as .env or .env.local.', { param: 'envFile' });
  return f;
}

/**
 * keys_create: the file listed in .gitignore first, then the key created and written to it. The key
 * goes from the API's answer to the file and is not returned.
 */
export async function createKeyInto(input: { cwd: string; projectId: string; name?: string; envFile?: string }, options: AccountOptions): Promise<{ id: string; projectId: string; environment: 'live' | 'test'; visible: string; written: string }> {
  const c = session(options);
  const file = envFileOf(input.envFile);
  ensureGitignored(input.cwd, file);
  const k = await accountCall<{ id: string; projectId: string; environment: 'live' | 'test'; key: string; visible: string }>('keys.create', { path: { projectId: input.projectId }, body: input.name ? { name: input.name } : {} }, { ...options, apiUrl: c.apiUrl, token: c.accountToken });
  writeEnvKey(input.cwd, k.key, file);
  return { id: k.id, projectId: k.projectId, environment: k.environment, visible: k.visible, written: file };
}

/** An account operation by its tool's input: path fields to the path, the rest to the body. */
export async function accountTool(op: OperationName, input: Record<string, unknown>, options: AccountOptions): Promise<unknown> {
  const c = session(options);
  const names = [...ROUTES[op].path.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]!);
  const path: Record<string, string> = {};
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (names.includes(k)) path[k] = String(v);
    else body[k] = v;
  }
  for (const n of names) if (!path[n]) throw new FilelayerError('invalid_argument', `${n} is required.`, { param: n });
  const out = await accountCall(op, { path, body }, { ...options, apiUrl: c.apiUrl, token: c.accountToken });
  return out === undefined ? { done: true } : out;
}
