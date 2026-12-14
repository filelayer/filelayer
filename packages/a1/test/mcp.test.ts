// npx filelayer mcp, spoken to by the official MCP client (@modelcontextprotocol/sdk, a dev
// dependency only): initialize, tools/list, and tools/call of diagnose, login and account tools,
// against the account stand-in. The server is the real CLI, started as a child process.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startAccountService, type AccountService } from './support/account-service.ts';
import { parseApiKey } from '../src/keys.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');
let svc: AccountService;
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'fl-mcp-')); dirs.push(d); return d; };

before(async () => { svc = await startAccountService({ interval: 1 }); });
after(async () => { await svc.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function connect(cwd: string, home: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'mcp'],
    cwd,
    env: { PATH: process.env['PATH'] ?? '', HOME: home, FILELAYER_API_URL: svc.url },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'filelayer-test', version: '0.0.0' });
  // A server that answers nothing the client accepts must fail the test, not hang it.
  await client.connect(transport, { timeout: 10_000 });
  return client;
}

type CallResult = { structuredContent?: Record<string, unknown>; content: Array<{ type: string; text?: string }>; isError?: boolean };

test('MCP: the official client connects, lists every build tool of mcp/build-tools.json with its schema, and calls diagnose', { timeout: 30_000 }, async () => {
  const client = await connect(temp(), temp());
  try {
    assert.equal(client.getServerVersion()?.name, 'filelayer');
    const { tools } = await client.listTools();
    const file = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'mcp', 'build-tools.json'), 'utf8')) as { tools: Array<{ name: string; inputSchema: unknown }> };
    assert.deepEqual(tools.map((t) => t.name), file.tools.map((t) => t.name));
    for (const t of tools) assert.deepEqual(t.inputSchema, file.tools.find((f) => f.name === t.name)!.inputSchema, t.name);
    for (const name of ['init', 'diagnose', 'login', 'keys_create', 'projects_create', 'account_plan']) assert.ok(tools.some((t) => t.name === name), name);

    const r = (await client.callTool({ name: 'diagnose', arguments: { code: 'not_found', requestId: 'req_1' } })) as CallResult;
    assert.equal(r.isError, false);
    assert.equal(r.structuredContent!['code'], 'not_found');
    assert.equal(r.structuredContent!['requestId'], 'req_1');
    assert.deepEqual(JSON.parse(r.content[0]!.text!), r.structuredContent);

    // An account tool without a session: a tool error the agent can read, not a protocol error.
    const no = (await client.callTool({ name: 'projects_list', arguments: {} })) as CallResult;
    assert.equal(no.isError, true);
    assert.equal((no.structuredContent!['error'] as { code: string }).code, 'unauthenticated');

    await assert.rejects(client.callTool({ name: 'no_such_tool', arguments: {} }), /Unknown tool/);
  } finally { await client.close(); }
});

test('MCP: login answers the page and the code at once, the person approves, a second call is signed in; then projects_create, keys_create (to .env) and account_plan', { timeout: 60_000 }, async () => {
  const cwd = temp();
  const client = await connect(cwd, temp());
  try {
    const first = (await client.callTool({ name: 'login', arguments: {} })) as CallResult;
    assert.equal(first.isError, false);
    const w = first.structuredContent as { status: string; page: string; userCode: string };
    assert.equal(w.status, 'waiting');
    assert.ok(w.page.includes(w.userCode));
    const again = (await client.callTool({ name: 'login', arguments: {} })) as CallResult;
    assert.equal((again.structuredContent as { status: string }).status, 'waiting', 'still waiting, the same flow');
    svc.approve(w.userCode, 'hal@example.com');
    let done: CallResult | null = null;
    for (let i = 0; i < 40 && !done; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const r = (await client.callTool({ name: 'login', arguments: {} })) as CallResult;
      if ((r.structuredContent as { signedIn?: string }).signedIn) done = r;
    }
    assert.ok(done, 'signed in');
    assert.equal((done!.structuredContent as { signedIn: string }).signedIn, 'hal@example.com');
    assert.ok(!JSON.stringify(done).includes('fl_acct_'), 'the token is never in a message');

    const project = ((await client.callTool({ name: 'projects_create', arguments: { name: 'via mcp' } })) as CallResult).structuredContent!;
    assert.match(String(project['id']), /^prj_/);
    const key = (await client.callTool({ name: 'keys_create', arguments: { projectId: project['id'] } })) as CallResult;
    assert.equal(key.isError, false);
    assert.ok(!JSON.stringify(key).includes('fl_test_'), 'the key is never in a message');
    const written = /^FILELAYER_API_KEY=(\S+)$/m.exec(readFileSync(join(cwd, '.env'), 'utf8'))![1]!;
    assert.equal(parseApiKey(written)?.environment, 'test');
    const plan = (await client.callTool({ name: 'account_plan', arguments: {} })) as CallResult;
    assert.equal(plan.structuredContent!['plan'], 'free');
  } finally { await client.close(); }
});
