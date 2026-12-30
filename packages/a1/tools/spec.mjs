// Loads spec/filelayer.yaml and checks it. Everything public in A1 is generated from that file,
// so a mistake in it reaches every surface at once: these checks run before anything is written.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import ts from 'typescript';

export const SPEC_PATH = fileURLToPath(new URL('../spec/filelayer.yaml', import.meta.url));

const SECTIONS = ['spec', 'slice', 'info', 'conventions', 'settings', 'types', 'errors', 'globalErrors',
  'operations', 'sdk', 'buildTools', 'guides', 'generation'];
/** Path parameters that never go in a path Managed's API is asked at: a credential, and the customer's data. */
export const PRIVATE_PATH_PARAMS = ['secret', 'name'];
const OP_KEYS = ['summary', 'sdk', 'http', 'actor', 'allowed', 'audit', 'input', 'output', 'errors', 'examples'];
const DOC_ONLY = new Set(['what', 'laterThanA1']);

/** The package's own version, from package.json beside the spec. */
export const PACKAGE_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/**
 * What to type after `npm i`: the package name for a final version, name@next for a pre-release.
 * A pre-release is published under the next dist-tag, so a bare `npm i <name>` would install
 * whatever latest is, not this version.
 */
export function installSpec(pkg, version = PACKAGE_VERSION) {
  return /^\d+\.\d+\.\d+-/.test(version) ? `${pkg}@next` : pkg;
}

/** The spec as text and as data, with every {{package}} replaced by info.package and every {{install}} by installSpec(). */
export function loadSpec(text = readFileSync(SPEC_PATH, 'utf8'), version = PACKAGE_VERSION) {
  const hash = createHash('sha256').update(text).digest('hex');
  const raw = parse(text, { maxAliasCount: 1000 });
  const pkg = raw?.info?.package;
  const spec = typeof pkg === 'string' ? substitute(raw, pkg, installSpec(pkg, version)) : raw;
  return { text, hash, spec };
}

function substitute(value, pkg, install) {
  if (typeof value === 'string') return value.replaceAll('{{package}}', pkg).replaceAll('{{install}}', install);
  if (Array.isArray(value)) return value.map((v) => substitute(v, pkg, install));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, pkg, install)]));
  }
  return value;
}

/** A schema from the spec, with its #/types refs pointed at $defs and documentation keys dropped. */
export function toJsonSchema(schema) {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (DOC_ONLY.has(k)) continue;
    if (k === '$ref' && typeof v === 'string') {
      if (v.startsWith('#/types/')) out.$ref = `#/$defs/${v.slice('#/types/'.length)}`;
      else if (v === '#/settings') out.$ref = '#/$defs/__Settings';
      else out.$ref = v;
    } else out[k] = toJsonSchema(v);
  }
  return out;
}

export function settingsSchema(spec) {
  return { type: 'object', additionalProperties: false, properties: toJsonSchema(spec.settings.fields) };
}

function defsOf(spec) {
  return { ...toJsonSchema(spec.types), __Settings: settingsSchema(spec) };
}

function collectRefs(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => collectRefs(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === '$ref') out.push(v);
      else collectRefs(v, out);
    }
  }
  return out;
}

/** Every problem found, as one line each. An empty list means the spec can be generated from. */
/** [path, name] for each name a schema requires and does not declare in its own properties. */
export function requiredNotDeclared(value, path = '', out = []) {
  if (Array.isArray(value)) { value.forEach((v, i) => requiredNotDeclared(v, `${path}[${i}]`, out)); return out; }
  if (!value || typeof value !== 'object') return out;
  const { required, properties } = value;
  if (Array.isArray(required) && properties && typeof properties === 'object' && !Array.isArray(properties)) {
    for (const name of required) if (typeof name === 'string' && !(name in properties)) out.push([path || '/', name]);
  }
  for (const [k, v] of Object.entries(value)) requiredNotDeclared(v, path ? `${path}.${k}` : k, out);
  return out;
}

