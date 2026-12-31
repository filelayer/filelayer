// The generator's checks, each seen failing on a spec broken on purpose, and the guarantee that
// a generated file edited by hand, missing or stale fails `npm run check:generated`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { checkSpec, installSpec, loadSpec, requiredNotDeclared, SPEC_PATH } from './spec.mjs';
import { compare, outputs, ROOT, run } from './generate.mjs';
import { accountTools } from './emit.mjs';

const text = readFileSync(SPEC_PATH, 'utf8');
const problemsOf = (t) => checkSpec(loadSpec(t).spec);

test('the committed spec has no problems and the committed files match it', () => {
  assert.deepEqual(problemsOf(text), []);
  const r = run({ check: true });
  assert.deepEqual(r.diffs, []);
  assert.equal(r.ok, true);
});

test('generation is deterministic', () => {
  const { spec, hash } = loadSpec(text);
  assert.deepEqual(outputs(spec, hash), outputs(spec, hash));
});

test('{{install}} is name@next for a pre-release and the bare name for a final version', () => {
  assert.equal(installSpec('filelayer', '1.0.0-alpha.1'), 'filelayer@next');
  assert.equal(installSpec('filelayer', '1.0.0-rc.0'), 'filelayer@next');
  assert.equal(installSpec('filelayer', '1.0.0'), 'filelayer');
  const pre = JSON.stringify(loadSpec(text, '1.0.0-alpha.1').spec);
  const final = JSON.stringify(loadSpec(text, '1.0.0').spec);
  assert.match(pre, /npm i filelayer@next/);
  assert.doesNotMatch(pre, /npm i filelayer(?!@)/);
  assert.doesNotMatch(final, /filelayer@next/);
  assert.doesNotMatch(pre + final, /\{\{install\}\}/);
});

