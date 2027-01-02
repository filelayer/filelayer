// One interface over a pg Pool, a pg Client and PGlite, with transactions on all three.
import type { Queryable } from './schema.ts';

interface PgClient extends Queryable { release(): void }
interface PgPool extends Queryable { connect(): Promise<PgClient> }
interface PGliteLike extends Queryable { transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> }

export type Database = Queryable & Partial<PgPool> & Partial<PGliteLike>;

export async function inTransaction<T>(db: Database, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  if (typeof db.transaction === 'function') return db.transaction(fn);
  if (typeof db.connect === 'function') {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  // A single client: BEGIN and COMMIT on it.
  await db.query('BEGIN');
  try {
    const out = await fn(db);
    await db.query('COMMIT');
    return out;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  }
}
