#!/usr/bin/env node
// npx filelayer <tool> [--name value ...]: the build tools from the command line. See build-tools/cli.ts.
import { ACCOUNT_TOOLS, parseArgs, render, run, USAGE } from './build-tools/cli.ts';
import { apiUrlOf, shownUrl } from './build-tools/account.ts';
import { serveMcp } from './build-tools/mcp.ts';

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
  process.stdout.write(USAGE);
  process.exitCode = argv.length === 0 ? 1 : 0;
} else if (argv[0] === 'mcp') {
  // An MCP server over stdio, for agents: the same tools, as mcp/build-tools.json lists them.
  serveMcp();
} else {
  const { tool, input } = parseArgs(argv);
  const json = input['json'] === true;
  delete input['json'];
  // The account commands say which API they talk to, on stderr so stdout stays JSON: a session for
  // one API makes keys another API refuses.
  if (tool && (Object.hasOwn(ACCOUNT_TOOLS, tool) || ['keys_create', 'login', 'logout'].includes(tool))) {
    try { process.stderr.write(`API: ${shownUrl(apiUrlOf({}))}\n`); } catch { /* run() reports a bad FILELAYER_API_URL */ }
  }
  run(tool, input).then(
    ({ output, ok }) => {
      process.stdout.write(render(tool, output, json));
      process.exitCode = ok ? 0 : 1;
    },
    (e: unknown) => {
      process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 2;
    },
  );
}
