#!/usr/bin/env node
/**
 * EVERY A1 CODE EXAMPLE COMPILES AGAINST THE PACKAGE ON NPM (D099).
 *
 *     node tools/a1-examples-typecheck.mjs
 *     node tools/a1-examples-typecheck.mjs --self-test
 *
 * The A1 guides show code from guides.examples in the pinned specification
 * (docs/a1-guides/spec/filelayer.json). This installs filelayer@VERSION from
 * the registry into an empty directory and type-checks every example against
 * the types that version ships, strictly: a call, an option or an import the
 * published package does not have fails here.
 *
 * What is checked is the use of Filelayer. The rest of an example is not ours
 * to type: third-party libraries (Clerk, Auth.js, Express, Next.js, pg) are
 * declared as `any`, and so are modules of the reader's own app that an
 * example imports without showing (`@/lib/session`, `./workspaces`).
 * Fragments whose path is in parentheses ("(settings)", "(vercel.json)") and
 * shell blocks are not files and are not compiled.
 *
 * The self-hosted setup the pages show is what `init --apply` of the same
 * version wrote into a fixture app (docs/a1-guides/init/, tools/a1-init.mjs);
 * those files are compiled too, one set per capture.
 *
 * The home page's code is held the same way (19 Dec 2026). On web/index.html a
 * <pre data-file="path"> is a whole file and is compiled; a <pre
 * data-init="capture:path"> quotes a file init wrote, and every line of it must
 * stand in that file, in order and together. A <pre data-guide="name"> (1 Jan
 * 2027) is shell commands, not code, and must be, line for line, one of the
 * ```sh blocks of docs/a1-guides/<name>.md, the guide's source, so the
 * commands on the home page cannot drift from the guide's. A <pre> that is
 * none of these is refused.
 *
 * The repository's README.md is held too (26 Dec 2026), because it is the first
 * page a visitor reads and its code had been checked only where it used the
 * previous package. A fenced block preceded by <!-- filelayer: file="path" -->
 * is a whole file and is compiled, like a data-file. A block preceded by
 * <!-- filelayer: run --> is a program, and it is RUN: installed next to
 * filelayer@VERSION and @electric-sql/pglite from npm, its output must be,
 * line by line, the numbers its console.log lines end with (`// 200`). Any
 * other block that imports filelayer is refused, so code from this package
 * cannot sit on the README with nothing checking it.
 *
 * The README also says the package has no runtime dependencies and no install
 * scripts. That sentence is read here against the package.json npm installed:
 * no `dependencies` or `optionalDependencies` (npm installs both), and no
 * preinstall, install, postinstall or prepare script. Both phrases are REQUIRED
 * in the README, word for word: the first version checked them only when it
 * found them, so a rewording ("zero runtime dependencies") switched the check
 * off and the gate stayed clean (review, 26 Dec 2026). Reword the sentence and
 * this gate fails until it is taught the new words. And since the README says
 * "No runtime dependencies" twice, requiring the phrase once was not enough
 * either: every mention of runtime dependencies or install scripts has to be
 * the word "no" followed by those words, so rewording one of them fails too.
 * (The provenance in the same sentence is the registry's, and is not read here.)
 *
 * Since 30 Dec 2026 the sentence also says "not even peer ones" and names the
 * version it was read from ("npm lists none for `filelayer@X`"), because the
 * figure is only worth stating with its source. So peer and bundled
 * dependencies are refused too (npm 7 and later install peers). The keys are
 * discovered, not listed: any top-level key ending in "ependencies" other than
 * devDependencies, which covers both spellings of bundle(d)Dependencies and a
 * key npm adds later, and peerDependenciesMeta, whose entries name peers even
 * with no peerDependencies. The version named must be the one this gate
 * installed from npm, the version in packages/a1/package.json: a README naming
 * another one is stale and fails. That phrase is required word for word too.
 * If npm cannot be reached the install above throws, so the gate is red, never
 * green.
 *
 * --self-test breaks an example on purpose (a call the package does not have,
 * an option of the wrong type, an import that does not exist) and checks that
 * each one fails.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const A1 = JSON.parse(readFileSync(join(ROOT, 'docs/a1-guides/spec/filelayer.json'), 'utf8'));
const PKG = A1.spec.info.package;
const VERSION = A1.version;

/**
 * Every distinct set of example files, keyed by where it is used. A task's
 * files are compiled on top of the setup for the same framework and auth
 * library, as a reader has them: the setup defines the `fl` the other tasks
 * import. An auth of "*" is compiled on top of each auth's setup.
 */
