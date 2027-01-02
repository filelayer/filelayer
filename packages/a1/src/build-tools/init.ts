// init: detect the framework and the auth library and write (only with apply) the setup file and
// the route that mounts the handler. The files come from the spec's guide examples, so what init
// writes is what the docs show, with the imports in the project's own form (its tsconfig alias,
// where its Auth.js auth() is).
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { EXAMPLES, INSTALL, PACKAGE } from '../generated/examples.ts';
import { readAuthMiddleware } from './middleware.ts';

export interface InitInput {
  /** Default: selfHosted, unless a FILELAYER_API_KEY is around (managedKeyAround) or managed is true. */
  mode?: 'managed' | 'selfHosted';
  /** --managed on the command line: the same as mode managed. */
  managed?: boolean;
  framework?: 'auto' | 'next' | 'express';
  auth?: 'auto' | 'clerk' | 'authjs' | 'custom';
  apply?: boolean;
}

/** The dry run's next step. The CLI prints its own form of it (see render in cli.ts). */
export const DRY_RUN = 'Nothing was written. Run again with apply: true (npx filelayer init --apply) to write these files.';
export const DRY_RUN_CLI = 'Nothing was written. Run npx filelayer init --apply to write these files.';
/** Managed with no key yet: apply also creates the project, in the region given (N330). */
export const DRY_RUN_MANAGED = 'Nothing was written. Run again with managed: true, apply: true and region eu or us (npx filelayer init --managed --apply --region eu) to create the project, write its key and write these files.';
export const DRY_RUN_MANAGED_CLI = 'Nothing was written. Run npx filelayer init --managed --apply --region eu (or us) to create the project, write its key and write these files.';
/** Managed with a key already there. */
export const DRY_RUN_KEYED = 'Nothing was written. Run again with managed: true and apply: true (npx filelayer init --managed --apply) to write these files.';
export const DRY_RUN_KEYED_CLI = 'Nothing was written. Run npx filelayer init --managed --apply to write these files.';

export interface InitOutput {
  applied: boolean;
  files: Array<{ path: string; action: 'create' | 'modify'; diff?: string }>;
  env: string[];
  next: string[];
}