export function checkSpec(spec) {
  const problems = [];
  const fail = (m) => problems.push(m);
  if (!spec || typeof spec !== 'object') return ['the spec is not a YAML mapping'];
  for (const key of SECTIONS) if (!(key in spec)) fail(`missing top-level section ${key}`);
  if (problems.length) return problems;
  if (typeof spec.info.package !== 'string' || !spec.info.package) fail('info.package is not set');
  for (const s of JSON.stringify(spec).match(/\{\{[a-zA-Z]+\}\}/g) ?? []) fail(`unknown placeholder ${s}`);

  const types = spec.types;
  for (const ref of collectRefs(spec)) {
    if (ref === '#/settings') continue;
    const m = /^#\/types\/([A-Za-z]+)$/.exec(ref);
    if (!m || !(m[1] in types)) fail(`unresolved $ref ${ref}`);
  }
  // A name in `required` that is not among the same schema's `properties`. JSON Schema accepts it, so
  // no validator objects, and every generated file stays coherent with the spec: the D167 export block
  // was inserted one line too early, inside diagnose.output, so `findings` became a property of
  // export.output while diagnose still required it, and every gate passed. Fact check caught it.
  for (const [path, name] of requiredNotDeclared(spec)) fail(`${path}: requires ${name}, which is not among its properties`);
  if (problems.length) return problems;

  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  const defs = defsOf(spec);
  const compile = (schema) => ajv.compile({ ...toJsonSchema(schema), $defs: defs });
  const validate = (schema, value) => {
    const v = compile(schema);
    return v(value) ? [] : v.errors.map((e) => `${e.instancePath || '/'} ${e.message}`);
  };
  for (const name of Object.keys(types)) {
    try { compile({ $ref: `#/types/${name}` }); } catch (e) { fail(`type ${name} is not a valid schema: ${e.message}`); }
  }
  if (problems.length) return problems;

  for (const [name, field] of Object.entries(spec.settings.fields)) {
    if (typeof field.what !== 'string' || !field.what) fail(`setting ${name} has no description (what)`);
    if (!('default' in field)) { fail(`setting ${name} has no default`); continue; }
    const { default: dflt, what, ...schema } = field;
    for (const e of validate(schema, dflt)) fail(`setting ${name}: default does not validate: ${e}`);
  }

  const errors = spec.errors;
  const used = new Set();
  for (const code of spec.globalErrors) {
    if (!(code in errors)) fail(`globalErrors names unknown error ${code}`);
    used.add(code);
  }
  for (const [code, e] of Object.entries(errors)) {
    if (!/^[a-z][a-z0-9_]*$/.test(code)) fail(`error code ${code} is not snake_case`);
    for (const k of ['status', 'retry', 'meaning', 'fix']) if (!(k in e)) fail(`error ${code} lacks ${k}`);
    if (e.status !== null && !(Number.isInteger(e.status) && e.status >= 400 && e.status <= 599)) fail(`error ${code}: status ${e.status}`);
    if (typeof e.retry !== 'boolean') fail(`error ${code}: retry must be true or false`);
  }

  const routes = new Set();
  for (const [name, op] of Object.entries(spec.operations)) {
    const missing = OP_KEYS.filter((k) => !(k in op));
    if (missing.length) { fail(`${name}: lacks ${missing.join(', ')}`); continue; }
    if (!/^[a-z]+\.[a-zA-Z]+$/.test(name)) fail(`${name}: operation names are resource.verb`);
    const h = op.http;
    const key = `${h.method} ${h.path}`;
    if (routes.has(key)) fail(`${name}: duplicate route ${key}`);
    routes.add(key);
    if (!['required', 'none'].includes(op.actor)) fail(`${name}: actor must be required or none`);
    // Which credential reaches it: the project key (the default), the account token of filelayer
    // login, or none (the device flow). Account operations are Managed's alone and take no actor.
    const credential = op.credential ?? 'projectKey';
    if (!['projectKey', 'accountToken', 'none'].includes(credential)) fail(`${name}: credential must be projectKey, accountToken or none`);
    if (credential !== 'projectKey' && (op.actor !== 'none' || String(h.servedBy) !== 'managed')) fail(`${name}: a ${credential} operation takes no actor and is servedBy [managed] only`);
    if (op.audit !== null && !/^[a-z]+\.[a-z]+$/.test(op.audit)) fail(`${name}: audit must be null or resource.action`);
    for (const code of op.errors) {
      if (!(code in errors)) fail(`${name}: lists unknown error ${code}`);
      used.add(code);
    }
    const input = op.input ?? {};
    const pathParams = [...h.path.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort();
    const declared = Object.keys(input.path?.properties ?? {}).sort();
    if (pathParams.join() !== declared.join()) fail(`${name}: path params [${pathParams}] != declared [${declared}]`);
    // Managed's API may be asked at a path of its own (http.managed): each path parameter goes in
    // that path, in a header, or nowhere (omit), exactly once.
    const m = h.managed;
    if (m !== undefined) {
      if (m.path !== undefined && (typeof m.path !== 'string' || !m.path.startsWith('/'))) fail(`${name}: http.managed.path must be a path`);
      // The path Managed is asked at: its own (http.managed.path) or, when none is given, the handler's.
      const inPath = [...String(m.path ?? h.path).matchAll(/\{([a-zA-Z]+)\}/g)].map((x) => x[1]);
      const inHeaders = Object.keys(m.headers ?? {});
      const omitted = m.omit ?? [];
      for (const [p, hdr] of Object.entries(m.headers ?? {})) if (!/^filelayer-[a-z-]+$/.test(String(hdr))) fail(`${name}: http.managed header for ${p} must be filelayer-*, lower case`);
      const placed = [...inPath, ...inHeaders, ...omitted].sort();
      if (placed.join() !== declared.join()) fail(`${name}: http.managed places [${placed}], the path params are [${declared}]; each goes in the path, a header or omit, once`);
      // A query filter that is an id (uploadedBy, user) may move to a Filelayer-Query-* header in
      // Managed, so it is percent-encoded instead of sent as a query string the service cannot read
      // back exactly, and never collides with the actor's Filelayer-User (N229). Each named key must
      // be a declared query parameter, and its header filelayer-*, lower case.
      const queryProps = Object.keys(input.query?.properties ?? {});
      for (const [q, hdr] of Object.entries(m.queryHeaders ?? {})) {
        if (!queryProps.includes(q)) fail(`${name}: http.managed.queryHeaders names ${q}, which is not a query parameter`);
        if (!/^filelayer-[a-z-]+$/.test(String(hdr))) fail(`${name}: http.managed.queryHeaders header for ${q} must be filelayer-*, lower case`);
      }
    }
    // No secret and no file name in a path Managed's API is asked at: the service keeps a log of
    // request paths, and a share link's secret is a credential while a file name is the
    // customer's data. The handler's own URL may keep them; it is served by the customer's app.
    const managedPath = m?.path ?? h.path;
    for (const p of [...managedPath.matchAll(/\{([a-zA-Z]+)\}/g)].map((x) => x[1])) {
      if (PRIVATE_PATH_PARAMS.includes(p)) fail(`${name}: {${p}} is in the path Managed's API is asked at (${managedPath}); put it in a header (http.managed.headers) or leave it out (http.managed.omit)`);
    }
    if (!op.examples?.length) fail(`${name}: no example`);
    const success = Array.isArray(h.success) ? h.success : [h.success];
    for (const ex of op.examples ?? []) {
      const where = `${name}/${ex.name}`;
      const req = ex.request ?? {};
      for (const part of ['path', 'query', 'body']) {
        const schema = input[part];
        const value = req[part];
        if (!schema) {
          if (value !== undefined && !(value && typeof value === 'object' && !Object.keys(value).length)) fail(`${where}: request has ${part} but the operation declares none`);
          continue;
        }
        if (value === undefined) {
          if (schema.required?.length) fail(`${where}: request lacks ${part}`);
          continue;
        }
        const full = schema.$ref ? schema : { type: 'object', additionalProperties: false, ...schema };
        for (const e of validate(full, value)) fail(`${where}: request ${part}: ${e}`);
      }
      const res = ex.response ?? {};
      if (!success.includes(res.status)) fail(`${where}: response status ${res.status} is not one of ${success}`);
      if (op.output && typeof op.output === 'object') {
        if (!('body' in res)) fail(`${where}: response lacks a body`);
        else for (const e of validate(op.output, res.body)) fail(`${where}: response body: ${e}`);
      } else if ('body' in res) fail(`${where}: response has a body and the operation returns ${op.output}`);
    }
  }
  for (const [code, e] of Object.entries(errors)) {
    if (e.status !== null && !used.has(code)) fail(`error ${code} is not used by any operation nor listed in globalErrors`);
  }

  for (const [name, tool] of Object.entries(spec.buildTools)) {
    if (!/^[a-z_]+$/.test(name)) fail(`build tool ${name}: names are snake_case`);
    for (const k of ['summary', 'input', 'output']) if (!(k in tool)) fail(`build tool ${name}: lacks ${k}`);
    for (const k of ['input', 'output']) {
      try { compile(tool[k]); } catch (e) { fail(`build tool ${name}.${k}: invalid schema: ${e.message}`); }
    }
  }

  problems.push(...checkExamples(spec));

  for (const [name, out] of Object.entries(spec.generation.outputs)) {
    for (const src of out.from) if (!(src.split('.')[0] in spec)) fail(`generation.${name}: reads unknown section ${src}`);
  }
  return problems;
}

/** guides.examples, expanded: task -> framework -> auth -> [{ path, code }]. "*" stands for every auth. */
export function expandExamples(spec) {
  const g = spec.guides;
  const out = {};
  for (const [task, byFramework] of Object.entries(g.examples)) {
    out[task] = {};
    for (const fw of g.frameworks) {
      out[task][fw] = {};
      for (const auth of g.auths) {
        const files = byFramework[fw]?.[auth] ?? byFramework[fw]?.['*'];
        if (files) out[task][fw][auth] = files.map((f) => ({ path: f.path, code: f.code }));
      }
    }
  }
  return out;
}

function enumOf(schema) {
  return schema?.enum ?? [];
}

function checkExamples(spec) {
  const problems = [];
  const fail = (m) => problems.push(m);
  const g = spec.guides;
  for (const k of ['frameworks', 'auths', 'examples', 'laterThanA1']) if (!(k in g)) { fail(`guides.${k} is missing`); return problems; }
  for (const [task, byFramework] of Object.entries(g.examples)) {
    if (typeof byFramework.summary !== 'string') fail(`guides.examples.${task} has no summary`);
    for (const fw of Object.keys(byFramework)) {
      if (fw === 'summary') continue;
      if (!g.frameworks.includes(fw)) fail(`guides.examples.${task}: framework ${fw} is not one of guides.frameworks`);
      for (const auth of Object.keys(byFramework[fw])) {
        if (auth !== '*' && !g.auths.includes(auth)) fail(`guides.examples.${task}.${fw}: auth ${auth} is not one of guides.auths`);
      }
    }
    for (const fw of g.frameworks) {
      for (const auth of g.auths) {
        const files = byFramework[fw]?.[auth] ?? byFramework[fw]?.['*'];
        if (!files?.length) { fail(`guides.examples.${task} has nothing for ${fw} with ${auth}`); continue; }
        for (const f of files) {
          if (typeof f.path !== 'string' || typeof f.code !== 'string') { fail(`guides.examples.${task}.${fw}.${auth}: a file without path or code`); continue; }
          if (f.path === '(shell)') continue;
          const jsx = f.path.endsWith('.tsx');
          const r = ts.transpileModule(f.code, { reportDiagnostics: true, fileName: jsx ? 'x.tsx' : 'x.ts', compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
          for (const d of r.diagnostics ?? []) fail(`guides.examples.${task}.${fw}.${auth} ${f.path}: does not parse: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }
    }
  }
  const tools = spec.buildTools;
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (tools.example && !same(enumOf(tools.example.input.properties?.task), Object.keys(g.examples))) fail('buildTools.example task values differ from guides.examples');
  for (const t of ['init', 'example']) {
    const props = tools[t]?.input?.properties ?? {};
    const extra = t === 'init' ? ['auto'] : [];
    if (!same(enumOf(props.framework), [...extra, ...g.frameworks])) fail(`buildTools.${t} framework values differ from guides.frameworks`);
    if (!same(enumOf(props.auth), [...extra, ...g.auths])) fail(`buildTools.${t} auth values differ from guides.auths`);
    for (const [key, later] of [['framework', g.laterThanA1.frameworks], ['auth', g.laterThanA1.auths]]) {
      if (!same(props[key]?.laterThanA1 ?? [], later)) fail(`buildTools.${t}.${key}: laterThanA1 differs from guides.laterThanA1`);
      for (const v of later) if (enumOf(props[key]).includes(v)) fail(`buildTools.${t}.${key}: ${v} is later than A1 and must not be offered`);
    }
  }
  for (const [fn, tool] of Object.entries(spec.sdk.build?.exports ?? {})) {
    if (!(tool in tools)) fail(`sdk.build exports ${fn} for unknown build tool ${tool}`);
  }
  return problems;
}
