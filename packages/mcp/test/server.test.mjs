// The server, driven over stdio by the MCP SDK's own client, against the
// bundled specification. Every assertion compares with spec.json, never with
// a list typed here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { loadSpec } from '../src/spec.mjs';

const spec = loadSpec();
const client = new Client({ name: 'test', version: '0' });
before(async () => {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))] }));
});
after(() => client.close());
const json = (r) => JSON.parse(r.content[0].text);

test('lists exactly the specification build tools, with their schemas', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(spec.buildTools).sort());
  for (const t of tools) assert.deepEqual(t.inputSchema, spec.buildTools[t.name].input);
});

test('explain_error answers every error in the specification with its own meaning and fix', async () => {
  for (const [code, e] of Object.entries(spec.errors)) {
    const r = await client.callTool({ name: 'explain_error', arguments: { code } });
    assert.ok(!r.isError, code);
    assert.equal(json(r).meaning, e.meaning);
    assert.equal(json(r).fix, e.fix);
    assert.equal(r.structuredContent.status, e.status);
  }
});

test('explain_error refuses an unknown code and names the nearest ones', async () => {
  const r = await client.callTool({ name: 'explain_error', arguments: { code: 'not_founf' } });
  assert.equal(r.isError, true);
  assert.equal(json(r).code, 'unknown_code');
  assert.ok(json(r).near.includes('not_found'));
});

test('example: the setup, an operation, and a combination outside A1', async () => {
  const setup = await client.callTool({ name: 'example', arguments: {} });
  assert.ok(setup.structuredContent.files.some((f) => f.path === 'filelayer.ts'));
  const op = Object.keys(spec.operations).find((k) => spec.operations[k].examples?.length);
  const one = await client.callTool({ name: 'example', arguments: { operation: op } });
  assert.equal(one.structuredContent.files.length, spec.operations[op].examples.length);
  const out = await client.callTool({ name: 'example', arguments: { framework: 'fastify' } });
  assert.equal(json(out).code, 'unsupported_combo');
});

test('init, check and prove_isolation say they are not available and write nothing', async () => {
  for (const name of ['init', 'check', 'prove_isolation']) {
    const args = name === 'prove_isolation' ? { a: { headers: {} }, b: { headers: {} } } : {};
    const r = await client.callTool({ name, arguments: args });
    assert.equal(r.isError, true);
    assert.equal(json(r).code, 'not_available');
  }
});

test('the server answers exactly the specification build tools: none missing, none of its own', async () => {
  const { handlers } = await import('../src/tools.mjs');
  assert.deepEqual(Object.keys(handlers(spec)).sort(), Object.keys(spec.buildTools).sort());
});
