// D209 on a real PostgreSQL with a pool: a member's shares.link crossing files.setAccess making the file
// private, an access read that went stale, and a call that holds the file's row lock. The cases are
// test/support/private-link-race.ts, which the suite runs on PGlite one transaction at a time; here the
// calls are on different connections and only the row lock orders them. Each case asserts on its own
// that the crossing happened (the held link insert, the waiter it sees).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { heldLockRace, privateLinkRace, staleAccessRace } from '../support/private-link-race.ts';
import { ROUNDS, asDatabase, freshDatabase } from './support.ts';

for (let round = 1; round <= ROUNDS; round++) {
  test(`D209, round ${round}: a link that crosses setAccess is revoked or refused, a stale read and a held lock are ordered`, async () => {
    await freshDatabase('d209', async ({ admin }) => {
      const db = asDatabase(admin);
      assert.ok(['revoked', 'refused'].includes(await privateLinkRace(db)));
      await staleAccessRace(db);
      await heldLockRace(db as never);
    });
  });
}
