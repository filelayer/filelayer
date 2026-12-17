#!/usr/bin/env node
/**
 * THE SELF-HOSTED SETUP ON THE A1 PAGES IS WHAT `init` OF THE PUBLISHED PACKAGE PRINTS (D099).
 *
 *     node tools/a1-init.mjs            compare docs/a1-guides/init/ with a fresh capture
 *     node tools/a1-init.mjs --write    capture again and write docs/a1-guides/init/
 *     node tools/a1-init.mjs --self-test
 *
 * This installs filelayer@VERSION from the registry into an empty directory,
 * makes one small app per framework and auth library (FIXTURES: the files a
 * reader has before Filelayer, nothing more), and runs that version's
 * `npx filelayer init --mode selfHosted --apply` in each, the command the
 * package's own help shows. It writes the setup into the fixture and prints,
 * as JSON, the files it created or changed, the environment variables and the
 * next steps. The capture keeps that answer and every file init left
 * different in the fixture, in docs/a1-guides/init/<framework>.<auth>.json
 * with the command and the fixture. The pages show it with
 * {{init: <framework>.<auth>}}, and tools/a1-examples-typecheck.mjs compiles
 * the files init wrote against the same version.
 *
 * Without --write, a capture that is not byte for byte the kept one fails:
 * the pages cannot show a setup the published init does not print.
 * --self-test changes a kept capture and a fixture and checks that each fails.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync as readdir, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const A1 = JSON.parse(readFileSync(join(ROOT, 'docs/a1-guides/spec/filelayer.json'), 'utf8'));
const PKG = A1.spec.info.package;
const VERSION = A1.version;
export const INIT_DIR = join(ROOT, 'docs/a1-guides/init');
const COMMAND = 'npx filelayer init --mode selfHosted --apply';

const pkgJson = (deps) => `${JSON.stringify({ name: 'app', private: true, type: 'module', dependencies: deps }, null, 2)}\n`;
const NEXT = { next: '^15', react: '^19', 'react-dom': '^19' };
const EXPRESS = { express: '^5', typescript: '^5' };
const TSCONFIG_NEXT = `${JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve', paths: { '@/*': ['./*'] } } }, null, 2)}\n`;
const TSCONFIG_EXPRESS = `${JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext', outDir: 'dist' } }, null, 2)}\n`;
const expressEntry = (lines) => ['import express from "express";', ...lines.imports, '', 'const app = express();', ...lines.uses, '', 'app.listen(3000);', ''].join('\n');

/**
 * What a reader has before Filelayer: the framework's starter with the auth
 * library set up the way its own quickstart does it.
 */
export const FIXTURES = {
  'next.clerk': {
    'package.json': pkgJson({ ...NEXT, '@clerk/nextjs': '^6' }),
    'tsconfig.json': TSCONFIG_NEXT,
    'app/page.tsx': 'export default function Page() {\n  return <main>App</main>;\n}\n',
    'middleware.ts': 'import { clerkMiddleware } from "@clerk/nextjs/server";\n\nexport default clerkMiddleware();\n\nexport const config = {\n  matcher: ["/((?!_next|[^?]*\\\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/(api|trpc)(.*)"],\n};\n',
  },
  'next.authjs': {
    'package.json': pkgJson({ ...NEXT, 'next-auth': '^5.0.0-beta' }),
    'tsconfig.json': TSCONFIG_NEXT,
    'app/page.tsx': 'export default function Page() {\n  return <main>App</main>;\n}\n',
    'auth.ts': 'import NextAuth from "next-auth";\nimport GitHub from "next-auth/providers/github";\n\nexport const { handlers, signIn, signOut, auth } = NextAuth({ providers: [GitHub] });\n',
  },
  'next.custom': {
    'package.json': pkgJson(NEXT),
    'tsconfig.json': TSCONFIG_NEXT,
    'app/page.tsx': 'export default function Page() {\n  return <main>App</main>;\n}\n',
  },
  'express.clerk': {
    'package.json': pkgJson({ ...EXPRESS, '@clerk/express': '^1' }),
    'tsconfig.json': TSCONFIG_EXPRESS,
    'src/index.ts': expressEntry({ imports: ['import { clerkMiddleware } from "@clerk/express";'], uses: ['app.use(clerkMiddleware());'] }),
  },
  'express.authjs': {
    'package.json': pkgJson({ ...EXPRESS, '@auth/express': '^0' }),
    'tsconfig.json': TSCONFIG_EXPRESS,
    'src/index.ts': expressEntry({ imports: ['import { ExpressAuth } from "@auth/express";', 'import GitHub from "@auth/express/providers/github";'], uses: ['app.set("trust proxy", true);', 'app.use("/auth/*", ExpressAuth({ providers: [GitHub] }));'] }),
  },
  'express.custom': {
    'package.json': pkgJson(EXPRESS),
    'tsconfig.json': TSCONFIG_EXPRESS,
    'src/index.ts': expressEntry({ imports: [], uses: [] }),
  },
};

