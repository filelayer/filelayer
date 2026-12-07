// Managed runs each request as one transaction that sets its project first (M1). Row security
// then shows that transaction only the project's rows, whatever the code asks for. The setting is
// local to the transaction (set_config(..., true)), so it never outlives it on a pooled connection;
// a session-wide SET is never used.
import { AsyncLocalStorage } from 'node:async_hooks';
import { inTransaction, type Database } from './db.ts';
import type { Queryable } from './schema.ts';

export interface ProjectScopedDatabase extends Database {
  readonly projectId: string;
  /** Runs fn in one transaction with the project set. Nested calls join the outer one. */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/** Wraps a database for one project. Queries outside run() are logged and still run with the project set. */
export function projectScoped(database: Database, projectId: string, log: (message: string) => void = (m) => console.warn(m)): ProjectScopedDatabase {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(projectId)) throw new Error('filelayer: projectId is not a uuid');
  const current = new AsyncLocalStorage<{ tx: Queryable; savepoints: number }>();

  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    if (current.getStore()) return fn();
    return inTransaction(database, async (tx) => {
      await tx.query("SELECT set_config('filelayer.project', $1, true)", [projectId]);
      return current.run({ tx, savepoints: 0 }, fn);
    });
  };

  const outside = (what: string) => log(`[filelayer] ${what} ran outside a request's transaction; it ran in one of its own. Call it inside the handler or db.run().`);

  return {
    projectId,
    run,
    async query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }> {
      const store = current.getStore();
      if (store) return store.tx.query<R>(sql, params);
      outside('a query');
      return run(() => current.getStore()!.tx.query<R>(sql, params));
    },
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const store = current.getStore();
      if (!store) {
        outside('a transaction');
        return run(() => this.transaction!(fn));
      }
      const name = `filelayer_sp_${++store.savepoints}`;
      await store.tx.query(`SAVEPOINT ${name}`);
      try {
        const out = await fn(store.tx);
        await store.tx.query(`RELEASE SAVEPOINT ${name}`);
        return out;
      } catch (e) {
        await store.tx.query(`ROLLBACK TO SAVEPOINT ${name}`).catch(() => {});
        throw e;
      }
    },
  };
}
