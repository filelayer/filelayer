/**
 * The build tools as the specification generates them (D089): names,
 * descriptions, schemas and the error catalogue. Read once, from disk, with no
 * network.
 *
 * In the repository the file is ../a1/mcp/build-tools.json, written by the
 * A1 generator from the specification and checked by its check:generated. In
 * the published package it is ./build-tools.json, copied there by
 * scripts/copy-build-tools.mjs at pack time with its hash checked. Never edited
 * by hand in either place.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const SOURCE = join(here, '..', '..', 'a1', 'mcp', 'build-tools.json');
export const PACKED = join(here, '..', 'build-tools.json');

// The source wins wherever it exists: in the repository a packed copy left by
// an earlier `npm pack` must never shadow the file the generator just wrote.
// In the published package there is no ../a1, so the packed copy is read.
export function loadBuildTools(path) {
  const p = path ?? (existsSync(SOURCE) ? SOURCE : PACKED);
  return JSON.parse(readFileSync(p, 'utf8'));
}
