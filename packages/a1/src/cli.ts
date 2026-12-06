#!/usr/bin/env node
// npx filelayer <tool> [--name value ...]: the build tools from the command line. See build-tools/cli.ts.
import { parseArgs, run, USAGE } from './build-tools/cli.ts';

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
  process.stdout.write(USAGE);
  process.exitCode = argv.length === 0 ? 1 : 0;
} else {
  const { tool, input } = parseArgs(argv);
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
}
