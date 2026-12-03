// Every input is checked against the spec's own schemas before anything is read or written.
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { SCHEMAS } from './generated/schemas.ts';
import { FilelayerError } from './errors.ts';

type AjvLike = { compile(schema: object): ValidateFn; addSchema(schema: object, key: string): void };
type ValidateFn = ((value: unknown) => boolean) & { errors?: Array<{ instancePath: string; message?: string; params?: Record<string, unknown> }> | null };

const Ajv2020 = (Ajv2020Module as unknown as { default?: new (o: object) => AjvLike }).default ?? (Ajv2020Module as unknown as new (o: object) => AjvLike);
const addFormats = ((addFormatsModule as unknown as { default?: (a: AjvLike) => void }).default ?? addFormatsModule) as unknown as (a: AjvLike) => void;

const ajv = new Ajv2020({ strict: false, allErrors: false });
addFormats(ajv);
ajv.addSchema({ $id: 'filelayer', $defs: SCHEMAS.$defs }, 'filelayer');
const cache = new Map<string, ValidateFn>();

function compile(schema: object): ValidateFn {
  const key = JSON.stringify(schema);
  let v = cache.get(key);
  if (!v) {
    const rebased = JSON.parse(key.replaceAll('"#/$defs/', '"filelayer#/$defs/'));
    v = ajv.compile(rebased);
    cache.set(key, v);
  }
  return v;
}

/** Throws invalid_argument naming the first field at fault. `where` is the part: body, query, path, settings. */
export function checkPart(schema: object | null, value: unknown, where: string): void {
  if (!schema) return;
  const v = compile(schema);
  if (v(value)) return;
  const e = v.errors?.[0];
  const extra = e?.params?.['additionalProperty'];
  const missing = e?.params?.['missingProperty'];
  const path = (e?.instancePath ?? '').replace(/^\//, '').replaceAll('/', '.');
  const field = [where, path, extra ?? missing].filter((x) => x !== undefined && x !== '').join('.');
  const message = extra ? `${field} is not a known field.` : missing ? `${field} is required.` : `${field} ${e?.message ?? 'is not valid'}.`;
  throw new FilelayerError('invalid_argument', message, { param: field });
}

/** True when a value matches a schema (used by the tests and by the conformance battery). */
export function matches(schema: object, value: unknown): { ok: boolean; errors: string[] } {
  const v = compile(schema);
  const ok = v(value);
  return { ok, errors: ok ? [] : (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`) };
}
