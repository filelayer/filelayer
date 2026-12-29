// Turns the checked spec into every public surface of A1. Pure functions: spec in, text out.
// generate.mjs decides where each text goes and checks that nothing on disk differs.
import { stringify } from 'yaml';
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import standaloneModule from 'ajv/dist/standalone/index.js';
import { _ } from 'ajv';
import { expandExamples, toJsonSchema, settingsSchema, installSpec } from './spec.mjs';

const SOURCE = 'spec/filelayer.yaml';
const note = (hash) => `Generated from ${SOURCE} (sha256 ${hash.slice(0, 16)}). Do not edit: change the spec and run npm run generate.`;

const pascal = (s) => s.replace(/(^|[._-])([a-z])/g, (_, __, c) => c.toUpperCase());
const opType = (name) => pascal(name.replace('.', '_'));
const publicOps = (spec) => Object.entries(spec.operations).filter(([, op]) => !op.internal);
const sortedEntries = (o) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));

// --------------------------------------------------------------------------- TypeScript

function tsType(schema, indent = '') {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (schema.$ref) {
    if (schema.$ref === '#/settings') return 'Settings';
    return schema.$ref.replace('#/types/', '');
  }
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (schema.oneOf) return schema.oneOf.map((s) => tsType(s, indent)).join(' | ');
  if (Array.isArray(schema.type)) return schema.type.map((t) => tsType({ ...schema, type: t }, indent)).join(' | ');
  switch (schema.type) {
    case 'string': return 'string';
    case 'integer': case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'null': return 'null';
    case 'array': return `Array<${tsType(schema.items, indent)}>`;
    case 'object': return tsObject(schema, indent);
    default: return 'unknown';
  }
}

function doc(text, indent) {
  if (!text) return '';
  const lines = String(text).trim().split('\n');
  return lines.length === 1 ? `${indent}/** ${lines[0]} */\n` : `${indent}/**\n${lines.map((l) => `${indent} * ${l}`).join('\n')}\n${indent} */\n`;
}

function tsObject(schema, indent) {
  const props = schema.properties ?? {};
  const required = new Set(schema.required ?? []);
  const inner = indent + '  ';
  const lines = Object.entries(props).map(([k, v]) =>
    `${doc(v.description ?? v.what, inner)}${inner}${k}${required.has(k) ? '' : '?'}: ${tsType(v, inner)};`);
  const extra = schema.additionalProperties;
  if (extra && typeof extra === 'object') lines.push(`${inner}[key: string]: ${tsType(extra, inner)};`);
  if (!lines.length) return extra === false ? 'Record<string, never>' : 'Record<string, unknown>';
  return `{\n${lines.join('\n')}\n${indent}}`;
}