export function init(input: InitInput = {}, options: { cwd?: string; env?: Record<string, string | undefined> } = {}): InitOutput {
  const cwd = options.cwd ?? process.cwd();
  // Self-hosted unless asked for, or a key is already there.
  const mode = input.mode ?? (input.managed || managedKeyAround(cwd, options.env ?? process.env) ? 'managed' : 'selfHosted');
  const pkg = readPackage(cwd);
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const framework = input.framework && input.framework !== 'auto' ? input.framework : deps['next'] ? 'next' : deps['express'] ? 'express' : null;
  if (!framework) {
    throw new Error(`init: no Next.js or Express in ${pkg ? 'package.json' : 'this folder (no package.json)'}. Run it in the app's folder, or pass framework: "next" or "express".`);
  }
  const auth = input.auth && input.auth !== 'auto' ? input.auth
    : deps['@clerk/nextjs'] || deps['@clerk/express'] ? 'clerk'
    : deps['next-auth'] || deps['@auth/express'] || deps['@auth/core'] ? 'authjs'
    : 'custom';

  // The spec's setup is the self-hosted one, exactly as written here; setupManaged is the same on Managed.
  const example = EXAMPLES[mode === 'managed' ? 'setupManaged' : 'setup']?.[framework]?.[auth];
  if (!example) throw new Error(`init: no setup example for ${framework} with ${auth}.`);
  const srcDir = framework === 'next' && existsSync(join(cwd, 'src', 'app')) ? 'src/' : '';

  const planned: Array<{ path: string; content: string; action: 'create' | 'modify'; diff: string; write: boolean }> = [];
  const next: string[] = [];
  // Next.js self-hosted runs on serverless as a rule: migrate in the deploy step, and the cleanup on
  // a schedule through a cron route (guides.examples.deploy).
  const deploy = framework === 'next' && mode === 'selfHosted' ? (EXAMPLES['deploy']?.['next']?.[auth] ?? []) : [];
  // Express: a project without TypeScript gets the setup as JavaScript, and relative imports take
  // the extension the project's own imports need.
  const entry = framework === 'express' ? findExpressEntry(cwd) : null;
  const typescript = framework !== 'express' || Boolean(deps['typescript']) || existsSync(join(cwd, 'tsconfig.json')) || Boolean(entry && /\.[cm]?ts$/.test(entry));
  const ext = framework === 'express' ? importExtension(cwd, typescript) : '';
  // Next.js: the examples import "@/...". The project's own alias for its root (tsconfig paths,
  // "~/" in create-t3-app), and the file its Auth.js auth() is exported from (src/server/auth in
  // T3), so what init writes typechecks there too.
  const alias = framework === 'next' ? projectAlias(cwd, srcDir) : null;
  const authModule = framework === 'next' && auth === 'authjs' ? findAuthModule(cwd, srcDir) : null;
  if (framework === 'next' && auth === 'authjs' && !authModule) {
    next.push(`init found no file that exports auth (${AUTH_CANDIDATES.map((c) => srcDir + c).join(', ')}). In the setup file, import auth from the file that calls NextAuth().`);
  }
  for (const file of [...example, ...deploy]) {
    if (file.path.startsWith('(')) continue;
    // scripts/ stays at the project's root, where package.json's scripts run it from.
    let path = file.path.startsWith('scripts/') ? file.path : srcDir + file.path;
    let content = file.code;
    if (framework === 'next') content = withProjectImports(content, path, srcDir, alias ?? '@/', authModule);
    if (framework === 'express') {
      content = withExtension(content, ext);
      if (!typescript && /\.m?ts$/.test(path)) {
        path = path.replace(/\.(m?)ts$/, '.$1js');
        content = toJavaScript(content);
      }
    }
    const target = join(cwd, path);
    if (existsSync(target)) {
      const current = readFileSync(target, 'utf8');
      if (current === content) continue;
      // An existing file is never overwritten: init shows what it would be and leaves the merge to you.
      planned.push({ path, content, action: 'modify', diff: content.split('\n').map((l) => `+${l}`).join('\n'), write: false });
      next.push(`${path} already exists and was left as it is. Merge the version in this answer by hand.`);
      continue;
    }
    planned.push({ path, content, action: 'create', diff: content.split('\n').map((l) => `+${l}`).join('\n'), write: true });
  }

  // The migration as an npm script, so the deploy step and the docs name one command.
  // What the deploy step runs: npm run migrate, unless that name is already the app's own script.
  let migrateRun = 'npm run migrate';
  const migrateScript = planned.find((f) => /^scripts\/filelayer-migrate\.m[tj]s$/.test(f.path))?.path;
  if (migrateScript && existsSync(join(cwd, 'package.json'))) {
    const raw = readFileSync(join(cwd, 'package.json'), 'utf8');
    const pkgJson = JSON.parse(raw) as { scripts?: Record<string, string> };
    // .env.local when it is there (where npm run dev reads DATABASE_URL); the deploy's own environment otherwise.
    const command = `node --env-file-if-exists=.env.local ${migrateScript}`;
    const current = pkgJson.scripts?.['migrate'];
    if (current === undefined) {
      pkgJson.scripts = { ...pkgJson.scripts, migrate: command };
      const indent = /^\{\n(\s+)"/.exec(raw)?.[1] ?? '  ';
      planned.push({ path: 'package.json', content: `${JSON.stringify(pkgJson, null, indent)}\n`, action: 'modify', diff: `+    "migrate": "${command}"`, write: true });
    } else if (current !== command) {
      migrateRun = command;
      next.push(`package.json already has a "migrate" script, left as it is. Filelayer's migration is ${command}; run it in the deploy step.`);
    }
  }

  // The variables the setup reads, in .env.example with empty values, so whoever deploys sees them.
  // Only the ones it does not list yet; the file is created when there is none.
  const names = mode === 'managed'
    ? ['FILELAYER_API_KEY']
    : ['DATABASE_URL', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'FILELAYER_PUBLIC_URL', ...(framework === 'next' ? ['CRON_SECRET'] : [])];
  const envExample = join(cwd, '.env.example');
  const listed = existsSync(envExample) ? readFileSync(envExample, 'utf8') : null;
  const missing = names.filter((n) => !new RegExp(`^\\s*(?:export\\s+)?${n}\\s*=`, 'm').test(listed ?? ''));
  if (missing.length) {
    const lines = ['# Filelayer (npx filelayer init)', ...missing.map((n) => `${n}=`)];
    const content = listed === null ? `${lines.join('\n')}\n` : `${listed}${listed === '' || listed.endsWith('\n') ? '' : '\n'}${listed.trim() ? '\n' : ''}${lines.join('\n')}\n`;
    planned.push({ path: '.env.example', content, action: listed === null ? 'create' : 'modify', diff: lines.map((l) => `+${l}`).join('\n'), write: true });
  }

  // Clerk's auth.protect() answers before any route: the handler's routes go with the public ones.
  // Edited only when the file has a list of public routes in front of protect(); otherwise the
  // change is printed.
  if (framework === 'next' && auth === 'clerk') {
    const routes = ['/api/filelayer/(.*)', ...(mode === 'selfHosted' ? ['/api/cron/filelayer-jobs'] : [])];
    const mw = readAuthMiddleware(cwd, routes);
    if (mw?.edited && mw.added) {
      planned.push({ path: mw.path, content: mw.edited, action: 'modify', diff: mw.added.map((a) => `+  ${a},`).join('\n'), write: true });
      next.push(mw.state === 'open'
        ? `${mw.path}: ${input.apply ? 'replaced' : 'replaces'} "/api/filelayer(.*)" with ${mw.added.join(', ')} in the routes Clerk leaves public. The broader pattern also made routes such as /api/filelayer-admin public.`
        : `${mw.path}: ${input.apply ? 'added' : 'adds'} ${mw.added.join(', ')} to the routes Clerk leaves public. The Filelayer handler checks the session itself (resolveActor, 401 without one), and share links (/l/) and public files (/p/) must work signed out.`);
    } else if (mw && mw.state !== 'open') next.push(mw.advice);
  }

  if (framework === 'express') {
    // The file that calls express(), edited only when it is a TypeScript module with a plain
    // `const app = express()`: two lines, the import and the mount before any body parser. A .js or
    // CommonJS entry is never edited; the two lines are printed for it instead.
    const setupPath = planned.find((f) => /filelayer\.(ts|js)$/.test(f.path))?.path ?? (typescript ? 'src/filelayer.ts' : 'src/filelayer.js');
    const spec = (from: string) => {
      const rel = posix.normalize(relative(dirname(join(cwd, from)), join(cwd, setupPath)).split('\\').join('/')).replace(/\.(ts|js)$/, '');
      return (rel.startsWith('.') ? rel : `./${rel}`) + ext;
    };
    const edit = entry ? editEntry(readFileSync(join(cwd, entry), 'utf8'), entry, spec(entry), auth) : null;
    if (entry && edit?.content) {
      planned.push({ path: entry, content: edit.content, action: 'modify', diff: edit.diff ?? '', write: true });
    } else {
      const why = !entry ? 'init found no file that calls express()' : edit?.reason ?? 'init does not edit it';
      next.push(
        `Express: ${why}. Add to the file that calls express(), after the session or auth middleware${auth === 'clerk' ? ' (app.use(clerkMiddleware()), which getAuth(req) needs)' : ''} and before any body parser if you can:`,
        `  import { fl } from "${spec(entry ?? 'src/index.ts')}";`,
        '  app.use(fl.options.mount, fl.handlers.express);',
      );
    }
  }

  // A path from the project's own files (package.json's main) or a link inside the project could lead
  // out of it: init writes only inside the project's folder (inProject).
  for (const f of planned) {
    if (f.write && !inProject(cwd, f.path)) {
      f.write = false;
      next.push(`${f.path} is outside this project's folder, or reached through a link that leads out of it: init ${input.apply ? 'did not write' : 'does not write'} it.`);
    }
  }

  let applied = false;
  if (input.apply) {
    for (const f of planned.filter((x) => x.write)) {
      mkdirSync(dirname(join(cwd, f.path)), { recursive: true });
      writeFileSync(join(cwd, f.path), f.content);
      applied = true;
    }
  }

  const env = mode === 'managed'
    ? ['FILELAYER_API_KEY: the project\'s API key (fl_live_... or fl_test_...).']
    : [
        'DATABASE_URL: the Postgres the app already uses. Filelayer keeps its tables in the schema "filelayer".',
        'S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY: the bucket (tested on Cloudflare R2). Its CORS must allow PUT and GET from the app\'s origin.',
        'FILELAYER_PUBLIC_URL: the URL people reach the app at.',
        ...(framework === 'next' ? ['CRON_SECRET: a long random value; the cleanup route answers only to Authorization: Bearer <CRON_SECRET>.'] : []),
      ];

  // Only what the project does not have yet: filelayer itself is often installed already, since
  // npx filelayer init runs from it. The setup file imports pg, so it comes before --apply.
  const has = (name: string) => Object.hasOwn(deps, name);
  const toInstall = [...(has('filelayer') ? [] : [INSTALL]), ...(mode === 'selfHosted' && !has('pg') ? ['pg'] : [])];
  const devDeps = mode === 'selfHosted' && typescript && !has('@types/pg') ? ['@types/pg'] : [];
  const install = [toInstall.length ? `npm i ${toInstall.join(' ')}` : '', devDeps.length ? `npm i -D ${devDeps.join(' ')}` : ''].filter(Boolean).join(' && ');
  const importsPg = mode === 'selfHosted' && toInstall.includes('pg');
  next.unshift(...[
    ...(install && !input.apply ? [`Install first: ${install}${importsPg ? '. The setup file imports pg, so install it before --apply writes it.' : ''}`] : []),
    ...(input.apply ? [] : [mode === 'managed' ? (managedKeyAround(cwd, options.env ?? process.env) ? DRY_RUN_KEYED : DRY_RUN_MANAGED) : DRY_RUN]),
    ...(install && input.apply ? [`Install: ${install}${importsPg ? '. The setup file just written imports pg: the app does not build without it.' : ''}`] : []),
    `Set the environment variables listed above.`,
    ...(auth === 'custom' ? ['In the setup file, replace getSession with your app\'s own session lookup. It must return the user, the workspace they are working in and their role in it, from your records.'] : []),
    ...(auth === 'authjs' ? ['In the setup file, write currentWorkspace: from your records, the workspace this user is working in and their role in it. If the workspace comes from the request (URL, cookie, header), check the user is a member and take the role from that membership.'] : []),
    ...(auth === 'clerk' ? ['The setup file uses Clerk Organizations: with no active organization, resolveActor returns null and every file route answers 401. Without Organizations, give each user a personal workspace instead: return null when there is no userId, and { user: userId, workspace: userId, role: "owner" } when there is no orgId.'] : []),
    ...(mode === 'selfHosted' && framework === 'next' ? [
      `Deploy: run ${migrateRun === 'npm run migrate' ? 'npm run migrate (node scripts/filelayer-migrate.mts)' : migrateRun} before the app starts (on Vercel, as the build command: ${migrateRun} && next build). The setup file has migrations: "deploy", so requests never migrate. On Vercel it migrates production builds only: previews share the production database unless you give them their own (then set FILELAYER_MIGRATE_PREVIEW=1 for them).`,
      'Cleanup: set CRON_SECRET (a long random value) in the environment and add to vercel.json: { "crons": [{ "path": "/api/cron/filelayer-jobs", "schedule": "0 3 * * *" }] }, once a day; more often if your Vercel plan allows. Elsewhere, call that route on a schedule with Authorization: Bearer <CRON_SECRET>.',
      ...(auth === 'clerk' || auth === 'authjs' ? [`Keep /api/cron/filelayer-jobs out of the ${auth === 'clerk' ? 'Clerk' : 'Auth.js'} middleware (its matcher), so the scheduler reaches the route and the route checks the secret itself.`] : []),
    ] : []),
    ...(mode === 'selfHosted' && framework === 'express' ? ['On one long-running server the defaults migrate and clean up by themselves. With several instances: set migrations: "deploy", run migrate(database) in the deploy step, and call fl.jobs.run() on a schedule (npx filelayer example --task deploy --framework express).'] : []),
    'Start the app and run npx filelayer check.',
  ]);
  return { applied, files: planned.map(({ path, action, diff }) => ({ path, action, diff })), env, next };
}

function readPackage(cwd: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null {
  try {
    return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** The extension the project's relative imports need: .ts (Node strips the types), .js (NodeNext), or none (a bundler). */
function importExtension(cwd: string, typescript: boolean): '' | '.js' | '.ts' {
  if (!typescript) return '.js';
  let tsconfig = '';
  try { tsconfig = readFileSync(join(cwd, 'tsconfig.json'), 'utf8'); } catch { return ''; }
  const option = (name: string) => new RegExp(`"${name}"\\s*:\\s*(true|"([^"]*)")`, 'i').exec(tsconfig);
  if (option('allowImportingTsExtensions')?.[1] === 'true' || option('rewriteRelativeImportExtensions')?.[1] === 'true') return '.ts';
  const resolution = (option('moduleResolution')?.[2] ?? option('module')?.[2] ?? '').toLowerCase();
  return resolution === 'nodenext' || resolution === 'node16' ? '.js' : '';
}

/** tsconfig.json or jsconfig.json with comments and trailing commas removed, or null. */
function readTsconfig(cwd: string): { baseUrl?: string | undefined; paths?: Record<string, string[]> | undefined } | null {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    let raw: string;
    try { raw = readFileSync(join(cwd, name), 'utf8'); } catch { continue; }
    // Comments out, strings kept whole ("./src/*" holds a /*).
    const text = raw.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, s: string | undefined) => s ?? '').replace(/,(\s*[}\]])/g, '$1');
    try {
      const options = (JSON.parse(text) as { compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }).compilerOptions ?? {};
      return { baseUrl: options.baseUrl, paths: options.paths };
    } catch { return null; }
  }
  return null;
}

