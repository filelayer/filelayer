// The account operations from a terminal or an agent (M4): sign in with the device flow, keep the
// account token in a file of the user's own, and set up a Managed project with its key. The token
// is never printed, never returned, never put in argv: it goes from the answer of
// auth.deviceToken to the credentials file (mode 600) and from there to the Authorization header.
import { execFileSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { FilelayerError } from '../errors.ts';
import { ERRORS, ROUTES, type ErrorCode, type OperationName } from '../generated/api.ts';
import { SCHEMAS } from '../generated/schemas.ts';
import { isAccountToken } from '../keys.ts';
import { appApiUrl } from './diagnose.ts';

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
export const DEFAULT_API_URL = 'https://api.filelayer.dev';

/** auth.deviceStart's client, as the spec has it (Director and 06, 14 Dec). */
export const CLIENT = /^[A-Za-z0-9 ._()+/-]{1,60}$/;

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

/** An API URL as it is shown: without a user name or password, which a URL can carry and output should not. */
export function shownUrl(url: string): string {
  if (!URL.canParse(url)) return url;
  const u = new URL(url);
  if (!u.username && !u.password) return url;
  u.username = ''; u.password = '';
  return u.toString().replace(/\/+$/, '');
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
  // M4-C (06): mkdir's mode does not change a folder that already exists, such as a 755 one.
  // Tighten it when it is this user's own; leave anyone else's alone.
  const dir = statSync(dirname(path));
  if ((dir.mode & 0o077) !== 0 && typeof process.getuid === 'function' && dir.uid === process.getuid()) chmodSync(dirname(path), 0o700);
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

/** The mode bits of a file, or null when it does not exist. */
export function modeOf(path: string): number | null {
  return existsSync(path) ? statSync(path).mode & 0o777 : null;
}

/** The mode bits of the credentials file, for check and for tests. */
export function credentialsMode(env: Record<string, string | undefined> = process.env): number | null {
  const path = credentialsPath(env);
  return existsSync(path) ? statSync(path).mode & 0o777 : null;
}

/**
 * An operation of the project key that is not a file operation (diagnostics.request), over HTTPS to
 * the API of the environment, the key only in Authorization. Errors keep the spec's code.
 */
export async function accountCallWithKey<T = unknown>(op: OperationName, request: { path?: Record<string, string> }, key: string, options: AccountOptions): Promise<T> {
  const r = ROUTES[op];
  if (r.credential !== 'projectKey' || r.handler !== false || r.method !== 'GET') throw new Error(`${op} is not a Managed read with the project key`);
  const path = r.path.replace(/\{([a-zA-Z]+)\}/g, (_m, name: string) => encodeURIComponent(request.path?.[name] ?? ''));
  const res = await (options.fetch ?? fetch)(`${apiUrlOf(options)}/v1${path}`, { method: 'GET', headers: { accept: 'application/json', authorization: `Bearer ${key}` }, redirect: 'manual' });
  if (res.status === r.success) return (await res.json()) as T;
  let body: { error?: { code?: string; message?: string; details?: Record<string, unknown> } } = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  const code = body.error?.code;
  if (code && Object.hasOwn(ERRORS, code)) throw new FilelayerError(code as ErrorCode, body.error?.message, { details: body.error?.details ?? {} });
  throw new FilelayerError('internal', `${op}: the API answered ${res.status}.`);
}

/** One account operation over HTTPS. A token is sent only in Authorization. Errors keep the spec's code. */
export async function accountCall<T = unknown>(op: OperationName, request: { path?: Record<string, string>; query?: Record<string, string>; body?: unknown }, options: AccountOptions & { token?: string }): Promise<T> {
  const r = ROUTES[op];
  if (r.credential === 'projectKey') throw new Error(`${op} is not an account operation`);
  if (r.credential === 'accountToken' && !options.token) throw new FilelayerError('unauthenticated', 'Sign in first: npx filelayer login.', { details: { reason: 'account_token_required' } });
  const path = r.path.replace(/\{([a-zA-Z]+)\}/g, (_m, name: string) => encodeURIComponent(request.path?.[name] ?? ''));
  const headers: Record<string, string> = { accept: 'application/json' };
  if (r.credential === 'accountToken') headers['authorization'] = `Bearer ${options.token}`;
  const hasBody = r.method !== 'GET' && r.method !== 'DELETE';
  if (hasBody) headers['content-type'] = 'application/json';
  const query = new URLSearchParams(request.query ?? {}).toString();
  const res = await (options.fetch ?? fetch)(`${apiUrlOf(options)}/v1${path}${query ? `?${query}` : ''}`, { method: r.method, headers, ...(hasBody ? { body: JSON.stringify(request.body ?? {}) } : {}), redirect: 'manual' });
  // account.requestDeletion succeeds with 202 (link mailed) or 200 (confirmed): the spec lists both.
  const ok: number | readonly number[] = r.success;
  const success: readonly number[] = typeof ok === 'number' ? [ok] : ok;
  if (success.includes(res.status)) return (res.status === 204 ? undefined : await res.json()) as T;
  let body: { error?: { code?: string; message?: string; details?: Record<string, unknown>; param?: string } } = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  const code = body.error?.code;
  if (code && Object.hasOwn(ERRORS, code)) throw new FilelayerError(code as ErrorCode, body.error?.message, { details: body.error?.details ?? {}, ...(body.error?.param ? { param: body.error.param } : {}) });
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
  const client = options.client ?? `filelayer-cli ${process.platform}`;
  // What the approval page shows: checked here as the contract says, before anything is sent.
  if (!CLIENT.test(client)) throw new FilelayerError('invalid_argument', 'client is 1 to 60 letters, digits, spaces and . _ ( ) + / -, such as filelayer-cli/1.0.0 (darwin).', { param: 'client' });
  const start = await accountCall<{ deviceCode: string; userCode: string; verificationUriComplete: string; expiresIn: number; interval: number }>('auth.deviceStart', { body: { client } }, { ...options, apiUrl });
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

/**
 * M4-A (06): the files a key touches are plain files inside the app's folder. No part of envFile, nor
 * .env, nor .gitignore, may be a symbolic link, and the folder the key goes to must resolve inside
 * the app's folder; otherwise nothing is written and the error says which path and why.
 */
export function assertPlainFiles(cwd: string, file: string): void {
  const root = realpathSync(cwd);
  const stop = (path: string, why: string) => { throw new FilelayerError('invalid_argument', `${path} ${why}. Nothing was written and no key was created: Filelayer writes keys only to plain files inside the app's folder.`, { param: 'envFile' }); };
  const parts = file.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const rel = parts.slice(0, i).join('/');
    let st;
    try { st = lstatSync(join(root, rel)); } catch {
      // N69 (06): the key's file may be new, its folder may not. A missing folder would fail the write
      // after keys.create, and leave a key in the service written nowhere.
      if (i < parts.length) stop(rel, 'does not exist');
      break;
    }
    if (st.isSymbolicLink()) stop(rel, 'is a symbolic link');
    if (i < parts.length && !st.isDirectory()) stop(rel, 'is not a folder');
    if (i === parts.length && !st.isFile()) stop(rel, 'is not a plain file');
  }
  const dir = join(root, ...parts.slice(0, -1));
  if (existsSync(dir)) {
    const inside = relative(root, realpathSync(dir));
    if (inside.startsWith('..') || inside.startsWith(sep)) stop(parts.slice(0, -1).join('/'), 'is outside the app\'s folder');
  }
  try {
    const g = lstatSync(join(root, '.gitignore'));
    if (g.isSymbolicLink()) stop('.gitignore', 'is a symbolic link');
    if (!g.isFile()) stop('.gitignore', 'is not a plain file');
  } catch (e) { if (e instanceof FilelayerError) throw e; }
}

/**
 * M4-B (06): whether git ignores the file, asked of git itself inside a repository (git check-ignore,
 * no shell), so a later !.env, a rule in a subfolder or a global exclude count as git counts them.
 * Null outside a repository or without git: then only the lines of .gitignore can tell.
 */
export function gitIgnores(cwd: string, file: string): boolean | null {
  // N68 (06): the folder may carry its own .git/config (an unpacked archive, not a clone). Reading the
  // index would run its core.fsmonitor, and a hook path its hooks: both off for every call.
  const git = (args: string[]) => execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: ['ignore', 'ignore', 'ignore'], timeout: 10_000 });
  try { git(['rev-parse', '--is-inside-work-tree']); } catch { return null; }
  try { git(['check-ignore', '-q', '--', file]); return true; } catch (e) {
    return (e as { status?: number }).status === 1 ? false : null;
  }
}