function install() {
  const dir = mkdtempSync(join(tmpdir(), 'a1-init-'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'a1-init', private: true }));
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', `${PKG}@${VERSION}`], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
  const pkgDir = dirname(createRequire(join(dir, 'x.js')).resolve(`${PKG}/package.json`));
  const bin = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')).bin;
  return { dir, cli: join(pkgDir, typeof bin === 'string' ? bin : bin[PKG]) };
}

/** Runs the published init in a copy of the fixture. Returns its JSON answer. */
function capture(mod, files) {
  const app = mkdtempSync(join(tmpdir(), 'a1-init-app-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), content);
    }
    const env = { ...process.env };
    delete env.FILELAYER_API_KEY;
    // From alpha.2 the CLI prints text for people and JSON with --json; the capture reads the JSON.
    const out = execFileSync(process.execPath, [mod.cli, ...COMMAND.split(' ').slice(2), '--json'], { cwd: app, env, encoding: 'utf8' });
    const answer = JSON.parse(out);
    if (answer.applied !== true) throw new Error('init --apply wrote nothing');
    const written = {};
    for (const path of walk(app)) {
      const content = readFileSync(join(app, path), 'utf8');
      if (files[path] !== content) written[path] = content;
    }
    const said = answer.files.map((f) => f.path).sort();
    const did = Object.keys(written).sort();
    if (JSON.stringify(said) !== JSON.stringify(did)) throw new Error(`init says it wrote ${said.join(', ')} and the app has ${did.join(', ')} changed`);
    return { answer, written };
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
}

function walk(dir, at = '') {
  return readdir(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir, join(at, e.name)) : [join(at, e.name).split('\\').join('/')]));
}

export const keptPath = (key) => join(INIT_DIR, `${key}.json`);
const record = (key, { answer, written }) => `${JSON.stringify({ $generated: `Captured by tools/a1-init.mjs from ${PKG}@${VERSION} on npm. Do not edit: run node tools/a1-init.mjs --write.`, version: VERSION, command: COMMAND, fixture: FIXTURES[key], answer, written }, null, 2)}\n`;

function problemsOf(mod, fixtures, read) {
  const problems = [];
  for (const [key, files] of Object.entries(fixtures)) {
    const want = record(key, capture(mod, files));
    const kept = read(key);
    if (kept === null) problems.push(`${key}: no capture kept in docs/a1-guides/init/`);
    else if (kept !== want) problems.push(`${key}: the kept capture is not what ${PKG}@${VERSION}'s init prints for its fixture`);
  }
  return problems;
}

const readKept = (key) => (existsSync(keptPath(key)) ? readFileSync(keptPath(key), 'utf8') : null);

function main() {
  const mod = install();
  try {
    if (process.argv.includes('--write')) {
      mkdirSync(INIT_DIR, { recursive: true });
      for (const [key, files] of Object.entries(FIXTURES)) writeFileSync(keptPath(key), record(key, capture(mod, files)));
      console.log(`a1-init: ${Object.keys(FIXTURES).length} captures of ${PKG}@${VERSION}'s init written to docs/a1-guides/init/.`);
      return;
    }
    if (process.argv.includes('--self-test')) {
      const one = 'next.clerk';
      const base = problemsOf(mod, { [one]: FIXTURES[one] }, readKept);
      if (base.length) { console.error(`  self-test FAILED: ${base.join('; ')}`); process.exit(1); }
      const cases = [
        ['a hand edit of a kept capture', { [one]: FIXTURES[one] }, (k) => readKept(k).replace('migrations: \\"deploy\\"', 'migrations: \\"auto\\"')],
        ['a kept capture that is missing', { [one]: FIXTURES[one] }, () => null],
        ['a fixture that is not the one captured', { [one]: { ...FIXTURES[one], 'package.json': pkgJson({ ...NEXT, 'next-auth': '^5.0.0-beta' }) } }, readKept],
      ];
      for (const [what, fixtures, read] of cases) {
        if (read(one) === readKept(one) && what.startsWith('a hand edit')) { console.error('  self-test FAILED: the hand edit changed nothing'); process.exit(1); }
        if (!problemsOf(mod, fixtures, read).length) { console.error(`  self-test FAILED: ${what} was accepted`); process.exit(1); }
      }
      console.log(`a1-init --self-test: the ${one} capture is what ${PKG}@${VERSION}'s init prints, and ${cases.length} changes each fail.`);
      return;
    }
    const problems = problemsOf(mod, FIXTURES, readKept);
    for (const file of existsSync(INIT_DIR) ? readdir(INIT_DIR) : []) {
      if (!(file.replace(/\.json$/, '') in FIXTURES)) problems.push(`docs/a1-guides/init/${file}: no fixture captures it`);
    }
    if (problems.length) {
      console.error(`a1-init: the setup the pages show is not what ${PKG}@${VERSION}'s init prints:`);
      for (const p of problems) console.error(`  ${p}`);
      console.error('  Run node tools/a1-init.mjs --write after checking the change is intended.');
      process.exit(1);
    }
    console.log(`a1-init: the ${Object.keys(FIXTURES).length} self-hosted setups kept in docs/a1-guides/init/ are what ${COMMAND} prints with ${PKG}@${VERSION} from npm.`);
  } finally {
    rmSync(mod.dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
