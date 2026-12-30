// Build the package: TypeScript to dist/ (imports rewritten from .ts to .js), the precompiled
// validators copied as they are, and the CLI made executable. --out <dir> builds somewhere else.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const root = resolve(import.meta.dirname, '..');
const at = process.argv.indexOf('--out');
const out = at > 0 ? resolve(process.argv[at + 1]) : join(root, 'dist');
rmSync(out, { recursive: true, force: true });
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.build.json'), '--outDir', out], { stdio: 'inherit' });
for (const f of ['generated/validators.js', 'generated/validators.d.ts']) {
  mkdirSync(dirname(join(out, f)), { recursive: true });
  copyFileSync(join(root, 'src', f), join(out, f));
}
chmodSync(join(out, 'cli.js'), 0o755);
console.log(`built ${out}`);
