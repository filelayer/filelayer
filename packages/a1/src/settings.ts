// The project's settings: the spec's defaults, then what the app declares, checked against the spec.
import { SETTING_DEFAULTS, type Duration, type Settings } from './generated/api.ts';
import { FilelayerError } from './errors.ts';
import { checkPart } from './validate.ts';

export type ResolvedSettings = { -readonly [K in keyof Required<Settings>]: Required<Settings>[K] };

export function resolveSettings(declared: Settings | undefined): ResolvedSettings {
  checkPart({ $ref: '#/$defs/__Settings' }, declared ?? {}, 'settings');
  const s = { ...SETTING_DEFAULTS, ...(declared ?? {}) } as ResolvedSettings;
  if (seconds(s.linkLifetimeDefault) > seconds(s.linkLifetimeMax)) {
    throw new FilelayerError('invalid_argument', 'linkLifetimeDefault is longer than linkLifetimeMax.', { param: 'settings.linkLifetimeDefault' });
  }
  return s;
}

const UNIT: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };

/** A Duration in seconds. */
export function seconds(d: Duration): number {
  if (typeof d === 'number') return d;
  const m = /^([1-9][0-9]{0,8})(s|m|h|d)$/.exec(d);
  if (!m) throw new FilelayerError('invalid_argument', `${JSON.stringify(d)} is not a duration.`);
  return Number(m[1]) * UNIT[m[2]!]!;
}
