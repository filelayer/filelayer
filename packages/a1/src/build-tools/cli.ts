// npx filelayer <tool> [--name value ...]: the build tools from the command line, each printing its
// output as JSON. The same tools as the build MCP server, with the same inputs and outputs.
//   npx filelayer init --apply
//   npx filelayer check --baseUrl http://localhost:3000
//   npx filelayer prove_isolation --baseUrl http://localhost:3000 --a-file a.json --b-file b.json
//   npx filelayer explain_error not_found
//   npx filelayer example --task upload --framework next --auth clerk
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { init, check, proveIsolation } from './index.ts';
import { remoteOrigin } from './prove-isolation.ts';
import { accountTool, apiUrlOf, createKeyInto, shownUrl, projectIdOrOnly, credentialsPath, login, logout, provisionManaged, readCredentials, requireRegion, type AccountOptions } from './account.ts';
import { diagnose, lookupRequest } from './diagnose.ts';
import { exportData, ExportFailure, sourcesFromEnvironment, type ExportInput } from './export.ts';
import { FilelayerError } from '../errors.ts';
import { DRY_RUN, DRY_RUN_CLI, DRY_RUN_KEYED, DRY_RUN_KEYED_CLI, DRY_RUN_MANAGED, DRY_RUN_MANAGED_CLI } from './init.ts';
import { ERRORS, ROUTES, type ErrorCode, type OperationName } from '../generated/api.ts';
import { EXAMPLES } from '../generated/examples.ts';

const BUILD = ['init', 'check', 'prove_isolation', 'explain_error', 'example', 'login', 'logout', 'keys_create', 'diagnose', 'export'] as const;

/** projects.create is projects_create, auth.revokeSession is revoke_session (the generator's toolName). */
export function toolName(op: string): string {
  return op.replace(/^auth\./, '').replace('.', '_').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/** Every account operation as a tool, as in mcp/build-tools.json; a build tool of the same name wins. */
export const ACCOUNT_TOOLS: Record<string, OperationName> = Object.fromEntries(
  (Object.keys(ROUTES) as OperationName[]).filter((op) => ROUTES[op].credential === 'accountToken').map((op) => [toolName(op), op] as const).filter(([t]) => !(BUILD as readonly string[]).includes(t)),
);

export const TOOLS: readonly string[] = [...BUILD, ...Object.keys(ACCOUNT_TOOLS)];

/** The commands of the CLI: the tools, and mcp, which serves them to an agent over stdio. */
export const COMMANDS: readonly string[] = [...TOOLS, 'mcp', 'dashboard'];

/** A Filelayer project key or account token anywhere in a text. */
const FILELAYER_SECRET = /fl_(?:acct|live|test)_[0-9A-Za-z]/;

/** This package's version, for the export manifest; null when it cannot be read, never a made-up one. */
function packageVersion(): string | null {
  try { const v = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version; return typeof v === 'string' ? v : null; } catch { return null; }
}

/** The field a bare word fills: npx filelayer keys revoke key_... */
const POSITIONAL: Record<string, string> = { explain_error: 'code', projects_create: 'name', keys_create: 'projectId', keys_list: 'projectId', keys_revoke: 'keyId', revoke_session: 'sessionId', account_set_spend_limit: 'cents', diagnose: 'code' };

export const USAGE = `Usage: npx filelayer <tool> [--name value ...]   (each tool prints JSON; init a summary, --json for all of it)

  init              write the setup files for this app (Next.js or Express); --apply to write them.
                    Managed: --managed --apply --region eu (or us) also creates the project and its key
  check             review the setup and probe the running app (--baseUrl http://localhost:3000)
  export            self-hosted: each ready file's current version, its access, links (no secrets) and the audit trail, with sha256 (--out dir, --disk dir, --includeTrashed)
  prove_isolation   two sessions in two workspaces: B must not reach A's file (--baseUrl; the
                    sessions from --a-file and --b-file, or FILELAYER_A_HEADERS and
                    FILELAYER_B_HEADERS, so cookies stay out of the shell's history; each as
                    JSON such as {"cookie":"..."} or as "Name: value" lines)
  explain_error     what an error code means and how to fix it
  example           the code for a task (--task setup|upload|list|share|publicAsset|deploy)
  login             Managed: sign in or sign up. Opens nothing by itself: shows a page and a code
                    to confirm in the browser, then keeps the session in
                    ~/.config/filelayer/credentials (readable by you only). Never prints it.
  logout            Managed: end the session here and at the API
  projects create   Managed: a project (--name and --region eu or us; a test project unless
                    --environment live)
  projects list     Managed: the account's projects
  keys create <projectId>  Managed: a key for a project, written to .env (FILELAYER_API_KEY), never
                    shown. Without the id: the account's only project, if it has one
  keys list <projectId>    Managed: a project's keys, without the keys (the same default)
  keys revoke <keyId>      Managed: revoke a key (refused from its next request)
  account plan      Managed: the plan, its limits and this period's use
  account set_spend_limit  Managed, Pro: the most a period may cost, in cents
  sessions          Managed: where this account is signed in; revoke session ses_... ends one
  diagnose          why a call failed: the error's fix and what in this setup causes it
  dashboard         Managed: a read-only page of the plan, its use, the projects, their keys
                    (never the whole key) and the sessions, on 127.0.0.1 with this session.
                    Prints a link that works once; --port to choose the port
  mcp               serve these tools to an agent over stdio (MCP): npx -y filelayer mcp

Example:
  npx filelayer init --mode selfHosted --apply
  npx filelayer check --baseUrl http://localhost:3000
`;
type Tool = (typeof BUILD)[number];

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
    ...out.next.map((n, i) => `  ${i + 1}. ${({ [DRY_RUN]: DRY_RUN_CLI, [DRY_RUN_MANAGED]: DRY_RUN_MANAGED_CLI, [DRY_RUN_KEYED]: DRY_RUN_KEYED_CLI } as Record<string, string>)[n] ?? n}`),
    '',
    'The files in full, with their diffs: npx filelayer init --json' + (out.applied ? '' : ' (add --apply to write them)'),
  ];
  return `${lines.join('\n')}\n`;
}

