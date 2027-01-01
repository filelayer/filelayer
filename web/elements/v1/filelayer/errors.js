// The one error type. Its code is one of the spec's; its status, retry and fix come from the spec.
import { ERRORS } from "./generated/api.js";
export class FilelayerError extends Error {
    code;
    status;
    retry;
    fix;
    param;
    details;
    retryAfter;
    constructor(code, message, options = {}) {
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
    toJSON(requestId) {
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