test('the generated validators import nothing, and maxLength counts code points (P1 W50: func1 under tsx)', async () => {
  // An import of ajv's CommonJS runtime broke under tsx and esbuild, which read its default export
  // differently from node. The file carries its helpers instead.
  const { spec, hash } = loadSpec(text);
  const code = outputs(spec, hash)['src/generated/validators.js'];
  assert.doesNotMatch(code, /^\s*import\b|\brequire\(/m);
  const { v_actor } = await import('../src/generated/validators.js');
  const face = String.fromCodePoint(0x1f600);
  assert.equal(v_actor({ user: face.repeat(255), workspace: 'acme', role: 'member' }), true, '255 code points, 510 UTF-16 units');
  assert.equal(v_actor({ user: face.repeat(256), workspace: 'acme', role: 'member' }), false);
});

// Each mutation breaks the spec in one way; the check must name it.
const MUTATIONS = [
  ['a $ref to a type that does not exist', '{$ref: "#/types/Upload"}\n    errors: [forbidden, public_access_disabled', '{$ref: "#/types/Uploadd"}\n    errors: [forbidden, public_access_disabled', /unresolved \$ref #\/types\/Uploadd/],
  ['an operation lists an unknown error', 'errors: [not_found, forbidden, retention_hold]', 'errors: [not_found, forbidden, retention_holdd]', /files\.delete: lists unknown error retention_holdd/],
  ['an example id outside its pattern', 'request: {path: {shareId: shr_01jdz3v8k6s4z9p1e7w8y2d3cg}}', 'request: {path: {shareId: shr_01jdz3v8k6s4z9p1e7w8y2d3ci}}', /shares\.revoke\/revoke: request path/],
  ['an example response without a required field', '            version: 1\n            metadata: {}\n            createdAt: "2026-12-03T10:00:00Z"\n            updatedAt: "2026-12-03T10:00:04Z"', '            metadata: {}\n            createdAt: "2026-12-03T10:00:00Z"\n            updatedAt: "2026-12-03T10:00:04Z"', /uploads\.complete\/done: response body/],
  ['a path parameter not declared', 'path: "/shares/{shareId}"', 'path: "/shares/{id}"', /path params \[id\] != declared \[shareId\]/],
  ['a setting default outside its enum', 'enum: [owner, members], default: owner', 'enum: [owner, members], default: everyone', /setting linkSharing: default does not validate/],
  ['an unknown field in an example request', 'body: {expiresIn: "7d", maxDownloads: 3}', 'body: {expiresIn: "7d", maxDownloads: 3, password: "x"}', /shares\.link\/three downloads within a week: request body/],
  ['an example status that is not a success status', "response: {status: 204}}\n\n  files.list", "response: {status: 200}}\n\n  files.list", /uploads\.abort\/abort: response status 200/],
  ['an error no operation uses', 'errors: [not_found, range_not_satisfiable, plan_limit_reached]\n    examples:\n      - {name: redirect, request: {path: {fileId', 'errors: [not_found, plan_limit_reached]\n    examples:\n      - {name: redirect, request: {path: {fileId', null],
  ['a public URL that is not a URL', 'publicUrl: "https://app.example/api/filelayer/p/', 'publicUrl: "app example/api/filelayer/p/', /files\.setAccess\/make a logo public: response body/],
  ['an access value that does not exist', 'body: {access: public}}', 'body: {access: everyone}}', /files\.setAccess\/make a logo public: request body/],
  ['a setting with a default of the wrong type', 'allowPublic:          {type: boolean, default: false', 'allowPublic:          {type: boolean, default: "no"', /setting allowPublic: default does not validate/],
  ['an unknown placeholder', "'{{package}}/client'", "'{{pakage}}/client'", /unknown placeholder \{\{pakage\}\}/],
  ['a duplicate route', 'http: {method: POST, path: "/files/{fileId}/restore"', 'http: {method: PUT, path: "/files/{fileId}/access"', /duplicate route/],
  ['an operation without an audit field', '    audit: file.restore\n', '', /files\.restore: lacks audit/],
  ['an error without a fix', 'upload_closed:          {status: 409, retry: false,  meaning: "The upload is already completed or aborted.", fix: "Completed: use the file. Aborted: create a new upload."}', 'upload_closed:          {status: 409, retry: false,  meaning: "The upload is already completed or aborted."}', /error upload_closed lacks fix/],
  ['example code that does not parse', '                migrations: "deploy",\n                resolveActor: async () => {\n                  const { userId, orgId, orgRole } = await auth();', '                migrations: "deploy",\n                resolveActor: async () => {\n                  const { userId, orgId, orgRole } = await auth(;', /guides\.examples\.setup\.next\.clerk lib\/filelayer\.ts: does not parse/],
  ['a framework and auth pair with no example', "        custom:\n          - *express_install\n", "        nobody:\n          - *express_install\n", /guides\.examples\.setup has nothing for express with custom/],
  ['a value later than A1 offered by init', 'enum: [auto, next, express], laterThanA1: [hono, fastify]', 'enum: [auto, next, express, hono], laterThanA1: [hono, fastify]', /buildTools\.init\.framework: hono is later than A1/],
  ['an example task the tool does not offer', 'task:      {type: string, enum: [setup, setupManaged, upload, list, share, publicAsset, deploy]', 'task:      {type: string, enum: [setup, upload, list, share, publicAsset, deploy]', /buildTools\.example task values differ/],
  ['an account operation that takes an actor', '    credential: accountToken\n    sdk: {server: null, client: null}\n    http: {method: POST, path: "/auth/logout", success: 204, servedBy: [managed]}\n    actor: none', '    credential: accountToken\n    sdk: {server: null, client: null}\n    http: {method: POST, path: "/auth/logout", success: 204, servedBy: [managed]}\n    actor: required', /auth\.logout: a accountToken operation takes no actor/],
  ['an account operation the mounted handler would serve', 'http: {method: GET, path: "/projects", success: 200, servedBy: [managed]}', 'http: {method: GET, path: "/projects", success: 200, servedBy: [managed, mountedHandler]}', /projects\.list: a accountToken operation takes no actor and is servedBy \[managed\] only/],
  ['an unknown credential', '    credential: accountToken\n    sdk: {server: null, client: null}\n    http: {method: GET, path: "/account/plan"', '    credential: password\n    sdk: {server: null, client: null}\n    http: {method: GET, path: "/account/plan"', /account\.plan: credential must be projectKey, accountToken or none/],
  ['an account token example that is not fl_acct_', 'accountToken: "fl_acct_00000000000000000000000000000000000000"', 'accountToken: "fl_live_00000000000000000000000000000000000000"', /auth\.deviceToken\/waiting: response body/],
  ['a build export for a tool that does not exist', 'proveIsolation: prove_isolation}', 'proveIsolation: prove_isolations}', /sdk\.build exports proveIsolation for unknown build tool prove_isolations/],
];

for (const [name, from, to, expected] of MUTATIONS) {
  test(`caught: ${name}`, () => {
    assert.equal(text.split(from).length - 1, 1, `the mutation must apply exactly once: ${from.slice(0, 60)}`);
    let broken = text.replace(from, to);
    if (name === 'an error no operation uses') broken = broken.replaceAll('errors: [not_found, range_not_satisfiable, plan_limit_reached]', 'errors: [not_found, plan_limit_reached]');
    const problems = problemsOf(broken);
    assert.ok(problems.length > 0, 'no problem reported');
    if (expected) assert.ok(problems.some((p) => expected.test(p)), `expected ${expected}, got:\n${problems.join('\n')}`);
    else assert.ok(problems.some((p) => /range_not_satisfiable is not used/.test(p)), problems.join('\n'));
  });
}

function copyOfGenerated() {
  const dir = mkdtempSync(join(tmpdir(), 'a1-gen-'));
  const { spec, hash } = loadSpec(text);
  const files = outputs(spec, hash);
  for (const [p, c] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); }
  return { dir, files };
}

test('a generated file edited by hand is caught', () => {
  const { dir, files } = copyOfGenerated();
  try {
    assert.deepEqual(compare(dir, files), []);
    const p = join(dir, 'llms.txt');
    writeFileSync(p, readFileSync(p, 'utf8').replace('Rules for coding agents', 'Rules'));
    assert.match(compare(dir, files).join('\n'), /llms\.txt: differs/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a generated file missing, or a stray file in a generated folder, is caught', () => {
  const { dir, files } = copyOfGenerated();
  try {
    rmSync(join(dir, 'openapi.yaml'));
    writeFileSync(join(dir, 'src/generated/extra.ts'), 'export {};\n');
    const diffs = compare(dir, files).join('\n');
    assert.match(diffs, /openapi\.yaml: missing/);
    assert.match(diffs, /src\/generated\/extra\.ts: not produced by the spec/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the OpenAPI document is valid OpenAPI 3.1, and the validator rejects a broken one', async () => {
  const require = createRequire(import.meta.url);
  const parser = require('@readme/openapi-parser');
  const api = parser.validate ? parser : parser.default;
  const validate = (p) => api.validate(p);
  await validate(join(ROOT, 'openapi.yaml'));
  const dir = mkdtempSync(join(tmpdir(), 'a1-oa-'));
  try {
    const bad = join(dir, 'openapi.yaml');
    writeFileSync(bad, readFileSync(join(ROOT, 'openapi.yaml'), 'utf8').replace('/components/schemas/Upload"', '/components/schemas/Uploadd"'));
    await assert.rejects(validate(bad));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the generated TypeScript compiles under strict settings', () => {
  const tsc = join(ROOT, 'node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '--noEmit', '--strict', '--exactOptionalPropertyTypes', '--noUncheckedIndexedAccess',
    '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
    join(ROOT, 'src/generated/api.ts'), join(ROOT, 'src/generated/schemas.ts')], { stdio: 'pipe' });
});

test('every build tool is in the MCP list and every error is in it with its fix', () => {
  const { spec } = loadSpec(text);
  const mcp = JSON.parse(readFileSync(join(ROOT, 'mcp/build-tools.json'), 'utf8'));
  const account = accountTools(spec).map((t) => t.name).filter((n) => !(n in spec.buildTools));
  // mcp: false keeps a build tool to the CLI; today that is export alone (D167).
  assert.deepEqual(Object.entries(spec.buildTools).filter(([, t]) => t.mcp === false).map(([n]) => n), ['export']);
  assert.deepEqual(mcp.tools.map((t) => t.name), [...Object.entries(spec.buildTools).filter(([, t]) => t.mcp !== false).map(([n]) => n), ...account]);
  assert.deepEqual(account, ['sessions', 'revoke_session', 'projects_create', 'projects_list', 'projects_rename', 'keys_list', 'keys_revoke', 'account_plan', 'account_set_spend_limit', 'account_usage_history', 'account_request_deletion']);
  for (const [code, e] of Object.entries(spec.errors)) assert.equal(mcp.errors[code].fix, e.fix);
});

test('a schema that requires a name it does not declare is a spec problem, and none reaches the MCP list or the OpenAPI document', () => {
  // The D167 export block once landed inside diagnose.output: diagnose required findings and no longer
  // declared it, export.output declared it, and every generated file agreed with that spec.
  const text = readFileSync(SPEC_PATH, 'utf8');
  const findings = text.split('\n').find((l) => l.startsWith('        findings:  {type: array'));
  assert.ok(findings, 'diagnose.output declares findings');
  const broken = text.replace(findings + '\n', '').replace(/(\n  export:\n(?:.*\n)*?        next: .*\n)/, `$1${findings}\n`);
  assert.notEqual(broken, text);
  const problems = checkSpec(loadSpec(broken).spec);
  assert.ok(problems.some((p) => /buildTools\.diagnose\.output: requires findings/.test(p)), problems.join('\n'));
  assert.deepEqual(checkSpec(loadSpec(text).spec), []);
  assert.deepEqual(requiredNotDeclared(JSON.parse(readFileSync(join(ROOT, 'mcp/build-tools.json'), 'utf8'))), []);
  assert.deepEqual(requiredNotDeclared(parse(readFileSync(join(ROOT, 'openapi.yaml'), 'utf8'))), []);
});

test('the MCP list carries every example and the import of the three build functions', () => {
  const { spec } = loadSpec(text);
  const mcp = JSON.parse(readFileSync(join(ROOT, 'mcp/build-tools.json'), 'utf8'));
  for (const task of Object.keys(spec.guides.examples)) {
    for (const fw of spec.guides.frameworks) {
      for (const auth of spec.guides.auths) assert.ok(mcp.examples[task][fw][auth].length > 0, `${task}/${fw}/${auth}`);
    }
  }
  assert.ok(mcp.examples.setup.next.clerk.some((f) => f.path === 'app/api/filelayer/[...path]/route.ts'));
  const imports = Object.fromEntries(mcp.tools.filter((t) => t.import).map((t) => [t.name, t.import.export]));
  assert.deepEqual(imports, { init: 'init', check: 'check', prove_isolation: 'proveIsolation' });
  assert.ok(!JSON.stringify(mcp).includes('"hono"'), 'a value later than A1 reached the MCP list');
});

test('the public file type is FileObject', () => {
  const { spec } = loadSpec(text);
  assert.ok('FileObject' in spec.types);
  assert.ok(!('File' in spec.types));
});

test('M4: the account operations are Managed only, never in the mounted handler, and ask for the account token', async () => {
  const { ROUTES } = await import('../src/generated/api.ts');
  const account = ['auth.deviceStart', 'auth.deviceToken', 'auth.logout', 'auth.sessions', 'auth.revokeSession', 'projects.create', 'projects.list', 'keys.create', 'keys.list', 'keys.revoke', 'account.plan', 'account.setSpendLimit', 'account.usageHistory', 'projects.rename', 'account.requestDeletion'];
  for (const op of account) {
    assert.ok(op in ROUTES, op);
    assert.equal(ROUTES[op].handler, false, `${op}: not in the mounted handler`);
    assert.equal(ROUTES[op].actor, 'none', op);
    assert.equal(ROUTES[op].credential, op.startsWith('auth.device') ? 'none' : 'accountToken', op);
  }
  for (const [op, r] of Object.entries(ROUTES)) if (!account.includes(op)) assert.equal(r.credential, 'projectKey', op);
  const oa = parse(readFileSync(join(ROOT, 'openapi.yaml'), 'utf8'));
  assert.deepEqual(oa.paths['/projects'].post.security, [{ accountToken: [] }]);
  assert.deepEqual(oa.paths['/auth/device'].post.security, []);
  assert.deepEqual(oa.paths['/files'].get.security, [{ apiKey: [] }]);
});
