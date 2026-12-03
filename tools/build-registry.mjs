#!/usr/bin/env node
/**
 * The shadcn registry (D089): `npx shadcn add https://filelayer.dev/r/<item>.json`.
 *
 *     node tools/build-registry.mjs            # build into a temporary folder; fail if the build fails
 *     node tools/build-registry.mjs --write    # build into web/r/, which the site serves as static JSON
 *
 * The item JSON is produced by shadcn's own CLI, pinned below, never written by
 * hand: its format is theirs. The site serves the result as files, so it still
 * runs no script of its own.
 *
 * --write is not used yet: the uploader imports @filelayer/core/client, which
 * ships with the 1.0 core. Until then nothing goes to web/r/.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHADCN = 'shadcn@4.24.0';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const write = process.argv.includes('--write');
const out = write ? join(ROOT, 'web', 'r') : mkdtempSync(join(tmpdir(), 'fl-registry-'));
execFileSync('npx', ['-y', SHADCN, 'build', 'registry/registry.json', '-o', out], { cwd: ROOT, stdio: 'pipe' });
const registry = JSON.parse(readFileSync(join(ROOT, 'registry/registry.json'), 'utf8'));
const built = readdirSync(out).filter((f) => f.endsWith('.json'));
const missing = registry.items.map((i) => `${i.name}.json`).filter((f) => !built.includes(f));
if (missing.length) {
  console.error(`build-registry: ${SHADCN} built no ${missing.join(', ')}.`);
  process.exit(1);
}
for (const i of registry.items) {
  const item = JSON.parse(readFileSync(join(out, `${i.name}.json`), 'utf8'));
  if (!item.files?.every((f) => typeof f.content === 'string' && f.content.length > 0)) {
    console.error(`build-registry: ${i.name}.json carries a file with no content.`);
    process.exit(1);
  }
}
if (!write) rmSync(out, { recursive: true, force: true });
console.log(`build-registry: ${SHADCN} built ${registry.items.length} item(s)${write ? ' into web/r/' : ''}.`);
