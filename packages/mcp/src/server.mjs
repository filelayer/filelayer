#!/usr/bin/env node
/**
 * Filelayer's build-time MCP server, over stdio.
 *
 *   npx -y @filelayer/mcp
 *
 * Tools: the generated build-tools.json. No telemetry, no state.
 *
 * The bin is filelayer-build-mcp, not filelayer-mcp: @filelayer/core already
 * ships a filelayer-mcp bin (the runtime server), and an app that installs both
 * packages would get whichever npm linked last.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
import { loadBuildTools } from './spec.mjs';
import { handlers, toolList } from './tools.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const bt = loadBuildTools();
const tools = toolList(bt);
const run = handlers(bt);

const server = new Server(
  { name: 'filelayer', version: pkg.version },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const fn = run[req.params.name];
  if (!fn) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${req.params.name}.` }] };
  return fn(req.params.arguments ?? {});
});
await server.connect(new StdioServerTransport());
