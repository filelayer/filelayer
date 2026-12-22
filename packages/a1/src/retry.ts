// Honouring a 429's Retry-After, in the one small place the server SDK (managed.ts) and the browser
// client (client.ts) both use, so they wait the same way. A 429 (rate_limited) is returned before
// the request is processed, so repeating the same request is safe -- it cannot double-apply -- and
// the service's Retry-After header says when. Browser-safe: no node imports.

/** Retries beyond the first attempt, so a request is sent at most RETRY_ATTEMPTS + 1 times. */
export const RETRY_ATTEMPTS = 4;
const DEFAULT_WAIT_MS = 1000;
/**
 * The whole time one request may spend waiting out 429s. The moment the next wait would take the
 * total past this, rate_limited is returned at once instead of waiting, so no request is ever held
 * longer than this -- four waits of up to 30 s each used to hold one for two minutes (N256).
 */
export const RETRY_BUDGET_MS = 10_000;
/** Added above Retry-After, so callers that were handed the same Retry-After do not all return together (N256). */
const JITTER_MS = 500;

/**
 * Milliseconds Retry-After asks for: either delta-seconds (RFC 9110) or an HTTP-date, floored at 0.
 * A missing or unparseable value falls back to a second. There is no ceiling here -- RETRY_BUDGET_MS
 * decides whether a long wait is worth taking -- so the value is honoured and never shortened.
 */
export function retryAfterMs(header: string | null | undefined, nowMs: number = Date.now()): number {
  if (header === null || header === undefined || header.trim() === '') return DEFAULT_WAIT_MS;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - nowMs;
  if (!Number.isFinite(ms)) return DEFAULT_WAIT_MS;
  return Math.max(0, ms);
}

/**
 * How long to wait before the next retry, or null to stop. Stops when the attempts are used up or
 * when waiting would take the request past its whole budget; otherwise the wait is Retry-After (never
 * less) plus a little jitter above it. One retry layer uses this -- the server SDK and the browser
 * client each do, the mounted handler forwards the 429 instead -- so a wait is never multiplied (N256).
 */
export function nextRetryWait(
  attempt: number,
  waitedMs: number,
  header: string | null | undefined,
  rnd: () => number = Math.random,
): number | null {
  if (attempt >= RETRY_ATTEMPTS) return null;
  const wait = retryAfterMs(header) + Math.floor(rnd() * JITTER_MS);
  if (waitedMs + wait > RETRY_BUDGET_MS) return null;
  return wait;
}

/** A sleep that rejects with the signal's reason if it aborts first, so a retry wait is interruptible. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
