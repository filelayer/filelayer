/**
 * The bundled specification (spec.json, built by scripts/bundle-spec.mjs).
 * Read once, from disk, with no network: the server works offline (D089).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function loadSpec(path = join(dirname(fileURLToPath(import.meta.url)), '..', 'spec.json')) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
