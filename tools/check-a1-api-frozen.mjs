#!/usr/bin/env node
// check:a1-api-frozen -- what filelayer 1.0 promises not to take away, held in a photo (06, 31 Dec 2026,
// ops/reports/06-CONGELADO-RC1.md, part 3).
//
// The defect it exists for: nothing compared one release of filelayer with the one before. check:generated
// proves the generated files match the spec, and the a1 guide gates pin the spec of alpha.1; none of them
// would notice an operation, an input field made required, an error code, a CLI command, an MCP tool or a
// schema version that a release took away. From 1.0.0 the API follows semantic versioning, so a minor that
// does that breaks every app written against the one before, and every gate here would be green.
//
// What it does:
//   1. Builds a photo of a package directory -- packages/a1 after a build, or a tarball from npm -- from
//      what that directory ships, never from a list written here: the exports map, bin and engines
//      (S1); every name each entry point's .d.ts exports (S2); every operation of the spec with its input
//      and output, every error with its status, globalErrors, the settings with their defaults, the id
//      prefixes and every type the operations use (S3 to S6, S8, S9); the HTTP paths and methods of
//      openapi.yaml (S7); SCHEMA_HISTORY (S11); the environment variables dist/ reads (S12); the CLI's
//      commands from its own --help and the exit codes cli.js sets (S13); and the MCP tools with their
//      input schemas (S14).
//   2. Compares two photos and sorts every difference into broken (red) or added (printed, and named in
//      the CHANGELOG's Unreleased section). Removed, renamed, a type changed, an input made stricter, an
//      output made looser, a default changed, minReader raised, a new error code with a status the
//      operation did not already give (P4): broken. A new operation, an optional input, an output field,
//      a new error code with a status the operation already gave: added.
//   3. In a run, the tree is compared with the photo kept in packages/a1/api-frozen.json, if there is one,
//      and with the photo of the newest filelayer on npm that is 1.0.0-rc.1 or later. Before either
//      exists the run says UNVERIFIED for it: it never prints clean for a comparison it could not make.
//   4. The kept photo changes only in a commit whose message has a line "API change: ...", which 06 signs.
//
//   node tools/check-a1-api-frozen.mjs                the gate
//   node tools/check-a1-api-frozen.mjs --self-test    every rule broken once, each must be refused
//   node tools/check-a1-api-frozen.mjs --write        write packages/a1/api-frozen.json from the tree
//                                                     (at rc.1, in a commit with "API change: ...")
//   node tools/check-a1-api-frozen.mjs --against <version>
//                                                     the tree against a published version, as a list of
//                                                     what breaks and what is added (the 15 Feb list)
//
// Coarse on purpose, and refused rather than let through: a pattern that changes (the photo cannot tell a
// wider pattern from a narrower one), a type ref renamed, and an interface member whose text changes even
// if it only gains an optional parameter. Each of those then needs the photo to change, with its line.
//
// Not covered yet, and said so in every run: S10 (the project archive format, written on 7 Jan) and the
// behaviour suite of part 3 point 6 (tests written against rc.1 and run against every later version).
// A photo of types does not see a change of behaviour with the same types.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const PKG = join(ROOT, 'packages', 'a1');
const KEPT = join(PKG, 'api-frozen.json');
const FIRST_FROZEN = '1.0.0-rc.1';
const NOT_COVERED = ['S10 project archive format (its document is due 7 Jan 2027)', 'part 3 point 6: the behaviour suite written against rc.1'];

const requireA1 = createRequire(join(PKG, 'package.json'));
const ts = requireA1('typescript');
const YAML = requireA1('yaml');

// ---- the photo ----------------------------------------------------------------------------------

/** A JSON Schema reduced to what a caller depends on: types, required, enums, bounds, defaults; refs kept by name. */
export function shape(s) {
  if (!s || typeof s !== 'object') return s;
  if (Array.isArray(s)) return s.map(shape);
  const out = {};
  for (const k of Object.keys(s).sort()) {
    if (['description', 'what', 'details', 'summary', 'example', 'examples', 'title', 'laterThanA1', '$comment'].includes(k)) continue;
    if (k === '$ref') { out.$ref = String(s.$ref).replace(/^#\/(types|\$defs|components\/schemas)\//, ''); continue; }
    if (k === 'properties') { out.properties = Object.fromEntries(Object.keys(s.properties).sort().map((p) => [p, shape(s.properties[p])])); continue; }
    if (k === 'required') { out.required = [...s.required].sort(); continue; }
    if (k === 'enum') { out.enum = [...s.enum].map(String).sort(); continue; }
    out[k] = shape(s[k]);
  }
  return out;
}

function dtsExports(dir, entry) {
  const file = join(dir, entry);
  const program = ts.createProgram([file], { noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022 });
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(file);
  const mod = checker.getSymbolAtLocation(sf);
  const out = {};
  for (const sym of checker.getExportsOfModule(mod)) {
    const real = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    const decl = real.declarations?.[0];
    let text = decl ? decl.getText().replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim() : '';
    if (real.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable)) text = checker.typeToString(checker.getTypeOfSymbolAtLocation(real, decl), undefined, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias);
    const kind = ts.SymbolFlags[real.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface | ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Function | ts.SymbolFlags.Variable | ts.SymbolFlags.Enum)] ?? 'other';
    // Generated from the spec (dist/generated/): judged by the spec's rules, so only its kind is kept here.
    const generated = /[\\/]generated[\\/]/.test(decl?.getSourceFile().fileName ?? '');
    const entry = { kind, generated };
    if (generated) { out[sym.name] = entry; continue; }
    // An interface or a class, member by member: a member added is not a member changed.
    if (decl && (ts.isInterfaceDeclaration(decl) || ts.isClassDeclaration(decl))) {
      entry.members = {};
      for (const m of decl.members) {
        if (!m.name || (m.modifiers ?? []).some((x) => x.kind === ts.SyntaxKind.PrivateKeyword)) continue;
        const name = m.name.getText();
        const t = m.getText().replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim();
        entry.members[name] = (entry.members[name] ? `${entry.members[name]} | ` : '') + t;
        entry.optional = entry.optional ?? {};
        entry.optional[name] = !!m.questionToken;
      }
      entry.heritage = (decl.heritageClauses ?? []).map((h) => h.getText()).join(' ');
      entry.isClass = ts.isClassDeclaration(decl);
    } else entry.text = text;
    out[sym.name] = entry;
  }
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

function listJs(dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...listJs(p));
    else if (f.endsWith('.js')) out.push(p);
  }
  return out;
}

