// Loads spec/filelayer.yaml and checks it. Everything public in A1 is generated from that file,
// so a mistake in it reaches every surface at once: these checks run before anything is written.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

export const SPEC_PATH = fileURLToPath(new URL('../spec/filelayer.yaml', import.meta.url));

const SECTIONS = ['spec', 'slice', 'info', 'conventions', 'settings', 'types', 'errors', 'globalErrors',
  'operations', 'sdk', 'buildTools', 'guides', 'generation'];
const OP_KEYS = ['summary', 'sdk', 'http', 'actor', 'allowed', 'audit', 'input', 'output', 'errors', 'examples'];
const DOC_ONLY = new Set(['what']);

/** The spec as text and as data, with every {{package}} replaced by info.package. */
export function loadSpec(text = readFileSync(SPEC_PATH, 'utf8')) {
  const hash = createHash('sha256').update(text).digest('hex');
  const raw = parse(text, { maxAliasCount: 1000 });
  const pkg = raw?.info?.package;
  const spec = typeof pkg === 'string' ? substitute(raw, pkg) : raw;
  return { text, hash, spec };
}

function substitute(value, pkg) {
  if (typeof value === 'string') return value.replaceAll('{{package}}', pkg);
  if (Array.isArray(value)) return value.map((v) => substitute(v, pkg));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, pkg)]));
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
    if (op.audit !== null && !/^[a-z]+\.[a-z]+$/.test(op.audit)) fail(`${name}: audit must be null or resource.action`);
    for (const code of op.errors) {
      if (!(code in errors)) fail(`${name}: lists unknown error ${code}`);
      used.add(code);
    }
    const input = op.input ?? {};
    const pathParams = [...h.path.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]).sort();
    const declared = Object.keys(input.path?.properties ?? {}).sort();
    if (pathParams.join() !== declared.join()) fail(`${name}: path params [${pathParams}] != declared [${declared}]`);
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

  for (const [name, out] of Object.entries(spec.generation.outputs)) {
    for (const src of out.from) if (!(src.split('.')[0] in spec)) fail(`generation.${name}: reads unknown section ${src}`);
  }
  return problems;
}
