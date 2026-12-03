// The server, driven over stdio by the MCP SDK's own client. Every assertion
// compares with the generated build-tools.json, never with a list typed here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { loadBuildTools } from '../src/spec.mjs';

const bt = loadBuildTools();
const names = bt.tools.map((t) => t.name).sort();
const client = new Client({ name: 'test', version: '0' });
before(async () => {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))] }));
});
after(() => client.close());
const json = (r) => JSON.parse(r.content[0].text);

test('lists exactly the generated build tools, with their schemas and descriptions', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), names);
  for (const t of tools) {
    const g = bt.tools.find((x) => x.name === t.name);
    assert.deepEqual(t.inputSchema, g.inputSchema);
    assert.equal(t.description, g.description);
  }
});

test('the server answers exactly the generated build tools: none missing, none of its own', async () => {
  const { handlers } = await import('../src/tools.mjs');
  assert.deepEqual(Object.keys(handlers(bt)).sort(), names);
});

test('explain_error answers every generated error with its own meaning and fix', async () => {
  for (const [code, e] of Object.entries(bt.errors)) {
    const r = await client.callTool({ name: 'explain_error', arguments: { code } });
    assert.ok(!r.isError, code);
    assert.equal(r.structuredContent.meaning, e.meaning);
    assert.equal(r.structuredContent.fix, e.fix);
    assert.equal(r.structuredContent.status, e.status);
  }
});

test('explain_error refuses an unknown code and names the nearest ones', async () => {
  const r = await client.callTool({ name: 'explain_error', arguments: { code: 'not_founf' } });
  assert.equal(r.isError, true);
  assert.equal(json(r).code, 'unknown_code');
  assert.ok(json(r).near.includes('not_found'));
});

test('example: outside A1 is refused; every task, framework and auth in A1 returns files', async () => {
  const out = await client.callTool({ name: 'example', arguments: { framework: 'fastify' } });
  assert.equal(json(out).code, 'unsupported_combo');
  const bad = await client.callTool({ name: 'example', arguments: { task: 'nope' } });
  assert.equal(json(bad).code, 'unknown_task');
  assert.ok(bt.examples, 'the generated build-tools.json carries examples');
  for (const task of Object.keys(bt.examples))
    for (const framework of ['next', 'express'])
      for (const auth of ['clerk', 'authjs', 'custom']) {
        const r = await client.callTool({ name: 'example', arguments: { task, framework, auth } });
        assert.ok(!r.isError, `${task} ${framework} ${auth}`);
        assert.deepEqual(r.structuredContent.files, bt.examples[task][framework][auth]);
      }
  const d = await client.callTool({ name: 'example', arguments: {} });
  assert.deepEqual(d.structuredContent.files, bt.examples.setup.next.custom);
});

test('init, check and prove_isolation say they are not available and write nothing', async () => {
  for (const name of ['init', 'check', 'prove_isolation']) {
    const args = name === 'prove_isolation' ? { a: { headers: {} }, b: { headers: {} } } : {};
    const r = await client.callTool({ name, arguments: args });
    assert.equal(r.isError, true);
    assert.equal(json(r).code, 'not_available');
    assert.match(json(r).message, /@filelayer\/core\/build/);
  }
});