export function emitTypes(spec, hash) {
  const out = [`// ${note(hash)}`, `// The types of the API, the settings, the errors and the route table.`, ''];
  for (const [name, schema] of Object.entries(spec.types)) {
    out.push(`${doc(schema.description, '')}export type ${name} = ${tsType(schema)};`, '');
  }
  const settings = { type: 'object', properties: spec.settings.fields };
  out.push(doc(spec.settings.what, '') + `export type Settings = ${tsObject(settings, '')};`, '');
  out.push('/** The value of every setting when the project does not set it. */');
  out.push(`export const SETTING_DEFAULTS = ${JSON.stringify(Object.fromEntries(Object.entries(spec.settings.fields).map(([k, v]) => [k, v.default])), null, 2)} as const satisfies Required<Settings>;`, '');

  const codes = Object.keys(spec.errors);
  out.push(`export type ErrorCode =\n${codes.map((c) => `  | ${JSON.stringify(c)}`).join('\n')};`, '');
  out.push('/** Every error: its HTTP status (null for configuration errors raised in code), whether to retry, what it means and what fixes it. */');
  out.push(`export const ERRORS = ${JSON.stringify(Object.fromEntries(Object.entries(spec.errors).map(([c, e]) => [c, { status: e.status, retry: e.retry, meaning: e.meaning, fix: e.fix }])), null, 2)} as const satisfies Record<ErrorCode, { status: number | null; retry: boolean; meaning: string; fix: string }>;`, '');
  out.push(`export const GLOBAL_ERRORS = ${JSON.stringify(spec.globalErrors)} as const satisfies readonly ErrorCode[];`, '');

  out.push(`export type OperationName =\n${Object.keys(spec.operations).map((n) => `  | ${JSON.stringify(n)}`).join('\n')};`, '');
  for (const [name, op] of Object.entries(spec.operations)) {
    const t = opType(name);
    const input = op.input ?? {};
    out.push(doc(op.summary, ''));
    out.push(`export type ${t}Path = ${tsObject({ type: 'object', ...(input.path ?? {}) }, '')};`);
    const opts = { type: 'object', properties: { ...(input.query?.properties ?? {}), ...(input.body?.properties ?? {}) }, required: [...(input.query?.required ?? []), ...(input.body?.required ?? [])] };
    if (op.actor === 'required') { opts.properties = { actor: { $ref: '#/types/ActorContext', description: 'Who is asking, as the application knows them.' }, ...opts.properties }; opts.required.unshift('actor'); }
    out.push(`export type ${t}Options = ${tsObject(opts, '')};`);
    const result = op.output === 'bytes' ? 'Response' : op.output ? tsType(op.output) : 'void';
    out.push(`export type ${t}Result = ${result};`, '');
  }

  const routes = Object.fromEntries(Object.entries(spec.operations).map(([name, op]) => [name, {
    method: op.http.method,
    path: op.http.path,
    // Where Managed's API is asked, when that differs from the handler's URL: no secret and no
    // file name in a path the service logs (the secret goes in a header, the name is left out).
    managedPath: op.http.managed?.path ?? op.http.path,
    managedHeaders: op.http.managed?.headers ?? {},
    // Query filters that move to a Filelayer-Query-* header in Managed (percent-encoded, so a
    // non-ASCII id survives and never collides with the actor's Filelayer-User): { queryKey: header }.
    managedQueryHeaders: op.http.managed?.queryHeaders ?? {},
    success: op.http.success,
    actor: op.actor,
    credential: op.credential ?? 'projectKey',
    audit: op.audit,
    errors: op.errors,
    idempotent: op.idempotent === true,
    bytes: op.output === 'bytes',
    internal: op.internal === true,
    // The mounted handler serves an operation only when it is not internal and its servedBy, if
    // given, names it: audit.export (servedBy managed) never goes through an app's handler.
    handler: op.internal !== true && (!op.http.servedBy || op.http.servedBy.includes('mountedHandler')),
  }]));
  out.push('/** Method, path, success status, whether an actor is needed, the audit event and the errors of each operation. */');
  out.push(`export const ROUTES = ${JSON.stringify(routes, null, 2)} as const satisfies Record<OperationName, unknown>;`, '');
  const opTypes = new Set(Object.keys(spec.operations).map(pascal));
  for (const [name, t] of Object.entries(spec.buildTools)) {
    // keys_create the tool and keys.create the operation answer different shapes: the tool's types say Tool.
    const T = opTypes.has(pascal(name)) ? `${pascal(name)}Tool` : pascal(name);
    out.push(doc(t.summary, ''));
    out.push(`export type ${T}Input = ${tsType(t.input)};`);
    out.push(`export type ${T}Result = ${tsType(t.output)};`, '');
  }
  out.push(`export const API_VERSION = ${JSON.stringify(spec.info.apiVersion)};`, '');
  return out.join('\n');
}

/** The JSON Schemas of every type and of each operation's input parts, for validation at run time. */
function schemaTree(spec) {
  const defs = { ...toJsonSchema(spec.types), __Settings: settingsSchema(spec) };
  const operations = Object.fromEntries(Object.entries(spec.operations).map(([name, op]) => {
    const input = op.input ?? {};
    const part = (s) => (s ? (s.$ref ? toJsonSchema(s) : { type: 'object', additionalProperties: false, ...toJsonSchema(s) }) : null);
    return [name, { path: part(input.path), query: part(input.query), body: part(input.body), output: op.output && typeof op.output === 'object' ? toJsonSchema(op.output) : null }];
  }));
  return { $defs: defs, operations };
}

export function emitSchemas(spec, hash) {
  return `// ${note(hash)}\n\nexport const SCHEMAS = ${JSON.stringify(schemaTree(spec), null, 2)} as const;\n`;
}

// --------------------------------------------------------------------------- input validators

