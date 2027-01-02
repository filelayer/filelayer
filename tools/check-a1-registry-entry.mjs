#!/usr/bin/env node
/**
 * Keep packages/a1/server.json -- the MCP registry entry dev.filelayer/filelayer -- true about the
 * filelayer package and about the server `npx filelayer mcp` starts.
 *
 *     node tools/check-a1-registry-entry.mjs
 *     node tools/check-a1-registry-entry.mjs --self-test
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 *
 * tools/check-registry-entry.mjs keeps the root server.json (dev.filelayer/core) true about
 * @filelayer/core. The filelayer package (packages/a1, the 1.0 line) gets its own entry from
 * 1.0.0-alpha.7, and that entry restates the same kinds of thing: a version twice, the package
 * name, the server name, the argv a client runs and the variables it may set. None of it is
 * generated. A client reads the entry and starts what it names, so a stale entry fails on
 * somebody else's machine.
 *
 * The registry proves we own the npm package by reading mcpName out of the PUBLISHED package.json
 * and comparing it with the entry's name. A mismatch fails the publish with a verification error
 * after the tag is out, so it is checked here, before.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT CHECKS
 * ---------------------------------------------------------------------------
 *
 *   1. The schema's limits (server.schema.json 2025-12-11): description and title 1-100
 *      characters, the name's pattern.
 *   2. mcpName in packages/a1/package.json equals the entry's name, and the name is not the
 *      root entry's (two entries, two names).
 *   3. The npm package is `filelayer`, and server.json's version and packages[0].version both
 *      equal packages/a1/package.json's version.
 *   4. runtimeHint npx, transport stdio, and the packageArguments are exactly the word that
 *      src/cli.ts dispatches to serveMcp(). And then it STARTS that server, with those arguments,
 *      from src/cli.ts, in an empty folder with an empty HOME: initialize must answer with
 *      serverInfo filelayer at this version, and tools/list with every tool of
 *      mcp/build-tools.json. Agreement between two files is not proof the command starts anything.
 *   5. The variables, both ways. Every environment variable read by code the MCP server can reach
 *      (the static imports and re-exports from src/build-tools/mcp.ts, followed through) is either documented in
 *      the entry or listed below in NOT_FOR_CLIENT with the reason a client should not set it; and
 *      every documented variable is read by that code. A read the scanner cannot name (env[n],
 *      a template) must be listed in DYNAMIC with the names it reads, so a new one stops this gate
 *      rather than slipping past it.
 *
 * What it cannot see: a read written some way the scanner does not parse (destructuring the
 * environment, passing process.env to a helper in another package). The scan is of this package's
 * own source, and the DYNAMIC rule is there so that the usual ways of hiding a name fail loudly.
 *
 * --self-test breaks each of those, one at a time, on a copy in memory, and requires each to be
 * refused, then requires the real files to pass.
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const A1 = join(ROOT, 'packages', 'a1');
const ENTRY_FILE = 'src/build-tools/mcp.ts';

/**
 * Variables the server's code reads that the entry does not document, each with why. A client's
 * configuration form is built from the entry, so anything listed there is something we are asking
 * people to paste into an agent's settings.
 */
export const NOT_FOR_CLIENT = {
  HOME: 'The operating system sets it; the default credentials path is under it.',
  FILELAYER_A_HEADERS: 'prove_isolation reads it only from the CLI: through MCP it takes the sessions in the call and refuses this variable (src/build-tools/cli.ts).',
  FILELAYER_B_HEADERS: 'As FILELAYER_A_HEADERS.',
  S3_PREFIX: 'Read only by export, which the MCP server refuses.',
  FILELAYER_SIGNING_SECRET: 'Read only by export, which the MCP server refuses.',
  FILELAYER_API_KEY: "The app's project key. check and diagnose read it from the app's .env in the folder the server runs in; set in the client, it would override the project's own key for every project the agent opens.",
  DATABASE_URL: "The app's setting: check reads it from the app's .env to check the app. A database password does not belong in an agent's client settings.",
  S3_ENDPOINT: "The app's setting, read by check from the app's .env.",
  S3_BUCKET: "The app's setting, read by check from the app's .env.",
  S3_REGION: "The app's setting, read by check from the app's .env.",
  S3_ACCESS_KEY_ID: "The app's setting, read by check from the app's .env. A bucket credential does not belong in an agent's client settings.",
  S3_SECRET_ACCESS_KEY: "The app's setting, read by check from the app's .env. A bucket credential does not belong in an agent's client settings.",
  FILELAYER_PUBLIC_URL: "The app's setting, read by check from the app's .env.",
  FILELAYER_ALLOWED_ORIGINS: "The app's setting, read by check from the app's .env.",
  PORT: "The app's port, read by check from the app's .env to find the running app.",
};

