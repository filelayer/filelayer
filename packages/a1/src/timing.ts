// Server-Timing for every answer of the handler but an error (N337) and a link's (N313): total time, and the time and
// number of database queries the request made. It measures the core's own work; it never carries request data.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Database } from './db.ts';
import type { Queryable } from './schema.ts';

export interface RequestTiming {
  started: number;
  queries: number;
  dbMs: number;
}

export const timing = new AsyncLocalStorage<RequestTiming>();

function counted<T extends Queryable>(q: T): T {
  return new Proxy(q, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop === 'query' && typeof value === 'function') {
        return async (...args: unknown[]) => {
          const t = timing.getStore();
          const at = performance.now();
          try {
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          } finally {
            if (t) {
              t.queries += 1;
              t.dbMs += performance.now() - at;
            }
          }
        };
      }
      if (prop === 'transaction' && typeof value === 'function') {
        return (fn: (tx: Queryable) => Promise<unknown>) => (value as (f: typeof fn) => Promise<unknown>).call(target, (tx: Queryable) => fn(counted(tx)));
      }
      if (prop === 'connect' && typeof value === 'function') {
        return async () => counted(await (value as () => Promise<Queryable>).call(target));
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** The database, with every query counted against the request that made it. */
export const instrument = (db: Database): Database => counted(db);

export function serverTiming(t: RequestTiming): string {
  const total = performance.now() - t.started;
  return `total;dur=${total.toFixed(1)}, db;dur=${t.dbMs.toFixed(1)};desc="${t.queries} queries"`;
}