/** The inputs the core checks at run time, by key: the actor, the settings, and each operation's query and body. */
function validatorSchemas(spec) {
  const tree = schemaTree(spec);
  const rebase = (schema) => JSON.parse(JSON.stringify(schema).replaceAll('"#/$defs/', '"filelayer#/$defs/'));
  const out = { actor: { $ref: 'filelayer#/$defs/ActorContext' }, settings: { $ref: 'filelayer#/$defs/__Settings' } };
  for (const [name, op] of Object.entries(tree.operations)) {
    for (const part of ['query', 'body']) if (op[part]) out[`${name}.${part}`] = rebase(op[part]);
  }
  return { defs: tree.$defs, out };
}

/**
 * The validators as plain code, compiled here rather than at run time: runtimes such as Workers
 * do not allow code generation, and the core does not ship a schema compiler.
 */
/**
 * ajv's runtime helpers that generated validators may call, as source to write into the file.
 * ucs2length: the length of a string in Unicode code points, as JSON Schema counts maxLength
 * (ajv/dist/runtime/ucs2length, MIT).
 */
const RUNTIME_HELPERS = {
  'ajv/dist/runtime/ucs2length.default': `function ucs2length(str) {
  const len = str.length;
  let length = 0;
  let pos = 0;
  let value;
  while (pos < len) {
    length++;
    value = str.charCodeAt(pos++);
    if (value >= 0xd800 && value <= 0xdbff && pos < len) {
      value = str.charCodeAt(pos);
      if ((value & 0xfc00) === 0xdc00) pos++;
    }
  }
  return length;
}`,
};

export function emitValidators(spec, hash) {
  const Ajv2020 = Ajv2020Module.default ?? Ajv2020Module;
  const addFormats = addFormatsModule.default ?? addFormatsModule;
  const standalone = standaloneModule.default ?? standaloneModule;
  const ajv = new Ajv2020({ strict: false, allErrors: false, code: { source: true, esm: true, lines: false, formats: _`require("ajv-formats/dist/formats.js").fullFormats` } });
  addFormats(ajv);
  const { defs, out } = validatorSchemas(spec);
  ajv.addSchema({ $id: 'filelayer', $defs: defs }, 'filelayer');
  const names = {};
  for (const [key, schema] of Object.entries(out)) {
    const id = 'v_' + key.replace(/[^A-Za-z0-9]/g, '_');
    ajv.addSchema({ $id: id, ...schema }, id);
    names[id] = id;
  }
  let code = standalone(ajv, names).replace(/^"use strict";/, '');
  // The generated code reaches ajv's small runtime helpers with require(). They are written into the
  // file instead of imported: importing ajv's CommonJS from ESM gives a different default under each
  // loader (node gives module.exports, esbuild and tsx give exports.default), and one of them made
  // func1 undefined. A helper not listed here stops the generation rather than slip in an import.
  const helpers = [];
  code = code.replace(/const (\w+) = require\("([^"]+)"\)((?:\.\w+)*);/g, (_m, name, mod, props) => {
    const key = `${mod.replace(/\.js$/, '')}${props}`;
    if (!(key in RUNTIME_HELPERS)) throw new Error(`generated validators need ${key}; add it to RUNTIME_HELPERS in tools/emit.mjs`);
    helpers.push(`const ${name} = ${RUNTIME_HELPERS[key]};`);
    return '';
  });
  if (/\brequire\(|\bimport\b|new Function|\beval\(/.test(code)) throw new Error('generated validators still use require, import, eval or new Function');
  const table = Object.keys(out).map((k) => `  ${JSON.stringify(k)}: ${'v_' + k.replace(/[^A-Za-z0-9]/g, '_')},`).join('\n');
  return `// ${note(hash)}\n${helpers.join('\n')}\n${code}\n\nexport const VALIDATORS = {\n${table}\n};\n`;
}

export function emitValidatorTypes(spec, hash) {
  const { out } = validatorSchemas(spec);
  const keys = Object.keys(out).map((k) => `  ${JSON.stringify(k)}: Validator;`).join('\n');
  return `// ${note(hash)}\n\nexport interface Validator {\n  (value: unknown): boolean;\n  errors?: Array<{ instancePath: string; message?: string; params?: Record<string, unknown> }> | null;\n}\n\nexport declare const VALIDATORS: {\n${keys}\n};\n`;
}

// --------------------------------------------------------------------------- OpenAPI

function oaSchema(schema) {
  if (Array.isArray(schema)) return schema.map(oaSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'what') continue;
    if (k === '$ref') out.$ref = v === '#/settings' ? '#/components/schemas/Settings' : v.replace('#/types/', '#/components/schemas/');
    else out[k] = oaSchema(v);
  }
  return out;
}