/**
 * Reads whose name is not a literal at the read, by file and the exact text of the read, with
 * the names they can read. A dynamic read in a scanned file that is not here fails the gate.
 */
export const DYNAMIC = [
  { file: 'src/build-tools/check.ts', text: 'names.filter((n) => !env[n])', names: ['FILELAYER_API_KEY', 'DATABASE_URL', 'FILELAYER_PUBLIC_URL', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'], why: 'missing([...]) is called with these literal lists only.' },
  { file: 'src/build-tools/cli.ts', text: 'process.env[`FILELAYER_${side.toUpperCase()}_HEADERS`]', names: ['FILELAYER_A_HEADERS', 'FILELAYER_B_HEADERS'], why: "side is 'a' or 'b'." },
  { file: 'src/build-tools/export.ts', text: "'FILELAYER_SIGNING_SECRET'].map((n) => env[n])", names: ['DATABASE_URL', 'S3_SECRET_ACCESS_KEY', 'S3_ACCESS_KEY_ID', 'FILELAYER_SIGNING_SECRET'], why: 'The literal list in front of it.' },
  { file: 'src/build-tools/export.ts', text: "'S3_SECRET_ACCESS_KEY'].filter((n) => !env[n])", names: ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'], why: 'The literal list in front of it.' },
];

/** Files in the closure that hold code as text, not code that runs: they are not scanned. */
export const TEXT_ONLY = {
  'src/generated/examples.ts': 'The examples init prints and writes into an app, as strings: their env reads are the app\'s, not the server\'s.',
};

// From https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json
const LIMITS = [
  { field: 'description', max: 100, min: 1 },
  { field: 'title', max: 100, min: 1 },
  { field: 'version', max: 255, min: 1 },
  { field: 'name', max: 200, min: 3, pattern: /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/ },
];

/** The relative .ts files src/build-tools/mcp.ts reaches by static, non-type-only imports. */
export function closure(readSource, entry = ENTRY_FILE) {
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readSource(file);
    // import ... from and export ... from (a re-export loads the module too), not the type-only ones.
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;]*?\sfrom\s+['"](\.{1,2}\/[^'"]+)['"]/gm)) {
      if (m[1]) continue; // type-only: erased, runs nothing
      queue.push(relative(A1, join(A1, dirname(file), m[2])).split('\\').join('/'));
    }
  }
  return [...seen].sort();
}

