// diagnose (D095-4): why a call failed, from the error the app got and the setup around it, so the
// customer's agent can fix it without a ticket. Reads the environment and the app's .env files to
// check the key's form; never sends the key, never returns it, never returns a part of it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ERRORS, type ErrorCode } from '../generated/api.ts';
import { apiKeyFormat, isAccountToken, parseApiKey } from '../keys.ts';
import { accountCallWithKey, apiUrlOf, credentialsPath, DEFAULT_API_URL, gitIgnores, listedInGitignore, modeOf, readCredentials, shownUrl } from './account.ts';
import { FilelayerError } from '../errors.ts';

export interface DiagnoseInput {
  code?: string;
  message?: string;
  requestId?: string;
  details?: Record<string, unknown>;
}

export interface Finding { id: string; severity: 'error' | 'warning' | 'ok'; message: string; fix: string }

export interface DiagnoseOutput {
  code: string | null;
  meaning: string | null;
  fix: string | null;
  requestId: string | null;
  findings: Finding[];
}

const ENV_FILES = ['.env', '.env.local', '.env.development.local', '.env.production.local'];
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

/** FILELAYER_API_KEY from the environment, else from the first .env file that sets it, with where it came from. */
function keyOf(cwd: string, env: Record<string, string | undefined>): { key: string; from: string } | null {
  if (env['FILELAYER_API_KEY']) return { key: env['FILELAYER_API_KEY'], from: 'the environment' };
  for (const f of ENV_FILES) {
    const p = join(cwd, f);
    if (!existsSync(p)) continue;
    const m = /^\s*(?:export\s+)?FILELAYER_API_KEY\s*=\s*["']?([^"'\s#]*)/m.exec(readFileSync(p, 'utf8'));
    if (m && m[1]) return { key: m[1], from: f };
  }
  return null;
}

/**
 * The API the app's SDK will call, as the app sees it: FILELAYER_API_URL from the app's .env files in
 * the order next dev reads them (.env.development.local, .env.local, .env.development, .env), else the
 * default. This shell's environment is not the app's: an app started from another shell, or deployed,
 * does not have it, and that was the case on 27 Dec 2026 (a shell set to staging, a session for
 * staging, an app calling the default and a 401 on its first call). When this shell sets another
 * value it is returned as shell, so the message can name both.
 */
const APP_ENV_ORDER = ['.env.development.local', '.env.local', '.env.development', '.env'];
export function appApiUrl(cwd: string, env: Record<string, string | undefined>): { api: string; from: string; shell?: string } {
  const shellValue = env['FILELAYER_API_URL'] ? env['FILELAYER_API_URL'].replace(/\/+$/, '') : undefined;
  let found: { api: string; from: string } = { api: DEFAULT_API_URL, from: 'the default, as no .env file of the app sets FILELAYER_API_URL' };
  for (const f of APP_ENV_ORDER) {
    const p = join(cwd, f);
    if (!existsSync(p)) continue;
    const m = /^\s*(?:export\s+)?FILELAYER_API_URL\s*=\s*["']?([^"'\s#]*)/m.exec(readFileSync(p, 'utf8'));
    if (m && m[1]) { found = { api: m[1].replace(/\/+$/, ''), from: f }; break; }
  }
  return shellValue && shellValue !== found.api ? { ...found, shell: shellValue } : found;
}

/** git's answer inside a repository (M4-B), the lines of .gitignore outside one. */
function gitignored(cwd: string, file: string): boolean {
  return gitIgnores(cwd, file) ?? listedInGitignore(cwd, file);
}

export function diagnose(input: DiagnoseInput = {}, options: { cwd?: string; env?: Record<string, string | undefined> } = {}): DiagnoseOutput {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const code = typeof input.code === 'string' && Object.hasOwn(ERRORS, input.code) ? (input.code as ErrorCode) : null;
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  if (input.code && !code) add({ id: 'unknown_code', severity: 'warning', message: `${input.code} is not a Filelayer error code.`, fix: 'Pass the error.code field of the answer, as it came.' });

  // The key: its form, its kind and where it sits. Never echoed.
  const found = keyOf(cwd, env);
  if (!found) {
    add({ id: 'key_missing', severity: code && ['unauthenticated', 'config_api_key'].includes(code) ? 'error' : 'warning', message: 'No FILELAYER_API_KEY in the environment nor in the app\'s .env files.', fix: 'Run npx filelayer login, then keys_create (or init --managed --apply), which writes it to .env.' });
  } else if (isAccountToken(found.key)) {
    add({ id: 'key_is_account_token', severity: 'error', message: `FILELAYER_API_KEY in ${found.from} is an account token (fl_acct_), the session of login. It reaches projects and keys, not files.`, fix: 'Create a project key with keys_create and put that one in FILELAYER_API_KEY. Then run logout and login again: the token has been where keys go.' });
  } else if (apiKeyFormat(found.key) === null) {
    add({ id: 'key_malformed', severity: 'error', message: `FILELAYER_API_KEY in ${found.from} is not a Filelayer key: its prefix, length or checksum is wrong.`, fix: ERRORS.config_api_key.fix });
  } else {
    const kind = parseApiKey(found.key)?.environment ?? 'a later format';
    add({ id: 'key_form', severity: 'ok', message: `FILELAYER_API_KEY in ${found.from} has a valid form (${kind}).`, fix: '' });
    // M4-C (06): a key's file that others on this machine can read.
    const mode = found.from !== 'the environment' ? modeOf(join(cwd, found.from)) : null;
    if (mode !== null && (mode & 0o077) !== 0) {
      add({ id: 'key_file_readable', severity: 'warning', message: `${found.from} holds the key and other users of this machine can read it (mode ${mode.toString(8)}).`, fix: `chmod 600 ${found.from}` });
    }
    if (found.from !== 'the environment' && !gitignored(cwd, found.from)) {
      add({ id: 'key_not_gitignored', severity: 'error', message: `${found.from} holds the key and is not in .gitignore.`, fix: `Add ${found.from} to .gitignore before the next commit. If it was ever committed or pushed, revoke the key (keys_revoke) and create another.` });
    }
    if (code === 'unauthenticated' && !input.details?.['reason']) {
      add({ id: 'key_refused', severity: 'warning', message: 'The key has a valid form, so the API refused it: revoked, of another project, or its project suspended.', fix: 'Check it with keys_list (visible is its first 8 random characters); create another with keys_create if it was revoked.' });
    }
  }
  if (input.details?.['reason'] === 'account_token_required') add({ id: 'needs_account_token', severity: 'error', message: 'A project key was used on an account operation.', fix: 'Account operations use the session of npx filelayer login, not FILELAYER_API_KEY.' });
  if (input.details?.['reason'] === 'project_key_required') add({ id: 'needs_project_key', severity: 'error', message: 'An account token was used on a file operation.', fix: 'File operations use the project key in FILELAYER_API_KEY (keys_create).' });

  // M4-C (06): the session of login, readable by others.
  const sessionMode = modeOf(credentialsPath(env));
  if (sessionMode !== null && (sessionMode & 0o077) !== 0) {
    add({ id: 'session_file_readable', severity: 'error', message: `The session of filelayer login (${credentialsPath(env)}) can be read by other users of this machine (mode ${sessionMode.toString(8)}).`, fix: `chmod 600 ${credentialsPath(env)}, or run npx filelayer logout and login again, which writes it as 600.` });
  }

  // The API's address.
  const api = env['FILELAYER_API_URL'];
  if (api) {
    const u = URL.canParse(api) ? new URL(api) : null;
    if (!u || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.includes(u.hostname)))) {
      add({ id: 'api_url', severity: 'error', message: 'FILELAYER_API_URL is not an https URL (plain http is for this machine only).', fix: `Remove it to use ${DEFAULT_API_URL}, or give an https URL.` });
    }
  }

  // The session of login against the API the app's SDK calls: keys made with a session for one API
  // are refused by the other.
  const signedIn = readCredentials(env);
  if (signedIn) {
    const app = appApiUrl(cwd, env);
    const session = signedIn.apiUrl.replace(/\/+$/, '');
    const [mine, sdk, shell] = [shownUrl(session), shownUrl(app.api), app.shell ? shownUrl(app.shell) : undefined];
    if (session !== app.api) {
      add({ id: 'session_api', severity: 'warning', message: `The session of filelayer login is for ${mine}, but the app's SDK calls ${sdk} (${app.from})${shell ? `; this shell sets FILELAYER_API_URL to ${shell}, which an app started elsewhere does not have` : ''}. Projects and keys made with this session exist only at ${mine}, and ${sdk} refuses those keys as unauthenticated.`, fix: `Sign in to the API the app calls: npx filelayer logout, then npx filelayer login with FILELAYER_API_URL unset (or set to ${sdk}), and create the key again.` });
    } else if (app.shell && app.shell !== session) {
      // The app's .env files name the session's API, but an app started from this shell keeps the
      // shell's value: Next.js does not replace what is already in the environment.
      const named = APP_ENV_ORDER.includes(app.from) ? `which the app's ${app.from} names` : 'which the app\'s SDK calls when no .env file of the app sets FILELAYER_API_URL';
      add({ id: 'session_api', severity: 'warning', message: `The session of filelayer login is for ${mine}, ${named}, but this shell sets FILELAYER_API_URL to ${shell}, and an app started from this shell calls ${shell}, because Next.js keeps a value already in the environment. ${shell} refuses keys made with this session as unauthenticated.`, fix: `Start the app from a shell without FILELAYER_API_URL, or set it to ${mine}.` });
    }
  }

  // The session of login, for the account tools.
  if (code && ['unauthenticated', 'authorization_pending', 'expired_token', 'access_denied', 'slow_down'].includes(code) || input.details?.['reason'] === 'account_token_required') {
    const session = readCredentials(env);
    add(session
      ? { id: 'session', severity: 'ok', message: `Signed in as ${session.account.email} until ${session.expiresAt}.`, fix: '' }
      : { id: 'session', severity: 'warning', message: 'No session of login on this machine, or it expired.', fix: 'Run npx filelayer login.' });
  }

  const requestId = typeof input.requestId === 'string' && /^[\w.:-]{1,128}$/.test(input.requestId) ? input.requestId : null;
  return {
    code,
    meaning: code ? ERRORS[code].meaning : null,
    fix: code ? ERRORS[code].fix : null,
    requestId,
    findings,
  };
}