/** --name value pairs; a flag with no value is true; a value that starts with { or [ is JSON. */
export function parseArgs(argv: string[]): { tool: string | undefined; input: Record<string, unknown>; stray: string[] } {
  // Two words name one tool: projects create is projects_create.
  const joined = argv.length > 1 ? `${argv[0]}_${argv[1]}` : '';
  const [tool, ...rest] = TOOLS.includes(joined) ? [joined, ...argv.slice(2)] : argv;
  const input: Record<string, unknown> = {};
  // A word that is neither a flag, a flag's value nor the tool's one positional field.
  const stray: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!arg.startsWith('--')) {
      const field = tool && Object.hasOwn(POSITIONAL, tool) ? POSITIONAL[tool] : undefined;
      if (field && input[field] === undefined) input[field] = arg;
      else stray.push(arg);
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
  return { tool, input, stray };
}

interface Flag { name: string; about: string }

/** The CLI's own flags: what each does, for --help. */
const CLI_FLAGS: Record<string, string> = {
  json: 'print the whole answer as JSON',
  'a-file': "a file with session A's request headers, as JSON or \"Name: value\" lines",
  'b-file': "a file with session B's request headers, as JSON or \"Name: value\" lines",
};

/**
 * export is CLI only (D167), so it is not in mcp/build-tools.json, and it writes every user's data to disk: a
 * mistyped --outt wrote it to ./filelayer-export, a mistyped --dsk read the S3_* bucket instead (06, 08). Its
 * flags are listed here, from ExportInput.
 */
// One entry per field of ExportInput, checked by the compiler: a field added there and not here, or a
// flag here that export does not read, fails typecheck (06, N5).
const EXPORT_FLAGS = {
  out: 'the folder to write; it must not exist yet, or be empty (default ./filelayer-export)',
  disk: 'the bucket is a folder (disk()) at this path, instead of the S3_* variables',
  includeTrashed: 'also export the files in the trash',
} satisfies Record<keyof ExportInput, string>;
const EXPORT_TOOL = {
  description: "Self-hosted: writes each ready file's current version, its access, its share links (without secrets) and the audit trail to a new folder, with the sha256 of every file. Read only.",
  flags: Object.entries(EXPORT_FLAGS).map(([name, about]) => ({ name, about })),
};

