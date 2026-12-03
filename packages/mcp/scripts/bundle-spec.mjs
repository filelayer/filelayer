#!/usr/bin/env node
/**
 * Bundle the Filelayer specification into spec.json, which the server reads.
 *
 *   node scripts/bundle-spec.mjs <path to the spec YAML> [--check]
 *
 * The server reads JSON at run time and has no YAML parser, so the package
 * stays at one runtime dependency (the MCP SDK). spec.json records the source
 * file's name and SHA-256, so a stale bundle is visible: --check rebuilds in
 * memory and fails when spec.json differs.
 *
 * The specification is the only source of the tools' names, descriptions and
 * schemas and of every error's meaning and fix (D089). Nothing in src/ restates
 * them.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'spec.json');
const src = process.argv[2];
if (!src) {
  console.error('usage: node scripts/bundle-spec.mjs <spec.yaml> [--check]');
  process.exit(2);
}
const text = readFileSync(src, 'utf8');
const spec = parse(text);
for (const k of ['spec', 'info', 'errors', 'operations', 'buildTools', 'guides']) {
  if (!(k in spec)) {
    console.error(`bundle-spec: ${src} has no "${k}"; it is not a Filelayer specification this server can read.`);
    process.exit(1);
  }
}
const bundled = JSON.stringify({ source: { file: basename(src), sha256: createHash('sha256').update(text).digest('hex') }, ...spec }, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if (!existsSync(out) || readFileSync(out, 'utf8') !== bundled) {
    console.error(`bundle-spec: spec.json does not match ${src}. Run npm run bundle-spec -- ${src}.`);
    process.exit(1);
  }
  console.log('bundle-spec: spec.json matches its source.');
} else {
  writeFileSync(out, bundled);
  console.log(`bundle-spec: wrote spec.json from ${basename(src)} (${Object.keys(spec.buildTools).length} build tools, ${Object.keys(spec.errors).length} errors).`);
}