export function emitOpenApi(spec, hash) {
  const info = spec.info;
  const errorSchema = {
    type: 'object', required: ['error'], properties: {
      error: {
        type: 'object', required: ['code', 'message'], properties: {
          code: { type: 'string', enum: Object.keys(spec.errors) },
          message: { type: 'string' }, param: { type: 'string' }, details: { type: 'object' },
          fix: { type: 'string' }, docs: { type: 'string', format: 'uri' }, requestId: { type: 'string' },
        },
      },
    },
  };
  const schemas = { ...oaSchema(spec.types), Settings: oaSchema({ type: 'object', additionalProperties: false, properties: spec.settings.fields }), Error: errorSchema };
  const paths = {};
  for (const [name, op] of Object.entries(spec.operations)) {
    const h = op.http;
    const input = op.input ?? {};
    const parameters = [];
    for (const [where, part] of [['path', input.path], ['query', input.query]]) {
      for (const [p, s] of Object.entries(part?.properties ?? {})) {
        parameters.push({ name: p, in: where, required: where === 'path' || (part.required ?? []).includes(p), schema: oaSchema(s), ...(s.description ? { description: s.description } : {}) });
      }
    }
    if (op.idempotent) parameters.push({ name: 'Idempotency-Key', in: 'header', required: false, schema: { type: 'string', maxLength: 255 }, description: spec.conventions.idempotency.rule });
    if (input.headers?.Range) parameters.push({ name: 'Range', in: 'header', required: false, schema: { type: 'string' }, description: input.headers.Range });
    const responses = {};
    for (const status of Array.isArray(h.success) ? h.success : [h.success]) {
      if (op.output === 'bytes') responses[status] = { description: status === 302 ? 'Redirect to a signed URL' : 'The bytes', ...(status === 302 ? {} : { content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }) };
      else if (op.output) responses[status] = { description: 'OK', content: { 'application/json': { schema: oaSchema(op.output) } } };
      else responses[status] = { description: 'No content' };
    }
    const codes = [...new Set([...op.errors, ...spec.globalErrors])].filter((c) => spec.errors[c].status !== null);
    const byStatus = {};
    for (const c of codes) (byStatus[spec.errors[c].status] ??= []).push(c);
    for (const [status, list] of sortedEntries(byStatus)) {
      responses[status] = { description: list.map((c) => `${c}: ${spec.errors[c].meaning}`).join(' '), content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    }
    const operation = {
      operationId: name,
      summary: op.summary,
      ...(op.details ? { description: String(op.details).trim() } : {}),
      tags: [name.split('.')[0]],
      ...(parameters.length ? { parameters } : {}),
      ...(input.body ? { requestBody: { required: Boolean(input.body.required?.length), content: { 'application/json': { schema: oaSchema(input.body.$ref ? input.body : { type: 'object', additionalProperties: false, ...input.body }) } } } } : {}),
      responses,
      security: op.credential === 'accountToken' ? [{ accountToken: [] }] : op.actor === 'none' && !op.internal ? [] : [{ apiKey: [] }],
      'x-filelayer-actor': op.actor,
      'x-filelayer-allowed': op.allowed,
      'x-filelayer-audit': op.audit,
      'x-filelayer-sdk': op.sdk,
      ...(h.servedBy ? { 'x-filelayer-served-by': h.servedBy } : {}),
      ...(h.managed ? { 'x-filelayer-managed': { path: h.managed.path, ...(h.managed.headers ? { headers: h.managed.headers } : {}), ...(h.managed.omit ? { omit: h.managed.omit } : {}) } } : {}),
      ...(op.internal ? { 'x-filelayer-internal': true } : {}),
    };
    (paths[h.path] ??= {})[h.method.toLowerCase()] = operation;
  }
  const doc = {
    openapi: '3.1.0',
    info: { title: info.name, version: info.apiVersion, summary: info.tagline, description: String(info.summary).trim() },
    servers: [
      { url: info.modes.managed.baseUrl, description: 'Managed. The server SDK calls this with the API key and the actor headers.' },
      { url: info.mountedHandler.defaultMount, description: "The handler mounted in the application, in both modes. The browser calls this with the app's own session." },
    ],
    paths,
    components: {
      schemas,
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: `Managed: the project API key, server side only. The actor goes in the ${Object.values(spec.conventions.actor.http.managed).join(', ')} headers, with ${spec.conventions.actor.http.encoding.header}: ${spec.conventions.actor.http.encoding.value} declaring they are percent-encoded; a call that carries an actor without it is refused.` },
        accountToken: { type: 'http', scheme: 'bearer', description: 'Managed: the account token of filelayer login (fl_acct_). Reaches the account operations (projects, keys, plan, sessions) and never a file.' },
      },
    },
  };
  return `# ${note(hash)}\n${stringify(doc, { lineWidth: 0, aliasDuplicateObjects: false })}`;
}

