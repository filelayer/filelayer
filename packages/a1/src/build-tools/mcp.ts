// npx filelayer mcp: the build tools as an MCP server over stdio, with no dependency. One JSON-RPC
// 2.0 message per line in each direction (the MCP stdio transport): initialize, ping, tools/list
// and tools/call. The tools are mcp/build-tools.json, generated from the spec; each call runs the
// same code as the CLI (run in cli.ts), in the folder the server was started in. Nothing but
// protocol messages goes to stdout; anything else goes to stderr.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { FilelayerError } from '../errors.ts';
import { login, readCredentials } from './account.ts';
import { run, type RunOptions } from './cli.ts';

/** The protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

interface ToolDef { name: string; description: string; inputSchema: Record<string, unknown> }

export function mcpTools(): ToolDef[] {
  const file = JSON.parse(readFileSync(new URL('../../mcp/build-tools.json', import.meta.url), 'utf8')) as { tools: ToolDef[] };
  const tools = file.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
  for (const t of tools) supported(t.inputSchema, t.name); // fail at start, never accept unchecked
  return tools;
}

// MCP-1 (06): what an agent sends is checked against the tool's inputSchema before any code runs.
// A small validator for the keywords build-tools.json uses; a schema with any other keyword stops
// the server at start, so a new keyword can never be skipped silently.
const KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'items', 'format', 'default', 'description']);

function supported(schema: unknown, where: string): void {
  if (typeof schema !== 'object' || schema === null) throw new Error(`${where}: the schema is not an object`);
  const sc = schema as Record<string, unknown>;
  for (const k of Object.keys(sc)) if (!KEYWORDS.has(k)) throw new Error(`${where}: the MCP server cannot check the schema keyword ${k}`);
  for (const [k, v] of Object.entries((sc['properties'] ?? {}) as Record<string, unknown>)) supported(v, `${where}.${k}`);
  if (typeof sc['additionalProperties'] === 'object') supported(sc['additionalProperties'], `${where}[*]`);
  if (sc['items'] !== undefined) supported(sc['items'], `${where}[]`);
}

/** The first way value breaks schema, as a path and a reason; null when it holds. */
export function violation(schema: Record<string, unknown>, value: unknown, path = 'arguments'): string | null {
  const types = schema['type'] === undefined ? null : ([] as unknown[]).concat(schema['type']);
  const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  if (types) {
    const t = typeOf(value);
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return `${path} must be ${types.join(' or ')}`;
  }
  if (Array.isArray(schema['enum']) && !schema['enum'].includes(value)) return `${path} must be one of ${schema['enum'].join(', ')}`;
  if (typeof value === 'string') {
    if (typeof schema['minLength'] === 'number' && value.length < schema['minLength']) return `${path} is too short`;
    if (typeof schema['maxLength'] === 'number' && value.length > schema['maxLength']) return `${path} is too long`;
    if (typeof schema['pattern'] === 'string' && !new RegExp(schema['pattern'], 'u').test(value)) return `${path} does not have the expected form`;
  }
  if (typeof value === 'number') {
    if (typeof schema['minimum'] === 'number' && value < schema['minimum']) return `${path} is too small`;
    if (typeof schema['maximum'] === 'number' && value > schema['maximum']) return `${path} is too large`;
  }
  if (Array.isArray(value) && schema['items']) {
    for (let i = 0; i < value.length; i++) { const v = violation(schema['items'] as Record<string, unknown>, value[i], `${path}[${i}]`); if (v) return v; }
  }
  if (typeOf(value) === 'object') {
    const obj = value as Record<string, unknown>;
    const props = (schema['properties'] ?? {}) as Record<string, Record<string, unknown>>;
    for (const r of (schema['required'] ?? []) as string[]) if (!(r in obj)) return `${path}.${r} is required`;
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) { const e = violation(props[k]!, v, `${path}.${k}`); if (e) return e; continue; }
      const extra = schema['additionalProperties'];
      if (extra === false) return `${path}.${k} is not an argument of this tool`;
      if (typeof extra === 'object' && extra !== null) { const e = violation(extra as Record<string, unknown>, v, `${path}.${k}`); if (e) return e; }
    }
  }
  return null;
}

function version(): string {
  try { return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version; } catch { return '0.0.0'; }
}

type Id = string | number | null;
type Message = { jsonrpc?: unknown; id?: Id; method?: unknown; params?: Record<string, unknown> };

export interface McpServerOptions extends RunOptions {
  input?: Readable;
  output?: Writable;
}

/**
 * Login through MCP: a tool call cannot show the person a page while it waits, so the first call
 * starts the device flow and answers with the page and the code; the wait goes on in the server;
 * a later call answers the result. The token goes to the credentials file, never into a message.
 */
interface LoginState { page: string; userCode: string; done: Promise<unknown>; result?: { output: unknown; ok: boolean } }

class PendingLogin {
  #state: LoginState | null = null;

