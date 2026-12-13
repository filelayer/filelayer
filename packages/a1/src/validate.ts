// Every input is checked against the spec's own schemas before anything is read or written. The
// validators are generated from the spec at build time (src/generated/validators.js): no schema is
// compiled at run time, so the core runs where code generation is not allowed, such as Workers.
import { VALIDATORS } from './generated/validators.js';
import { FilelayerError } from './errors.ts';

export type InputKey = keyof typeof VALIDATORS;

/** Throws invalid_argument naming the first field at fault. `where` is the part: body, query, actor, settings. */
export function checkPart(key: InputKey, value: unknown, where: string): void {
  const v = VALIDATORS[key];
  if (v(value)) return;
  const e = v.errors?.[0];
  const extra = e?.params?.['additionalProperty'];
  const missing = e?.params?.['missingProperty'];
  const path = (e?.instancePath ?? '').replace(/^\//, '').replaceAll('/', '.');
  const field = [where, path, extra ?? missing].filter((x) => x !== undefined && x !== '').join('.');
  const message = extra ? `${field} is not a known field.` : missing ? `${field} is required.` : `${field} ${e?.message ?? 'is not valid'}.`;
  throw new FilelayerError('invalid_argument', message, { param: field });
}