/**
 * The prefix the project imports its root by: "@/" in create-next-app, "~/" in create-t3-app. The
 * root is src/ when the app is there. '' (relative imports, which resolve with no alias at all) when
 * there is no such alias: no tsconfig or jsconfig, one that cannot be read, or none for that root.
 */
function projectAlias(cwd: string, srcDir: string): string {
  const config = readTsconfig(cwd);
  if (!config) return '';
  const base = config.baseUrl ?? '.';
  const root = (p: string) => posix.normalize(posix.join(base, p.replace(/\*$/, ''))).replace(/^\.\/?/, '').replace(/\/?$/, '/').replace(/^\/$/, '');
  const prefixes = Object.entries(config.paths ?? {})
    .filter(([key, targets]) => key.endsWith('/*') && targets.some((t) => t.endsWith('*') && root(t) === srcDir))
    .map(([key]) => key.slice(0, -1));
  return prefixes.includes('@/') ? '@/' : (prefixes[0] ?? '');
}

/** Where an Auth.js app exports auth(), relative to the app's root, most usual first. */
const AUTH_CANDIDATES = ['auth.ts', 'auth/index.ts', 'server/auth.ts', 'server/auth/index.ts', 'lib/auth.ts'];

/** The module (no extension, no /index) that exports auth, or null. */
function findAuthModule(cwd: string, srcDir: string): string | null {
  const exportsAuth = /export\s+(?:const|let|var|(?:async\s+)?function)\s+auth\b|export\s+const\s*\{[^}]*\bauth\b(?!\s*:)[^}]*\}|export\s*\{[^}]*\bauth\b(?!\s+as\b)[^}]*\}/;
  for (const candidate of AUTH_CANDIDATES) {
    for (const file of [candidate, candidate.replace(/\.ts$/, '.js')]) {
      const at = join(cwd, srcDir, file);
      if (existsSync(at) && exportsAuth.test(readFileSync(at, 'utf8'))) return file.replace(/\.[jt]s$/, '').replace(/\/index$/, '');
    }
  }
  return null;
}