/** The names read from the environment in one file, and the dynamic reads it could not name. */
export function readsOf(text) {
  const names = new Set();
  const dynamic = [];
  const code = text.split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
  for (const m of code.matchAll(/\benv\??\.([A-Z][A-Z0-9_]*)\b/g)) names.add(m[1]);
  for (const m of code.matchAll(/\benv\??\.?\[\s*(['"])([A-Z][A-Z0-9_]*)\1\s*\]/g)) names.add(m[2]);
  for (const line of code.split('\n')) {
    for (const m of line.matchAll(/\benv\??\.?\[\s*([^\]'"\s][^\]]*|`[^`]*`)\s*\]/g)) dynamic.push(line.trim());
  }
  return { names, dynamic };
}

/** Every problem with the entry, given the files as text. */
export function judge({ server, pkg, rootServer, cliText, readSource }) {
  const out = [];
  for (const { field, max, min, pattern } of LIMITS) {
    const v = server[field];
    if (typeof v !== 'string') { out.push(`server.json has no ${field}`); continue; }
    if (v.length > max || v.length < min) out.push(`server.json ${field} is ${v.length} characters; the schema allows ${min}-${max}`);
    if (pattern && !pattern.test(v)) out.push(`server.json ${field} does not match the schema's pattern`);
  }
  if (pkg.mcpName !== server.name) out.push(`packages/a1/package.json mcpName is ${JSON.stringify(pkg.mcpName)} and server.json name is ${JSON.stringify(server.name)}; the registry compares them`);
  if (rootServer && server.name === rootServer.name) out.push(`packages/a1/server.json has the root entry's name ${server.name}`);

  const npm = (server.packages ?? []).filter((p) => p.registryType === 'npm');
  if (npm.length !== 1) { out.push(`server.json declares ${npm.length} npm packages; exactly one is expected`); return out; }
  const p = npm[0];
  if (p.identifier !== pkg.name) out.push(`server.json points at npm package ${JSON.stringify(p.identifier)}; this one is ${JSON.stringify(pkg.name)}`);
  if (server.version !== pkg.version) out.push(`server.json version is ${server.version}; packages/a1/package.json is ${pkg.version}`);
  if (p.version !== pkg.version) out.push(`server.json packages[0].version is ${p.version}; packages/a1/package.json is ${pkg.version}`);
  if (p.runtimeHint !== 'npx') out.push(`runtimeHint is ${JSON.stringify(p.runtimeHint)}, not npx`);
  if (p.transport?.type !== 'stdio') out.push(`the transport is ${JSON.stringify(p.transport?.type)}, not stdio`);

  const dispatch = /argv\[0\]\s*===\s*'([a-z-]+)'\)\s*\{\s*\n(?:\s*\/\/.*\n)*\s*serveMcp\(\)/.exec(cliText);
  const args = (p.packageArguments ?? []).map((a) => `${a.type}:${a.value}`);
  if (!dispatch) out.push('src/cli.ts has no argv[0] === \'...\' branch that calls serveMcp(); the entry cannot be compared with it');
  else if (args.join(' ') !== `positional:${dispatch[1]}`) out.push(`the entry runs filelayer ${args.join(' ') || '(nothing)'}; src/cli.ts starts the MCP server on positional:${dispatch[1]}`);

  // 5. The variables, both ways.
  const files = closure(readSource);
  const read = new Set();
  for (const file of files) {
    if (Object.hasOwn(TEXT_ONLY, file)) continue;
    const text = readSource(file);
    const { names, dynamic } = readsOf(text);
    for (const n of names) read.add(n);
    for (const line of dynamic) {
      const known = DYNAMIC.find((d) => d.file === file && line.includes(d.text));
      if (!known) out.push(`${file} reads the environment by a name the scanner cannot see: ${line.slice(0, 120)}. List it in DYNAMIC with the names it reads.`);
    }
  }
  for (const d of DYNAMIC) {
    if (!files.includes(d.file) || !readSource(d.file).includes(d.text)) out.push(`DYNAMIC lists ${d.file}: ${d.text}, which is not there any more`);
    else for (const n of d.names) read.add(n);
  }
  const documented = new Map((p.environmentVariables ?? []).map((v) => [v.name, v]));
  for (const n of read) {
    if (!documented.has(n) && !Object.hasOwn(NOT_FOR_CLIENT, n)) out.push(`the server's code reads ${n}, which server.json does not document and NOT_FOR_CLIENT does not explain`);
  }
  for (const n of documented.keys()) {
    if (!read.has(n)) out.push(`server.json documents ${n}, which no code the MCP server reaches reads`);
    if (Object.hasOwn(NOT_FOR_CLIENT, n)) out.push(`${n} is both documented and in NOT_FOR_CLIENT`);
  }
  for (const n of Object.keys(NOT_FOR_CLIENT)) if (!read.has(n)) out.push(`NOT_FOR_CLIENT explains ${n}, which no code the MCP server reaches reads any more`);
  for (const v of documented.values()) {
    if (typeof v.description !== 'string' || v.description.length === 0) out.push(`${v.name} has no description`);
    if (v.isRequired === true) out.push(`${v.name} is marked required; the server starts without any variable`);
  }
  return out;
}

/** Starts the entry's command from src/cli.ts and asks it initialize and tools/list. */
async function started(server, pkg) {
  const args = server.packages[0].packageArguments.map((a) => a.value);
  const tools = JSON.parse(readFileSync(join(A1, 'mcp', 'build-tools.json'), 'utf8')).tools.map((t) => t.name);
  const dir = mkdtempSync(join(tmpdir(), 'fl-a1-registry-'));
  try {
    const child = spawn(process.execPath, [join(A1, 'src', 'cli.ts'), ...args], { cwd: dir, env: { PATH: process.env.PATH ?? '', HOME: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => { stdout += b; });
    child.stderr.on('data', (b) => { stderr += b; });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check-a1-registry-entry', version: '1' } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    child.stdin.end();
    const code = await new Promise((resolve) => {
      const t = setTimeout(() => { child.kill(); resolve('timeout'); }, 20_000);
      child.on('close', (c) => { clearTimeout(t); resolve(c); });
    });
    const answers = new Map(stdout.split('\n').filter(Boolean).map((l) => { try { const m = JSON.parse(l); return [m.id, m]; } catch { return [null, l]; } }));
    const out = [];
    if (code !== 0) out.push(`filelayer ${args.join(' ')} exited ${code}: ${stderr.trim().slice(0, 200)}`);
    const info = answers.get(1)?.result?.serverInfo;
    if (info?.name !== 'filelayer' || info?.version !== pkg.version) out.push(`initialize answered serverInfo ${JSON.stringify(info)}; expected filelayer ${pkg.version}`);
    const listed = (answers.get(2)?.result?.tools ?? []).map((t) => t.name);
    if (listed.join(',') !== tools.join(',')) out.push(`tools/list answered ${listed.length} tool(s); mcp/build-tools.json has ${tools.length}`);
    return { out, listed: listed.length };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const real = () => ({
  server: readJson(join(A1, 'server.json')),
  pkg: readJson(join(A1, 'package.json')),
  rootServer: readJson(join(ROOT, 'server.json')),
  cliText: readFileSync(join(A1, 'src', 'cli.ts'), 'utf8'),
  readSource: (f) => readFileSync(join(A1, f), 'utf8'),
});

if (process.argv.includes('--self-test')) {
  const base = real();
  const clone = () => ({ ...base, server: structuredClone(base.server), pkg: structuredClone(base.pkg) });
  const withSource = (file, edit) => ({ ...clone(), readSource: (f) => (f === file ? edit(base.readSource(f)) : base.readSource(f)) });
  const cases = [
    ['server.json version different from package.json', () => { const c = clone(); c.server.version = '1.0.0-alpha.99'; return c; }],
    ['packages[0].version different from package.json', () => { const c = clone(); c.server.packages[0].version = '1.0.0-alpha.99'; return c; }],
    ['mcpName different from the entry name', () => { const c = clone(); c.pkg.mcpName = 'dev.filelayer/core'; return c; }],
    ['the entry named as the root entry', () => { const c = clone(); c.server.name = base.rootServer.name; c.pkg.mcpName = base.rootServer.name; return c; }],
    ['the argument mcp changed', () => { const c = clone(); c.server.packages[0].packageArguments = [{ type: 'positional', value: 'serve' }]; return c; }],
    ['an extra argument', () => { const c = clone(); c.server.packages[0].packageArguments.push({ type: 'positional', value: '--x' }); return c; }],
    ['another npm package', () => { const c = clone(); c.server.packages[0].identifier = '@filelayer/core'; return c; }],
    ['a description over 100 characters', () => { const c = clone(); c.server.description = 'x'.repeat(101); return c; }],
    ['a variable the code reads and server.json does not name', () => withSource('src/build-tools/account.ts', (t) => t.replace("env['FILELAYER_CREDENTIALS']", "env['FILELAYER_CREDENTIALS_DIR'] || env['FILELAYER_CREDENTIALS']"))],
    ['a documented variable that loses its read', () => withSource('src/build-tools/account.ts', (t) => t.replace("env['FILELAYER_CREDENTIALS'] ||", ''))],
    ['a variable server.json names and the code does not read', () => { const c = clone(); c.server.packages[0].environmentVariables.push({ name: 'FILELAYER_NOT_READ', description: 'x' }); return c; }],
    ['a new dynamic read', () => withSource('src/build-tools/account.ts', (t) => `${t}\nexport const _x = (env: Record<string, string>, k: string) => env[k];\n`)],
    ['a documented variable marked required', () => { const c = clone(); c.server.packages[0].environmentVariables[0].isRequired = true; return c; }],
  ];
  let bad = 0;
  for (const [name, make] of cases) {
    const problems = judge(make());
    const refused = problems.length > 0;
    if (!refused) bad++;
    console.log(`  ${refused ? 'ok  ' : 'FAIL'} ${name} is refused${refused ? `: ${problems[0].slice(0, 90)}` : ''}`);
  }
  const clean = judge(base);
  if (clean.length) { bad++; console.log(`  FAIL the real files pass: ${clean.join('; ')}`); } else console.log('  ok   the real files pass');
  console.log(`check-a1-registry-entry --self-test: ${cases.length + 1 - bad}/${cases.length + 1} controls behaved`);
  process.exit(bad === 0 ? 0 : 1);
}

const r = real();
const problems = judge(r);
const run = problems.length ? { out: [], listed: 0 } : await started(r.server, r.pkg);
problems.push(...run.out);
if (problems.length) {
  console.error('check-a1-registry-entry: FAILED\n');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
const vars = r.server.packages[0].environmentVariables.map((v) => v.name);
console.log(`check-a1-registry-entry: clean. packages/a1/server.json describes ${r.pkg.name}@${r.pkg.version} as ${r.server.name} (mcpName agrees); filelayer ${r.server.packages[0].packageArguments.map((a) => a.value).join(' ')} started and listed ${run.listed} tools; ${vars.length} documented variable(s) (${vars.join(', ')}) and ${Object.keys(NOT_FOR_CLIENT).length} the code reads that a client should not set, each with its reason.`);