  async call(options: RunOptions): Promise<{ output: unknown; ok: boolean }> {
    if (this.#state?.result) {
      const r = this.#state.result;
      this.#state = null;
      return r;
    }
    if (this.#state) return { output: { status: 'waiting', page: this.#state.page, userCode: this.#state.userCode, next: 'Ask the person to open the page, check the code, enter their email and approve. Then call login again. New here? The page says whether sign-ups are open.' }, ok: true };
    const env = options.env ?? process.env;
    const signedIn = readCredentials(env);
    if (signedIn) return { output: { signedIn: signedIn.account.email, expiresAt: signedIn.expiresAt, already: true }, ok: true };
    let shown!: (v: { page: string; userCode: string }) => void;
    const firstShown = new Promise<{ page: string; userCode: string }>((r) => (shown = r));
    const state: LoginState = { page: '', userCode: '', done: Promise.resolve() };
    state.done = login({ ...options, env, notify: (page, userCode) => shown({ page, userCode }) }).then(
      (out) => { state.result = { output: { signedIn: out.account.email, expiresAt: out.expiresAt, credentials: out.credentials }, ok: true }; },
      (e: unknown) => {
        state.result = e instanceof FilelayerError
          ? { output: { error: { code: e.code, message: e.message, fix: e.fix } }, ok: false }
          : { output: { error: { code: 'internal', message: e instanceof Error ? e.message : String(e) } }, ok: false };
        shown({ page: '', userCode: '' });
      },
    );
    this.#state = state;
    const { page, userCode } = await firstShown;
    if (state.result) { this.#state = null; return state.result; }
    state.page = page;
    state.userCode = userCode;
    return { output: { status: 'waiting', page, userCode, next: 'Ask the person to open the page, check the code, enter their email and approve. Then call login again. New here? The page says whether sign-ups are open.' }, ok: true };
  }

  /** For tests: the background wait, once it has an answer. */
  settled(): Promise<unknown> { return this.#state?.done ?? Promise.resolve(); }
}

/** Serves until the input ends. Resolves then; the tools' pending work is not awaited. */
export function serveMcp(options: McpServerOptions = {}): { closed: Promise<void>; pendingLogin: PendingLogin } {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const tools = mcpTools();
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const pendingLogin = new PendingLogin();
  const send = (m: Record<string, unknown>) => { output.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
  const reply = (id: Id, result: unknown) => send({ id, result });
  const fail = (id: Id, code: number, message: string) => send({ id, error: { code, message } });
  // Through MCP the caller is an agent, which an instruction in a page or a file can steer: run()
  // knows, and keeps to the CLI what only a person should do (sessions read from files).
  const { input: _i, output: _o, ...rest } = options;
  const runOptions: RunOptions = { ...rest, via: 'mcp' };

  const handle = async (m: Message): Promise<void> => {
    const id = m.id ?? null;
    const isRequest = m.id !== undefined;
    if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') { if (isRequest) fail(id, -32600, 'Invalid request'); return; }
    switch (m.method) {
      case 'initialize': {
        const asked = m.params?.['protocolVersion'];
        const protocolVersion = (PROTOCOL_VERSIONS as readonly unknown[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return reply(id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'filelayer', version: version() } });
      }
      case 'ping': return reply(id, {});
      case 'tools/list': return reply(id, { tools });
      case 'tools/call': {
        const name = m.params?.['name'];
        const args = m.params?.['arguments'] ?? {};
        const tool = typeof name === 'string' ? byName.get(name) : undefined;
        if (!tool) return fail(id, -32602, `Unknown tool: ${String(name)}`);
        if (!args || typeof args !== 'object' || Array.isArray(args)) return fail(id, -32602, 'arguments must be an object');
        const bad = violation(tool.inputSchema, args);
        if (bad) return fail(id, -32602, `Invalid arguments for ${tool.name}: ${bad}.`);
        let r: { output: unknown; ok: boolean };
        try {
          r = tool.name === 'login' ? await pendingLogin.call(runOptions) : await run(tool.name, { ...(args as Record<string, unknown>) }, runOptions);
        } catch (e) {
          r = { output: { error: { code: 'internal', message: e instanceof Error ? e.message : String(e) } }, ok: false };
        }
        const structured = r.output && typeof r.output === 'object' && !Array.isArray(r.output) ? { structuredContent: r.output } : {};
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(r.output, null, 2) }], ...structured, isError: !r.ok });
      }
      default:
        if (m.method.startsWith('notifications/')) return; // initialized, cancelled: nothing to answer
        if (isRequest) fail(id, -32601, `Method not found: ${m.method}`);
    }
  };

  const lines = createInterface({ input, crlfDelay: Infinity });
  const work: Promise<void>[] = [];
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let m: Message;
    try { m = JSON.parse(line) as Message; } catch { fail(null, -32700, 'Parse error'); return; }
    if (!m || typeof m !== 'object' || Array.isArray(m)) { fail(null, -32600, 'Invalid request'); return; }
    work.push(handle(m).catch((e: unknown) => { process.stderr.write(`filelayer mcp: ${e instanceof Error ? e.message : String(e)}\n`); }));
  });
  const closed = new Promise<void>((resolve) => lines.on('close', () => { void Promise.all(work).then(() => resolve()); }));
  return { closed, pendingLogin };
}
