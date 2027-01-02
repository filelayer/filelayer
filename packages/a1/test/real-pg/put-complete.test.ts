// 06's race for PR 102 on a real PostgreSQL with a pool: uploads.complete holds its claim (the
// session row locked, not yet committed) while a PUT to the same upload, with other bytes, runs on
// another connection. The PUT has to wait for the claim, find the upload closed and be refused, and
// the completed file keeps the bytes complete checked. The PUT is sent from inside the claim, so it
// is known to have crossed it; the test asserts it was sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filelayer, MemoryStorage } from '../../src/index.ts';
import { ROUNDS, freshDatabase } from './support.ts';

const actor = { user: 'ana', workspace: 'org_1', role: 'member' as const };
const GOOD = new TextEncoder().encode('GOOD-bytes-0123456789') as Uint8Array<ArrayBuffer>;
const EVIL = new TextEncoder().encode('EVIL-bytes-0123456789') as Uint8Array<ArrayBuffer>;
const CLAIM = /UPDATE filelayer\.file_version SET state = 'ready'/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (let round = 1; round <= ROUNDS; round++) {
  test(`PUT against complete, round ${round}: a PUT that crosses complete's claim is upload_closed and the file keeps its bytes`, async () => {
    await freshDatabase('put_complete', async ({ admin }) => {
      let hook: null | (() => Promise<void>) = null;
      const db = {
        query: (s: string, p?: unknown[]) => admin.query(s, p as never),
        connect: async () => {
          const c = await admin.connect();
          return {
            query: async (s: string, p?: unknown[]) => { const r = await c.query(s, p as never); if (hook && CLAIM.test(s)) { const h = hook; hook = null; await h(); } return r; },
            release: () => c.release(),
          };
        },
      };
      const storage = new MemoryStorage();
      const fl = filelayer({ database: db as never, storage, publicUrl: 'http://app.test', signingSecret: 'put-complete-signing-secret-32-chars', resolveActor: () => actor });
      await fl.ready();
      const u = await fl.uploads.create({ actor, name: 'a.txt', size: GOOD.length, contentType: 'text/plain' }) as { id: string; put: { url: string; headers: Record<string, string> } };
      const put = (b: Uint8Array<ArrayBuffer>) => fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: b }));
      assert.equal((await put(GOOD)).status, 200);
      let late: Promise<Response> | undefined;
      hook = async () => { late = put(EVIL); await sleep(400); };
      await fl.uploads.complete(u.id, { actor });
      assert.ok(late, 'the PUT was sent while complete held its claim');
      const res = await late!;
      // The status first, from the text: a PUT let through answers 200 with no body, and json() would
      // fail on that before saying what happened.
      const text = await res.text();
      assert.equal(res.status, 409, `the PUT sent during the claim answered ${res.status} ${text}`);
      assert.equal((JSON.parse(text) as { error?: { code: string } }).error?.code, 'upload_closed');
      const key = (await admin.query<{ storage_key: string }>(`SELECT storage_key FROM filelayer.file_version`)).rows[0]!.storage_key;
      const bytes = new TextDecoder().decode(new Uint8Array(await new Response(await storage.read(key)).arrayBuffer()));
      assert.equal(bytes, 'GOOD-bytes-0123456789');
    });
  });
}