// --------------------------------------------------------------------------- MCP build tools

/** The guide examples, expanded per task, framework and auth library, for init and the example tool. */
export function emitExamples(spec, hash) {
  return `// ${note(hash)}\n\nexport const PACKAGE = ${JSON.stringify(spec.info.package)};\n\n/** What to type after npm i: name@next while this version is a pre-release. */\nexport const INSTALL = ${JSON.stringify(installSpec(spec.info.package))};\n\nexport const EXAMPLES: Record<string, Record<string, Record<string, Array<{ path: string; code: string }>>>> = ${JSON.stringify(expandExamples(spec), null, 2)};\n`;
}

export function emitMcpTools(spec, hash) {
  const exportOf = Object.fromEntries(Object.entries(spec.sdk.build?.exports ?? {}).map(([fn, tool]) => [tool, fn]));
  const module = `${spec.info.package}/build`;
  // mcp: false keeps a build tool to the CLI: one a person types, never an agent (D167 export).
  const tools = Object.entries(spec.buildTools).filter(([, t]) => t.mcp !== false).map(([name, t]) => ({
    name,
    description: [t.summary, t.details].filter(Boolean).map((s) => String(s).trim()).join(' '),
    inputSchema: toJsonSchema(t.input),
    outputSchema: toJsonSchema(t.output),
    ...(exportOf[name] ? { import: { module, export: exportOf[name] } } : {}),
  }));
  tools.push(...accountTools(spec).filter((t) => !(t.name in spec.buildTools)));
  const errors = Object.fromEntries(Object.entries(spec.errors).map(([c, e]) => [c, { status: e.status, retry: e.retry, meaning: e.meaning, fix: e.fix }]));
  return JSON.stringify({ $generated: note(hash), package: spec.info.package, tools, errors, examples: expandExamples(spec) }, null, 2) + '\n';
}