export function exampleSets(spec) {
  const sets = new Map();
  const setup = spec.guides.examples.setup;
  const auths = (byAuth) => (byAuth['*'] ? spec.guides.auths.map((a) => [a, byAuth['*']]) : Object.entries(byAuth));
  for (const [task, v] of Object.entries(spec.guides.examples)) {
    for (const [fw, byAuth] of Object.entries(v)) {
      if (fw === 'summary') continue;
      for (const [auth, own] of auths(byAuth)) {
        const base = task === 'setup' ? [] : (setup[fw]?.[auth] ?? setup[fw]?.['*'] ?? []);
        const mine = new Set(own.map((f) => f.path));
        const files = [...base.filter((f) => !mine.has(f.path)), ...own];
        const real = files.filter((f) => !f.path.startsWith('('));
        if (!real.length) continue;
        const key = JSON.stringify(real);
        if (!sets.has(key)) sets.set(key, { name: `${task}.${fw}.${auth}`, files: real });
      }
    }
  }
  return [...sets.values()];
}

/**
 * The files `init --apply` of the published package wrote into each fixture
 * app (docs/a1-guides/init/, kept by tools/a1-init.mjs): the self-hosted
 * setup the pages show. Each capture is one set.
 */
export function initSets(dir = join(ROOT, 'docs/a1-guides/init')) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const { written } = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const files = Object.entries(written).filter(([path]) => /\.tsx?$/.test(path)).map(([path, code]) => ({ path, code }));
    return { name: `init.${f.replace(/\.json$/, '')}`, files };
  });
}

/** The code on the home page: the files to compile, and what is wrong with the rest. */
export function homeCode(html, capture = (name) => JSON.parse(readFileSync(join(ROOT, 'docs/a1-guides/init', `${name}.json`), 'utf8')).written, guideOf = (name) => (existsSync(join(ROOT, 'docs/a1-guides', `${name}.md`)) ? readFileSync(join(ROOT, 'docs/a1-guides', `${name}.md`), 'utf8') : null)) {
  const sets = [];
  const problems = [];
  const flat = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  for (const [, attrs, body] of html.matchAll(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/g)) {
    const code = body.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const file = /\bdata-file="([^"]+)"/.exec(attrs)?.[1];
    const init = /\bdata-init="([^":]+):([^"]+)"/.exec(attrs);
    const guide = /\bdata-guide="([a-z0-9-]+)"/.exec(attrs)?.[1];
    if (guide) {
      const md = guideOf(guide);
      const blocks = md ? [...md.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => flat(m[1])) : [];
      if (!md) problems.push(`web/index.html quotes the guide ${guide}, and docs/a1-guides/${guide}.md does not exist`);
      else if (!blocks.includes(flat(code))) problems.push(`web/index.html quotes commands from ${guide}, and they are not one of its shell blocks: ${flat(code).slice(0, 60)}`);
    } else if (file) sets.push({ name: `home.${file}`, files: [{ path: file, code }] });
    else if (init) {
      const source = capture(init[1])[init[2]];
      if (!source) problems.push(`web/index.html quotes ${init[2]}, which init did not write for ${init[1]}`);
      else if (!flat(code) || !`\n${flat(source)}\n`.includes(`\n${flat(code)}\n`)) problems.push(`web/index.html quotes ${init[2]} for ${init[1]}, and the quote is not in that file`);
    } else problems.push(`web/index.html has a <pre> with neither data-file nor data-init: ${flat(code).slice(0, 60)}`);
  }
  return { sets, problems };
}