/** What a flag does: its description, or else the values it takes and its default. */
function aboutOf(schema: Record<string, unknown>): string {
  const values = Array.isArray(schema['enum']) ? `one of ${(schema['enum'] as unknown[]).join(', ')}` : null;
  if (typeof schema['description'] === 'string') return values ? `${values}. ${schema['description']}` : schema['description'];
  const parts: string[] = [];
  if (values) parts.push(values);
  else if (typeof schema['type'] === 'string') parts.push(schema['type'] === 'boolean' ? 'on or off' : schema['type'] === 'object' ? 'JSON' : `a ${schema['type']}`);
  if (schema['default'] !== undefined) parts.push(`default ${String(schema['default'])}`);
  return parts.join(', ');
}

/** The flags each tool takes, from mcp/build-tools.json (generated from the spec), plus the CLI's own. */
function flagsOf(tool: string): { description: string; flags: Flag[] } | null {
  const own = (names: string[]): Flag[] => names.map((n) => ({ name: n, about: CLI_FLAGS[n]! }));
  if (tool === 'export') return { description: EXPORT_TOOL.description, flags: [...EXPORT_TOOL.flags, ...own(['json'])] };
  const file = JSON.parse(readFileSync(new URL('../../mcp/build-tools.json', import.meta.url), 'utf8')) as { tools: Array<{ name: string; description: string; inputSchema: { properties?: Record<string, Record<string, unknown>> } }> };
  const t = file.tools.find((x) => x.name === tool);
  if (!t) return null;
  // prove_isolation reads its sessions from --a-file and --b-file on the command line (never --a or --b).
  const fromSchema = Object.entries(t.inputSchema.properties ?? {}).filter(([f]) => !(tool === 'prove_isolation' && (f === 'a' || f === 'b'))).map(([name, schema]) => ({ name, about: aboutOf(schema) }));
  return { description: t.description, flags: [...fromSchema, ...own(tool === 'prove_isolation' ? ['a-file', 'b-file', 'json'] : ['json'])] };
}

/** How the tool is typed: keys create and the account tools as two words, the others as their name. */
function commandOf(tool: string): string {
  return tool === 'keys_create' || Object.hasOwn(ACCOUNT_TOOLS, tool) ? tool.replace('_', ' ') : tool;
}

function near(a: string, b: string): boolean {
  const x = a.toLowerCase(), y = b.toLowerCase();
  if (x.startsWith(y) || y.startsWith(x)) return true;
  // Edit distance of at most 2, for a slip such as --projectid or --envfle.
  const d = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array<number>(y.length).fill(0)]);
  for (let j = 1; j <= y.length; j++) d[0]![j] = j;
  for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
  return d[x.length]![y.length]! <= 2;
}

/**
 * 28 Dec 2026 (06): keys create --project prj_... sent no project id, and the answer was the API's
 * unauthenticated / project_key_required, which says nothing about the flag. A flag the tool does not
 * take is refused here, before anything runs or goes out, naming the flag and the ones it takes.
 * null when every flag is one the tool takes, or the tool has no schema (export is CLI only).
 */
export function unknownFlag(tool: string, input: Record<string, unknown>, stray: string[] = []): { output: unknown; ok: false } | null {
  const known = flagsOf(tool);
  if (!known) return null;
  const names = known.flags.map((f) => f.name);
  const command = commandOf(tool);
  const fix = `${command} takes ${names.map((f) => `--${f}`).join(', ')}. npx filelayer ${command} --help lists them with what each takes.`;
  const bad = Object.keys(input).find((f) => !names.includes(f) && !f.endsWith('-in-argv'));
  if (bad !== undefined) {
    const guess = names.find((f) => near(bad, f));
    return { output: { error: { code: 'invalid_argument', message: `${command} takes no --${bad}.${guess ? ` Did you mean --${guess}?` : ''} Nothing was run.`, param: bad, fix } }, ok: false };
  }
  // A word the tool does not take: check http://localhost:3000 ran without its baseUrl (06, N1).
  if (stray.length) {
    return { output: { error: { code: 'invalid_argument', message: `${command} takes no word ${JSON.stringify(stray[0])} on its own: name its flag, such as --${names[0] ?? 'json'} value. Nothing was run.`, fix } }, ok: false };
  }
  return null;
}

