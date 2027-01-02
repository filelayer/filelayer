// A time limit on the calls a request makes to the object store, so a store that stops answering
// cannot hold a request -- and, in Managed, the database connection it is using -- open without end
// (N250-A). Two limits together: each store call has its own ceiling, and all the store calls of one
// request share a whole budget. The budget counts ONLY the time spent inside store calls, not the
// wall clock since the request began, so a slow database does not spend it and blame the store (N285).
// Server-only (the store adapter runs server side), so node imports are fine.
import { AsyncLocalStorage } from 'node:async_hooks';
import { FilelayerError } from './errors.ts';

/** The most an ordinary store call may take on its own. */
export const S3_CALL_TIMEOUT_MS = 10_000;
/** The most all the store calls of one request may take together; past it, the next is refused at once. */
export const S3_REQUEST_BUDGET_MS = 20_000;
/**
 * Completing a multipart upload is not an ordinary call: the store assembles the parts, which can
 * take far longer than ten seconds for a big one. So completing has a larger ceiling of its own, and
 * a request still holds it to what is left of its whole budget: through the mounted handler that is
 * the rest of the twenty seconds, self-hosted and Managed alike. The two minutes apply only where no
 * budget is in scope, a call from the app's own server code. Completing is idempotent, so repeating
 * is safe (N286).
 */
export const S3_COMPLETE_TIMEOUT_MS = 120_000;
/**
 * The budget a best-effort cleanup after a failure (abort an upload, delete a stray object) runs with,
 * as a FRESH budget of its own, so it still runs when the request's own budget is already spent -- it
 * is undoing the request's half-done work, and leaving it is an orphan a sweep must chase. Bounded so
 * the cleanup cannot itself hang forever.
 */
export const S3_CLEANUP_BUDGET_MS = 5_000;

// `used` grows as each store call finishes; `cap` is the whole-request budget. Time outside store
// calls (a slow database, the BEGIN wait) is never added, so only store slowness spends the budget.
const budget = new AsyncLocalStorage<{ used: number; cap: number }>();

/**
 * Run fn with a fresh whole-request budget for its store calls. The request boundary (the mounted
 * handler) enters this; a background job or a direct call outside it has no budget, only the per-call
 * ceiling, so a long sweep is not cut mid-way.
 */
export function withS3Budget<T>(fn: () => Promise<T>, budgetMs: number = S3_REQUEST_BUDGET_MS): Promise<T> {
  return budget.run({ used: 0, cap: budgetMs }, fn);
}

/**
 * Run a best-effort cleanup with a fresh, short budget of its own, so a spent request budget does not
 * starve it. It replaces the budget in scope for the cleanup only; the request's budget is unchanged.
 */
export function withS3CleanupBudget<T>(fn: () => Promise<T>): Promise<T> {
  return withS3Budget(fn, S3_CLEANUP_BUDGET_MS);
}

/**
 * How long the next store call may take: its own ceiling (perCallMs), but never past what is left of
 * the request's whole budget. Throws storage_unavailable (retryable) when the budget is already spent,
 * so the request gives up rather than start a call it has no time for. With no budget in scope (a job,
 * a direct call, a test), the ceiling alone applies.
 */
export function s3CallTimeoutMs(perCallMs: number = S3_CALL_TIMEOUT_MS): number {
  const b = budget.getStore();
  if (b === undefined) return perCallMs;
  const remaining = b.cap - b.used;
  if (remaining <= 0) throw new FilelayerError('storage_unavailable', 'Storage did not answer within the time budget for this request.');
  return Math.min(perCallMs, remaining);
}

/** Add the time a store call took to the request's budget. Only store time is ever added (N285). */
export function addS3Used(ms: number): void {
  const b = budget.getStore();
  if (b !== undefined) b.used += ms;
}

/** Whether a whole-request store budget is in scope right now. For tests that the handler enters one. */
export function s3BudgetInScope(): boolean {
  return budget.getStore() !== undefined;
}

/** What is left of the store budget right now, or null when none is in scope. For tests. */
export function s3BudgetRemainingMs(): number | null {
  const b = budget.getStore();
  return b === undefined ? null : b.cap - b.used;
}
