// B3 on a real PostgreSQL with several connections, each request in its own transaction
// (projectScoped, as Managed runs it). The shared case is test/support/idempotency-in-tx.ts: the
// winner commits, the loser's first lookup is answered with no rows, and the loser must then meet
// the winner's row at the unique index and answer as a retry, not with 23505 or 25P02. That the
// window was made is the helper's own assertion on how many lookups it hid.
import { test } from 'node:test';
import { idempotencyInRequestTransaction } from '../support/idempotency-in-tx.ts';
import { APP_ROLE, ROUNDS, asDatabase, freshDatabase, pool, urlFor } from './support.ts';

for (let round = 1; round <= ROUNDS; round++) {
  test(`B3, round ${round}: a call that meets the winner's row inside its request transaction answers as a retry`, async () => {
    await freshDatabase('b3', async ({ name, admin }) => {
      const app = pool(urlFor(name, APP_ROLE), 8);
      try {
        await idempotencyInRequestTransaction(asDatabase(admin), async () => asDatabase(app));
      } finally { await app.end(); }
    });
  });
}