export interface RequestRecord { requestId: string; operation: string | null; status: number; code: string | null; region: string; at: string }

/**
 * diagnostics.request for the requestId of an error (Managed): what the service recorded about it.
 * The project key goes only to the API of FILELAYER_API_URL (or the default), never to an address an
 * argument names, and only in Authorization. Null with a finding when there is nothing to ask with.
 */
export async function lookupRequest(requestId: string, options: { cwd?: string; env?: Record<string, string | undefined>; fetch?: typeof fetch } = {}): Promise<{ request: RequestRecord | null; finding: Finding }> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(requestId)) return { request: null, finding: { id: 'request_id', severity: 'warning', message: 'The requestId does not look like one this API gives.', fix: 'Pass error.requestId as it came in the answer.' } };
  const found = keyOf(cwd, env);
  if (!found || apiKeyFormat(found.key) === null) return { request: null, finding: { id: 'request_not_looked_up', severity: 'warning', message: 'No valid FILELAYER_API_KEY here, so the request was not looked up.', fix: 'Run diagnose where the app\'s key is set, or give support the requestId.' } };
  // N94: every finding names the API it asked, so a wrong FILELAYER_API_URL shows.
  let host = '';
  try { host = new URL(apiUrlOf({ env })).host; } catch { /* reported below */ }
  try {
    const answer = await accountCallWithKey<unknown>('diagnostics.request', { path: { requestId } }, found.key, { env, ...(options.fetch ? { fetch: options.fetch } : {}) });
    // N95: the answer is used only when it is a RequestRecord, for the requestId asked.
    const request = asRequestRecord(answer, requestId);
    if (!request) return { request: null, finding: { id: 'request_lookup_failed', severity: 'warning', message: `${host} answered diagnostics.request with something that is not a record of ${requestId}.`, fix: 'Check FILELAYER_API_URL, or give support the requestId.' } };
    return { request, finding: { id: 'request', severity: request.status >= 400 ? 'error' : 'ok', message: `${host}: ${request.operation ?? 'the request'} answered ${request.status}${request.code ? ` ${request.code}` : ''} in ${request.region} at ${request.at}.`, fix: fixFor(request.code) } };
  } catch (e) {
    if (e instanceof FilelayerError && e.code === 'not_found') return { request: null, finding: { id: 'request_not_found', severity: 'warning', message: `${host} has no request ${requestId} for this key's project in the last 7 days.`, fix: 'Check that the key is the one of the app that got the error, and FILELAYER_API_URL; requests are kept 7 days.' } };
    const why = e instanceof FilelayerError ? e.code : 'the API could not be reached';
    return { request: null, finding: { id: 'request_lookup_failed', severity: 'warning', message: `The request could not be looked up (${why})${why === 'config_api_url' ? ': FILELAYER_API_URL is not an https URL' : ` at ${apiUrlOf({ env })}`}.`, fix: 'Give support the requestId.' } };
  }
}

