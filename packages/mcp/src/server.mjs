#!/usr/bin/env node
/**
 * Filelayer's build-time MCP server, over stdio.
 *
 *   npx -y @filelayer/mcp
 *
 * Tools: the specification's buildTools. No network, no telemetry, no state.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
import { loadSpec } from './spec.mjs';
import { handlers, toolList } from './tools.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const spec = loadSpec(process.env.FILELAYER_MCP_SPEC || undefined);
const tools = toolList(spec);
const run = handlers(spec);

const server = new Server(
  { name: 'filelayer', version: pkg.version },
  { capabilities: { tools: {} }, instructions: spec.info?.summary },
);
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const fn = run[req.params.name];
  if (!fn) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${req.params.name}.` }] };
  return fn(req.params.arguments ?? {});
});
await server.connect(new StdioServerTransport());