/** What npx filelayer <tool> --help prints: the tool's description and its flags. Nothing runs. */
export function toolHelp(tool: string): string | null {
  const known = flagsOf(tool);
  if (!known) return null;
  const width = Math.max(...known.flags.map((f) => f.name.length)) + 4;
  const lines = known.flags.map((f) => `  ${`--${f.name}`.padEnd(width)}${f.about}`);
  return `npx filelayer ${commandOf(tool)}${POSITIONAL[tool] ? ` [${POSITIONAL[tool]}]` : ''}\n${known.description}\nFlags:\n${lines.join('\n')}\n`;
}

/** What the CLI does with a FilelayerError: its code, message and fix, as JSON. Never a token. */
function failed(e: unknown): { output: unknown; ok: false } {
  if (!(e instanceof FilelayerError)) throw e;
  // param names the argument for invalid_argument, as the API answers it (D166: it was dropped here).
  return { output: { error: { code: e.code, message: e.message, ...(e.param ? { param: e.param } : {}), ...(Object.keys(e.details).length ? { details: e.details } : {}), fix: e.fix } }, ok: false };
}

export interface RunOptions extends AccountOptions {
  cwd?: string;
  /** Who is calling: a person at the CLI (the default) or an agent through npx filelayer mcp. */
  via?: 'cli' | 'mcp';
  /** Where login shows the page and the code. Default: stderr, so stdout stays JSON. */
  notify?: (page: string, userCode: string) => void;
}

/** True before and after Managed opens: the page says which (08). */
export const NEW_HERE_CLI = 'New here? The page says whether sign-ups are open. If they are not, press Ctrl+C to stop waiting.';
const notifyOnStderr = (page: string, userCode: string) => {
  process.stderr.write(`To sign in, open ${page}\nand check that the page shows ${userCode}. It asks for your email and sends it a code.\n${NEW_HERE_CLI}\nWaiting...\n`);
};

