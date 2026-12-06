#!/usr/bin/env node
// npx filelayer <tool> [--name value ...]: the build tools from the command line. See build-tools/cli.ts.
import { parseArgs, run } from './build-tools/cli.ts';

const { tool, input } = parseArgs(process.argv.slice(2));
run(tool, input).then(
  ({ output, ok }) => {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    process.exitCode = ok ? 0 : 1;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  },
);
