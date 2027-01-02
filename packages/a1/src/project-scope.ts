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

export interface ProjectScopeOptions {
  /** Refuse a query or transaction outside run() instead of logging it and running it in one of its own. */
  strict?: boolean;
  log?: (message: string) => void;
}

/** Wraps a database for one project. Outside run(), a query is logged and runs in its own transaction with the project set; with strict, it is refused. */
export function projectScoped(database: Database, projectId: string, options: ProjectScopeOptions = {}): ProjectScopedDatabase {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(projectId)) throw new Error('filelayer: projectId is not a uuid');
  const log = options.log ?? ((m: string) => console.warn(m));
  // queue: transactions inside one request run one after another (N42). Two SAVEPOINTs open at
  // once on one connection would nest, and rolling back the first would undo the second.
  const current = new AsyncLocalStorage<{ tx: Queryable; savepoints: number; queue: Promise<unknown> }>();

  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    if (current.getStore()) return fn();
    return inTransaction(database, async (tx) => {
      await tx.query("SELECT set_config('filelayer.project', $1, true)", [projectId]);
      return current.run({ tx, savepoints: 0, queue: Promise.resolve() }, fn);
    });
  };

  const outside = (what: string) => {
    if (options.strict) throw new Error(`filelayer: ${what} outside a request's transaction (strict). Call it inside the handler or db.run().`);
    log(`[filelayer] ${what} ran outside a request's transaction; it ran in one of its own. Call it inside the handler or db.run().`);
  };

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
      const step = async (): Promise<T> => {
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
      };
      const mine = store.queue.then(step, step);
      store.queue = mine.catch(() => {});
      return mine;
    },
  };
}