/** The lines of .gitignore alone: for outside a repository. */
export function listedInGitignore(cwd: string, name: string): boolean {
  const path = join(cwd, '.gitignore');
  if (!existsSync(path)) return false;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l.startsWith('!'))) return false; // a negation: only git can say
  return lines.some((l) => l === name || l === `/${name}` || l === `${name}*` || (name.split('/').pop()!.startsWith('.env') && (l === '.env*' || l === '*.env')));
}

/**
 * The key's file listed in .gitignore, then checked: inside a repository git must say it ignores
 * it, or the key is not created (a !.env would put it in the next commit).
 */
export function ensureIgnoredOrStop(cwd: string, name: string): 'added' | 'already' {
  const added = ensureGitignored(cwd, name);
  if (gitIgnores(cwd, name) === false) {
    throw new FilelayerError('invalid_argument', `git does not ignore ${name}, even with it in .gitignore: a later rule such as !${name} brings it back. No key was created. Make git ignore ${name} (git check-ignore -v ${name} shows the rule), then try again.`, { param: 'envFile' });
  }
  return added ? 'added' : 'already';
}

/** .env listed in .gitignore before any key is written next to it. Returns whether it added the line. */
export function ensureGitignored(cwd: string, name = '.env'): boolean {
  const path = join(cwd, '.gitignore');
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l === name || l === `/${name}` || l === `${name}*` || l === '.env*' || l === '*.env')) return false;
  if (gitIgnores(cwd, name) === true) return false; // ignored by a rule elsewhere: nothing to add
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
export async function provisionManaged(input: { cwd: string; name: string; region: string; live?: boolean }, options: AccountOptions): Promise<ProvisionResult> {
  requireRegion(input.region);
  const env = options.env ?? process.env;
  const apiUrl = apiUrlOf(options);
  const c = readCredentials(env, apiUrl);
  if (!c) throw new FilelayerError('unauthenticated', 'No session for this API. Run npx filelayer login first.', { details: { reason: 'account_token_required' } });
  // Plain files inside the app, and .env ignored by git, before anything is created: if either
  // fails, no project, no key, no file.
  assertPlainFiles(input.cwd, '.env');
  const added = ensureIgnoredOrStop(input.cwd, '.env') === 'added';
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
export async function createKeyInto(input: { cwd: string; projectId: string; name?: string; envFile?: string }, options: AccountOptions): Promise<{ id: string; projectId: string; environment: 'live' | 'test'; visible: string; written: string; api: string; warning?: string }> {
  const c = session(options);
  const file = envFileOf(input.envFile);
  assertPlainFiles(input.cwd, file);
  ensureIgnoredOrStop(input.cwd, file);
  const k = await accountCall<{ id: string; projectId: string; environment: 'live' | 'test'; key: string; visible: string }>('keys.create', { path: { projectId: input.projectId }, body: input.name ? { name: input.name } : {} }, { ...options, apiUrl: c.apiUrl, token: c.accountToken });
  writeEnvKey(input.cwd, k.key, file);
  // Which API the key is for, and a warning when the app's SDK will call another one.
  const app = appApiUrl(input.cwd, options.env ?? process.env);
  const api = c.apiUrl.replace(/\/+$/, '');
  const [key, sdk, shell] = [shownUrl(api), shownUrl(app.api), app.shell ? shownUrl(app.shell) : undefined];
  const warning = api !== app.api
    ? `This key is for ${key}, the API of the session of filelayer login, but the app's SDK calls ${sdk} (${app.from})${shell ? `; this shell sets FILELAYER_API_URL to ${shell}, which only an app started from this shell gets` : ''}, and ${sdk} will refuse it as unauthenticated. Sign in to ${sdk} and create the key again, or set FILELAYER_API_URL in the app's .env.`
    : undefined;
  return { id: k.id, projectId: k.projectId, environment: k.environment, visible: k.visible, written: file, api: key, ...(warning ? { warning } : {}) };
}

/**
 * keys create and keys list from the CLI with no project id: the account's only project when it has
 * exactly one, returned so the output can say which it used; otherwise invalid_argument naming the
 * argument and how to find it, before anything is created. Without this, keys.create went out with an
 * empty path and the answer spoke of project keys and account tokens, which is not what was wrong.
 */
export interface ChosenProject { id: string; name: string; region: string; environment: 'live' | 'test' }
export async function projectIdOrOnly(given: unknown, command: 'keys create' | 'keys list', options: AccountOptions): Promise<{ id: string; chosen?: ChosenProject }> {
  if (typeof given === 'string' && given !== '') return { id: given };
  const c = session(options);
  const { projects } = await accountCall<{ projects: ChosenProject[] }>('projects.list', { path: {}, body: {} }, { ...options, apiUrl: c.apiUrl, token: c.accountToken });
  if (projects.length === 1) {
    const { id, name, region, environment } = projects[0]!;
    return { id, chosen: { id, name, region, environment } };
  }
  const hint = projects.length === 0
    ? 'This account has no project yet: create one with npx filelayer projects create <name> --region eu (or us), and use the id it answers.'
    : `This account has ${projects.length} projects: npx filelayer projects list shows their ids.`;
  throw new FilelayerError('invalid_argument', `${command} needs the project's id: npx filelayer ${command} <projectId>. ${hint}`, { param: 'projectId', details: { projects: projects.length } });
}

/** N330: a Managed project's files are stored in the region its customer chose, so there is no default. */
export const REGION_REQUIRED = 'A Managed project needs a region, where its files are stored: add --region eu or --region us. Nothing was created. An agent asks the person which one; it does not choose.';
export function requireRegion(region: unknown): void {
  if (typeof region !== 'string' || region === '') throw new FilelayerError('invalid_argument', REGION_REQUIRED, { param: 'region' });
}

/**
 * An account operation by its tool's input: path fields to the path, the fields the spec puts in the
 * query (account.usageHistory's limit and cursor) to the query, the rest to the body. Until
 * usageHistory no account operation had a query, and a GET dropped every field but the path's.
 */
export async function accountTool(op: OperationName, input: Record<string, unknown>, options: AccountOptions): Promise<unknown> {
  if (op === 'projects.create') requireRegion(input['region']);
  // The CLI hands every value as text: the spend limit is whole cents.
  if (op === 'account.setSpendLimit' && typeof input['cents'] === 'string' && /^\d+$/.test(input['cents'])) input = { ...input, cents: Number(input['cents']) };
  const c = session(options);
  const names = [...ROUTES[op].path.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]!);
  const inQuery = Object.keys((SCHEMAS.operations as Record<string, { query: { properties?: Record<string, unknown> } | null } | undefined>)[op]?.query?.properties ?? {});
  const path: Record<string, string> = {};
  const query: Record<string, string> = {};
  const body: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (names.includes(k)) path[k] = String(v);
    else if (inQuery.includes(k)) { if (v !== undefined && v !== null && v !== '') query[k] = String(v); }
    else body[k] = v;
  }
  if (op === 'keys.revoke' && !path['keyId']) throw new FilelayerError('invalid_argument', "keys revoke needs the key's id: npx filelayer keys revoke <keyId>. npx filelayer keys list <projectId> shows the ids of a project's keys.", { param: 'keyId' });
  for (const n of names) if (!path[n]) throw new FilelayerError('invalid_argument', `${n} is required.`, { param: n });
  const out = await accountCall(op, { path, query, body }, { ...options, apiUrl: c.apiUrl, token: c.accountToken });
  // N65 (06): a listed key never carries the key, whatever the service answers.
  if (op === 'keys.list' && out && typeof out === 'object' && Array.isArray((out as { keys?: unknown }).keys)) {
    return { ...(out as object), keys: (out as { keys: Array<Record<string, unknown>> }).keys.map(({ key: _key, ...k }) => k) };
  }
  return out === undefined ? { done: true } : out;
}