/** The README's filelayer code: files to compile, programs to run, and what is wrong with the rest. */
export function readmeCode(md) {
  const sets = [];
  const runs = [];
  const problems = [];
  for (const m of md.matchAll(/((?:<!--[\s\S]*?-->\s*)*)```(\w*)\n([\s\S]*?)```/g)) {
    const [, notes, lang, code] = m;
    const file = /<!--\s*filelayer:\s*file="([^"]+)"\s*-->/.exec(notes)?.[1];
    const run = /<!--\s*filelayer:\s*run\s*-->/.test(notes);
    if (file) sets.push({ name: `readme.${file}`, files: [{ path: file, code }] });
    else if (run) {
      const expect = [...code.matchAll(/^\s*console\.log\(.*\);\s*\/\/\s*(\S+)\s*$/gm)].map((x) => x[1]);
      if (!expect.length) problems.push('README.md has a <!-- filelayer: run --> block whose console.log lines say no expected output');
      else runs.push({ code, expect });
    } else if (/["']filelayer(\/[\w-]+)?["']/.test(code) && /\b(import|require)\b/.test(code) && lang !== 'sh') {
      problems.push(`README.md has a ${lang || 'plain'} block that imports filelayer with neither <!-- filelayer: file --> nor <!-- filelayer: run -->: ${code.trim().split('\n')[0].slice(0, 60)}`);
    }
  }
  return { sets, runs, problems };
}

/** What is wrong with the README's "no runtime dependencies ... no install scripts" against a package.json. */
export function packageClaims(md, pkg) {
  const problems = [];
  const sayDeps = /no runtime dependencies/i.test(md), sayHooks = /no install\s+scripts/i.test(md);
  if (!sayDeps) problems.push('README.md no longer says "no runtime dependencies"; this gate reads that phrase, so a rewording has to be taught to it');
  if (!sayHooks) problems.push('README.md no longer says "no install scripts"; this gate reads that phrase, so a rewording has to be taught to it');
  for (const m of md.matchAll(/([\w-]+)\s+(runtime\s+dependenc\w*|install\s+scripts?)/gi)) {
    if (m[1].toLowerCase() !== 'no') problems.push(`README.md says "${m[0].replace(/\s+/g, ' ')}"; this gate checks only "no runtime dependencies" and "no install scripts", so a rewording has to be taught to it`);
  }
  const deps = [];
  for (const [key, value] of Object.entries(pkg)) {
    if (key === 'devDependencies' || !(/ependencies$/i.test(key) || key === 'peerDependenciesMeta')) continue;
    const names = Array.isArray(value) ? value : value && typeof value === 'object' ? Object.keys(value) : value ? [String(value)] : [];
    for (const n of names) deps.push(`${n} (${key})`);
  }
  const named = [...md.matchAll(/npm\s+lists\s+none\s+for\s+`([^`@\s]+)@([^`\s]+)`/gi)];
  if (!named.length) problems.push('README.md no longer says "npm lists none for `' + pkg.name + '@<version>`"; this gate reads that phrase, so a rewording has to be taught to it');
  for (const m of named) {
    if (m[1] !== pkg.name || m[2] !== pkg.version) problems.push(`README.md says npm lists none for ${m[1]}@${m[2]}, and the package checked here is ${pkg.name}@${pkg.version}: name the version that was read`);
  }
  if (sayDeps && deps.length) problems.push(`README.md says no runtime dependencies, and ${pkg.name}@${pkg.version} declares ${deps.join(', ')}`);
  const hooks = ['preinstall', 'install', 'postinstall', 'prepare'].filter((k) => pkg.scripts?.[k]);
  if (sayHooks && hooks.length) problems.push(`README.md says no install scripts, and ${pkg.name}@${pkg.version} has ${hooks.join(', ')}`);
  return problems;
}

