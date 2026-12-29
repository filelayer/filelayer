// The membership a request records: an unchanged role writes nothing and, on Postgres, locks nothing.
// The lock itself needs several connections and is checked against a real Postgres by the same
// support file (membershipUnlocked); here, on PGlite, what each assertion records.
import { test, after } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { membershipRecorded } from './support/membership-lock.ts';

const opened: PGlite[] = [];
after(async () => { for (const db of opened) await db.close(); });

test('the membership a request records: same role writes nothing, a new role is written, a null role removes it', async () => {
  const db = new PGlite();
  opened.push(db);
  await db.exec('CREATE ROLE filelayer_app NOLOGIN; CREATE ROLE filelayer_maintenance NOLOGIN;');
  try {
    await membershipRecorded(db, async () => { await db.exec('SET ROLE filelayer_app'); return db; });
  } finally { await db.exec('RESET ROLE'); }
});