/** The photo of a package directory, as it ships: dist/ built, spec/filelayer.yaml, openapi.yaml, mcp/. */
export async function photo(dir) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const missing = ['dist/index.d.ts', 'spec/filelayer.yaml', 'openapi.yaml', 'mcp/build-tools.json', 'dist/schema.js', 'dist/cli.js'].filter((f) => !existsSync(join(dir, f)));
  if (missing.length) throw new Error(`${dir} has no ${missing.join(', ')} (in the tree: npm run build in packages/a1)`);
  const raw = YAML.parse(readFileSync(join(dir, 'spec', 'filelayer.yaml'), 'utf8'), { maxAliasCount: 1000 });

  // S1
  const entry = { exports: pkg.exports, bin: pkg.bin, type: pkg.type, engines: pkg.engines };
  // S2: every entry point with types, found in the exports map.
  const dts = {};
  for (const [k, v] of Object.entries(pkg.exports ?? {})) if (v && typeof v === 'object' && v.types) dts[k] = dtsExports(dir, v.types);
  // S3 to S9
  const operations = {};
  for (const [name, op] of Object.entries(raw.operations ?? {})) {
    operations[name] = { http: op.http ? { method: op.http.method, path: op.http.path, success: op.http.success } : null, actor: op.actor ?? null, input: shape(op.input ?? null), output: shape(op.output ?? null), errors: [...(op.errors ?? [])].sort() };
  }
  const errors = Object.fromEntries(Object.entries(raw.errors ?? {}).map(([c, e]) => [c, { status: e.status, retry: e.retry ?? null }]));
  const settings = shape({ type: 'object', properties: raw.settings?.fields ?? {} });
  const ids = { pattern: raw.conventions?.ids?.pattern ?? null, prefixes: raw.conventions?.ids?.prefixes ?? {} };
  const types = Object.fromEntries(Object.entries(raw.types ?? {}).map(([n, t]) => [n, shape(t)]));
  // S7
  const openapi = YAML.parse(readFileSync(join(dir, 'openapi.yaml'), 'utf8'), { maxAliasCount: 1000 });
  const http = {};
  for (const [p, item] of Object.entries(openapi.paths ?? {})) for (const m of Object.keys(item)) if (['get', 'put', 'post', 'patch', 'delete', 'head', 'options'].includes(m)) http[`${m.toUpperCase()} ${p}`] = Object.keys(item[m].responses ?? {}).filter((c) => /^2/.test(c)).sort();
  // S11
  const schemaMod = await import(pathToFileURL(join(dir, 'dist', 'schema.js')).href);
  const schema = { version: schemaMod.SCHEMA_VERSION, minReader: schemaMod.MIN_READER, history: schemaMod.SCHEMA_HISTORY.map((h) => ({ version: h.version, minReader: h.minReader })) };
  // S12: every environment variable dist/ reads by name.
  const env = new Set();
  for (const f of listJs(join(dir, 'dist'))) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\benv\s*(?:\.\s*([A-Z][A-Z0-9_]+)|\[\s*['"]([A-Z][A-Z0-9_]+)['"]\s*\])/g)) env.add(m[1] ?? m[2]);
  }
  // S13: the commands the CLI's own help lists, and the exit codes cli.js sets.
  const help = execFileSync(process.execPath, [join(dir, 'dist', 'cli.js'), '--help'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmpdir() }, cwd: tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
  const commands = [...help.matchAll(/^ {2}([a-z_]+(?: [a-z_]+)?)(?= {2,}| <)/gm)].map((m) => m[1]).sort();
  const cliJs = readFileSync(join(dir, 'dist', 'cli.js'), 'utf8');
  const exitCodes = [...new Set([...cliJs.matchAll(/exitCode\s*=\s*([^;\n]+)/g)].flatMap((m) => [...m[1].matchAll(/\b(\d)\b/g)].map((d) => Number(d[1]))))].sort();
  // S14
  const mcpJson = JSON.parse(readFileSync(join(dir, 'mcp', 'build-tools.json'), 'utf8'));
  const mcp = Object.fromEntries(mcpJson.tools.map((t) => [t.name, shape(t.inputSchema)]));

  return { package: pkg.name, version: pkg.version, entry, dts, operations, errors, globalErrors: [...(raw.globalErrors ?? [])].sort(), settings, ids, types, http, schema, env: [...env].sort(), cli: { commands, exitCodes }, mcp };
}

// ---- the comparison -----------------------------------------------------------------------------

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A schema, old to new, as an input (what callers send: may only accept more) or an output (what
 * callers read: may only give more). refs are compared by name; the named types are compared on their own.
 */
export function compareSchema(a, b, dir, where, out) {
  if (same(a, b)) return;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return out.broken.push(`${where}: ${JSON.stringify(a)} became ${JSON.stringify(b)}`);
  for (const k of ['$ref', 'type', 'format', 'pattern', 'const', 'additionalProperties', 'oneOf', 'anyOf', 'allOf', 'items']) {
    if (k === 'items' && a.items && b.items) { compareSchema(a.items, b.items, dir, `${where}[]`, out); continue; }
    if (['oneOf', 'anyOf', 'allOf'].includes(k) && Array.isArray(a[k]) && Array.isArray(b[k]) && a[k].length === b[k].length) { a[k].forEach((x, i) => compareSchema(x, b[k][i], dir, `${where}.${k}[${i}]`, out)); continue; }
    if (k === 'additionalProperties' && dir === 'in' && a[k] === false && b[k] !== false) { out.added.push(`${where}: accepts other properties`); continue; }
    if (!same(a[k], b[k])) out.broken.push(`${where}: ${k} ${JSON.stringify(a[k])} became ${JSON.stringify(b[k])}`);
  }
  if ('default' in a || 'default' in b) if (!same(a.default, b.default)) out.broken.push(`${where}: default ${JSON.stringify(a.default)} became ${JSON.stringify(b.default)}`);
  if (a.enum || b.enum) {
    const ea = a.enum ?? [], eb = b.enum ?? [];
    const gone = ea.filter((x) => !eb.includes(x)), come = eb.filter((x) => !ea.includes(x));
    if (!a.enum || !b.enum) out.broken.push(`${where}: enum ${a.enum ? 'removed' : 'added'}`);
    else {
      if (gone.length) out.broken.push(`${where}: ${dir === 'in' ? 'no longer accepts' : 'no longer gives'} ${gone.join(', ')}`);
      // A new value in an output reaches a switch that does not know it.
      if (come.length) (dir === 'in' ? out.added : out.broken).push(`${where}: ${dir === 'in' ? 'accepts' : 'may now give'} ${come.join(', ')}`);
    }
  }
  for (const [k, stricter] of [['minimum', 'up'], ['minLength', 'up'], ['minItems', 'up'], ['maximum', 'down'], ['maxLength', 'down'], ['maxItems', 'down']]) {
    if (same(a[k], b[k])) continue;
    const tighter = a[k] === undefined ? true : b[k] === undefined ? false : stricter === 'up' ? b[k] > a[k] : b[k] < a[k];
    // An input may loosen; an output may tighten (it gives less than it promised was possible).
    if ((dir === 'in') === tighter) out.broken.push(`${where}: ${k} ${a[k]} became ${b[k]}`);
    else out.added.push(`${where}: ${k} ${a[k]} became ${b[k]}`);
  }
  // Any other key (an operation's body, path and query, a $defs, a vendor key): compared as a schema
  // of its own if both are objects, and as a value otherwise.
  const HANDLED = new Set(['$ref', 'type', 'format', 'pattern', 'const', 'additionalProperties', 'oneOf', 'anyOf', 'allOf', 'items', 'default', 'enum',
    'minimum', 'minLength', 'minItems', 'maximum', 'maxLength', 'maxItems', 'properties', 'required']);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (HANDLED.has(k)) continue;
    if (a[k] && b[k] && typeof a[k] === 'object' && typeof b[k] === 'object' && !Array.isArray(a[k])) compareSchema(a[k], b[k], dir, `${where}.${k}`, out);
    else if (!(k in a)) (dir === 'in' && b[k] && typeof b[k] === 'object' && (b[k].required ?? []).length ? out.broken : out.added).push(`${where}.${k}: new`);
    else if (!(k in b)) out.broken.push(`${where}.${k}: removed`);
    else if (!same(a[k], b[k])) out.broken.push(`${where}.${k}: ${JSON.stringify(a[k])} became ${JSON.stringify(b[k])}`);
  }
  const pa = a.properties ?? {}, pb = b.properties ?? {};
  const ra = new Set(a.required ?? []), rb = new Set(b.required ?? []);
  for (const p of Object.keys(pa)) {
    if (!(p in pb)) { out.broken.push(`${where}.${p}: removed`); continue; }
    compareSchema(pa[p], pb[p], dir, `${where}.${p}`, out);
    if (dir === 'in' && !ra.has(p) && rb.has(p)) out.broken.push(`${where}.${p}: now required`);
    if (dir === 'in' && ra.has(p) && !rb.has(p)) out.added.push(`${where}.${p}: now optional`);
    if (dir === 'out' && ra.has(p) && !rb.has(p)) out.broken.push(`${where}.${p}: no longer always there`);
    if (dir === 'out' && !ra.has(p) && rb.has(p)) out.added.push(`${where}.${p}: now always there`);
  }
  for (const p of Object.keys(pb)) {
    if (p in pa) continue;
    if (dir === 'in' && rb.has(p)) out.broken.push(`${where}.${p}: new and required`);
    else out.added.push(`${where}.${p}: new`);
  }
}

/** Every named type an operation, a setting or an MCP tool reaches, and in which direction. */
function typeUse(p) {
  const use = {};
  const walk = (s, dir, seen) => {
    if (!s || typeof s !== 'object') return;
    if (Array.isArray(s)) return s.forEach((x) => walk(x, dir, seen));
    if (s.$ref && p.types[s.$ref] && !seen.has(`${s.$ref}:${dir}`)) {
      seen.add(`${s.$ref}:${dir}`);
      (use[s.$ref] ??= new Set()).add(dir);
      walk(p.types[s.$ref], dir, seen);
    }
    for (const v of Object.values(s)) walk(v, dir, seen);
  };
  for (const op of Object.values(p.operations)) { walk(op.input, 'in', new Set()); walk(op.output, 'out', new Set()); }
  walk(p.settings, 'in', new Set());
  return use;
}

export function compare(a, b) {
  const out = { broken: [], added: [] };
  const keys = (x, y, what, each) => {
    for (const k of Object.keys(x)) if (!(k in y)) out.broken.push(`${what} ${k}: removed`); else each?.(k);
    for (const k of Object.keys(y)) if (!(k in x)) out.added.push(`${what} ${k}: new`);
  };
  // S1
  for (const k of Object.keys(a.entry.exports ?? {})) if (!same(a.entry.exports[k], b.entry.exports?.[k])) out.broken.push(`exports ${k}: ${JSON.stringify(a.entry.exports[k])} became ${JSON.stringify(b.entry.exports?.[k])}`);
  for (const k of Object.keys(b.entry.exports ?? {})) if (!(k in (a.entry.exports ?? {}))) out.added.push(`exports ${k}: new entry point`);
  for (const k of ['bin', 'type']) if (!same(a.entry[k], b.entry[k])) out.broken.push(`package.json ${k}: ${JSON.stringify(a.entry[k])} became ${JSON.stringify(b.entry[k])}`);
  if (!same(a.entry.engines, b.entry.engines)) out.broken.push(`engines: ${JSON.stringify(a.entry.engines)} became ${JSON.stringify(b.entry.engines)} (P6: dropping a Node line past its end of life is a major-version decision, not a gate's)`);
  // S2: a name gone, or its declaration changed. Types generated from the spec are judged by the spec's
  // rules above and below; here only their names and kinds. An interface or class member by member: one
  // changed or gone is broken; a new optional one is added; a new required one is broken, because an
  // interface the app implements or passes in (FilelayerOptions) would no longer compile. If it is one the
  // app only receives, that is additive, and the photo changes with an "API change:" line.
  for (const ep of Object.keys(a.dts)) {
    if (!b.dts[ep]) { out.broken.push(`types of ${ep}: gone`); continue; }
    keys(a.dts[ep], b.dts[ep], `export of ${ep}`, (n) => {
      const x = a.dts[ep][n], y = b.dts[ep][n];
      const at = `export of ${ep} ${n}`;
      if (x.kind !== y.kind || x.generated !== y.generated) return out.broken.push(`${at}: a ${x.kind}${x.generated ? ' from the spec' : ''} became a ${y.kind}${y.generated ? ' from the spec' : ''}`);
      if (x.generated) return;
      if (x.members && y.members) {
        if (x.heritage !== y.heritage) out.broken.push(`${at}: ${x.heritage || 'no heritage'} became ${y.heritage || 'no heritage'}`);
        for (const m of Object.keys(x.members)) {
          if (!(m in y.members)) out.broken.push(`${at}.${m}: removed`);
          else if (x.members[m] !== y.members[m]) out.broken.push(`${at}.${m}: ${x.members[m].slice(0, 160)} became ${y.members[m].slice(0, 160)}`);
        }
        // A class the package constructs and the app receives (FilelayerError): a new member is one more
        // thing to read, and nothing the app wrote stops compiling. An interface the app may implement or
        // pass in: a new required member is broken.
        for (const m of Object.keys(y.members)) if (!(m in x.members)) (y.optional[m] || y.isClass ? out.added : out.broken).push(`${at}.${m}: new${y.optional[m] || y.isClass ? '' : ' and required (additive if the app only receives it)'}`);
        return;
      }
      if (!same(x, y)) out.broken.push(`${at}: ${String(x.text).slice(0, 160)} became ${String(y.text).slice(0, 160)}`);
    });
  }
  // S3, S4
  keys(a.operations, b.operations, 'operation', (n) => {
    const x = a.operations[n], y = b.operations[n];
    if (!same(x.http, y.http)) out.broken.push(`operation ${n}: http ${JSON.stringify(x.http)} became ${JSON.stringify(y.http)}`);
    if (x.actor !== y.actor) out.broken.push(`operation ${n}: actor ${x.actor} became ${y.actor}`);
    compareSchema(x.input, y.input, 'in', `operation ${n} input`, out);
    compareSchema(x.output, y.output, 'out', `operation ${n} output`, out);
    // P4: a client treats a code it does not know as its status. A new code is additive only with a status
    // this operation could already give (its own codes, the global ones, its success).
    const statuses = new Set([...x.errors, ...a.globalErrors].map((c) => a.errors[c]?.status));
    for (const c of y.errors) {
      if (x.errors.includes(c)) continue;
      const st = b.errors[c]?.status;
      if (statuses.has(st)) out.added.push(`operation ${n}: may give ${c} (${st}, a status it already gave)`);
      else out.broken.push(`operation ${n}: may give ${c} with status ${st}, which it never gave (P4)`);
    }
  });
  keys(a.errors, b.errors, 'error', (c) => { if (!same(a.errors[c], b.errors[c])) out.broken.push(`error ${c}: ${JSON.stringify(a.errors[c])} became ${JSON.stringify(b.errors[c])}`); });
  for (const c of b.globalErrors) if (!a.globalErrors.includes(c)) out.broken.push(`globalErrors: ${c} added to every operation`);
  for (const c of a.globalErrors) if (!b.globalErrors.includes(c)) out.added.push(`globalErrors: ${c} no longer global`);
  // S5
  compareSchema(a.settings, b.settings, 'in', 'settings', out);
  // S6
  if (a.ids.pattern !== b.ids.pattern) out.broken.push(`ids: pattern ${a.ids.pattern} became ${b.ids.pattern}`);
  keys(a.ids.prefixes, b.ids.prefixes, 'id prefix', (k) => { if (a.ids.prefixes[k] !== b.ids.prefixes[k]) out.broken.push(`id prefix ${k}: ${a.ids.prefixes[k]} became ${b.ids.prefixes[k]}`); });
  // The named types, in every direction they are used in either photo.
  const ua = typeUse(a), ub = typeUse(b);
  for (const n of Object.keys(a.types)) {
    if (!(n in b.types)) { out.broken.push(`type ${n}: removed`); continue; }
    const dirs = new Set([...(ua[n] ?? []), ...(ub[n] ?? [])]);
    if (!dirs.size) dirs.add('in').add('out');
    for (const d of dirs) compareSchema(a.types[n], b.types[n], d, `type ${n}${dirs.size > 1 ? ` (as ${d === 'in' ? 'input' : 'output'})` : ''}`, out);
  }
  for (const n of Object.keys(b.types)) if (!(n in a.types)) out.added.push(`type ${n}: new`);
  // S7
  keys(a.http, b.http, 'route', (r) => { if (!same(a.http[r], b.http[r])) out.broken.push(`route ${r}: success ${a.http[r]} became ${b.http[r]}`); });
  // S11
  if (b.schema.minReader > a.schema.minReader) out.broken.push(`schema: minReader ${a.schema.minReader} became ${b.schema.minReader}: code of the older release refuses to start (a major)`);
  for (const h of a.schema.history) { const g = b.schema.history.find((x) => x.version === h.version); if (!g || g.minReader !== h.minReader) out.broken.push(`schema history v${h.version}: ${JSON.stringify(h)} became ${JSON.stringify(g ?? null)}`); }
  if (b.schema.version > a.schema.version) out.added.push(`schema: version ${a.schema.version} became ${b.schema.version} (minReader ${b.schema.minReader})`);
  // S12
  for (const v of a.env) if (!b.env.includes(v)) out.broken.push(`environment variable ${v}: no longer read`);
  for (const v of b.env) if (!a.env.includes(v)) out.added.push(`environment variable ${v}: new`);
  // S13
  for (const c of a.cli.commands) if (!b.cli.commands.includes(c)) out.broken.push(`CLI command ${c}: removed`);
  for (const c of b.cli.commands) if (!a.cli.commands.includes(c)) out.added.push(`CLI command ${c}: new`);
  if (!same(a.cli.exitCodes, b.cli.exitCodes)) out.broken.push(`CLI exit codes: ${a.cli.exitCodes} became ${b.cli.exitCodes}`);
  // S14
  keys(a.mcp, b.mcp, 'MCP tool', (t) => compareSchema(a.mcp[t], b.mcp[t], 'in', `MCP tool ${t}`, out));
  return out;
}

// ---- the CHANGELOG and the commits --------------------------------------------------------------

/** Every addition names something; the Unreleased section of the CHANGELOG must name it too. */
export function unnamed(added, changelog) {
  const m = /^## Unreleased\b([\s\S]*?)(?=^## )/m.exec(changelog);
  const text = m ? m[1] : '';
  return added.filter((line) => {
    const name = /^(?:operation|error|type|MCP tool|CLI command|environment variable|route|exports|export of \S+|id prefix) (\S+)/.exec(line)?.[1] ?? /^\S+ \S+ (\S+?)[.:]/.exec(line)?.[1];
    const leaf = line.match(/\.(\w+): (?:new|now optional|now always there)/)?.[1];
    const want = (leaf ?? name ?? '').replace(/[`:]/g, '');
    return want && !text.includes(want);
  });
}

// The commits that changed the kept photo, each with whether its message says "API change:". In a shallow
// clone (CI checks out one commit) git log shows the checked-out commit as a root, with a message of its
// own, and the history that changed the photo is not there: that is UNVERIFIED, never a pass or a failure
// (06, 1 Jan). So is a git that cannot answer.
export function photoCommits(root = ROOT, file = relative(ROOT, KEPT)) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    if (git('rev-parse', '--is-shallow-repository').trim() === 'true') return { unverified: 'the checkout is shallow, so the commits that changed the photo are not in it' };
    const log = git('log', '--format=%H%x00%B%x01', '--', file);
    return { commits: log.split('\x01').map((x) => x.trim()).filter(Boolean).map((x) => { const [sha, body] = x.split('\x00'); return { sha, ok: /^API change: \S/m.test(body) }; }) };
  } catch (e) {
    return { unverified: `git could not list them (${String(e.message).split('\n')[0]})` };
  }
}

/** What the gate says of photoCommits' answer: UNVERIFIED lines, and a failure per commit without the line. */
export function commitsSaid(pc) {
  if (pc.unverified) return { said: [`UNVERIFIED that every change to packages/a1/api-frozen.json says "API change:": ${pc.unverified}`], fails: [] };
  return { said: [], fails: pc.commits.filter((c) => !c.ok).map((c) => `commit ${c.sha.slice(0, 8)} changed packages/a1/api-frozen.json without a line "API change: ..."`) };
}

// ---- the published package ----------------------------------------------------------------------

const cmpVersion = (a, b) => {
  const p = (v) => { const [core, pre] = v.split('-'); return { n: core.split('.').map(Number), pre: pre ? pre.split('.').map((x) => (/^\d+$/.test(x) ? Number(x) : x)) : null }; };
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] - y.n[i];
  if (!x.pre || !y.pre) return x.pre ? -1 : y.pre ? 1 : 0;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const s = x.pre[i], t = y.pre[i];
    if (s === undefined) return -1; if (t === undefined) return 1;
    if (s === t) continue;
    if (typeof s === 'number' && typeof t === 'number') return s - t;
    return String(s) < String(t) ? -1 : 1;
  }
  return 0;
};

function publishedVersions() {
  return JSON.parse(execFileSync('npm', ['view', 'filelayer', 'versions', '--json', '--prefer-online'], { encoding: 'utf8' }));
}

async function publishedPhoto(version) {
  const dir = mkdtempSync(join(tmpdir(), 'api-frozen-'));
  try {
    execFileSync('npm', ['pack', `filelayer@${version}`, '--silent', '--pack-destination', dir], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const tgz = readdirSync(dir).find((f) => f.endsWith('.tgz'));
    execFileSync('tar', ['-xzf', join(dir, tgz), '-C', dir]);
    return await photo(join(dir, 'package'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- runs ----------------------------------------------------------------------------------------

function report(label, r) {
  const lines = [];
  for (const b of r.broken) lines.push(`  BROKEN  ${b}`);
  for (const a of r.added) lines.push(`  added   ${a}`);
  return `${label}: ${r.broken.length} broken, ${r.added.length} added${lines.length ? `\n${lines.join('\n')}` : ''}`;
}

async function gate() {
  const tree = await photo(PKG);
  const fails = [];
  const said = [];
  const changelog = readFileSync(join(PKG, 'CHANGELOG.md'), 'utf8');
  // Discovery: the photo covers what exists. A surface with nothing in it is a generator that read nothing.
  for (const [k, v] of Object.entries({ 'entry points with types': Object.keys(tree.dts).length, operations: Object.keys(tree.operations).length, errors: Object.keys(tree.errors).length, 'CLI commands': tree.cli.commands.length, 'MCP tools': Object.keys(tree.mcp).length, routes: Object.keys(tree.http).length, 'environment variables': tree.env.length })) if (!v) fails.push(`the photo found no ${k}: the generator read nothing`);
  for (const ep of Object.keys(tree.entry.exports)) if (ep !== './package.json' && !tree.dts[ep]) fails.push(`exports ${ep} has no types the photo can read`);
  said.push(`photo of the tree: filelayer ${tree.version}; ${Object.keys(tree.dts).length} entry points (${Object.values(tree.dts).reduce((n, x) => n + Object.keys(x).length, 0)} exports), ${Object.keys(tree.operations).length} operations, ${Object.keys(tree.errors).length} errors, ${Object.keys(tree.types).length} types, ${Object.keys(tree.http).length} routes, ${tree.cli.commands.length} CLI commands, ${Object.keys(tree.mcp).length} MCP tools, ${tree.env.length} environment variables, schema v${tree.schema.version} (minReader ${tree.schema.minReader})`);

  if (existsSync(KEPT)) {
    const kept = JSON.parse(readFileSync(KEPT, 'utf8'));
    const r = compare(kept, tree);
    said.push(report(`against the kept photo (filelayer ${kept.version})`, r));
    for (const b of r.broken) fails.push(`against the kept photo: ${b}`);
    for (const u of unnamed(r.added, changelog)) fails.push(`added and not named in the CHANGELOG's Unreleased section: ${u}`);
    const pc = commitsSaid(photoCommits());
    said.push(...pc.said);
    fails.push(...pc.fails);
  } else {
    said.push(`UNVERIFIED against a kept photo: packages/a1/api-frozen.json does not exist until ${FIRST_FROZEN}`);
  }

  let versions = null;
  try { versions = publishedVersions(); } catch (e) { said.push(`UNVERIFIED against npm: npm view failed (${String(e.message).split('\n')[0]})`); }
  if (versions) {
    const frozen = versions.filter((v) => cmpVersion(v, FIRST_FROZEN) >= 0 && cmpVersion(v, tree.version) <= 0).sort(cmpVersion);
    const base = frozen.filter((v) => v !== tree.version).pop() ?? (frozen.includes(tree.version) ? tree.version : null);
    if (!base) said.push(`UNVERIFIED against npm: no filelayer ${FIRST_FROZEN} or later is published (newest: ${versions.sort(cmpVersion).pop()})`);
    else {
      const r = compare(await publishedPhoto(base), tree);
      said.push(report(`against filelayer ${base} from npm`, r));
      for (const b of r.broken) fails.push(`against filelayer ${base} from npm: ${b}`);
    }
  }
  said.push(`not covered: ${NOT_COVERED.join('; ')}`);
  for (const s of said) console.log(s);
  if (fails.length) {
    console.error(`\ncheck-a1-api-frozen: ${fails.length} failure(s).`);
    for (const f of fails) console.error(`  FAIL  ${f}`);
    process.exitCode = 1;
  } else {
    const unverified = said.filter((s) => s.startsWith('UNVERIFIED'));
    console.log(unverified.length
      ? `check-a1-api-frozen: no comparison failed, and ${unverified.length} could not be made:\n${unverified.map((s) => `  ${s}`).join('\n')}`
      : 'check-a1-api-frozen: no comparison failed, and every comparison was made.');
  }
}

// ---- self-test: every rule broken once -----------------------------------------------------------

async function selfTest() {
  const base = await photo(PKG);
  const c = () => structuredClone(base);
  const op = Object.keys(base.operations).find((n) => base.operations[n].input?.body?.properties && Object.keys(base.operations[n].input.body.properties).some((p) => !(base.operations[n].input.body.required ?? []).includes(p)));
  const optional = Object.keys(base.operations[op].input.body.properties).find((p) => !(base.operations[op].input.body.required ?? []).includes(p));
  const withOutput = Object.keys(base.types).find((t) => base.types[t].required?.length && base.types[t].properties);
  const enumSetting = Object.keys(base.settings.properties).find((s) => base.settings.properties[s].enum);
  const defSetting = Object.keys(base.settings.properties).find((s) => 'default' in base.settings.properties[s] && typeof base.settings.properties[s].default === 'number');
  const someError = Object.keys(base.errors).find((e) => !base.globalErrors.includes(e));
  const newStatusOp = Object.keys(base.operations).find((n) => { const st = new Set([...base.operations[n].errors, ...base.globalErrors].map((e) => base.errors[e].status)); return !st.has(402); });
  const ep = Object.keys(base.dts).find((k) => Object.keys(base.dts[k]).length);
  const someExport = Object.keys(base.dts['.']).find((n) => !base.dts['.'][n].generated && base.dts['.'][n].text !== undefined && (base.dts['.'][n].kind === 'Function' || base.dts['.'][n].kind === 'Variable'));
  const someIface = Object.keys(base.dts['.']).find((n) => base.dts['.'][n].members && !base.dts['.'][n].isClass && Object.keys(base.dts['.'][n].members).length);
  const tool = Object.keys(base.mcp)[0];
  const toolProp = Object.keys(base.mcp[tool].properties ?? {})[0];
  const cases = [
    ['an operation removed', (p) => { delete p.operations[op]; }],
    ['an optional input field made required', (p) => { p.operations[op].input.body.required = [...(p.operations[op].input.body.required ?? []), optional].sort(); }],
    ['an input field removed', (p) => { delete p.operations[op].input.body.properties[optional]; }],
    ['a new required input field', (p) => { p.operations[op].input.body.properties.zz = { type: 'string' }; p.operations[op].input.body.required = [...(p.operations[op].input.body.required ?? []), 'zz']; }],
    ['an output field no longer always there', (p) => { p.types[withOutput].required = p.types[withOutput].required.slice(1); }],
    ['an output field removed', (p) => { delete p.types[withOutput].properties[p.types[withOutput].required[0]]; }],
    ['an input type changed', (p) => { p.operations[op].input.body.properties[optional] = { type: 'boolean' }; }],
    ['a setting value no longer accepted', (p) => { p.settings.properties[enumSetting].enum = p.settings.properties[enumSetting].enum.slice(1); }],
    ['a setting default changed', (p) => { p.settings.properties[defSetting].default += 1; }],
    ['an error code removed', (p) => { delete p.errors[someError]; }],
    ['an error status changed', (p) => { p.errors[someError].status = 418; }],
    ['a new error code with a status the operation never gave (P4)', (p) => { p.errors.zz_new = { status: 402, retry: false }; p.operations[newStatusOp].errors.push('zz_new'); }],
    ['minReader raised', (p) => { p.schema.minReader += 1; }],
    ['an exported name renamed', (p) => { p.dts['.'][`${someExport}2`] = p.dts['.'][someExport]; delete p.dts['.'][someExport]; }],
    ['an exported function signature changed', (p) => { p.dts['.'][someExport].text += ' | undefined'; }],
    ['an interface member removed', (p) => { delete p.dts['.'][someIface].members[Object.keys(p.dts['.'][someIface].members)[0]]; }],
    ['a new required interface member', (p) => { p.dts['.'][someIface].members.zz = 'zz: string;'; p.dts['.'][someIface].optional.zz = false; }],
    ['a generated export that is no longer generated', (p) => { const g = Object.keys(p.dts['.']).find((n) => p.dts['.'][n].generated); p.dts['.'][g] = { kind: p.dts['.'][g].kind, generated: false, text: 'x' }; }],
    ['an entry point removed', (p) => { delete p.entry.exports[ep]; delete p.dts[ep]; }],
    ['an MCP tool removed', (p) => { delete p.mcp[tool]; }],
    ['an MCP input property removed', (p) => { delete p.mcp[tool].properties[toolProp]; }],
    ['a CLI command removed', (p) => { p.cli.commands = p.cli.commands.slice(1); }],
    ['an HTTP route removed', (p) => { delete p.http[Object.keys(p.http)[0]]; }],
    ['an environment variable no longer read', (p) => { p.env = p.env.slice(1); }],
    ['an id prefix changed', (p) => { const k = Object.keys(p.ids.prefixes)[0]; p.ids.prefixes[k] = 'zzz'; }],
    ['engines raised', (p) => { p.entry.engines = { node: '>=24' }; }],
  ];
  let bad = 0;
  if (compare(base, c()).broken.length || compare(base, c()).added.length) { bad++; console.log('  FAIL  the photo against itself is not clean'); }
  for (const [what, f] of cases) {
    const p = c(); f(p);
    const r = compare(base, p);
    const ok = r.broken.length > 0;
    if (!ok) bad++;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${what} is refused${ok ? `: ${r.broken[0]}` : ''}`);
  }
  // Additions pass, and the CHANGELOG has to name them.
  const add = c();
  add.operations['zz.new'] = { http: { method: 'GET', path: '/zz', success: 200 }, actor: 'required', input: null, output: null, errors: [] };
  add.operations[op].input.body.properties.zzOptional = { type: 'string' };
  const ra = compare(base, add);
  const okAdd = ra.broken.length === 0 && ra.added.length === 2;
  if (!okAdd) bad++;
  console.log(`  ${okAdd ? 'ok  ' : 'FAIL'}  a new operation and a new optional input pass, as additions (${ra.added.join('; ')})`);
  const named = unnamed(ra.added, '## Unreleased\n\nzz.new is new, and so is zzOptional.\n\n## 1.0.0\n');
  const notNamed = unnamed(ra.added, '## Unreleased\n\nNothing.\n\n## 1.0.0\n');
  const okNamed = named.length === 0 && notNamed.length === 2;
  if (!okNamed) bad++;
  console.log(`  ${okNamed ? 'ok  ' : 'FAIL'}  an addition the CHANGELOG does not name is refused, one it names passes`);
  // A new error code with a status the operation already gives is an addition (P4).
  const p4 = c();
  const st = base.errors[base.operations[op].errors[0] ?? base.globalErrors[0]].status;
  p4.errors.zz_same = { status: st, retry: false }; p4.operations[op].errors.push('zz_same');
  const r4 = compare(base, p4);
  const okP4 = r4.broken.filter((b) => b.includes('zz_same')).length === 0;
  if (!okP4) bad++;
  console.log(`  ${okP4 ? 'ok  ' : 'FAIL'}  a new error code with a status the operation already gave passes (P4)`);
  // A new member of a class is an addition (06's N1: FilelayerError.unknownCode).
  const someClass = Object.keys(base.dts['.']).find((n) => base.dts['.'][n].isClass);
  const cls = c();
  cls.dts['.'][someClass].members.zzField = 'readonly zzField: string;'; cls.dts['.'][someClass].optional.zzField = false;
  const rc = compare(base, cls);
  const okCls = !!someClass && rc.broken.length === 0 && rc.added.length === 1;
  if (!okCls) bad++;
  console.log(`  ${okCls ? 'ok  ' : 'FAIL'}  a new member of a class the app receives passes, as an addition`);
  // A new optional member of an interface is an addition.
  const opt = c();
  opt.dts['.'][someIface].members.zzOpt = 'zzOpt?: string;'; opt.dts['.'][someIface].optional.zzOpt = true;
  const ro = compare(base, opt);
  const okOpt = ro.broken.length === 0 && ro.added.length === 1;
  if (!okOpt) bad++;
  console.log(`  ${okOpt ? 'ok  ' : 'FAIL'}  a new optional interface member passes, as an addition`);
  // The kept photo changes only in a commit that says "API change:".
  const repo = mkdtempSync(join(tmpdir(), 'api-frozen-git-'));
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(repo, 'api-frozen.json'), '{}\n'); git('add', '.'); git('commit', '-q', '-m', 'rc.1\n\nAPI change: the first photo');
  const okFirst = photoCommits(repo, 'api-frozen.json').commits.every((x) => x.ok);
  writeFileSync(join(repo, 'api-frozen.json'), '{"a":1}\n'); git('commit', '-q', '-am', 'refresh the photo');
  const flagged = photoCommits(repo, 'api-frozen.json').commits.filter((x) => !x.ok).length === 1;
  // A shallow clone of a later commit, as CI checks out: UNVERIFIED, with no commit listed.
  writeFileSync(join(repo, 'other.txt'), 'x\n'); git('add', '.'); git('commit', '-q', '-m', 'Merge something');
  const shallow = mkdtempSync(join(tmpdir(), 'api-frozen-shallow-'));
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${repo}`, shallow], { stdio: 'ignore' });
  const sr = photoCommits(shallow, 'api-frozen.json');
  const okShallow = !!sr.unverified && !sr.commits;
  rmSync(shallow, { recursive: true, force: true });
  if (!okShallow) bad++;
  console.log(`  ${okShallow ? 'ok  ' : 'FAIL'}  in a shallow clone the "API change:" rule is UNVERIFIED, neither a pass nor a failure`);
  // 06's K6: what the gate prints for that answer is an UNVERIFIED line, and no failure.
  const saidShallow = commitsSaid(sr);
  const okSaid = saidShallow.fails.length === 0 && saidShallow.said.length === 1 && /^UNVERIFIED .*shallow/.test(saidShallow.said[0]);
  if (!okSaid) bad++;
  console.log(`  ${okSaid ? 'ok  ' : 'FAIL'}  the gate prints that shallow clone as an UNVERIFIED line, not a failure and not nothing`);
  // 06's K5: a git that cannot answer (no repository here) is UNVERIFIED too, never an empty list that passes.
  const noRepo = mkdtempSync(join(tmpdir(), 'api-frozen-norepo-'));
  const nr = photoCommits(noRepo, 'api-frozen.json');
  rmSync(noRepo, { recursive: true, force: true });
  const okNoGit = !!nr.unverified && !nr.commits && commitsSaid(nr).said.length === 1;
  if (!okNoGit) bad++;
  console.log(`  ${okNoGit ? 'ok  ' : 'FAIL'}  git failing is UNVERIFIED, not a pass with no commits`);
  rmSync(repo, { recursive: true, force: true });
  const okCommits = okFirst && flagged;
  if (!okCommits) bad++;
  console.log(`  ${okCommits ? 'ok  ' : 'FAIL'}  a commit that changes the kept photo without "API change:" is refused, one with it passes`);
  // Version order, for the newest published rc.1 or later.
  const order = ['1.0.0-alpha.6', '1.0.0-alpha.10', '1.0.0-rc.1', '1.0.0-rc.2', '1.0.0', '1.0.1', '1.1.0'];
  const okOrder = same([...order].reverse().sort(cmpVersion), order);
  if (!okOrder) bad++;
  console.log(`  ${okOrder ? 'ok  ' : 'FAIL'}  versions sort as semver (alpha.10 after alpha.6, rc before the release)`);
  const n = cases.length + 11;
  console.log(`check-a1-api-frozen --self-test: ${n - bad}/${n} controls behaved`);
  if (bad) process.exitCode = 1;
}

const args = process.argv.slice(2);
if (args[0] === '--self-test') await selfTest();
else if (args[0] === '--write') {
  const p = await photo(PKG);
  writeFileSync(KEPT, `${JSON.stringify(p, null, 1)}\n`);
  console.log(`wrote ${relative(ROOT, KEPT)} for filelayer ${p.version}. Commit it with a line "API change: ..." in the message, for 06 to sign.`);
} else if (args[0] === '--against') {
  const v = args[1];
  if (!v) throw new Error('--against <version>');
  const r = compare(await publishedPhoto(v), await photo(PKG));
  console.log(report(`the tree against filelayer ${v} from npm`, r));
} else await gate();