/** The examples' "@/..." imports in the project's own form: its alias, or a path relative to the file. */
function withProjectImports(code: string, filePath: string, srcDir: string, alias: string, authModule: string | null): string {
  return code.replace(/(from\s+["'])@\/([^"']+)(["'])/g, (_m, a: string, target: string, b: string) => {
    const module = target === 'auth' && authModule ? authModule : target;
    if (alias) return `${a}${alias}${module}${b}`;
    const rel = posix.relative(posix.dirname(filePath), srcDir + module);
    return `${a}${rel.startsWith('.') ? rel : `./${rel}`}${b}`;
  });
}

/** Relative imports with no extension get the one the project needs. */
function withExtension(code: string, ext: string): string {
  if (!ext) return code;
  return code.replace(/(from\s+["'])(\.{1,2}\/[^"']+?)(["'])/g, (m, a: string, path: string, b: string) => (/\.[cm]?[jt]sx?$/.test(path) ? m : `${a}${path}${ext}${b}`));
}

/**
 * Node's stripper prints "ExperimentalWarning: stripTypeScriptTypes is an experimental feature" the
 * first time it runs, on Node 22 and 26 alike, and that was the first line a person trying
 * npx filelayer init saw (05, 31 Dec 2026). That one warning is dropped, during that one call; every
 * other warning still goes out.
 */
