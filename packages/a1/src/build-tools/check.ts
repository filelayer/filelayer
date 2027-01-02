// check: verify an integration and say exactly what to fix. It reads the setup file the way a
// reviewer would (where resolveActor gets the user, the workspace and the role) and asks the
// running app's handler, without a session, whether it answers as it should. The environment is
// the process's, over the project's .env, .env.local and .env.development.local (as Next.js loads
// them). Self-hosted, it connects to DATABASE_URL with the app's own pg and reads the schema's
// version, and sends the bucket a CORS preflight. What it cannot check is an error, never a pass.
// No value is printed.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { ERRORS } from '../generated/api.ts';
import { SCHEMA_VERSION, schemaVerdict, type Queryable } from '../schema.ts';
import { apiKeyFormat } from '../keys.ts';
import { S3Storage } from '../storage-s3.ts';
import { readAuthMiddleware, type MiddlewareReading } from './middleware.ts';

export interface CheckInput {
  baseUrl?: string;
}

export interface Finding {
  id: string;
  /** info: something check found and reports, which is not a problem (D194 C01: an upload-only CORS rule). */
  severity: 'error' | 'warning' | 'info';
  file?: string;
  line?: number;
  message: string;
  fix: string;
}

export interface CheckOutput {
  ok: boolean;
  findings: Finding[];
  /** typescript: resolveActor read with the project's own TypeScript parser, following variables. limited: line by line. */
  analysis: 'typescript' | 'limited';
}

