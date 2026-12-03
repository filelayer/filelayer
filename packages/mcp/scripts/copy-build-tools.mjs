#!/usr/bin/env node
/**
 * Copy the generated build-tools.json into the package before `npm pack`, so
 * the published server carries the exact file the specification generated.
 * Run by `prepack`; the copy is git-ignored and checked byte for byte here.
 */
import { copyFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PACKED, SOURCE } from '../src/spec.mjs';

copyFileSync(SOURCE, PACKED);
const h = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
if (h(SOURCE) !== h(PACKED)) {
  console.error('copy-build-tools: the packed copy differs from the generated file.');
  process.exit(1);
}
console.log(`copy-build-tools: packed build-tools.json (sha256 ${h(PACKED).slice(0, 16)}).`);