export async function run(tool: string | undefined, input: Record<string, unknown>, options: RunOptions = {}): Promise<{ output: unknown; ok: boolean }> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? (process.env as Record<string, string | undefined>);
  if (!tool || !(TOOLS as readonly string[]).includes(tool)) {
    return { output: { error: { code: 'invalid_argument', message: `Name a tool: ${TOOLS.join(', ')}.`, fix: 'Run npx filelayer init to start.' } }, ok: false };
  }
  if (Object.hasOwn(ACCOUNT_TOOLS, tool)) {
    try {
      if (tool === 'keys_list') input = { ...input, projectId: (await projectIdOrOnly(input['projectId'], 'keys list', { ...options, env })).id };
      return { output: await accountTool(ACCOUNT_TOOLS[tool]!, input, { ...options, env }), ok: true };
    } catch (e) { return failed(e); }
  }
  switch (tool as Tool) {
    case 'keys_create': {
      try {
        const { id: projectId, chosen } = await projectIdOrOnly(input['projectId'], 'keys create', { ...options, env });
        const out = await createKeyInto({ cwd, projectId, ...(typeof input['name'] === 'string' ? { name: input['name'] } : {}), ...(typeof input['envFile'] === 'string' ? { envFile: input['envFile'] } : {}) }, { ...options, env });
        // With no id given, which project was used and its environment, so a live key is never a surprise.
        return { output: chosen ? { ...out, project: chosen } : out, ok: true };
      } catch (e) { return failed(e); }
    }
    case 'diagnose': {
      const { code, message, requestId, details } = input as { code?: string; message?: string; requestId?: string; details?: Record<string, unknown> };
      const local = diagnose({ ...(code ? { code } : {}), ...(message ? { message } : {}), ...(requestId ? { requestId } : {}), ...(details ? { details } : {}) }, { cwd, env });
      // With a requestId, what the service recorded about it (diagnostics.request, Managed).
      if (!local.requestId) return { output: local, ok: true };
      const looked = await lookupRequest(local.requestId, { cwd, env, ...(options.fetch ? { fetch: options.fetch } : {}) });
      return { output: { ...local, request: looked.request, findings: [...local.findings, looked.finding] }, ok: true };
    }
    case 'init': {
      // init --managed --apply with no key around: a project and a key first, from the session of
      // filelayer login (signing in here when there is none), written to .env after .gitignore.
      const managed = input['managed'] === true || input['mode'] === 'managed';
      let provisioned: unknown = null;
      if (managed && input['apply'] === true && !env['FILELAYER_API_KEY'] && !envFileHasKey(cwd)) {
        try {
          // N330: the region first, before signing in or creating anything.
          requireRegion(input['region']);
          if (!readCredentials(env)) await login({ ...options, env, notify: options.notify ?? notifyOnStderr });
          const name = String(input['name'] ?? packageName(cwd) ?? basename(cwd));
          provisioned = await provisionManaged({ cwd, name, region: input['region'] as string, live: input['live'] === true }, { ...options, env });
        } catch (e) { return failed(e); }
      }
      const { name: _n, region: _r, live: _l, ...initInput } = input;
      const out = init(initInput as Parameters<typeof init>[0], { cwd, env: provisioned ? { ...env, FILELAYER_API_KEY: 'set' } : env });
      const tightened = (provisioned as { permissions?: string } | null)?.permissions;
      if (tightened) out.next.unshift(tightened);
      return { output: provisioned ? { ...out, managed: provisioned } : out, ok: true };
    }
    case 'login': {
      try {
        const out = await login({ ...options, env, notify: options.notify ?? notifyOnStderr, ...(typeof input['client'] === 'string' ? { client: input['client'] } : {}) });
        return { output: { signedIn: out.account.email, expiresAt: out.expiresAt, credentials: out.credentials, api: shownUrl(apiUrlOf({ ...options, env })) }, ok: true };
      } catch (e) { return failed(e); }
    }
    case 'logout': {
      try {
        const out = await logout({ ...options, env });
        return { output: { ...out, credentials: credentialsPath(env) }, ok: true };
      } catch (e) { return failed(e); }
    }
    case 'export': {
      // CLI only (D167, F1): it writes the files and data of every user to disk, so it is not an MCP
      // tool, and npx filelayer mcp refuses it even when it is named.
      if (options.via === 'mcp') return { output: { error: { code: 'invalid_argument', message: 'export is not served through MCP: it writes the files and data of every user to disk. It runs only from the CLI.', fix: 'Run npx filelayer export in a terminal.' } }, ok: false };
      const env = (options.env ?? process.env) as Record<string, string | undefined>;
      const cwd = options.cwd ?? process.cwd();
      const sources = sourcesFromEnvironment(input as ExportInput, { cwd, env });
      if ('error' in sources) return { output: { error: { code: 'invalid_argument', message: sources.error, fix: sources.fix } }, ok: false };
      try {
        const out = await exportData(input as ExportInput, sources, { cwd, env, version: packageVersion() });
        return { output: out, ok: out.ok };
      } catch (e) {
        if (e instanceof ExportFailure) return { output: { error: { code: e.code, message: e.message, fix: e.fix } }, ok: false };
        return failed(e);
      }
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
      // A mount is a path on the app, never a host: "@evil.example" or "//evil.example" would send the
      // sessions elsewhere (06, C4.1). Refused at the CLI and through MCP.
      if (input['mount'] !== undefined && !/^\/(?!\/)/.test(String(input['mount']))) {
        return { output: { error: { code: 'invalid_argument', message: 'mount is a path that starts with one "/", such as /api/filelayer. Nothing was sent.', param: 'mount', fix: 'Pass where the handler is mounted on the app, such as /api/filelayer, or leave mount out for that default.' } }, ok: false };
      }
      // MCP-1 (06): through MCP only sessions given in the call itself. A file or the environment is
      // the person's way: an agent steered by an injected instruction could point it at any file,
      // such as the credentials of filelayer login, and send it to any baseUrl.
      if (options.via === 'mcp') {
        for (const side of ['a', 'b'] as const) {
          if (input[`${side}-file`] !== undefined || input[side] === undefined) {
            return { output: { error: { code: 'invalid_argument', message: `Through MCP, prove_isolation takes the sessions in the call (${side}.headers); it reads no file and no environment variable.`, fix: 'Pass a and b as {"headers": {...}} with the app\'s session headers of two users, or run npx filelayer prove_isolation in a terminal.' } }, ok: false };
          }
        }
        // D250 (area 4, finding 1): the sessions are in the call, but an instruction injected into
        // the agent can change the host they go to. Through MCP they go to this machine only, or to an
        // origin the person named in FILELAYER_PROVE_ORIGINS, in the server's own environment, which no
        // call can set. The CLI is the person's own and sends them wherever baseUrl says.
        let remote: string | null;
        try { remote = remoteOrigin(String(input['baseUrl'] ?? 'http://localhost:3000')); } catch {
          return { output: { error: { code: 'invalid_argument', message: 'baseUrl is not a URL. Nothing was sent.', param: 'baseUrl', fix: 'Give the URL the app is running at, such as http://localhost:3000.' } }, ok: false };
        }
        const named = String(env['FILELAYER_PROVE_ORIGINS'] ?? '').split(',').map((o) => { try { return new URL(o.trim()).origin; } catch { return null; } });
        if (remote && !named.includes(remote)) {
          return { output: { error: { code: 'invalid_argument', message: `Through MCP, prove_isolation sends the two sessions only to this machine (localhost, a name under .localhost, 127.0.0.0/8, [::1]) or to an origin named in FILELAYER_PROVE_ORIGINS, and baseUrl is ${remote}. Nothing was sent.`, param: 'baseUrl', fix: `Run the app on this machine and pass its localhost URL. If ${remote} is the person's own app, they can add it to FILELAYER_PROVE_ORIGINS in the MCP client's settings for this server, or run npx filelayer prove_isolation in a terminal.` } }, ok: false };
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
      // An app's session never carries a Filelayer key or account token: one that does is refused,
      // whoever sends it, before anything goes out. The error names the header, never the value.
      for (const side of ['a', 'b'] as const) {
        const headers = session(input[side]) ? (input[side] as { headers: Record<string, unknown> }).headers : {};
        for (const [name, value] of Object.entries(headers)) {
          if (FILELAYER_SECRET.test(String(value))) {
            return { output: { error: { code: 'invalid_argument', message: `The ${name} header of session ${side} holds a Filelayer key or account token. prove_isolation sends app sessions only; nothing was sent.`, fix: 'Give the session headers of a signed-in user of your app (its cookie or its bearer token), never FILELAYER_API_KEY nor the session of filelayer login.' } }, ok: false };
          }
        }
      }
      if (!session(input['a']) || !session(input['b'])) return { output: { error: { code: 'invalid_argument', message: 'prove_isolation needs two sessions of signed-in users in two different workspaces.', fix: 'Sign up two users in two workspaces through the app. Put each one\'s request headers, as JSON such as {"cookie":"..."} or as "Name: value" lines, in a file you pass with --a-file and --b-file, or in FILELAYER_A_HEADERS and FILELAYER_B_HEADERS. Delete the files when done. How to copy them from the browser: docs/PROVE-ISOLATION.md in the package.' } }, ok: false };
      const out = await proveIsolation(input as unknown as Parameters<typeof proveIsolation>[0]);
      return { output: out, ok: out.passed };
    }
    case 'explain_error': {
      const code = String(input['code'] ?? '');
      if (!Object.hasOwn(ERRORS, (code))) return { output: { error: { code: 'invalid_argument', message: `${code || 'No code'} is not a Filelayer error code.`, fix: `One of: ${Object.keys(ERRORS).join(', ')}.` } }, ok: false };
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


function packageName(cwd: string): string | null {
  try { return (JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) as { name?: string }).name ?? null; } catch { return null; }
}

function envFileHasKey(cwd: string): boolean {
  const p = join(cwd, '.env');
  return existsSync(p) && /^\s*(export\s+)?FILELAYER_API_KEY\s*=\s*\S/m.test(readFileSync(p, 'utf8'));
}
