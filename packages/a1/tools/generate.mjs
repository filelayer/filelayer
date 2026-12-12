// npm run generate            writes every surface generated from spec/filelayer.yaml
// npm run check:generated     writes nothing; fails if the spec has a problem or if any generated
//                             file on disk differs from what the spec produces (a hand edit, a stale
//                             file, or a file missing). CI runs this.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSpec, loadSpec } from './spec.mjs';
import { emitLlmsFull, emitLlmsTxt, emitMcpTools, emitOpenApi, emitReference, emitSchemas, emitSkill, emitTypes, emitValidators, emitValidatorTypes, emitExamples } from './emit.mjs';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Every generated file, by path from the package root. Nothing else may sit in GENERATED_DIRS. */
export function outputs(spec, hash) {
  return {
    'src/generated/api.ts': emitTypes(spec, hash),
    'src/generated/schemas.ts': emitSchemas(spec, hash),
    'src/generated/validators.js': emitValidators(spec, hash),
    'src/generated/examples.ts': emitExamples(spec, hash),
    'src/generated/validators.d.ts': emitValidatorTypes(spec, hash),
    'openapi.yaml': emitOpenApi(spec, hash),
    'mcp/build-tools.json': emitMcpTools(spec, hash),
    'skills/filelayer/SKILL.md': emitSkill(spec, hash),
    'llms.txt': emitLlmsTxt(spec, hash),
    'llms-full.txt': emitLlmsFull(spec, hash),
    'docs/REFERENCE.md': emitReference(spec, hash),
  };
}
export const GENERATED_DIRS = ['src/generated', 'mcp', 'skills/filelayer'];

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath ?? d.path, d.name));
}

/** The differences between disk and the spec, one line each. */
export function compare(root, files) {
  const diffs = [];
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    if (!existsSync(full)) diffs.push(`${path}: missing`);
    else if (readFileSync(full, 'utf8') !== content) diffs.push(`${path}: differs from what the spec produces (edited by hand, or the spec changed without npm run generate)`);
  }
  for (const dir of GENERATED_DIRS) {
    for (const f of listFiles(join(root, dir))) {
      const rel = relative(root, f);
      if (!(rel in files)) diffs.push(`${rel}: not produced by the spec; delete it or add it to the generator`);
    }
  }
  return diffs;
}

export function run({ root = ROOT, check = false, specText } = {}) {
  const { spec, hash } = specText === undefined ? loadSpec() : loadSpec(specText);
  const problems = checkSpec(spec);
  if (problems.length) return { ok: false, problems, diffs: [] };
  const files = outputs(spec, hash);
  if (check) {
    const diffs = compare(root, files);
    return { ok: diffs.length === 0, problems: [], diffs, hash };
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return { ok: true, problems: [], diffs: [], hash, written: Object.keys(files) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const r = run({ check });
  for (const p of r.problems) console.error(`spec: ${p}`);
  for (const d of r.diffs) console.error(`generated: ${d}`);
  if (r.ok) console.log(check ? `generated files match the spec (sha256 ${r.hash.slice(0, 16)})` : `wrote ${r.written.length} files from the spec (sha256 ${r.hash.slice(0, 16)})`);
  process.exit(r.ok ? 0 : 1);
}
