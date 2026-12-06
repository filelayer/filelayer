// init: detect the framework and the auth library and write (only with apply) the setup file and
// the route that mounts the handler. The files come from the spec's guide examples, so what init
// writes is what the docs show.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXAMPLES, PACKAGE } from '../generated/examples.ts';

export interface InitInput {
  mode?: 'managed' | 'selfHosted';
  framework?: 'auto' | 'next' | 'express';
  auth?: 'auto' | 'clerk' | 'authjs' | 'custom';
  apply?: boolean;
}

export interface InitOutput {
  applied: boolean;
  files: Array<{ path: string; action: 'create' | 'modify'; diff?: string }>;
  env: string[];
  next: string[];
}

export function init(input: InitInput = {}, options: { cwd?: string } = {}): InitOutput {
  const cwd = options.cwd ?? process.cwd();
  const mode = input.mode ?? 'managed';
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

  const example = EXAMPLES['setup']?.[framework]?.[auth];
  if (!example) throw new Error(`init: no setup example for ${framework} with ${auth}.`);
  const srcDir = framework === 'next' && existsSync(join(cwd, 'src', 'app')) ? 'src/' : '';

  const planned: Array<{ path: string; content: string; action: 'create' | 'modify'; diff: string; write: boolean }> = [];
  const next: string[] = [];
  // Next.js self-hosted runs on serverless as a rule: migrate in the deploy step, and the cleanup on
  // a schedule through a cron route (guides.examples.deploy).
  const deploy = framework === 'next' && mode === 'selfHosted' ? (EXAMPLES['deploy']?.['next']?.[auth] ?? []) : [];
  for (const file of [...example, ...deploy]) {
    if (file.path.startsWith('(')) continue;
    const path = srcDir + file.path;
    const content = file.path.endsWith('filelayer.ts') && mode === 'selfHosted' ? selfHosted(file.code, framework === 'next') : file.code;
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
        'S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY: the bucket (S3, R2 or B2). Its CORS must allow PUT and GET from the app\'s origin.',
        'FILELAYER_PUBLIC_URL: the URL people reach the app at.',
        ...(framework === 'next' ? ['CRON_SECRET: a long random value; the cleanup route answers only to Authorization: Bearer <CRON_SECRET>.'] : []),
      ];
  if (framework === 'express') {
    // The Express adapter (fl.handlers.express) is not in this build. init writes the setup file and
    // leaves the app's own entry file alone; these are the two lines it will take.
    next.push(
      'Express: fl.handlers.express is not in this build yet, so init does not edit your app. When it is, add to the file that calls express(), before any body parser:',
      '  import { fl } from "./filelayer";',
      '  app.use(fl.options.mount, fl.handlers.express);',
    );
  }
  const install = mode === 'selfHosted' ? `npm i ${PACKAGE} pg` : `npm i ${PACKAGE}`;
  next.unshift(...[
    ...(input.apply ? [] : ['Nothing was written. Run again with apply: true (npx filelayer init --apply) to write these files.']),
    `Install: ${install}`,
    `Set the environment variables listed in env.`,
    ...(auth === 'custom' ? ['In the setup file, replace getSession with your app\'s own session lookup. It must return the user, the workspace they are working in and their role in it, from your records.'] : []),
    ...(auth === 'authjs' ? ['In the setup file, write currentWorkspace: from your records, the workspace this user is working in and their role in it. If the workspace comes from the request (URL, cookie, header), check the user is a member and take the role from that membership.'] : []),
    ...(auth === 'clerk' ? ['The setup file uses Clerk Organizations: with no active organization, resolveActor returns null and every file route answers 401. Without Organizations, give each user a personal workspace instead: return null when there is no userId, and { user: userId, workspace: userId, role: "owner" } when there is no orgId.'] : []),
    ...(mode === 'selfHosted' && framework === 'next' ? [
      'Deploy: run node scripts/filelayer-migrate.ts before the app starts (on Vercel, as the build command: node scripts/filelayer-migrate.ts && next build). The setup file has migrations: "deploy", so requests never migrate. On Vercel it migrates production builds only: previews share the production database unless you give them their own (then set FILELAYER_MIGRATE_PREVIEW=1 for them).',
      'Cleanup: set CRON_SECRET (a long random value) in the environment and add to vercel.json: { "crons": [{ "path": "/api/cron/filelayer-jobs", "schedule": "0 3 * * *" }] }, once a day; more often if your Vercel plan allows. Elsewhere, call that route on a schedule with Authorization: Bearer <CRON_SECRET>.',
      ...(auth === 'clerk' || auth === 'authjs' ? [`Keep /api/cron/filelayer-jobs out of the ${auth === 'clerk' ? 'Clerk' : 'Auth.js'} middleware (its matcher), so the scheduler reaches the route and the route checks the secret itself.`] : []),
    ] : []),
    ...(mode === 'selfHosted' && framework === 'express' ? ['On one long-running server the defaults migrate and clean up by themselves. With several instances: set migrations: "deploy", run migrate(database) in the deploy step, and call fl.jobs.run() on a schedule (npx filelayer example --task deploy --framework express).'] : []),
    'Start the app and run npx filelayer check.',
  ]);
  return { applied, files: planned.map(({ path, action, diff }) => ({ path, action, diff })), env, next };
}

/** The managed setup file, turned into the self-hosted one: the same resolveActor, plus database and storage. */
function selfHosted(code: string, deployMigrations: boolean): string {
  return code
    .replace(`import { filelayer } from "${PACKAGE}";`, `import { filelayer, s3 } from "${PACKAGE}";\nimport { Pool } from "pg";`)
    .replace('export const fl = filelayer({\n', [
      'export const fl = filelayer({',
      '  database: new Pool({ connectionString: process.env.DATABASE_URL }),',
      '  storage: s3({',
      '    endpoint: process.env.S3_ENDPOINT!,',
      '    bucket: process.env.S3_BUCKET!,',
      '    region: process.env.S3_REGION ?? "auto",',
      '    accessKeyId: process.env.S3_ACCESS_KEY_ID!,',
      '    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,',
      '  }),',
      '  publicUrl: process.env.FILELAYER_PUBLIC_URL,',
      ...(deployMigrations ? ['  // Migrated in the deploy step (scripts/filelayer-migrate.ts), never on a request.', '  migrations: "deploy",'] : []),
      '',
    ].join('\n'));
}

function readPackage(cwd: string): { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null {
  try {
    return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}
