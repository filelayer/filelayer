// Honouring a 429's Retry-After, in the one small place the server SDK (managed.ts) and the browser
// client (client.ts) both use, so they wait the same way. A 429 (rate_limited) is returned before
// the request is processed, so repeating the same request is safe -- it cannot double-apply -- and
// the service's Retry-After header says when. Browser-safe: no node imports.

/** Retries beyond the first attempt, so a request is sent at most RETRY_ATTEMPTS + 1 times. */
export const RETRY_ATTEMPTS = 4;
const DEFAULT_WAIT_MS = 1000;
const MAX_WAIT_MS = 30_000;

/**
 * Milliseconds to wait from a Retry-After header: either delta-seconds (RFC 9110) or an HTTP-date,
 * clamped to [0, MAX_WAIT_MS] so a hostile or mistaken value cannot hang a caller. A missing or
 * unparseable value falls back to a second.
 */
export function retryAfterMs(header: string | null | undefined, nowMs: number = Date.now()): number {
  if (header === null || header === undefined || header.trim() === '') return DEFAULT_WAIT_MS;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - nowMs;
  if (!Number.isFinite(ms)) return DEFAULT_WAIT_MS;
  return Math.max(0, Math.min(MAX_WAIT_MS, ms));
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