const SETUP_FILES = ['lib/filelayer.ts', 'src/lib/filelayer.ts', 'src/filelayer.ts', 'filelayer.ts', 'lib/filelayer.js', 'src/lib/filelayer.js', 'src/filelayer.js', 'filelayer.js'];
const WORKSPACE_WORDS = /(workspace|org|organi[sz]ation|tenant|team|account|project)/i;
const REQUEST_PARTS = /(searchParams|\.query\b|\.params\b|\.body\b|\.json\(\)|headers\.get\(|req\.get\(|req\.header\()/;
// A role literal as the fallback of || or ??, or as the last branch of a ternary.
const ROLE_FALLBACK = /(?:\|\||\?\?)\s*(["'`])(?:viewer|member|admin|owner)\1/;
const ROLE_TERNARY = /\?[^:?\n]*[^?]:\s*(["'`])(?:viewer|member|admin|owner)\1/;
const ROLES_LITERAL = new Set(['viewer', 'member', 'admin', 'owner']);
const ROLE_FIX = 'Give the role your membership records hold, and null when the user is not a member of the workspace (Filelayer then answers not_found). A role that is not in your mapping gets null, never a fallback.';
/** fallback: a role literal after || or ?? (an error). ternary: a conditional whose last branch is one (a warning). */
type RoleDefault = { kind: 'fallback' | 'ternary'; text: string; line: number };
/** What the browser controls: the URL, route parameters, the body, and headers other than the session's own. */
const BROWSER_SOURCES = /(searchParams|\.query\b|\.params\b|\.body\b|\.json\(\)|(headers\.get|req\.get|req\.header|\.headers)\s*[([]\s*["'`](?!cookie|authorization)[^"'`]*["'`])/i;

export async function check(input: CheckInput = {}, options: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<CheckOutput> {
  const cwd = options.cwd ?? process.cwd();
  const env = { ...dotEnv(cwd), ...(options.env ?? process.env) };
  const baseUrl = (input.baseUrl ?? `http://localhost:${/^\d{1,5}$/.test(env['PORT'] ?? '') ? env['PORT'] : '3000'}`).replace(/\/+$/, '');
  const findings: Finding[] = [];

  // 1. The setup file and its resolveActor.
  const setup = SETUP_FILES.find((f) => existsSync(join(cwd, f)) && /\bfilelayer\s*\(/.test(readFileSync(join(cwd, f), 'utf8')));
  let mount = '/api/filelayer';
  let selfHosted = false;
  let analysis: CheckOutput['analysis'] = 'limited';
  if (!setup) {
    findings.push({ id: 'setup_missing', severity: 'error', message: 'No Filelayer setup file (a file that calls filelayer(...)) in the usual places.', fix: 'Run npx filelayer init --apply, or keep the setup in lib/filelayer.ts or src/filelayer.ts.' });
  } else {
    const source = readFileSync(join(cwd, setup), 'utf8');
    mount = /mount:\s*["'`]([^"'`]+)["'`]/.exec(source)?.[1] ?? mount;
    selfHosted = /\bdatabase\s*:/.test(source) || /\bstorage\s*:/.test(source);
    const actor = extractResolveActor(source);
    if (!actor) {
      findings.push({ id: 'resolve_actor_missing', severity: 'error', file: setup, message: 'filelayer(...) has no resolveActor.', fix: ERRORS.config_no_resolve_actor.fix });
    } else {
      const line = (offset: number) => source.slice(0, offset).split('\n').length;
      if (!/\brole\b/.test(actor.body)) {
        findings.push({ id: 'resolve_actor_role', severity: 'error', file: setup, line: line(actor.start), message: 'resolveActor does not return a role. Filelayer never assumes one: every request would be refused with actor_role_missing.', fix: ERRORS.actor_role_missing.fix });
      }
      // The hole the product exists to close: the workspace taken from what the browser sent; and a
      // role by default, which whoever your records do not place in the workspace gets anyway. With
      // the project's TypeScript, variables are followed and expressions read whole; without it,
      // line by line.
      const traced = analyzeActor(cwd, setup, source);
      const roleFinding = (r: RoleDefault, at: number) => findings.push(r.kind === 'fallback'
        ? { id: 'resolve_actor_role', severity: 'error', file: setup, line: at, message: `resolveActor gives a role by default: ${r.text}`, fix: ROLE_FIX }
        : { id: 'resolve_actor_role', severity: 'warning', file: setup, line: at, message: `resolveActor ends a conditional with a fixed role: ${r.text}. Correct only if every branch comes from a membership you have checked.`, fix: ROLE_FIX });
      if (traced) {
        for (const r of traced.roles) roleFinding(r, r.line);
      } else actor.body.split('\n').forEach((text, i) => {
        if (!/\brole\b/.test(text)) return;
        const kind = ROLE_FALLBACK.test(text) ? 'fallback' : ROLE_TERNARY.test(text) ? 'ternary' : null;
        if (kind) roleFinding({ kind, text: text.trim(), line: 0 }, line(actor.start) + i);
      });
      if (traced) {
        analysis = 'typescript';
        for (const t of traced.workspace) findings.push({ id: 'resolve_actor_from_request', severity: 'error', file: setup, line: t.line, message: `resolveActor takes the workspace from the request itself: ${t.text}`, fix: 'Take the workspace from the signed-in session or your own records of where the user is working, never from the URL, the body or a header the browser sets.' });
      } else actor.body.split('\n').forEach((text, i) => {
        if (REQUEST_PARTS.test(text) && WORKSPACE_WORDS.test(text)) {
          findings.push({ id: 'resolve_actor_from_request', severity: 'error', file: setup, line: line(actor.start) + i, message: `resolveActor takes the workspace from the request itself: ${text.trim()}`, fix: 'Take the workspace from the signed-in session or your own records of where the user is working, never from the URL, the body or a header the browser sets.' });
        }
      });
      if (/new URL\(\s*(req|request)\.url/.test(actor.body) && !findings.some((f) => f.id === 'resolve_actor_from_request')) {
        findings.push({ id: 'resolve_actor_reads_url', severity: 'warning', file: setup, line: line(actor.start), message: 'resolveActor parses the request URL.', fix: 'If the workspace comes from it, take it from the session instead; prove_isolation tests exactly this.' });
      }
    }
  }

  // 2. The backend. Self-hosted: the database and the bucket, each checked for real, or an error
  // that says what could not be checked. A check that could not look is never a pass.
  const missing = (names: string[]) => names.filter((n) => !env[n]);
  const unchecked: string[] = [];
  if (setup && !selfHosted) {
    if (missing(['FILELAYER_API_KEY']).length) findings.push({ id: 'api_key_missing', severity: 'error', message: 'FILELAYER_API_KEY is not set in this environment.', fix: 'Set FILELAYER_API_KEY to the project\'s key (fl_live_... or fl_test_...).' });
    // Its shape and checksum, offline: a key copied with a character missing fails here, not on the first call.
    else if (!apiKeyFormat(env['FILELAYER_API_KEY']!.trim())) findings.push({ id: 'api_key_invalid', severity: 'error', message: 'FILELAYER_API_KEY is not a Filelayer key: its format or its checksum is wrong (it was probably copied incompletely).', fix: 'Copy the key again, whole, from where it was created (it starts fl_live_ or fl_test_).' });
  }
  if (selfHosted) {
    if (missing(['DATABASE_URL']).length) unchecked.push('the database (DATABASE_URL is not set)');
    else {
      const db = await database(cwd, env['DATABASE_URL']!);
      if (typeof db === 'string') unchecked.push(db);
      else findings.push(...db);
    }
    const pub = env['FILELAYER_PUBLIC_URL'];
    if (pub && isPlainHttpElsewhere(pub)) findings.push({ id: 'public_url_not_https', severity: 'warning', message: `FILELAYER_PUBLIC_URL is ${new URL(pub).origin}: plain http outside this machine. Share links and upload URLs built from it can be read or changed on the way.`, fix: 'Use the https URL people reach the app at. Plain http is fine only for localhost, 127.0.0.1 and [::1].' });
    if (missing(['FILELAYER_PUBLIC_URL']).length) findings.push({ id: 'public_url_missing', severity: 'warning', message: 'FILELAYER_PUBLIC_URL is not set in this environment (it may be set only where the app runs). Without it, uploads through the handler, share links and public files fail with config_public_url.', fix: 'Set FILELAYER_PUBLIC_URL to the URL people reach the app at.' });
    const s3 = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'];
    // s3() checks its settings on first use, not at start: an app missing them starts, and its
    // first file request fails with a 500. Say so here.
    const unset = missing(s3);
    if (unset.length && unset.length < s3.length) {
      findings.push({ id: 's3_settings_missing', severity: 'error', message: `${unset.join(', ')} ${unset.length === 1 ? 'is' : 'are'} not set in this environment; every file request would fail.`, fix: 'Set the bucket settings where the app runs, and where it builds if the build loads the setup file.' });
    } else if (unset.length === s3.length) {
      unchecked.push('the bucket (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are not set)');
    }
    if (unset.length === 0) {
      if (!URL.canParse(env['S3_ENDPOINT']!) || !/^https?:$/.test(new URL(env['S3_ENDPOINT']!).protocol)) {
        findings.push({ id: 's3_endpoint_invalid', severity: 'error', message: 'S3_ENDPOINT is not an http(s) URL.', fix: 'Set S3_ENDPOINT to the bucket service\'s endpoint, such as https://<account>.r2.cloudflarestorage.com, without the bucket (with a path only for a service served under one, such as Supabase Storage\'s /storage/v1/s3).' });
      } else {
        findings.push(...(await bucketCors(env['S3_ENDPOINT']!, env['S3_BUCKET']!, baseUrl)));
        if (!findings.some((f) => f.id === 'bucket_unreachable')) findings.push(...(await bucketCorsAnyOrigin(env['S3_ENDPOINT']!, env['S3_BUCKET']!, baseUrl)));
        if (!findings.some((f) => f.id === 'bucket_unreachable')) findings.push(...(await bucketAccess(env)));
        // A warning (the CORS rule lets any site in) does not stop the checks after it; an error does, except
        // bucket_cors: a browser's CORS rule changes nothing for the app's own signed calls, which come next.
        const bucketBroken = () => findings.some((f) => f.id.startsWith('bucket_') && f.id !== 'bucket_cors' && f.severity === 'error');
        if (!bucketBroken()) findings.push(...(await bucketCopies(env)));
        const skipped = bucketBroken() ? 'the bucket did not answer the checks before it' : findings.some((f) => f.id === 'storage_unsafe') ? 'the bucket acts on unsigned copy headers (storage_unsafe), so check writes nothing more to it' : null;
        if (!skipped) findings.push(...(await bucketExposure(env)));
        // D194, 06: a skipped check is said, never silent: the files already in the bucket may still be readable.
        else findings.push({ id: 'bucket_settings_unchecked', severity: 'warning', message: `Could not check whether the bucket answers requests with no credentials, its public access block or its versioning: ${skipped}. This is not a pass.`, fix: 'Fix the error above and run check again.' });
      }
    }
  }

  if (unchecked.length) {
    findings.push({ id: 'config_missing', severity: 'error', message: `Could not check ${unchecked.join(', nor ')}: this is not a pass.`, fix: 'Run check where the app\'s settings are: export them, or keep them in .env, .env.local or .env.development.local in the project.' });
  }

  // 3. The running handler, without a session.
  let answer: Response | null = null;
  try {
    answer = await fetch(`${baseUrl}${mount}/files`, { headers: { 'x-workspace-id': 'filelayer-check' }, redirect: 'manual' });
  } catch {
    findings.push({ id: 'app_not_running', severity: 'error', message: `Nothing answers at ${baseUrl}${input.baseUrl ? '' : ` (port ${env['PORT'] ? 'from PORT' : '3000, the default'})`}.`, fix: 'Start the app, or say where it runs: npx filelayer check --baseUrl http://localhost:<port>.' });
  }
  if (answer) {
    const mw = readAuthMiddleware(cwd, [`${mount}/(.*)`]);
    const body = (await answer.json().catch(() => null)) as { error?: { code?: string } } | null;
    const code = body?.error?.code;
    if (answer.status === 401 && code === 'unauthenticated') {
      // The handler is mounted, and resolveActor returned nothing for a request with no session.
    } else if (!code && authAnswered(answer, mw)) {
      const by = fromClerk(answer) || mw ? 'Clerk\'s auth.protect() in the middleware' : 'an auth middleware';
      findings.push({ id: 'handler_behind_auth_middleware', severity: 'error', ...(mw ? { file: mw.path } : {}), message: `${mount} answered ${answer.status} before the Filelayer handler ran: ${by} refused the request. Uploads from signed-in users may work, but share links (/l/) and public files (/p/) need to reach the handler signed out.`, fix: mw && mw.state !== 'open' ? mw.advice : `Leave ${mount} and everything under it out of the auth middleware's protection: the Filelayer handler checks the session itself (resolveActor, 401 without one).` });
    } else if (answer.status === 404 && !code) {
      const route = existsSync(join(cwd, 'app')) || existsSync(join(cwd, 'src', 'app'));
      const routeFile = ['app', 'src/app'].map((d) => `${d}/api/filelayer/[...path]/route.ts`).find((f) => existsSync(join(cwd, f)));
      findings.push({ id: 'handler_not_mounted', severity: 'error', message: `${mount} is not served by the Filelayer handler (${answer.status} without a Filelayer error).${routeFile ? ` ${routeFile} exists, so the likely cause is a middleware in front of it that answers 404, such as an auth middleware that protects ${mount}.` : ''}`, fix: routeFile ? `Leave ${mount} and everything under it out of the auth middleware's protection: the Filelayer handler checks the session itself (resolveActor, 401 without one).` : route ? 'Add app/api/filelayer/[...path]/route.ts with: export const { GET, POST, PUT, DELETE } = fl.handlers.next' : 'With Express, add app.use(fl.options.mount, fl.handlers.express) right after express(), before any body parser.' });
    } else if (answer.ok) {
      findings.push({ id: 'resolve_actor_without_session', severity: 'error', message: 'A request with no session got an answer: resolveActor returned an actor for it (possibly from the workspace named in the request).', fix: 'Return null from resolveActor when there is no signed-in user.' });
    } else if (code === 'actor_role_missing') {
      findings.push({ id: 'resolve_actor_role', severity: 'error', message: 'The handler answered actor_role_missing to a request with no session.', fix: ERRORS.actor_role_missing.fix });
    } else {
      findings.push({ id: 'handler_unexpected', severity: 'error', message: `The handler answered ${answer.status}${code ? ` ${code}` : ''} to a request with no session; 401 unauthenticated was expected.`, fix: code && Object.hasOwn(ERRORS, code) ? ERRORS[code as keyof typeof ERRORS].fix : 'Look at the app\'s server log for this request.' });
    }
  }

  // 3b. A change from a page at the address the app answers on: refused, the handler does not count
  // that origin as the app's own (www and without, a preview URL, localhost and 127.0.0.1).
  if (answer?.status === 401) {
    const origin = new URL(baseUrl).origin;
    const change = await fetch(`${baseUrl}${mount}/uploads`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: '{}', redirect: 'manual' }).catch(() => null);
    const refused = (await change?.json().catch(() => null)) as { error?: { code?: string } } | null;
    if (change?.status === 403 && refused?.error?.code === 'cross_site_request') {
      const configured = [env['FILELAYER_PUBLIC_URL'], ...(env['FILELAYER_ALLOWED_ORIGINS'] ?? '').split(',')].map((o) => o?.trim()).filter(Boolean);
      findings.push({ id: 'origin_not_allowed', severity: 'warning', message: `The app answers at ${origin}, and the handler refuses changes from pages there${configured.length ? ` (this environment sets: ${configured.join(', ')})` : ''}.`, fix: `If people use the app at ${origin}, add it to allowedOrigins in filelayer({ ... }) or to FILELAYER_ALLOWED_ORIGINS.` });
    }
  }

  // 4. The cleanup route, when the project has one: called with no secret, it must answer its own
  // 401. A redirect, or a 401 without its header, is a middleware in front of it, which the
  // scheduler would meet too.
  const cronFile = ['app', 'src/app'].map((d) => `${d}/api/cron/filelayer-jobs/route.ts`).find((f) => existsSync(join(cwd, f)));
  if (cronFile && answer) {
    const path = '/api/cron/filelayer-jobs';
    const cron = await fetch(`${baseUrl}${path}`, { redirect: 'manual' }).catch(() => null);
    const fix = `Leave ${path} out of the auth middleware's matcher: the route checks Authorization: Bearer <CRON_SECRET> itself.`;
    if (!cron) {
      findings.push({ id: 'cron_route_unreachable', severity: 'warning', file: cronFile, message: `${path} did not answer.`, fix: 'Look at the app\'s server log for this request.' });
    } else if (cron.status === 401 && cron.headers.get('x-filelayer-cron') === 'refused') {
      // The route's own refusal: the scheduler, with the secret, gets through.
    } else if (cron.status >= 300 && cron.status < 400) {
      findings.push({ id: 'cron_route_behind_middleware', severity: 'error', file: cronFile, message: `${path} answered a redirect (${cron.status}${cron.headers.get('location') ? ` to ${new URL(cron.headers.get('location')!, baseUrl).pathname}` : ''}): a middleware stands in front of it, and the scheduler would be redirected too.`, fix });
    } else if (cron.status === 401 || cron.status === 403) {
      findings.push({ id: 'cron_route_behind_middleware', severity: 'error', file: cronFile, message: `${path} answered ${cron.status} without the route's own header: a middleware refused it before the route ran.`, fix });
    } else if (cron.ok) {
      findings.push({ id: 'cron_route_open', severity: 'error', file: cronFile, message: `${path} ran without a secret (${cron.status}). check's own call ran the cleanup once, which is safe: it removes only what is due, and nothing from the request reaches it.`, fix: 'Close the route: set CRON_SECRET where the app runs, and keep the route\'s check, 401 unless Authorization is Bearer <CRON_SECRET>.' });
    } else {
      findings.push({ id: 'cron_route_unexpected', severity: 'warning', file: cronFile, message: `${path} answered ${cron.status} with no secret; 401 from the route was expected.`, fix: 'Look at the app\'s server log for this request.' });
    }
  }

  return { ok: !findings.some((f) => f.severity === 'error'), findings, analysis };
}

/**
 * With the project's own typescript (never a dependency of ours): inside resolveActor, mark every
 * variable whose value comes from what the browser sent, follow it through other variables, and
 * report each workspace property built from one. Null when the project has no typescript.
 */
function analyzeActor(cwd: string, file: string, source: string): { workspace: Array<{ line: number; text: string }>; roles: RoleDefault[] } | null {
  // The project's own typescript only: walk up from the project for node_modules/typescript, so a
  // copy installed globally on this machine never decides what the result says.
  let dir = cwd;
  let at: string | null = null;
  for (;;) {
    if (existsSync(join(dir, 'node_modules', 'typescript', 'package.json'))) { at = join(dir, 'node_modules', 'typescript'); break; }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  if (!at) return null;
  let ts: typeof import('typescript');
  try {
    ts = createRequire(join(cwd, 'package.json'))(at);
  } catch {
    return null;
  }
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  let fn: import('typescript').Node | null = null;
  const find = (n: import('typescript').Node): void => {
    if (fn) return;
    if ((ts.isPropertyAssignment(n) || ts.isMethodDeclaration(n)) && n.name.getText(sf) === 'resolveActor') fn = ts.isPropertyAssignment(n) ? n.initializer : n;
    else ts.forEachChild(n, find);
  };
  find(sf);
  if (!fn) return { workspace: [], roles: [] };
  const tainted = new Set<string>();
  const isTainted = (n: import('typescript').Node): boolean => {
    if (BROWSER_SOURCES.test(n.getText(sf))) return true;
    let hit = false;
    const visit = (x: import('typescript').Node): void => {
      if (hit) return;
      if (ts.isIdentifier(x) && tainted.has(x.text)) hit = true;
      else ts.forEachChild(x, visit);
    };
    visit(n);
    return hit;
  };
  const names = (b: import('typescript').BindingName): string[] => (ts.isIdentifier(b) ? [b.text] : b.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : names(e.name))));
  for (let changed = true; changed; ) {
    changed = false;
    const visit = (n: import('typescript').Node): void => {
      if (ts.isVariableDeclaration(n) && n.initializer && isTainted(n.initializer)) {
        for (const name of names(n.name)) if (!tainted.has(name)) { tainted.add(name); changed = true; }
      }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && isTainted(n.right) && !tainted.has(n.left.text)) {
        tainted.add(n.left.text);
        changed = true;
      }
      ts.forEachChild(n, visit);
    };
    visit(fn);
  }
  const found: Array<{ line: number; text: string }> = [];
  const report = (n: import('typescript').Node): void => {
    const value = ts.isPropertyAssignment(n) && n.name.getText(sf) === 'workspace' ? n.initializer
      : ts.isShorthandPropertyAssignment(n) && n.name.text === 'workspace' ? n.name
      : null;
    if (value && isTainted(value)) found.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text: n.getText(sf) });
    ts.forEachChild(n, report);
  };
  report(fn);

  // Role defaults, read as whole expressions, however many lines they take.
  const roles: RoleDefault[] = [];
  const isRoleLiteral = (n: import('typescript').Node) => (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && ROLES_LITERAL.has(n.text);
  const unwrap = (n: import('typescript').Expression): import('typescript').Expression => (ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n);
  const classify = (n: import('typescript').Expression): RoleDefault['kind'] | null => {
    const e = unwrap(n);
    if (ts.isBinaryExpression(e) && (e.operatorToken.kind === ts.SyntaxKind.BarBarToken || e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) return isRoleLiteral(unwrap(e.right)) ? 'fallback' : classify(e.right);
    if (ts.isConditionalExpression(e)) return isRoleLiteral(unwrap(e.whenFalse)) ? 'ternary' : classify(e.whenFalse);
    return null;
  };
  const roleValues = (n: import('typescript').Node): void => {
    const value = ts.isPropertyAssignment(n) && n.name.getText(sf) === 'role' ? n.initializer
      : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'role' && n.initializer ? n.initializer
      : null;
    const kind = value ? classify(value) : null;
    if (kind) roles.push({ kind, text: n.getText(sf).replace(/\s+/g, ' '), line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 });
    ts.forEachChild(n, roleValues);
  };
  roleValues(fn);
  return { workspace: found, roles };
}

/** The body of resolveActor in the setup file: from its arrow or parameter list to the matching end. */
export function extractResolveActor(source: string): { start: number; body: string } | null {
  const at = source.search(/\bresolveActor\s*[:(]/);
  if (at < 0) return null;
  const arrow = source.indexOf('=>', at);
  const brace = source.indexOf('{', at);
  let i = arrow >= 0 && (brace < 0 || arrow < brace + 200) ? arrow + 2 : brace;
  while (/\s/.test(source[i] ?? '')) i += 1;
  const open = source[i];
  const start = i;
  if (open === '{' || open === '(') {
    const close = open === '{' ? '}' : ')';
    let depth = 0;
    for (; i < source.length; i++) {
      if (source[i] === open) depth += 1;
      else if (source[i] === close && --depth === 0) return { start, body: source.slice(start, i + 1) };
    }
    return { start, body: source.slice(start) };
  }
  const end = source.indexOf('\n', i);
  return { start, body: source.slice(start, end < 0 ? undefined : end) };
}

/** How long each CORS preflight waits for the bucket. A holder, so a test can shorten it; not exported from the package. */
export const PREFLIGHT = { ms: 10_000 };

async function bucketCors(endpoint: string, bucket: string, origin: string): Promise<Finding[]> {
  const url = `${endpoint.replace(/\/+$/, '')}/${bucket}/filelayer-check`;
  try {
    const res = await fetch(url, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type' }, signal: AbortSignal.timeout(PREFLIGHT.ms) });
    const allowed = res.headers.get('access-control-allow-origin');
    const methods = (res.headers.get('access-control-allow-methods') ?? '').toUpperCase();
    if (!allowed || (allowed !== '*' && allowed !== origin) || !methods.includes('PUT')) {
      return [{ id: 'bucket_cors', severity: 'error', message: `The bucket does not allow PUT from ${origin} (CORS). Browser uploads will fail.`, fix: `Add a CORS rule to the bucket: AllowedOrigins ["${origin}"], AllowedMethods ["PUT", "GET", "HEAD"], AllowedHeaders ["content-type"], ExposeHeaders ["etag"].` }];
    }
    return [];
  } catch {
    return [{ id: 'bucket_unreachable', severity: 'error', message: 'The S3 endpoint did not answer.', fix: 'Check S3_ENDPOINT, and that this machine can reach it.' }];
  }
}

/**
 * D194 C01 (ROADMAP check-bucket-cors-wildcard): whether the bucket's CORS lets any origin in, asked from an
 * origin nobody owns. A rule for every origin that allows only PUT, with a closed list of headers, no
 * credentials and no exposed header but ETag is what signed uploads from a browser need: information. Any
 * more is a warning. Preflights from that origin: PUT with content-type (what an upload sends); PUT with
 * x-amz-meta-filelayer-check, a header made up for the check, so that "*" and a wildcard inside a name such as
 * "x-amz-*" or "x-amz-meta-*" show the header list is not closed; and GET, HEAD, POST and DELETE, each of which may be
 * another rule of the bucket (10, 30 Dec: a rule with DELETE only for every origin went unseen). Asked
 * whatever the app's own origin got, so a rule without PUT for the app does not hide one for everyone.
 */
async function bucketCorsAnyOrigin(endpoint: string, bucket: string, origin: string): Promise<Finding[]> {
  const url = `${endpoint.replace(/\/+$/, '')}/${bucket}/filelayer-check`;
  const stranger = 'https://filelayer-check.invalid';
  // A preflight with no answer (none in PREFLIGHT.ms, or the connection failed) is not a rule that lets
  // nothing in: it is a question not answered, and said so below (06's N1, 1 Jan).
  let unanswered = 0;
  const ask = (method: string, headers: string) => fetch(url, { method: 'OPTIONS', headers: { origin: stranger, 'access-control-request-method': method, 'access-control-request-headers': headers }, signal: AbortSignal.timeout(PREFLIGHT.ms) })
    .then((r) => { void r.body?.cancel(); return r.headers; }).catch(() => { unanswered++; return null; });
  const lets = (h: Headers | null) => { const o = h?.get('access-control-allow-origin'); return o === '*' || o === stranger ? o : null; };
  const put = await ask('PUT', 'content-type');
  const extra = await ask('PUT', 'content-type,x-amz-meta-filelayer-check');
  const other: Record<string, Headers | null> = {};
  for (const m of ['GET', 'HEAD', 'POST', 'DELETE']) other[m] = await ask(m, '');
  const open = lets(put) ?? lets(extra) ?? Object.values(other).map(lets).find(Boolean) ?? null;
  const notAnswered: Finding[] = unanswered ? [{ id: 'bucket_cors_unchecked', severity: 'warning', message: `${unanswered} of 6 CORS preflights from an origin made up for this check got no answer in ${PREFLIGHT.ms / 1000} s, so what the bucket's CORS rules let every origin do is not known: this is not a pass.`, fix: 'Run check again. If it repeats, read the bucket\'s CORS rules in the storage console.' }] : [];
  if (!open) return notAnswered;
  const beyond: string[] = [];
  if (lets(other['GET']!)) beyond.push('GET, so any site can read through a visitor\'s browser');
  // Other methods: those a preflight of their own was allowed, and those the PUT rule lists.
  const methods = new Set(Object.keys(other).filter((m) => m !== 'GET' && lets(other[m]!)));
  if (lets(put)) for (const m of (put!.get('access-control-allow-methods') ?? '').toUpperCase().split(/[\s,]+/)) if (m && m !== 'PUT' && !(m === 'GET' && lets(other['GET']!))) methods.add(m);
  if (methods.size) beyond.push(`other methods (${[...methods].join(', ')})`);
  if (lets(put)) {
    if ((put!.get('access-control-allow-credentials') ?? '').trim().toLowerCase() === 'true') beyond.push('credentials');
    const exposed = (put!.get('access-control-expose-headers') ?? '').toLowerCase().split(/[\s,]+/).filter((h) => h && h !== 'etag');
    if (exposed.length) beyond.push(`exposed headers other than ETag (${exposed.join(', ')})`);
  }
  if (lets(extra)) beyond.push('request headers beyond a closed list (it allowed x-amz-meta-filelayer-check, made up for this check)');
  const who = open === '*' ? 'every origin ("*")' : `${stranger}, an origin made up for this check, so every origin`;
  if (!beyond.length) {
    return [...notAnswered, { id: 'bucket_cors_any_origin_uploads', severity: 'info', message: `The bucket's CORS rule lets ${who} send PUT, with a closed list of headers, no credentials and only ETag exposed. That is what signed uploads from a browser need: a page elsewhere still needs a URL your app signed.`, fix: `Nothing to change. To narrow it anyway, name the app's origins: AllowedOrigins ["${origin}"].` }];
  }
  return [...notAnswered, { id: 'bucket_cors_any_origin', severity: 'warning', message: `The bucket's CORS rule lets ${who} in, with ${beyond.join('; ')}. Uploads need PUT only.`, fix: `Name the app's origins in the rule instead: AllowedOrigins ["${origin}"]. Or, for every origin, allow PUT only, with AllowedHeaders ["content-type"], ExposeHeaders ["etag"] and no credentials.` }];
}

/**
 * The bucket with the app's own keys: a signed, read-only call the app itself makes (listing the
 * multipart uploads left open), so wrong keys, a wrong region or a missing bucket show here and not
 * on the first upload. The answer's status and S3 code are reported; never a key.
 */
async function bucketAccess(env: Record<string, string | undefined>): Promise<Finding[]> {
  const store = new S3Storage({ endpoint: env['S3_ENDPOINT']!, bucket: env['S3_BUCKET']!, region: env['S3_REGION'] || 'auto', accessKeyId: env['S3_ACCESS_KEY_ID']!, secretAccessKey: env['S3_SECRET_ACCESS_KEY']! });
  try {
    await store.listOpenUploads('filelayer-check/');
    return [];
  } catch (e) {
    const m = /failed with (\d{3})\s*(\S*)/.exec(String((e as Error).message));
    // The store never follows a redirect (the signature covers this request only): a 301 from the
    // bucket arrives as its status, below.
    if (!m) return [{ id: 'bucket_unreachable', severity: 'error', message: 'The S3 endpoint did not answer a signed request.', fix: 'Check S3_ENDPOINT, and that this machine can reach it.' }];
    const [, status, code] = m;
    if (status === '404') return [{ id: 'bucket_not_found', severity: 'error', message: `The bucket in S3_BUCKET does not exist at S3_ENDPOINT (404${code ? ` ${code}` : ''}).`, fix: 'Check S3_BUCKET and S3_ENDPOINT: the bucket\'s name, and the account or region it lives in.' }];
    if (status === '301') return wrongRegion(`301${code ? ` ${code}` : ''}`);
    if (status === '401' || status === '403' || status === '400') return [{ id: 'bucket_access_denied', severity: 'error', message: `The bucket refused a signed request with these keys (${status}${code ? ` ${code}` : ''}). Uploads and downloads would fail the same way.`, fix: 'Check S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (copied whole, from the same key pair), S3_REGION, and that the key may read and write this bucket.' }];
    return [{ id: 'bucket_error', severity: 'error', message: `The bucket answered a signed request with ${status}${code ? ` ${code}` : ''}.`, fix: 'Check the bucket service\'s status, then run check again.' }];
  }
}

/**
 * N323: whether the bucket acts on an unsigned x-amz-copy-source sent with a signed upload (PickBucket),
 * tried on the bucket itself as uploads would meet it: a canary object, a part signed for another key and
 * sent with the header naming the canary. It writes two objects under filelayer-probe/ and removes them.
 * A check that gets no answer is an error, never a pass.
 */
async function bucketCopies(env: Record<string, string | undefined>): Promise<Finding[]> {
  const store = new S3Storage({ endpoint: env['S3_ENDPOINT']!, bucket: env['S3_BUCKET']!, region: env['S3_REGION'] || 'auto', accessKeyId: env['S3_ACCESS_KEY_ID']!, secretAccessKey: env['S3_SECRET_ACCESS_KEY']! });
  try {
    // Asked afresh each run (not the answer a running app keeps), so a fixed store shows as fixed at once.
    if (!(await store.probeCopyHeader())) return [];
    return [{ id: 'storage_unsafe', severity: 'error', message: 'The bucket acts on an unsigned x-amz-copy-source header: an upload URL could copy another file into the upload. filelayer refuses every upload on it.', fix: 'Update the storage server to a version that refuses unsigned x-amz-* headers, or put a proxy in front of it that removes them, or that refuses the request with a 403 and an S3 AccessDenied error in XML, then run check again.' }];
  } catch (e) {
    const said = e instanceof Error && e.message ? e.message.slice(0, 400) : 'no answer.';
    return [{ id: 'bucket_copy_check_failed', severity: 'error', message: `The bucket answered the check for unsigned copy headers, but not as a copy or a refusal: ${said} Whether uploads are safe on it is unknown; filelayer refuses uploads until it can tell.`, fix: 'Read the answer above. A 403 without an S3 error code is often a proxy: make it remove unsigned x-amz-* headers, or answer 403 with an S3 AccessDenied error in XML. Also check that the keys may write, read and delete under filelayer-probe/, then run check again.' }];
  }
}

/**
 * D194: whether the bucket is open to people with no keys, and whether deleting a file removes its bytes.
 * Read with the app's own keys and with none, and nothing else: an answer the keys may not read is said
 * to be unchecked, never counted as a pass, and a setting the service does not have (R2, MinIO and
 * Supabase answer such a request with an error) is left out, because there is nothing to set.
 *  - B01/B04: a canary object fetched with no credentials. B06: the bucket listed with none.
 *  - B02: the bucket's public access block (AWS S3), all four settings on.
 *  - B08: versioning on with no lifecycle rule that expires older versions, so a purged file's bytes stay.
 * Not readable with these keys at all, and not checked: an R2 bucket's r2.dev URL or custom domain, the
 * AWS account's own public access block, and a bucket policy.
 */
async function bucketExposure(env: Record<string, string | undefined>): Promise<Finding[]> {
  const store = new S3Storage({ endpoint: env['S3_ENDPOINT']!, bucket: env['S3_BUCKET']!, region: env['S3_REGION'] || 'auto', accessKeyId: env['S3_ACCESS_KEY_ID']!, secretAccessKey: env['S3_SECRET_ACCESS_KEY']! });
  const out: Finding[] = [];
  const unchecked: string[] = [];
  try {
    const open = await store.anonymousAccess();
    if (open.read === 200) out.push({ id: 'bucket_public_read', severity: 'warning', message: 'The bucket served an object to a request with no credentials: anyone with a file\'s key can download it, whatever filelayer decides.', fix: 'Make the bucket private (no public-read ACL or policy, no anonymous access). filelayer serves files through signed URLs and the handler; it never needs the bucket public.' });
    if (open.list === 200) out.push({ id: 'bucket_public_list', severity: 'warning', message: 'The bucket listed its objects to a request with no credentials: anyone can read every file\'s key, and with public reads, every file.', fix: 'Remove anonymous ListBucket from the bucket\'s policy or ACL.' });
  } catch {
    unchecked.push('whether the bucket answers requests with no credentials (the canary under filelayer-probe/ could not be written or read)');
  }
  const setting = async (name: 'publicAccessBlock' | 'versioning' | 'lifecycle') => {
    try { return await store.bucketSetting(name); } catch { return null; }
  };
  const denied = (a: { status: number; code: string | null }) => a.status === 403 || a.code === 'AccessDenied';
  const block = await setting('publicAccessBlock');
  if (!block) unchecked.push('the public access block (no answer)');
  else if (block.status === 200 && /<PublicAccessBlockConfiguration/.test(block.xml)) {
    const off = ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'].filter((t) => !new RegExp(`<${t}>\\s*true\\s*</${t}>`, 'i').test(block.xml));
    if (off.length) out.push({ id: 'bucket_public_access_block_off', severity: 'warning', message: `The bucket's public access block has ${off.join(', ')} off.`, fix: 'Turn all four settings on, in the bucket\'s Permissions. filelayer needs none of them off.' });
  } else if (block.code === 'NoSuchPublicAccessBlockConfiguration') {
    out.push({ id: 'bucket_public_access_block_off', severity: 'warning', message: 'The bucket has no public access block of its own. The AWS account may have one, which this check cannot read.', fix: 'Turn on Block all public access in the bucket\'s Permissions, or check that the account\'s is on.' });
  } else if (denied(block)) unchecked.push('the public access block (these keys may not read it: s3:GetBucketPublicAccessBlock)');
  const versions = await setting('versioning');
  if (!versions) unchecked.push('versioning (no answer)');
  else if (denied(versions)) unchecked.push('versioning (these keys may not read it: s3:GetBucketVersioning)');
  else if (versions.status === 200 && /<Status>\s*(Enabled|Suspended)\s*<\/Status>/.test(versions.xml)) {
    const rules = await setting('lifecycle');
    // A rule counts when it is on, expires older versions, and covers the whole bucket: a prefix (in a
    // Filter or the older rule-level form), a tag or an object size narrows it to some objects only.
    // A rule that counts covers the whole bucket and ends every older version: not narrowed by prefix, tag or
    // size, and without NewerNoncurrentVersions in its NoncurrentVersionExpiration, which keeps the newest N
    // older versions with no end. The same field in a NoncurrentVersionTransition only delays a move (08, 1 Jan).
    const keepsNewest = (r: string) => /<NewerNoncurrentVersions>/.test(/<NoncurrentVersionExpiration>[\s\S]*?<\/NoncurrentVersionExpiration>/.exec(r)?.[0] ?? '');
    const partial = (r: string) => /<Prefix>\s*[^<\s]/.test(r) || /<Tag>/.test(r) || /<ObjectSize(GreaterThan|LessThan)>/.test(r) || keepsNewest(r);
    const expires = rules?.status === 200 && rules.xml.split(/<Rule>/).slice(1).some((r) => /<Status>\s*Enabled\s*<\/Status>/.test(r) && /<NoncurrentVersionExpiration>/.test(r) && !partial(r));
    if (!rules) unchecked.push('the lifecycle rules (no answer)');
    else if (denied(rules)) unchecked.push('the lifecycle rules (these keys may not read them: s3:GetLifecycleConfiguration)');
    else if (!expires) out.push({ id: 'bucket_versions_kept', severity: 'warning', message: 'The bucket keeps older versions and no lifecycle rule for the whole bucket expires them: a file filelayer purges stays in the bucket as an older version, readable by anyone with access to the bucket.', fix: 'Add a lifecycle rule for the whole bucket with NoncurrentVersionExpiration (a few days) and no NewerNoncurrentVersions in it, or turn versioning off.' });
  }
  if (unchecked.length) out.push({ id: 'bucket_settings_unchecked', severity: 'warning', message: `Could not check ${unchecked.join('; nor ')}: this is not a pass.`, fix: 'Give the key read access to those bucket settings and run check again, or check them in the storage console.' });
  return out;
}

function wrongRegion(answer: string): Finding[] {
  return [{ id: 'bucket_wrong_region', severity: 'error', message: `The bucket answered that it lives elsewhere (${answer}): the endpoint or the region is not the bucket's.`, fix: 'Set S3_ENDPOINT to the endpoint of the bucket\'s region (for AWS, https://s3.<region>.amazonaws.com) and S3_REGION to that region.' }];
}

/** http:// on a host other than this machine (N41). A value that is not a URL is left to config_public_url. */
function isPlainHttpElsewhere(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

/**
 * The answer came from an auth middleware, not the handler: Clerk's headers on it, a redirect to a
 * sign-in page, or a 404 or 401/403 without a Filelayer error while the project's Clerk middleware
 * protects the mount.
 */
function fromClerk(answer: Response): boolean {
  let clerk = false;
  answer.headers.forEach((_value, name) => { if (name.toLowerCase().startsWith('x-clerk-auth')) clerk = true; });
  return clerk;
}

function authAnswered(answer: Response, mw: MiddlewareReading | null): boolean {
  if (fromClerk(answer)) return true;
  const location = answer.headers.get('location');
  if (answer.status >= 300 && answer.status < 400 && location && /sign-?in|login|auth/i.test(location)) return true;
  return Boolean(mw && mw.state !== 'open' && [401, 403, 404].includes(answer.status));
}

/**
 * The project's .env files as Next.js loads them in development: .env, then .env.local, then
 * .env.development.local, each over the one before. Plain KEY=value lines; quotes are taken off.
 */
export function dotEnv(cwd: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ['.env', '.env.local', '.env.development.local']) {
    const path = join(cwd, name);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      let value = m[2]!;
      const quoted = /^(["'])(.*)\1$/.exec(value);
      value = quoted ? quoted[2]! : value.replace(/\s+#.*$/, '');
      out[m[1]!] = value;
    }
  }
  return out;
}

/**
 * The app's database, through the app's own pg: reachable, and its schema at this version. A
 * string when it could not be checked. The URL is never in a message.
 */
async function database(cwd: string, url: string): Promise<Finding[] | string> {
  let pg: { Client: new (config: { connectionString: string; connectionTimeoutMillis?: number; statement_timeout?: number }) => { connect(): Promise<void>; query<R>(sql: string): Promise<{ rows: R[] }>; end(): Promise<void> } };
  try {
    pg = createRequire(join(cwd, 'package.json'))('pg');
  } catch {
    return 'the database (pg is not installed in this project: npm i pg)';
  }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  try {
    await client.connect();
  } catch (e) {
    return [{ id: 'database_unreachable', severity: 'error', message: `The database at DATABASE_URL did not accept a connection (${(e as { code?: string }).code ?? 'no answer'}).`, fix: 'Check DATABASE_URL and that the database is running and reachable from here.' }];
  }
  try {
    const there = await client.query<{ ok: boolean }>(`SELECT to_regclass('filelayer.schema_version') IS NOT NULL AS ok`);
    const version = there.rows[0]?.ok ? (await client.query<{ version: number | null }>('SELECT max(version) AS version FROM filelayer.schema_version')).rows[0]?.version ?? null : null;
    if (version === null) return [{ id: 'schema_missing', severity: 'error', message: 'The database has no Filelayer schema yet.', fix: 'Run the migration (npm run migrate, or migrate(database) in the deploy step) before starting the app.' }];
    if (version > SCHEMA_VERSION) {
      // The same rule as the core (N318): a newer database that accepts this version is used as it is.
      const v = await schemaVerdict(client as unknown as Queryable);
      if (v.kind === 'newer' && v.compatible) return [{ id: 'schema_ahead', severity: 'warning', message: `The database's Filelayer schema is at ${version}, newer than this version's ${SCHEMA_VERSION}, and says it can work with this version, which will use it as it is.`, fix: 'Nothing to do now. Install the version that migrated it when you can (npm i filelayer@<that version>).' }];
      return [{ id: 'schema_ahead', severity: 'error', message: `The database's Filelayer schema is at ${version}; it needs filelayer for schema ${v.kind === 'newer' ? v.minReader : version} or later, and this version is for ${SCHEMA_VERSION}. A newer version of filelayer migrated it.`, fix: 'Install the version that migrated this database (or a newer one); an older one may misread its tables.' }];
    }
    if (version < SCHEMA_VERSION) return [{ id: 'schema_behind', severity: 'error', message: `The database's Filelayer schema is at ${version}; this version needs ${SCHEMA_VERSION}.`, fix: 'Run the migration again (npm run migrate) with this version installed.' }];
    return [];
  } catch (e) {
    return [{ id: 'database_unreachable', severity: 'error', message: `The database answered with an error (${(e as { code?: string }).code ?? 'unknown'}).`, fix: 'Check that DATABASE_URL\'s role can read the filelayer schema.' }];
  } finally {
    await client.end().catch(() => {});
  }
}