/** Runs each README program in root, where filelayer and PGlite are installed; returns what went wrong. */
function runAll(root, runs) {
  const failures = [];
  runs.forEach((r, i) => {
    const file = join(root, `readme-run-${i}.mjs`);
    writeFileSync(file, r.code);
    let out = '';
    try {
      out = execFileSync(process.execPath, [file], { cwd: root, stdio: 'pipe', timeout: 120000 }).toString();
    } catch (e) {
      failures.push({ name: `README run block ${i + 1}`, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim().split('\n').slice(0, 8).join('\n') || String(e.message) });
      return;
    }
    const got = out.trim().split('\n').map((l) => l.trim());
    if (got.join('\n') !== r.expect.join('\n')) failures.push({ name: `README run block ${i + 1}`, out: `printed ${JSON.stringify(got)}, the block says ${JSON.stringify(r.expect)}` });
  });
  return failures;
}

const importsOf = (code) => [...code.matchAll(/(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,]+\s+from\s+)?["']([^"']+)["']/g)].map((m) => m[1]);
const namedOf = (code, spec) => {
  const names = new Set();
  const re = new RegExp(`import\\s+(?:type\\s+)?([\\w*{}\\s,]+)\\s+from\\s+["']${spec.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}["']`, 'g');
  for (const m of code.matchAll(re)) {
    const clause = m[1];
    const def = /^\s*(\w+)\s*(,|$)/.exec(clause);
    if (def) names.add('default');
    for (const n of /\{([^}]*)\}/.exec(clause)?.[1].split(',') ?? []) {
      const name = n.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '');
      if (name) names.add(name);
    }
  }
  return names;
};

/** Writes one example set into dir, with stand-ins for what is not ours. */
function writeSet(dir, set) {
  const files = new Map(set.files.map((f) => [f.path, f.code]));
  const third = new Map(); // module -> names imported from it
  const local = new Map(); // path in the set -> names imported from it
  const resolveLocal = (from, spec) => {
    if (spec.startsWith('@/')) return spec.slice(2);
    if (spec.startsWith('.')) return join(dirname(from), spec).replace(/\\/g, '/');
    return null;
  };
  for (const [path, code] of files) {
    for (const spec of importsOf(code)) {
      if (spec === PKG || spec.startsWith(`${PKG}/`) || spec.startsWith('node:')) continue;
      const rel = resolveLocal(path, spec);
      if (rel === null) {
        const names = third.get(spec) ?? new Set();
        for (const n of namedOf(code, spec)) names.add(n);
        third.set(spec, names);
        continue;
      }
      const bare = rel.replace(/\.js$/, '');
      const exists = ['', '.ts', '.tsx', '/index.ts'].some((ext) => files.has(`${rel}${ext}`) || files.has(`${bare}${ext}`));
      if (!exists) {
        const names = local.get(rel) ?? new Set();
        for (const n of namedOf(code, spec)) names.add(n);
        local.set(rel, names);
      }
    }
  }
  for (const [path, code] of files) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), code);
  }
  // The reader's own modules, which the example uses and does not show.
  for (const [rel, names] of local) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    const lines = ['// Stand-in for a module of the reader\'s app.'];
    for (const n of names) lines.push(n === 'default' ? 'declare const _default: any;\nexport default _default;' : `export declare const ${n}: any;`);
    writeFileSync(join(dir, `${rel}.ts`), `${lines.join('\n')}\n`);
  }
  // Each name a third-party module is imported for is `any`, as a value and as a
  // type. (A bodiless `declare module 'express';` would make
  // `import type { Response } from 'express'` resolve to the DOM's Response.)
  const decl = (m, names) => {
    const lines = [`declare module '${m}' {`];
    for (const n of names) if (n !== 'default') lines.push(`  export const ${n}: any;`, `  export type ${n} = any;`);
    lines.push('  const _default: any;', '  export default _default;', '}');
    return lines.join('\n');
  };
  writeFileSync(join(dir, 'third-party.d.ts'), [...third].map(([m, names]) => decl(m, names)).join('\n') + '\n');
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node', 'react'],
        typeRoots: [join(dir, '..', 'node_modules', '@types')],
        baseUrl: '.',
        paths: { '@/*': ['./*'] },
      },
      include: ['**/*.ts', '**/*.tsx'],
    }),
  );
}