/** A schema with the spec's types written in place: an MCP tool's schema stands alone. */
function inline(spec, schema) {
  const defs = toJsonSchema(spec.types);
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    if (typeof v.$ref === 'string' && v.$ref.startsWith('#/$defs/')) {
      const { $ref, ...rest } = v;
      return { ...walk(defs[$ref.slice('#/$defs/'.length)]), ...walk(rest) };
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  return walk(toJsonSchema(schema));
}

/** projects.create is projects_create, auth.revokeSession is revoke_session, auth.logout is logout. */
export function toolName(op) {
  return op.replace(/^auth\./, '').replace('.', '_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

export function accountTools(spec) {
  return Object.entries(spec.operations).filter(([, op]) => op.credential === 'accountToken').map(([name, op]) => {
    const parts = [op.input?.path, op.input?.body].filter(Boolean);
    const properties = Object.assign({}, ...parts.map((p) => p.properties ?? {}));
    const required = parts.flatMap((p) => p.required ?? []);
    return {
      name: toolName(name),
      description: `Managed: ${op.summary} Needs a session (login).`,
      inputSchema: inline(spec, { type: 'object', additionalProperties: false, ...(required.length ? { required } : {}), properties }),
      outputSchema: op.output ? inline(spec, op.output) : { type: 'object', properties: {} },
      operation: name,
    };
  });
}

// --------------------------------------------------------------------------- Markdown surfaces

function codeBlocks(code) {
  return Object.entries(code ?? {}).map(([lang, text]) => '```' + lang + '\n' + String(text).replace(/\n$/, '') + '\n```').join('\n\n');
}

function quickstart(spec, level = '##') {
  const q = spec.guides.quickstart;
  const steps = q.steps.map((s, i) => `${level}# ${i + 1}. ${s.title}\n\n${s.text}\n\n${codeBlocks(s.code)}`);
  return `${level} ${q.title}\n\n${steps.join('\n\n')}`;
}

function rules(spec) {
  return spec.guides.rules.map((r) => `- ${r}`).join('\n');
}

function opLine(name, op) {
  const call = serverCall(op);
  return `- \`${name}\` (\`${op.http.method} ${op.http.path}\`): ${op.summary}${call ? ` Server: \`${call}\`` : ''}`;
}

/** A value as it is written in code: keys bare where they can be, strings quoted. */
function js(v) {
  if (Array.isArray(v)) return `[${v.map(js).join(', ')}]`;
  if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${js(x)}`).join(', ')} }`;
  return JSON.stringify(v);
}

/**
 * The server SDK call for an operation, with its first example's values: path parameters first, in
 * order, then one object with the actor and the body and query fields. The form agents otherwise
 * guess; test/reference.test.ts runs every one of these against a real instance.
 */
export function serverCall(op) {
  if (!op.sdk?.server || op.actor !== 'required') return null;
  const req = op.examples[0].request ?? {};
  const positional = (op.input?.path?.required ?? []).map((p) => js(req.path?.[p]));
  const fields = Object.entries({ ...(req.query ?? {}), ...(req.body ?? {}) }).map(([k, v]) => `${k}: ${js(v)}`);
  return `await ${op.sdk.server}(${[...positional, `{ ${['actor', ...fields].join(', ')} }`].join(', ')})`;
}

/** What each role may do on files, from conventions.roles.table. */
function rolesTable(spec) {
  const t = spec.conventions.roles.table;
  const cols = ['read', 'upload', 'trash', 'share', 'manageShares'];
  return ['| Role | ' + cols.join(' | ') + ' |', '|---|' + cols.map(() => '---|').join(''), ...spec.conventions.roles.order.map((r) => `| ${r} | ${cols.map((c) => t[r][c]).join(' | ')} |`), '', '"own" is the files the actor uploaded; "visible" the files the actor can read. ' + spec.conventions.roles.sameOnFiles].join('\n');
}

/** Which roles the setups init writes generate, and why. */
function rolesMapping(spec) {
  const m = spec.conventions.roles.mapping;
  return `Roles from Clerk: ${Object.entries(m.clerk).map(([k, v]) => `\`${k}\` is ${v}`).join(', ')}. ${String(m.why).trim()}`;
}

function storageSection(spec, level = '##') {
  const st = spec.sdk.storage;
  const rows = Object.entries(st.s3.properties).map(([k, f]) => `| \`${k}\` | ${st.s3.required.includes(k) ? 'yes' : `no${f.default !== undefined ? `, default \`${JSON.stringify(f.default)}\`` : ''}`} | ${f.description ?? ''} |`);
  return [`${level} Storage (self-hosted)`, '', st.summary, '', '```ts', String(st.example).replace(/\n$/, ''), '```', '', 's3() options:', '', '| Option | Required | What it is |', '|---|---|---|', ...rows, ...(st.caution ? ['', String(st.caution).trim()] : [])].join('\n');
}

export function emitLlmsTxt(spec, hash) {
  const i = spec.info;
  return [
    `# ${i.name}`, '',
    `> ${i.tagline} ${String(i.summary).trim()}`, '',
    i.install, '',
    '## Rules for coding agents', '', rules(spec), '',
    '## Operations', '', ...publicOps(spec).map(([n, op]) => opLine(n, op)), '',
    '## More', '',
    '- [llms-full.txt](llms-full.txt): the setup code, every operation with its example, every setting and every error.',
    '- [REFERENCE.md](docs/REFERENCE.md): the same, as a reference page.',
    '- [openapi.yaml](openapi.yaml): the HTTP API.', '',
    `<!-- ${note(hash)} -->`, '',
  ].join('\n');
}

function settingsTable(spec) {
  const rows = Object.entries(spec.settings.fields).map(([k, f]) => `| \`${k}\` | \`${JSON.stringify(f.default)}\` | ${f.what} |`);
  return ['| Setting | Default | What it does |', '|---|---|---|', ...rows].join('\n');
}

function errorsTable(spec) {
  const rows = Object.entries(spec.errors).map(([c, e]) => `| \`${c}\` | ${e.status ?? (e.when === 'call' ? 'on each call' : 'at startup')} | ${e.retry ? 'yes' : 'no'} | ${e.meaning} | ${e.fix} |`);
  return ['| Code | Status | Retry | Meaning | Fix |', '|---|---|---|---|---|', ...rows].join('\n');
}

