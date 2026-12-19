// Every input is checked against the spec's own schemas before anything is read or written. The
// validators are generated from the spec at build time (src/generated/validators.js): no schema is
// compiled at run time, so the core runs where code generation is not allowed, such as Workers.
import { VALIDATORS } from './generated/validators.js';
import { FilelayerError } from './errors.ts';

export type InputKey = keyof typeof VALIDATORS;

const LONE_SURROGATE = /\p{Cs}/u;

/**
 * True if `s` holds an unpaired (lone) surrogate: malformed UTF-16 that the AppId pattern lets
 * through (a surrogate is not a control character), yet that would make encodeURIComponent throw,
 * break JSON and storage, and -- the reason it is rejected -- can fold two different ids into one:
 * each lone surrogate is stored as U+FFFD, so two users became one user, private files included, and
 * two workspaces one workspace, whose members saw each other's workspace files. A whole emoji
 * is a surrogate pair, a single code point under the /u flag, and does not match.
 */
export function hasLoneSurrogate(s: string): boolean {
  return LONE_SURROGATE.test(s);
}

/** The dotted path of the first string under `value` that holds a lone surrogate, or undefined. */
function loneSurrogateAt(value: unknown, prefix = ''): string | undefined {
  if (typeof value === 'string') return hasLoneSurrogate(value) ? prefix : undefined;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const at = loneSurrogateAt(value[i], prefix ? `${prefix}.${i}` : String(i));
      if (at !== undefined) return at;
    }
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const here = prefix ? `${prefix}.${k}` : k;
      // The key itself, not only the value: a lone surrogate in a metadata key is encoded on the way
      // to the store and throws there, which the schema (a pattern on values) cannot see (N259).
      if (hasLoneSurrogate(k)) return here;
      const at = loneSurrogateAt(v, here);
      if (at !== undefined) return at;
    }
  }
  return undefined;
}

/** Throws invalid_argument naming the first field at fault. `where` is the part: body, query, actor, settings. */
export function checkPart(key: InputKey, value: unknown, where: string): void {
  const v = VALIDATORS[key];
  if (v(value)) {
    // The schema passed, but its string patterns cannot see a lone surrogate (it is not a control
    // character). Reject it here, in the one check every operation runs, so the value is never
    // stored, sent or encoded, and the field is named without the value.
    const bad = loneSurrogateAt(value);
    if (bad !== undefined) {
      const field = [where, bad].filter((x) => x !== '').join('.');
      throw new FilelayerError('invalid_argument', `${field} is not well-formed text: it contains an unpaired surrogate.`, { param: field });
    }
    return;
  }
  const e = v.errors?.[0];
  const extra = e?.params?.['additionalProperty'];
  const missing = e?.params?.['missingProperty'];
  const path = (e?.instancePath ?? '').replace(/^\//, '').replaceAll('/', '.');
  const field = [where, path, extra ?? missing].filter((x) => x !== undefined && x !== '').join('.');
  const message = extra ? `${field} is not a known field.` : missing ? `${field} is required.` : `${field} ${e?.message ?? 'is not valid'}.`;
  throw new FilelayerError('invalid_argument', message, { param: field });
}
