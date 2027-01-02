/**
 * The real-PostgreSQL probe reports a reason for any rejection, including one
 * that is not an Error. A connection attempt rejected with `undefined` once,
 * and the probe's `(e as Error).message` threw instead of reporting, which
 * failed a suite file that should have skipped.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasonFrom } from './real-postgres.ts';

test('reasonFrom gives a reason for an Error, undefined, a string and an object', () => {
  assert.equal(reasonFrom(new Error('ECONNREFUSED 127.0.0.1:5432')), 'ECONNREFUSED 127.0.0.1:5432');
  assert.equal(reasonFrom(undefined), 'the attempt failed without saying why');
  assert.equal(reasonFrom('boom'), 'boom');
  assert.equal(reasonFrom(null), 'null');
  assert.equal(typeof reasonFrom({ code: 'X' }), 'string');
});
