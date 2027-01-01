// The one error type. Its code is one of the spec's; its status, retry and fix come from the spec.
import { ERRORS, type ErrorCode } from './generated/api.ts';

export interface ErrorOptions {
  param?: string;
  details?: Record<string, unknown>;
  /** Retry-After kept from a 429 the SDK forwards, so the mounted handler can set the header for the client it proxies for. Transport only: not part of the error body (N256). */
  retryAfter?: string;
  /**
   * An answer from a later version of the API (P4): its status, and the code this version does not know.
   * The error is then `internal` by code, with the answer's status, and retry as every code of that status
   * says, so a client branches on the status of a code it does not know.
   */
  status?: number;
  unknownCode?: string;
}

/**
 * Whether to retry an answer by its status alone. A 5xx is retried, as an unknown answer always was (a
 * proxy's error page, a 502 with no body). A 4xx is retried when every code with that status is, and
 * there is one: 429 is, 409 is not.
 */
export function retryForStatus(status: number): boolean {
  if (status >= 500) return true;
  const same = Object.values(ERRORS).filter((e) => e.status === status);
  return same.length > 0 && same.every((e) => e.retry);
}

export class FilelayerError extends Error {
  readonly code: ErrorCode;
  readonly status: number | null;
  readonly retry: boolean;
  readonly fix: string;
  readonly param: string | undefined;
  readonly details: Record<string, unknown>;
  readonly retryAfter: string | undefined;
  /** The code an answer carried that this version does not know (a later version added it). The status is the answer's. */
  readonly unknownCode: string | undefined;

  constructor(code: ErrorCode, message?: string, options: ErrorOptions = {}) {
    const e = ERRORS[code];
    super(message ?? e.meaning);
    this.name = 'FilelayerError';
    this.code = code;
    this.status = options.status ?? e.status;
    this.retry = options.status === undefined ? e.retry : retryForStatus(options.status);
    this.fix = e.fix;
    this.param = options.param;
    this.details = options.details ?? {};
    this.retryAfter = options.retryAfter;
    this.unknownCode = options.unknownCode;
  }

  /** The error body of the HTTP API. */
  toJSON(requestId?: string): { error: Record<string, unknown> } {
    return {
      error: {
        // A code from a later version goes on as it came, so the client the mounted handler answers
        // applies the same rule (P4) with the same status, instead of reading internal.
        code: this.unknownCode ?? this.code,
        message: this.message,
        ...(this.param ? { param: this.param } : {}),
        ...(Object.keys(this.details).length ? { details: this.details } : {}),
        fix: this.fix,
        ...(requestId ? { requestId } : {}),
      },
    };
  }
}
