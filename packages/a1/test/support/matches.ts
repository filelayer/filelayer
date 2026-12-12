// For the tests only: checks any value against any schema of the spec, compiling at run time.
import Ajv2020Module from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { SCHEMAS } from '../../src/generated/schemas.ts';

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

/** True when a value matches a schema (used by the tests and by the conformance battery). */
export function matches(schema: object, value: unknown): { ok: boolean; errors: string[] } {
  const v = compile(schema);
  const ok = v(value);
  return { ok, errors: ok ? [] : (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`) };
}