const OPERATION = /^[a-z][a-zA-Z]{0,30}\.[a-z][a-zA-Z]{0,40}$/;
const UTC_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;

/** RequestRecord as the spec has it, closed, for the requestId that was asked; anything else is null. */
function asRequestRecord(v: unknown, requestId: string): RequestRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  const keys = ['requestId', 'operation', 'status', 'code', 'region', 'at'];
  if (Object.keys(r).some((k) => !keys.includes(k)) || keys.some((k) => !(k in r))) return null;
  const nullableText = (x: unknown, max: number) => x === null || (typeof x === 'string' && x.length <= max);
  if (r['requestId'] !== requestId) return null;
  // N97: an operation name as the spec writes them, an ISO 8601 UTC time of bounded length, and a
  // code only when it is one of ERRORS (another is shown as null, never echoed).
  if (!(r['operation'] === null || (typeof r['operation'] === 'string' && OPERATION.test(r['operation'])))) return null;
  if (!nullableText(r['code'], 100)) return null;
  if (!Number.isInteger(r['status']) || (r['status'] as number) < 100 || (r['status'] as number) > 599) return null;
  if (typeof r['region'] !== 'string' || !/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(r['region'])) return null;
  if (typeof r['at'] !== 'string' || r['at'].length > 30 || !UTC_TIME.test(r['at']) || Number.isNaN(Date.parse(r['at']))) return null;
  const code = typeof r['code'] === 'string' && Object.hasOwn(ERRORS, r['code']) ? r['code'] : null;
  return { ...(r as unknown as RequestRecord), code };
}

/** The fix of an error code of this API, or '' for anything else, a name every object has included. */
export function fixFor(code: string | null | undefined): string {
  return typeof code === 'string' && Object.hasOwn(ERRORS, code) ? ERRORS[code as ErrorCode].fix : '';
}
