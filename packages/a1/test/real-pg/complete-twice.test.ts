// Two uploads.complete calls at once with a store that signs, on a real PostgreSQL with several
// connections and a transaction per request (projectScoped, as Managed runs it). Each listing of the
// parts waits until both have listed, so both reach the store before either completes; if they do not
// within 5 s, the round fails with "race not reached" rather than passing on calls that ran one after
// the other. The store (the local S3 of the suite) completes the upload once and answers the other
// complete 404 NoSuchUpload, as R2 does. Both calls must answer 200 with the same file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { S3Storage, type ActorContext } from '../../src/index.ts';
import type { UploadedPart } from '../../src/storage.ts';
import { Core, migrate } from '../../src/core.ts';
import { createFetchHandler } from '../../src/handler.ts';
import { projectScoped } from '../../src/project-scope.ts';
import { managedGrantsSql } from '../../src/schema.ts';
import { createLocalS3 } from '../support/local-s3.mjs';
import { APP_ROLE, ROUNDS, asDatabase, freshDatabase, pool, urlFor } from './support.ts';

const APP = 'http://app.test';
const P = '0193a6f0-0000-7000-8000-0000000c0702';
const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const body = new Uint8Array(4096).map((_, i) => (i * 31 + 7) & 0xff);

for (let round = 1; round <= ROUNDS; round++) {
  test(`two completes at once, round ${round}: both reach the store, and both answer 200 with the same file`, async () => {
    const s3 = createLocalS3({ accessKeyId: 'AKTWICE', secretAccessKey: 'twice-secret', bucket: 'files' });
    await s3.listen(0);
    try {
      await freshDatabase('twice', async ({ name, admin }) => {
        await migrate(asDatabase(admin));
        for (const sql of managedGrantsSql(APP_ROLE.name, 'filelayer_maintenance')) await admin.query(sql);
        await admin.query('INSERT INTO filelayer.project (id) VALUES ($1) ON CONFLICT DO NOTHING', [P]);
        const app = pool(urlFor(name, APP_ROLE), 6);
        try {
          let armed = false;
          let listed = 0;
          let release!: () => void;
          const together = new Promise<void>((r) => (release = r));
          const log: string[] = [];
          class Barrier extends S3Storage {
            override async listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
              const parts = await super.listParts(key, uploadId);
              if (!armed) return parts;
              if (++listed === 2) release();
              await Promise.race([together, new Promise((r) => setTimeout(r, 5000))]);
              return parts;
            }
            override async completeMultipart(key: string, uploadId: string, parts: UploadedPart[]): Promise<void> {
              try { await super.completeMultipart(key, uploadId, parts); if (armed) log.push('complete ok'); }
              catch (e) { if (armed) log.push(`complete ${(e as Error).constructor.name}`); throw e; }
            }
          }
          const storage = new Barrier({ endpoint: s3.endpoint(), bucket: 'files', region: 'auto', accessKeyId: 'AKTWICE', secretAccessKey: 'twice-secret' });
          const core = new Core({ database: projectScoped(asDatabase(app), P, { strict: true }), storage, publicUrl: APP, signingSecret: 'twice-signing-secret-32-characters', migrations: 'deploy' });
          const handle = createFetchHandler(core, () => actor);
          const call = async (path: string, init?: RequestInit) => { const r = await handle(new Request(`${APP}/api/filelayer${path}`, init)); return { status: r.status, json: await r.json() as any }; };
          const u = await call('/uploads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a.bin', size: body.length, contentType: 'application/octet-stream' }) });
          assert.equal(u.status, 201, JSON.stringify(u.json));
          assert.equal((await fetch(u.json.put.url, { method: 'PUT', headers: u.json.put.headers, body })).status, 200);
          armed = true;
          const [a, b] = await Promise.all([call(`/uploads/${u.json.id}/complete`, { method: 'POST' }), call(`/uploads/${u.json.id}/complete`, { method: 'POST' })]);
          assert.equal(listed, 2, 'race not reached: the two completes did not both list the parts before either completed');
          assert.equal(a.status, 200, JSON.stringify(a.json));
          assert.equal(b.status, 200, JSON.stringify(b.json));
          assert.equal(a.json.id, b.json.id, 'both return the same file');
          assert.deepEqual(log, ['complete ok', 'complete UploadGone'], 'the store completed it once and answered the other with no upload');
          const ready = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM filelayer.file WHERE state = 'ready'`);
          assert.equal(ready.rows[0]!.n, 1);
        } finally { await app.end(); }
      });
    } finally { await s3.close(); }
  });
}