function opSection(name, op) {
  const ex = op.examples[0];
  const parts = [`### \`${name}\``, '', op.summary];
  if (op.details) parts.push('', String(op.details).trim());
  parts.push('', `- HTTP: \`${op.http.method} ${op.http.path}\``);
  if (op.sdk?.server) parts.push(`- Server: \`${op.sdk.server}\``);
  const call = serverCall(op);
  if (op.sdk?.client) parts.push(`- Browser: \`${op.sdk.client}\``);
  parts.push(`- Who: ${op.allowed}`, `- Audit event: ${op.audit ? `\`${op.audit}\`` : 'none'}`, `- Errors: ${op.errors.length ? op.errors.map((e) => `\`${e}\``).join(', ') : 'only the common ones'}`);
  if (call) parts.push('', `Server call, with the example's values:`, '', '```ts', call, '```');
  parts.push('', `Example, ${ex.name}:`, '', '```json', JSON.stringify({ request: ex.request, response: ex.response }, null, 2), '```');
  return parts.join('\n');
}

export function emitReference(spec, hash) {
  return [
    `<!-- ${note(hash)} -->`, '',
    `# ${spec.info.name} reference (API ${spec.info.apiVersion}, slice ${spec.slice})`, '',
    'Every operation, setting and error, generated from the one spec. Nothing here is hand written.', '',
    '## Who is asking', '', String(spec.conventions.actor.what).trim(), '',
    `Roles: ${spec.conventions.roles.order.join(', ')}. ${String(spec.conventions.roles.visible).trim()}`, '',
    String(spec.conventions.roles.public).trim(), '',
    rolesTable(spec), '',
    rolesMapping(spec), '',
    '## Refusals', '', `- ${spec.conventions.refusals.notFound}`, `- ${spec.conventions.refusals.forbidden}`, `- ${spec.conventions.refusals.unauthenticated}`, '',
    storageSection(spec), '',
    '## Operations', '', ...publicOps(spec).map(([n, op]) => opSection(n, op) + '\n'),
    '## Settings', '', settingsTable(spec), '',
    '## Errors', '', errorsTable(spec), '',
  ].join('\n');
}

export function emitLlmsFull(spec, hash) {
  return [
    `# ${spec.info.name}: everything an agent needs`, '',
    `> ${spec.info.tagline} ${String(spec.info.summary).trim()}`, '',
    quickstart(spec), '',
    '## Rules for coding agents', '', rules(spec), '',
    examplesSection(spec), '',
    emitReference(spec, hash).split('\n').slice(4).join('\n'),
    `<!-- ${note(hash)} -->`, '',
  ].join('\n');
}

export function emitSkill(spec, hash) {
  const i = spec.info;
  return [
    '---', `name: filelayer`, `description: ${JSON.stringify(i.skillDescription)}`, '---', '',
    `<!-- ${note(hash)} -->`, '',
    `# ${i.name}`, '', String(i.summary).trim(), '',
    quickstart(spec), '',
    '## Rules', '', rules(spec), '',
    '## Roles', '', rolesTable(spec), '', rolesMapping(spec), '',
    '## Operations', '', ...publicOps(spec).map(([n, op]) => opLine(n, op)), '',
    storageSection(spec), '',
    '## When something fails', '',
    spec.guides.errors, '',
    errorsTable(spec), '',
  ].join('\n');
}

function examplesSection(spec) {
  const ex = expandExamples(spec);
  const parts = ['## Examples, by framework and auth library', ''];
  for (const [task, byFw] of Object.entries(ex)) {
    parts.push(`### ${task}`, '', spec.guides.examples[task].summary, '');
    for (const [fw, byAuth] of Object.entries(byFw)) {
      const auths = Object.keys(byAuth);
      const same = auths.every((a) => JSON.stringify(byAuth[a]) === JSON.stringify(byAuth[auths[0]]));
      for (const auth of same ? [auths[0]] : auths) {
        parts.push(`#### ${fw}${same ? '' : `, ${auth}`}`, '');
        for (const f of byAuth[auth]) {
          const lang = f.path === '(shell)' ? 'sh' : f.path.endsWith('.tsx') ? 'tsx' : 'ts';
          parts.push(f.path.startsWith('(') ? '' : `\`${f.path}\``, '```' + lang, f.code.replace(/\n$/, ''), '```', '');
        }
      }
    }
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n');
}
