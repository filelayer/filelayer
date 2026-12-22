// The one error type. Its code is one of the spec's; its status, retry and fix come from the spec.
import { ERRORS, type ErrorCode } from './generated/api.ts';

export interface ErrorOptions {
  param?: string;
  details?: Record<string, unknown>;
  /** Retry-After kept from a 429 the SDK forwards, so the mounted handler can set the header for the client it proxies for. Transport only: not part of the error body (N256). */
  retryAfter?: string;
}

export class FilelayerError extends Error {
  readonly code: ErrorCode;
  readonly status: number | null;
  readonly retry: boolean;
  readonly fix: string;
  readonly param: string | undefined;
  readonly details: Record<string, unknown>;
  readonly retryAfter: string | undefined;

  constructor(code: ErrorCode, message?: string, options: ErrorOptions = {}) {
    const e = ERRORS[code];
    super(message ?? e.meaning);
    this.name = 'FilelayerError';
    this.code = code;
    this.status = e.status;
    this.retry = e.retry;
    this.fix = e.fix;
    this.param = options.param;
    this.details = options.details ?? {};
    this.retryAfter = options.retryAfter;
  }

  /** The error body of the HTTP API. */
  toJSON(requestId?: string): { error: Record<string, unknown> } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.param ? { param: this.param } : {}),
        ...(Object.keys(this.details).length ? { details: this.details } : {}),
        fix: this.fix,
        ...(requestId ? { requestId } : {}),
      },
    };
  }
}
