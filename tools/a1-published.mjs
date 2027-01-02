/**
 * The filelayer release npm serves and the guides describe: its version, its
 * tag and the sha256 (first 16 hex) of the specification it was built from.
 * Moved here from tools/a1-spec.mjs on 2 January 2027, which re-exports them,
 * because a1-spec.mjs loads packages/a1's `yaml` when it is imported, and
 * check:try-demo, which needs only VERSION, runs in a CI job that installs
 * packages/core alone: importing a1-spec.mjs there failed the job. This file
 * imports nothing. Move all three together, once the release is on npm.
 */
export const VERSION = '1.0.0-alpha.6';
export const TAG = 'filelayer-v1.0.0-alpha.6';
export const PIN = '948b2716b2eab360';
