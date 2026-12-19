/**
 * TWO DIFFERENT EXTERNAL IDS MUST NEVER REACH ONE ACTOR.
 *
 * A lone (unpaired) surrogate is malformed UTF-16. Encoding it as UTF-8 for the
 * database writes U+FFFD in its place, so "x\udc00" arrives as the same bytes
 * as "x\ufffd". Up to 0.38.0 a user whose id the app built that way was the
 * other user: they could open and list that user's private files. An external
 * id (a user, an owner, an org, an `as`) holding a lone surrogate is now
 * `invalid_argument` (400), and the value is not echoed. U+FFFD itself is an
 * ordinary character and stays accepted.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../src/db.ts';
import { FilelayerError } from '../src/errors.ts';
import { Filelayer } from '../src/filelayer.ts';
import { MemoryStorage } from '../src/storage.ts';
import { bytes } from './helpers.ts';

const ALICE = 'x\ufffd';
const EVE = 'x\udc00';

async function refused(fn: () => unknown) {
  let err: unknown;
  try {
    await fn();
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof FilelayerError, `expected invalid_argument, got ${String(err)}`);
  assert.equal(err.code, 'invalid_argument', `got ${err.code} (${err.reason})`);
  assert.equal(err.status, 400);
  assert.doesNotMatch(`${err.message} ${err.reason ?? ''}`, /[\ud800-\udfff]/, 'the value is not echoed');
}

describe('an external id with a lone surrogate', () => {
  it('cannot be read as another user and open their private file', async () => {
    const { db } = await createTestDb();
    const fl = new Filelayer(db, new MemoryStorage(), { baseUrl: 'http://x' });
    await fl.orgs.create('acme', { owner: ALICE });
    const f = await fl.files.put(bytes('payroll'), { org: 'acme', owner: ALICE });

    await refused(() => fl.files.get(f.id, { as: EVE }));
    await refused(() => fl.files.list({ org: 'acme', as: EVE } as never));
    await refused(() => fl.files.put(bytes('x'), { org: 'acme', owner: EVE }));
    await refused(() => fl.orgs.create('acme\udc00', { owner: 'bob' }));
    await refused(() => fl.orgs.create('beta', { owner: EVE }));
    // The engine's own entry points, which take an external id without the facade in front.
    await refused(() => fl.createOrg('gamma\udc00'));
    await refused(() => fl.createActor(EVE));
    await refused(() => fl.orgs.setRole('acme', EVE, 'member', { as: ALICE }));
    // `as` is checked before the org is looked up: on an org that does not exist the answer is the
    // same invalid_argument, not a not_found that would tell the two cases apart.
    await refused(() => fl.orgs.audit('no-such-org', { as: EVE }));

    // The well-formed id still works, and nothing was written for the refused ones.
    assert.equal((await fl.files.get(f.id, { as: ALICE })).id, f.id);
    const { rows } = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM actor');
    assert.equal(rows[0]!.n, 2, 'alice and the system actor, nobody else');
  });

  it('the CHANGELOG queries find ids that were stored with U+FFFD', async () => {
    // What an upgraded database holds: before 0.38.1 a lone surrogate was
    // stored as U+FFFD. Here the rows are written with U+FFFD itself, which is
    // still accepted, and the two queries of the 0.38.1 entry must list them
    // and nothing else.
    const { db } = await createTestDb();
    const fl = new Filelayer(db, new MemoryStorage(), { baseUrl: 'http://x' });
    await fl.orgs.create('acme\ufffd', { owner: ALICE });
    await fl.orgs.create('plain', { owner: 'bob' });
    const actors = await db.query<{ external_id: string }>(
      'SELECT id, external_id FROM actor WHERE position(chr(65533) in external_id) > 0');
    const orgs = await db.query<{ external_id: string }>(
      'SELECT id, external_id FROM org   WHERE position(chr(65533) in external_id) > 0');
    assert.deepEqual(actors.rows.map((r) => r.external_id), [ALICE]);
    assert.deepEqual(orgs.rows.map((r) => r.external_id), ['acme\ufffd']);
  });
});
