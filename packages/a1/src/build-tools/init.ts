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

const ENTRY_FILES = ['src/app.ts', 'src/server.ts', 'src/index.ts', 'app.ts', 'server.ts', 'index.ts', 'src/app.js', 'src/server.js', 'src/index.js', 'app.js', 'server.js', 'index.js'];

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
  for (const file of example) {
    if (file.path.startsWith('(')) continue;
    let path = srcDir + file.path;
    let content = file.path.endsWith('filelayer.ts') && mode === 'selfHosted' ? selfHosted(file.code) : file.code;
    if (framework === 'express' && /app\.ts$/.test(file.path)) {
      // Express: mount the handler in the app's own entry file, never replace it.
      const entry = ENTRY_FILES.find((f) => existsSync(join(cwd, f)) && /=\s*express\(\)/.test(readFileSync(join(cwd, f), 'utf8')));
      if (!entry) {
        next.push(`Mount the handler in your Express app, before any body parser: app.use(fl.options.mount, fl.handlers.express), importing fl from "./filelayer".`);
        continue;
      }
      const source = readFileSync(join(cwd, entry), 'utf8');
      if (source.includes('fl.handlers.express')) continue;
      const lines = source.split('\n');
      const at = lines.findIndex((l) => /=\s*express\(\)/.test(l));
      const variable = /(?:const|let|var)\s+(\w+)\s*=\s*express\(\)/.exec(lines[at]!)?.[1] ?? 'app';
      const importLine = `import { fl } from "./filelayer";`;
      const mountLines = ['// Before any body parser: the handler reads its own requests.', `${variable}.use(fl.options.mount, fl.handlers.express);`];
      const lastImport = lines.reduce((n, l, i) => (/^import\s/.test(l) ? i : n), -1);
      const updated = [...lines];
      updated.splice(at + 1, 0, ...mountLines);
      updated.splice(lastImport + 1, 0, importLine);
      path = entry;
      content = updated.join('\n');
      planned.push({ path, content, action: 'modify', diff: [`@@ ${entry} @@`, `+${importLine}`, ...mountLines.map((l) => `+${l}`)].join('\n'), write: true });
      continue;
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
      ];
  const install = mode === 'selfHosted' ? `npm i ${PACKAGE} pg` : `npm i ${PACKAGE}`;
  next.unshift(...[
    ...(input.apply ? [] : ['Nothing was written. Run again with apply: true (npx filelayer init --apply) to write these files.']),
    `Install: ${install}`,
    `Set the environment variables listed in env.`,
    ...(auth === 'custom' ? ['In the setup file, replace getSession with your app\'s own session lookup. It must return the user, the workspace they are working in and their role in it, from your records.'] : []),
    'Start the app and run npx filelayer check.',
  ]);
  return { applied, files: planned.map(({ path, action, diff }) => ({ path, action, diff })), env, next };
}

/** The managed setup file, turned into the self-hosted one: the same resolveActor, plus database and storage. */
function selfHosted(code: string): string {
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
