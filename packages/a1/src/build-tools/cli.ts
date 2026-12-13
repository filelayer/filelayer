// npx filelayer <tool> [--name value ...]: the build tools from the command line, each printing its
// output as JSON. The same tools as the build MCP server, with the same inputs and outputs.
//   npx filelayer init --apply
//   npx filelayer check --baseUrl http://localhost:3000
//   npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.json --b-file b.json
//   npx filelayer explain_error not_found
//   npx filelayer example --task upload --framework next --auth clerk
import { readFileSync } from 'node:fs';
import { init, check, proveIsolation } from './index.ts';
import { DRY_RUN, DRY_RUN_CLI } from './init.ts';
import { ERRORS, type ErrorCode } from '../generated/api.ts';
import { EXAMPLES } from '../generated/examples.ts';

export const TOOLS = ['init', 'check', 'prove_isolation', 'explain_error', 'example'] as const;

export const USAGE = `Usage: npx filelayer <tool> [--name value ...]   (each tool prints JSON; init a summary, --json for all of it)

  init              write the setup files for this app (Next.js or Express); --apply to write them
  check             review the setup and probe the running app (--baseUrl http://localhost:3000)
  prove_isolation   two sessions in two workspaces: B must not reach A's file (--baseUrl; the
                    sessions from --a-file and --b-file, or FILELAYER_A_HEADERS and
                    FILELAYER_B_HEADERS, so cookies stay out of the shell's history; each as
                    JSON such as {"cookie":"..."} or as "Name: value" lines)
  explain_error     what an error code means and how to fix it
  example           the code for a task (--task setup|upload|list|share|publicAsset|deploy)

Example:
  npx filelayer init --mode selfHosted --apply
  npx filelayer check --baseUrl http://localhost:3000
`;
type Tool = (typeof TOOLS)[number];

/**
 * Request headers written one per line as "Name: value", as a browser's DevTools copies them. Null
 * unless every non-empty line is one. A repeated Cookie is joined with "; ", any other with ", ".
 */
export function headerLines(raw: string): Record<string, string> | null {
  const headers: Record<string, string> = {};
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  for (const line of lines) {
    const m = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+):[ \t]*(.*)$/.exec(line);
    if (!m) return null;
    const name = m[1]!.toLowerCase();
    headers[name] = headers[name] === undefined ? m[2]! : `${headers[name]}${name === 'cookie' ? '; ' : ', '}${m[2]!}`;
  }
  return headers;
}

/**
 * What the CLI prints. JSON for every tool, but init: its JSON carries every file in full (tens of
 * kilobytes, cut off by a terminal or an agent's tool output), so it prints a summary unless asked
 * for --json.
 */
export function render(tool: string | undefined, output: unknown, json: boolean): string {
  const out = output as { applied?: boolean; files?: Array<{ path: string; action: string }>; env?: string[]; next?: string[] };
  if (json || tool !== 'init' || !Array.isArray(out.files) || !Array.isArray(out.next)) return `${JSON.stringify(output, null, 2)}\n`;
  const lines = [
    `filelayer init: ${out.applied ? 'wrote' : out.files.length ? 'would write (nothing written yet)' : 'nothing to write'}`,
    ...out.files.map((f) => `  ${f.action === 'create' ? 'create' : 'modify'}  ${f.path}`),
    '',
    'Environment variables:',
    ...(out.env ?? []).map((e) => `  ${e}`),
    '',
    'Next:',
    ...out.next.map((n, i) => `  ${i + 1}. ${n === DRY_RUN ? DRY_RUN_CLI : n}`),
    '',
    'The files in full, with their diffs: npx filelayer init --json' + (out.applied ? '' : ' (add --apply to write them)'),
  ];
  return `${lines.join('\n')}\n`;
}

