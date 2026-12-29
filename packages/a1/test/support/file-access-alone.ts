// Run as a process of its own by file-access.test.ts: one call whose fileAccess never answers, and
// nothing else for the process to do. The deadline has to answer it: prints the status, then exits.
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory } from '../../src/index.ts';

const APP = 'https://app.example';
let never = false;
const fl = filelayer({
  database: new PGlite(), storage: memory(), publicUrl: APP, resolveActor: () => ({ user: 'ana', workspace: 'team_x', role: 'member' }),
  fileAccess: () => (never ? new Promise<boolean>(() => {}) : true), fileAccessTimeoutMs: 150,
});
const u = await fl.uploads.create({ actor: { user: 'ana', workspace: 'team_x', role: 'member' }, name: 'a.pdf', size: 3, contentType: 'application/pdf' }) as { id: string; put: { url: string; headers: Record<string, string> } };
const headers = { ...u.put.headers };
delete headers['content-length'];
await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers, body: new Uint8Array([1, 2, 3]) }));
const file = await fl.uploads.complete(u.id, { actor: { user: 'ana', workspace: 'team_x', role: 'member' } }) as { id: string };
never = true;
const r = await fl.handlers.fetch(new Request(`${APP}/api/filelayer/files/${file.id}`));
process.stdout.write(String(r.status));