function quietly<T>(fn: () => T): T {
  const emit = process.emitWarning;
  process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]) {
    const message = typeof warning === 'string' ? warning : warning?.message;
    if (typeof message === 'string' && message.includes('stripTypeScriptTypes')) return;
    return (emit as (...a: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try { return fn(); } finally { process.emitWarning = emit; }
}

/** The TypeScript setup as JavaScript: types removed by Node's own stripper, the gaps closed. */
function toJavaScript(code: string): string {
  const stripped = quietly(() => stripTypeScriptTypes(code));
  return stripped
    .split('\n')
    .map((line) => line.replace(/(\S) {2,}(?=\S)/g, '$1 ').replace(/\s+$/, '').replace(/ ([,;)])/g, '$1').replace(/\( /g, '('))
    .filter((line, i, all) => !(line === '' && (i === 0 || all[i - 1] === '')))
    .join('\n');
}

const ENTRY_CANDIDATES = ['src/index.ts', 'src/app.ts', 'src/server.ts', 'src/main.ts', 'index.ts', 'app.ts', 'server.ts', 'main.ts', 'src/index.js', 'src/app.js', 'src/server.js', 'index.js', 'app.js', 'server.js', 'src/index.mts', 'src/index.cjs', 'index.cjs'];

/**
 * D250 (area 4, finding 2): a package.json whose main was ../../outside.ts made init --apply edit a
 * file outside the project. True when path, relative to cwd, names a file inside cwd: as written, and
 * after following every link on the way that exists, a link at the file itself included (a dangling
 * one too, which writeFileSync would follow).
 */
export function inProject(cwd: string, path: string): boolean {
  const base = resolve(cwd);
  const lexical = relative(base, resolve(base, path));
  if (lexical === '' || lexical === '..' || lexical.startsWith(`..${sep}`) || isAbsolute(lexical)) return false;
  let root: string;
  try { root = realpathSync(base); } catch { return false; }
  let at = resolve(base, path);
  for (;;) {
    try { lstatSync(at); break; } catch { const up = dirname(at); if (up === at) return false; at = up; }
  }
  let real: string;
  try { real = realpathSync(at); } catch { return false; }
  const inside = relative(root, real);
  return !(inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside));
}

/** The file that calls express(): package.json's main first, then the usual names. */
function findExpressEntry(cwd: string): string | null {
  const pkg = readPackage(cwd) as { main?: string } | null;
  const candidates = [...(pkg?.main ? [pkg.main.replace(/^\.\//, '')] : []), ...ENTRY_CANDIDATES];
  for (const file of candidates) {
    if (!inProject(cwd, file)) continue;
    const at = join(cwd, file);
    if (existsSync(at) && /\bexpress\s*\(\s*\)/.test(readFileSync(at, 'utf8'))) return file;
  }
  return null;
}

/** Middleware that puts the session on req: the mount goes after the last of them. */
const SESSION_MIDDLEWARE = /\.use\(\s*(?:clerkMiddleware\s*\(|(?:express)?[sS]ession\s*\(|cookieSession\s*\(|passport\.(?:initialize|session)\s*\(|ExpressAuth\s*\(|auth\s*\(|requiresAuth\s*\(|toNodeHandler\s*\()/;

/**
 * The entry with the import and the mount added, or the reason it is left alone. The mount goes
 * after the last session or auth middleware (resolveActor reads what it puts on req), else right
 * after express(). When the order cannot be read from single-line statements, nothing is edited.
 */
function editEntry(source: string, file: string, spec: string, auth: string): { content?: string; diff?: string; reason?: string } {
  if (!/\.m?ts$/.test(file)) return { reason: `${file} is JavaScript, and init edits only TypeScript entries` };
  if (/\brequire\s*\(|module\.exports/.test(source)) return { reason: `${file} uses CommonJS, and init does not edit it` };
  if (source.includes('fl.handlers.express')) return { reason: `${file} already mounts fl.handlers.express` };
  const lines = source.split('\n');
  const at = lines.findIndex((l) => /^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*express\s*\(\s*\)\s*;?\s*$/.test(l));
  if (at < 0) return { reason: `${file} does not create the app with a plain const app = express()` };
  const app = /(?:const|let|var)\s+(\w+)/.exec(lines[at]!)![1]!;
  const indent = /^\s*/.exec(lines[at]!)![0];
  const sessions = lines.map((l, i) => (i > at && SESSION_MIDDLEWARE.test(l) ? i : -1)).filter((i) => i >= 0);
  for (const i of sessions) {
    if (!/\)\s*;?\s*(\/\/.*)?$/.test(lines[i]!)) return { reason: `${file} sets up its session middleware over several lines (line ${i + 1}), and init cannot tell where it ends` };
  }
  if (auth === 'clerk' && !lines.some((l) => /\.use\(\s*clerkMiddleware\s*\(/.test(l))) return { reason: `${file} does not use clerkMiddleware(), which getAuth(req) in the setup needs` };
  const after = sessions.length ? sessions[sessions.length - 1]! : at;
  const lastImport = lines.reduce((last, l, i) => (/^import\s/.test(l) ? i : last), -1);
  const importLine = `import { fl } from "${spec}";`;
  const mountLine = `${indent}${app}.use(fl.options.mount, fl.handlers.express); // Filelayer, after the session middleware`;
  const out = [...lines];
  out.splice(after + 1, 0, mountLine);
  out.splice(lastImport + 1, 0, importLine);
  return { content: out.join('\n'), diff: [`+${importLine}`, `+${mountLine}`].join('\n') };
}

/** FILELAYER_API_KEY with a value in the environment, or in one of the project's own .env files (not .env.example). */
export function managedKeyAround(cwd: string, env: Record<string, string | undefined>): boolean {
  if (env['FILELAYER_API_KEY']?.trim()) return true;
  return ['.env', '.env.local', '.env.development.local'].some((f) => {
    const path = join(cwd, f);
    return existsSync(path) && /^\s*(?:export\s+)?FILELAYER_API_KEY\s*=\s*["']?[^\s"'#]/m.test(readFileSync(path, 'utf8'));
  });
}
