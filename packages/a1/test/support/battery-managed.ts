// Runs the conformance battery in Managed mode against the local stand-in of the Managed API: the
// same mode CI runs against staging, with FILELAYER_A1_MANAGED_API_URL and the key in a file.
// The stand-in's key is a test key made for this run; it goes to a file only this user can read.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startManagedService } from './managed-service.ts';

const service = await startManagedService();
const dir = mkdtempSync(join(tmpdir(), 'fl-battery-managed-'));
const keyFile = join(dir, 'key');
writeFileSync(keyFile, service.keys.a, { mode: 0o600 });
// Not spawnSync: the stand-in answers from this process, whose event loop must keep running.
const child = spawn(process.execPath, ['--test', join(import.meta.dirname, '..', 'conformance.test.ts')], {
  stdio: 'inherit',
  env: { ...process.env, FILELAYER_A1_MANAGED_API_URL: service.url, FILELAYER_A1_MANAGED_KEY_FILE: keyFile, FILELAYER_A1_STORAGE: '' },
});
const code = await new Promise<number>((resolve) => child.on('exit', (c) => resolve(c ?? 1)));
await service.close();
rmSync(dir, { recursive: true, force: true });
process.exit(code);