function check(root, sets) {
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const failures = [];
  sets.forEach((set, i) => {
    const dir = join(root, `set-${i}`);
    writeSet(dir, set);
    try {
      execFileSync(process.execPath, [tsc, '-p', dir], { cwd: root, stdio: 'pipe' });
    } catch (e) {
      failures.push({ name: set.name, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim().split('\n').slice(0, 8).join('\n') });
    }
  });
  return failures;
}

const root = mkdtempSync(join(tmpdir(), 'fl-a1-tsc-'));
try {
  writeFileSync(join(root, 'package.json'), '{"private":true,"type":"module"}\n');
  execFileSync('npm', ['install', '--silent', '--no-audit', '--no-fund', `${PKG}@${VERSION}`, '@electric-sql/pglite', 'typescript@5.9', '@types/node@22', '@types/react@19'], { cwd: root, stdio: 'pipe' });
  const installed = JSON.parse(readFileSync(join(root, 'node_modules', PKG, 'package.json'), 'utf8')).version;
  if (installed !== VERSION) throw new Error(`npm installed ${PKG}@${installed}, not ${VERSION}`);
  const homeHtml = readFileSync(join(ROOT, 'web/index.html'), 'utf8');
  const home = homeCode(homeHtml);
  const readmeMd = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const readme = readmeCode(readmeMd);
  const installedPkg = JSON.parse(readFileSync(join(root, 'node_modules', PKG, 'package.json'), 'utf8'));
  readme.problems.push(...packageClaims(readmeMd, installedPkg));
  const sets = [...exampleSets(A1.spec), ...initSets(), ...home.sets, ...readme.sets];

  if (process.argv.includes('--self-test')) {
    const base = sets.find((s) => s.files.some((f) => f.code.includes(`from "${PKG}"`)));
    const target = base.files.find((f) => f.code.includes(`from "${PKG}"`));
    const breaks = [
      ['a call the package does not have', (c) => `${c}\nimport { filelayer as __fl } from "${PKG}";\n__fl({} as any).files.noSuchCall();\n`],
      ['an import the package does not export', (c) => `${c}\nimport { noSuchExport } from "${PKG}";\nvoid noSuchExport;\n`],
      ['a setting of the wrong type', (c) => `${c}\nimport type { Settings as __S } from "${PKG}";\nconst __bad: __S = { allowPublic: "yes" };\nvoid __bad;\n`],
    ];
    let bad = 0;
    if (check(root, [base]).length) {
      bad++;
      console.error(`  self-test FAILED: ${base.name} does not compile as published, so nothing can be learned from breaking it`);
    }
    for (const [what, edit] of breaks) {
      const broken = { name: `${base.name} with ${what}`, files: base.files.map((f) => (f === target ? { ...f, code: edit(f.code) } : f)) };
      if (!check(root, [broken]).length) {
        bad++;
        console.error(`  self-test FAILED: ${what} compiled`);
      }
    }
    const quote = homeHtml.match(/<pre[^>]*data-init[\s\S]*?<\/pre>/)?.[0];
    const filed = homeHtml.match(/<pre[^>]*data-file[\s\S]*?<\/pre>/)?.[0];
    // Without its code the page has nothing to break, and the last line below
    // would report refusals that never ran.
    if (!quote) { bad++; console.error('  self-test FAILED: web/index.html has no <pre data-init>, so the quote controls did not run'); }
    if (!filed) { bad++; console.error('  self-test FAILED: web/index.html has no <pre data-file>, so the compile control did not run'); }
    if (quote && homeCode(quote).problems.length) { bad++; console.error('  self-test FAILED: the quote on the home page is refused as published'); }
    if (quote && !homeCode(quote.replace('return null;', 'return {};')).problems.length) { bad++; console.error('  self-test FAILED: a changed quote of init was accepted'); }
    const guided = homeHtml.match(/<pre[^>]*data-guide[\s\S]*?<\/pre>/)?.[0];
    if (!guided) { bad++; console.error('  self-test FAILED: web/index.html has no <pre data-guide>, so the guide quote controls did not run'); }
    if (guided && homeCode(guided).problems.length) { bad++; console.error(`  self-test FAILED: the guide's commands on the home page are refused as published: ${homeCode(guided).problems[0]}`); }
    if (guided && !homeCode(guided.replace('--apply', '--yes')).problems.length) { bad++; console.error('  self-test FAILED: a changed command quoted from the guide was accepted'); }
    if (guided && !homeCode(guided.replace(/data-guide="[^"]*"/, 'data-guide="no-such-guide"')).problems.length) { bad++; console.error('  self-test FAILED: commands quoted from a guide that does not exist were accepted'); }
    if (!homeCode('<pre><code>await fl.x();</code></pre>').problems.length) { bad++; console.error('  self-test FAILED: a home page <pre> that names no source was accepted'); }
    if (filed && !check(root, homeCode(filed.replace('files.unshare', 'files.cutLink')).sets).length) { bad++; console.error('  self-test FAILED: a home page file with a call the client does not have compiled'); }
    // The README: its file compiles and its program prints what it says, and a broken one of each fails.
    const rfile = readme.sets[0];
    const rrun = readme.runs[0];
    if (!rfile) { bad++; console.error('  self-test FAILED: README.md has no <!-- filelayer: file --> block, so the README compile control did not run'); }
    if (!rrun) { bad++; console.error('  self-test FAILED: README.md has no <!-- filelayer: run --> block, so the README run control did not run'); }
    if (readme.problems.length) { bad++; console.error(`  self-test FAILED: the README is refused as published: ${readme.problems[0]}`); }
    if (rfile && !check(root, [{ ...rfile, files: rfile.files.map((f) => ({ ...f, code: f.code.replace('files.unshare', 'files.cutLink') })) }]).length) { bad++; console.error('  self-test FAILED: a README file with a call the client does not have compiled'); }
    if (rrun && runAll(root, [rrun]).length) { bad++; console.error('  self-test FAILED: the README program does not print what it says, as published'); }
    if (rrun && !runAll(root, [{ ...rrun, code: rrun.code.replace(/^await fl\.shares\.revoke\(.*$/m, '') }]).length) { bad++; console.error('  self-test FAILED: the README program without its revoke still passed'); }
    const both = `no runtime dependencies and no install\nscripts: npm lists none for \`${PKG}@${VERSION}\``;
    const clean = { name: PKG, version: VERSION };
    if (packageClaims(both, clean).length) { bad++; console.error(`  self-test FAILED: a clean package is refused: ${packageClaims(both, clean)[0]}`); }
    if (!packageClaims(both, { ...clean, dependencies: { leftpad: '1' } }).length) { bad++; console.error('  self-test FAILED: a dependency was accepted under "no runtime dependencies"'); }
    if (!packageClaims(both, { ...clean, optionalDependencies: { leftpad: '1' } }).length) { bad++; console.error('  self-test FAILED: an optional dependency was accepted under "no runtime dependencies"'); }
    if (!packageClaims(both, { ...clean, scripts: { postinstall: 'node x.js' } }).length) { bad++; console.error('  self-test FAILED: a postinstall was accepted under "no install scripts"'); }
    if (!packageClaims('zero runtime dependencies and no install scripts', clean).length) { bad++; console.error('  self-test FAILED: a README without "no runtime dependencies" was accepted'); }
    if (!packageClaims(`${both}. No runtime dependencies, zero runtime dependencies.`, clean).length) { bad++; console.error('  self-test FAILED: a second mention reworded ("zero runtime dependencies") was accepted'); }
    if (!packageClaims('no runtime dependencies', clean).length) { bad++; console.error('  self-test FAILED: a README without "no install scripts" was accepted'); }
    if (!packageClaims(both, { ...clean, peerDependencies: { react: '19' } }).length) { bad++; console.error('  self-test FAILED: a peer dependency was accepted under "no runtime dependencies"'); }
    if (!packageClaims(both, { ...clean, bundleDependencies: ['leftpad'] }).length) { bad++; console.error('  self-test FAILED: a bundled dependency was accepted under "no runtime dependencies"'); }
    if (!packageClaims(both, { ...clean, bundledDependencies: ['leftpad'] }).length) { bad++; console.error('  self-test FAILED: bundledDependencies (the other spelling) was accepted under "no runtime dependencies"'); }
    if (!packageClaims(both, { ...clean, peerDependenciesMeta: { react: { optional: true } } }).length) { bad++; console.error('  self-test FAILED: peerDependenciesMeta without peerDependencies was accepted under "no runtime dependencies"'); }
    if (!packageClaims(both, { ...clean, futureDependencies: { leftpad: '1' } }).length) { bad++; console.error('  self-test FAILED: an unknown key ending in "ependencies" was accepted under "no runtime dependencies"'); }
    if (packageClaims(both, { ...clean, devDependencies: { typescript: '5' }, dependencies: {}, peerDependencies: {} }).length) { bad++; console.error('  self-test FAILED: devDependencies or an empty dependencies object was refused'); }
    if (!packageClaims(both, { ...clean, bundleDependencies: true }).length) { bad++; console.error('  self-test FAILED: bundleDependencies: true was accepted under "no runtime dependencies"'); }
    if (!packageClaims('no runtime dependencies and no install scripts', clean).length) { bad++; console.error('  self-test FAILED: a README that does not name the version npm was read for was accepted'); }
    if (!packageClaims(both, { ...clean, version: VERSION + '.1' }).length) { bad++; console.error('  self-test FAILED: a README naming another version than the one checked was accepted'); }
    if (!packageClaims(both.replace(`${PKG}@`, 'leftpad@'), clean).length) { bad++; console.error('  self-test FAILED: a README naming another package was accepted'); }
    if (!readmeCode('```ts\nimport { createClient } from "filelayer/client";\n```\n').problems.length) { bad++; console.error('  self-test FAILED: a README block importing filelayer with no marker was accepted'); }
    if (bad) process.exit(1);
    console.log(`a1-examples-typecheck --self-test: ${base.name} compiles against ${PKG}@${VERSION} from npm, and ${breaks.length} breaks of it each fail; on the home page, a changed quote, a <pre> with no source and a call that does not exist are refused; in the README, a call that does not exist, a program without its revoke and an unmarked block are refused, and the README's package sentence is refused with a dependency, an optional, peer or bundled dependency (both spellings), a peerDependenciesMeta entry, an unknown "...ependencies" key or a postinstall, while devDependencies pass, when either of its two phrases is missing or any mention of them is reworded, and when it does not name the package and version it was read for.`);
    process.exit(0);
  }

  const failures = [...home.problems.map((p) => ({ name: 'home page', out: p })), ...readme.problems.map((p) => ({ name: 'README', out: p })), ...check(root, sets), ...runAll(root, readme.runs)];
  if (failures.length) {
    console.error(`a1-examples-typecheck: FAILED, ${failures.length} problem(s) against ${PKG}@${VERSION} from npm: an example that does not compile, a README program whose output differs, or a block or sentence refused (${sets.length} example set(s) checked)\n`);
    for (const f of failures) console.error(`  - ${f.name}\n${f.out.replace(/^/gm, '      ')}`);
    process.exit(1);
  }
  console.log(`a1-examples-typecheck: clean. ${sets.length} distinct example set(s) from the specification and from init's captures compile, strictly, against ${PKG}@${VERSION} installed from npm, and the README's ${readme.runs.length} program(s) print what they say.`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
