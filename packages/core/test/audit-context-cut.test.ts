/**
 * A REFUSAL'S AUDIT CONTEXT IS CUT AT 128 UTF-16 UNITS, NEVER INSIDE A CHARACTER.
 *
 * An unknown user or org, or an owner who is not a member, is recorded in the refusal's audit event with
 * its id cut to 128 units. Cutting with slice(0, 128) could split an emoji
 * that straddles the cut and leave half of it, a lone surrogate, in the
 * event, which the database refuses: up to 0.38.0 the refusal's event was
 * lost and the call answered 400 invalid_argument instead of 404 not_found.
 * The cut now drops that half.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from '../src/db.ts';
import { FilelayerError } from '../src/errors.ts';
import { Filelayer } from '../src/filelayer.ts';
import { MemoryStorage } from '../src/storage.ts';
import { clip } from '../src/argument-checks.ts';
import { bytes } from './helpers.ts';

// 127 units, then an emoji (two units): the cut at 128 falls between its halves.
const LONG = 'a'.repeat(127) + '\u{1F600}';
const UNKNOWN = 'b'.repeat(127) + '\u{1F600}';

describe('the audit context of a refusal', () => {
  it('keeps whole characters when the id is cut', async () => {
    assert.equal(clip(LONG), 'a'.repeat(127));
    assert.equal(clip('a'.repeat(126) + '\u{1F600}'), 'a'.repeat(126) + '\u{1F600}');
    assert.equal(clip('short'), 'short');

    const { db } = await createTestDb();
    const fl = new Filelayer(db, new MemoryStorage(), { baseUrl: 'http://x' });
    await fl.orgs.create('acme', { owner: 'alice' });
    const f = await fl.files.put(bytes('payroll'), { org: 'acme', owner: 'alice' });
    // A user who exists, as the owner of another org, and is not a member of acme.
    await fl.orgs.create('beta', { owner: LONG });

    for (const call of [
      () => fl.files.get(f.id, { as: UNKNOWN }),
      () => fl.files.put(bytes('x'), { org: 'acme', owner: LONG }),
    ]) {
      await assert.rejects(call, (e) => e instanceof FilelayerError && e.code === 'not_found');
    }
    // An unknown org: an empty page for files.list (since 0.37.0), not_found for orgs.audit.
    assert.deepEqual((await fl.files.list({ org: LONG, as: 'alice' } as never)).files, []);
    await assert.rejects(() => fl.orgs.audit(LONG, { as: 'alice' } as never), (e) => e instanceof FilelayerError && e.code === 'not_found');
    const { rows } = await db.query<{ context: unknown; reason: string }>(`SELECT context, reason FROM audit_event WHERE decision = 'deny'`);
    const text = JSON.stringify(rows.map((r) => r.context));
    assert.equal(rows.length, 4, 'each refusal has its event');
    assert.deepEqual(rows.map((r) => (r as { reason?: string }).reason).sort(), ['no_membership', 'unknown_actor', 'unknown_org', 'unknown_org']);
    assert.doesNotMatch(text, /\\ud83d|\\ude00/i, 'no half of the emoji in any event');
    assert.match(text, new RegExp(`"a{127}"`), 'the id is recorded, cut before the emoji');
  });
});