/** --name value pairs; a flag with no value is true; a value that starts with { or [ is JSON. */
export function parseArgs(argv: string[]): { tool: string | undefined; input: Record<string, unknown> } {
  const [tool, ...rest] = argv;
  const input: Record<string, unknown> = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!arg.startsWith('--')) {
      if (tool === 'explain_error' && input['code'] === undefined) input['code'] = arg;
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
    const next = rest[i + 1];
    const raw = inline ?? (next !== undefined && !next.startsWith('--') ? (i++, next) : undefined);
    // A session on the command line stays in the shell's history and in the process list. It is
    // dropped here, unread and unparsed, and run() refuses the call.
    if (tool === 'prove_isolation' && (name === 'a' || name === 'b')) {
      input[`${name}-in-argv`] = true;
      continue;
    }
    input[name] = raw === undefined ? true : raw === 'true' ? true : raw === 'false' ? false : /^[[{]/.test(raw) ? JSON.parse(raw) : raw;
  }
  return { tool, input };
}

export async function run(tool: string | undefined, input: Record<string, unknown>): Promise<{ output: unknown; ok: boolean }> {
  if (!tool || !(TOOLS as readonly string[]).includes(tool)) {
    return { output: { error: { code: 'invalid_argument', message: `Name a tool: ${TOOLS.join(', ')}.`, fix: 'Run npx filelayer init to start.' } }, ok: false };
  }
  switch (tool as Tool) {
    case 'init': {
      const out = init(input as Parameters<typeof init>[0], { cwd: process.cwd() });
      return { output: out, ok: true };
    }
    case 'check': {
      const out = await check(input as Parameters<typeof check>[0], { cwd: process.cwd(), env: process.env as Record<string, string> });
      return { output: out, ok: out.ok };
    }
    case 'prove_isolation': {
      // Sessions are credentials: from a file or the environment, never shown back, never in argv.
      for (const side of ['a', 'b'] as const) {
        if (input[`${side}-in-argv`]) {
          return { output: { error: { code: 'invalid_argument', message: `--${side} puts a session on the command line, where the shell's history and the process list keep it. It was not read.`, fix: `Write the headers, as JSON such as {"cookie":"..."}, to a file and pass --${side}-file, or set FILELAYER_${side.toUpperCase()}_HEADERS. Delete the file when done.` } }, ok: false };
        }
      }
      for (const side of ['a', 'b'] as const) {
        if (input[side] !== undefined) continue;
        const file = input[`${side}-file`];
        const env = process.env[`FILELAYER_${side.toUpperCase()}_HEADERS`];
        const raw = typeof file === 'string' ? readFileSync(file, 'utf8') : env;
        if (raw) {
          // Parse errors name the source, never its content: the content is a session.
          const source = typeof file === 'string' ? `--${side}-file` : `FILELAYER_${side.toUpperCase()}_HEADERS`;
          let parsed: unknown;
          try { parsed = JSON.parse(raw); } catch { parsed = headerLines(raw); }
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return { output: { error: { code: 'invalid_argument', message: `${source} is neither a JSON object of request headers nor header lines.`, fix: 'Write the headers as JSON, such as {"cookie":"..."}, or one per line as "Name: value", such as Cookie: ... or Authorization: Bearer ... (as DevTools copies them).' } }, ok: false };
          }
          const obj = parsed as Record<string, unknown>;
          input[side] = typeof obj['headers'] === 'object' && obj['headers'] !== null ? obj : { headers: obj };
        }
      }
      const session = (v: unknown) => typeof v === 'object' && v !== null && typeof (v as { headers?: unknown }).headers === 'object';
      if (!session(input['a']) || !session(input['b'])) return { output: { error: { code: 'invalid_argument', message: 'prove_isolation needs two sessions of signed-in users in two different workspaces.', fix: 'Sign up two users in two workspaces through the app. Put each one\'s request headers, as JSON such as {"cookie":"..."} or as "Name: value" lines, in a file you pass with --a-file and --b-file, or in FILELAYER_A_HEADERS and FILELAYER_B_HEADERS. Delete the files when done. How to copy them from the browser: docs/PROVE-ISOLATION.md in the package.' } }, ok: false };
      const out = await proveIsolation(input as unknown as Parameters<typeof proveIsolation>[0]);
      return { output: out, ok: out.passed };
    }
    case 'explain_error': {
      const code = String(input['code'] ?? '');
      if (!(code in ERRORS)) return { output: { error: { code: 'invalid_argument', message: `${code || 'No code'} is not a Filelayer error code.`, fix: `One of: ${Object.keys(ERRORS).join(', ')}.` } }, ok: false };
      const e = ERRORS[code as ErrorCode];
      return { output: { code, status: e.status, meaning: e.meaning, fix: e.fix, retry: e.retry }, ok: true };
    }
    case 'example': {
      const task = String(input['task'] ?? 'setup');
      const framework = String(input['framework'] ?? 'next');
      const auth = String(input['auth'] ?? 'custom');
      const byFramework = (EXAMPLES as Record<string, Record<string, Record<string, Array<{ path: string; code: string }>>>>)[task]?.[framework];
      const files = byFramework?.[auth] ?? byFramework?.['*'];
      if (!files) return { output: { error: { code: 'invalid_argument', message: `No example for ${task} with ${framework} and ${auth}.`, fix: `task: ${Object.keys(EXAMPLES).join(', ')}; framework: next or express; auth: clerk, authjs or custom.` } }, ok: false };
      return { output: { files }, ok: true };
    }
  }
}

