// '<package>/build': the build tools as functions. The CLI and the MCP build server call these.
export { init, type InitInput, type InitOutput } from './init.ts';
export { check, type CheckInput, type CheckOutput, type Finding } from './check.ts';
export { proveIsolation, type ProveInput, type ProveOutput, type Check } from './prove-isolation.ts';
