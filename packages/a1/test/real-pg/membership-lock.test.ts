// The membership row a request records, on a real PostgreSQL with several connections and a
// transaction per request (projectScoped). The shared cases are test/support/membership-lock.ts:
// request B of a user finishes while request A of the same user holds its transaction open after
// recording an unchanged role; and two first assertions at once leave the role of the one that ended
// last. That the second case met the other's insert is its own assertion (B still waiting at 300 ms).
import { test } from 'node:test';
import { membershipRecorded, membershipUnlocked } from '../support/membership-lock.ts';
import { APP_ROLE, ROUNDS, asDatabase, freshDatabase, pool, urlFor } from './support.ts';

for (let round = 1; round <= ROUNDS; round++) {
  test(`membership, round ${round}: an unchanged role locks nothing, and of two first assertions the last is recorded`, async () => {
    await freshDatabase('memlock', async ({ name, admin }) => {
      const app = pool(urlFor(name, APP_ROLE), 6);
      try {
        await membershipRecorded(asDatabase(admin), async () => asDatabase(app));
        await membershipUnlocked(asDatabase(admin), async () => asDatabase(app), `r${round}`);
      } finally { await app.end(); }
    });
  });
}
