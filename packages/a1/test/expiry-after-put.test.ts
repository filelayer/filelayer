// The suite's run of test/support/expiry-after-put.ts, on PGlite (one connection). The same function runs
// against a real Postgres with a pg Pool outside the suite, which has no pg.
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { expiryAfterPut } from './support/expiry-after-put.ts';
test('PR 102: a PUT committed before the expiry step locks its session leaves no bytes after the step', async () => {
  const db = new PGlite();
  for (const r of ['filelayer_app', 'filelayer_maintenance']) await db.exec(`CREATE ROLE ${r} NOLOGIN`);
  try {
    await expiryAfterPut(db as never, async () => { await db.exec('SET ROLE filelayer_app'); return db as never; });
  } finally { await db.close(); }
});
