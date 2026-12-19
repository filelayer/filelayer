// A time limit on the calls a request makes to the object store, so a store that stops answering
// cannot hold a request -- and, in Managed, the database connection it is using -- open without end
// (N250-A). Two limits together: each store call has its own ceiling, and all the store calls of one
// request share a whole budget. Server-only (the store adapter runs server side), so node imports are fine.
import { AsyncLocalStorage } from 'node:async_hooks';
import { FilelayerError } from './errors.ts';

/** The most one store call may take on its own. */
export const S3_CALL_TIMEOUT_MS = 10_000;
/** The most all the store calls of one request may take together; past it, the next is refused at once. */
export const S3_REQUEST_BUDGET_MS = 20_000;
/**
 * The budget a best-effort cleanup after a failure (abort an upload, delete a stray object) runs with,
 * as a FRESH budget of its own, so it still runs when the request's own budget is already spent -- it
 * is undoing the request's half-done work, and leaving it is an orphan a sweep must chase. Bounded so
 * the cleanup cannot itself hang forever.
 */
export const S3_CLEANUP_BUDGET_MS = 5_000;

const budget = new AsyncLocalStorage<{ deadline: number }>();

/**
 * Run fn with a fresh whole-request budget for its store calls. The request boundary (the mounted
 * handler) enters this; a background job or a direct call outside it has no budget, only the per-call
 * ceiling, so a long sweep is not cut mid-way.
 */
export function withS3Budget<T>(fn: () => Promise<T>, budgetMs: number = S3_REQUEST_BUDGET_MS): Promise<T> {
  return budget.run({ deadline: Date.now() + budgetMs }, fn);
}

/**
 * Run a best-effort cleanup with a fresh, short budget of its own, so a spent request budget does not
 * starve it. It replaces the budget in scope for the cleanup only; the request's budget is unchanged.
 */
export function withS3CleanupBudget<T>(fn: () => Promise<T>): Promise<T> {
  return withS3Budget(fn, S3_CLEANUP_BUDGET_MS);
}

/** Whether a whole-request store budget is in scope right now. For tests that the handler enters one. */
export function s3BudgetInScope(): boolean {
  return budget.getStore() !== undefined;
}

/**
 * How long the next store call may take: the per-call ceiling, but never past what is left of the
 * request's whole budget. Throws storage_unavailable (retryable) when the budget is already spent, so
 * the request gives up rather than start another call it has no time for. With no budget in scope
 * (a job, a direct call, a test), the per-call ceiling alone applies.
 */
export function s3CallTimeoutMs(): number {
  const b = budget.getStore();
  if (b === undefined) return S3_CALL_TIMEOUT_MS;
  const remaining = b.deadline - Date.now();
  if (remaining <= 0) throw new FilelayerError('storage_unavailable', 'Storage did not answer within the time budget for this request.');
  return Math.min(S3_CALL_TIMEOUT_MS, remaining);
}
