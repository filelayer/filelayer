#!/usr/bin/env node
// npx filelayer <tool> [--name value ...]: the build tools from the command line. See build-tools/cli.ts.
import { ACCOUNT_TOOLS, parseArgs, render, run, toolHelp, unknownFlag, USAGE } from './build-tools/cli.ts';
import { apiUrlOf, shownUrl } from './build-tools/account.ts';
import { serveMcp } from './build-tools/mcp.ts';
import { runDashboard } from './build-tools/dashboard.ts';

const argv = process.argv.slice(2);
if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
  process.stdout.write(USAGE);
  process.exitCode = argv.length === 0 ? 1 : 0;
} else if (argv[0] === 'mcp') {
  // An MCP server over stdio, for agents: the same tools, as mcp/build-tools.json lists them.
  serveMcp();
} else if (argv[0] === 'dashboard' && !argv.includes('--help') && !argv.includes('-h')) {
  // A read-only page of the Managed account on 127.0.0.1, with this CLI's session. CLI only: it is a
  // process that stays up, not a tool (build-tools/dashboard.ts says why each guard is there).
  const { input } = parseArgs(argv);
  runDashboard(input).then((code) => { process.exitCode = code; }, (e: unknown) => { process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 2; });
} else if (argv.includes('--help') || argv.includes('-h')) {
  // npx filelayer keys create --help: that tool's help, and nothing runs or goes out (06, 28 Dec 2026).
  const { tool } = parseArgs(argv.filter((a) => a !== '--help' && a !== '-h'));
  const help = tool ? toolHelp(tool) : null;
  process.stdout.write(help ?? USAGE);
} else {
  const { tool, input, stray } = parseArgs(argv);
  const json = input['json'] === true;
  const refused = tool ? unknownFlag(tool, input, stray) : null;
  delete input['json'];
  if (refused) {
    process.stdout.write(render(tool, refused.output, json));
    process.exitCode = 1;
  } else {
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
}
