# Filelayer plugin

Filelayer adds private user files to a SaaS application: direct uploads, listing, downloads, share links and trash, scoped to the signed-in user's workspace, with the access check and the audit record built in.

This plugin gives your coding agent two things:

- **The Filelayer integration skill**, which tells the agent how to add Filelayer to an application and which mistakes to avoid.
- **The build-time MCP server, `@filelayer/mcp`**, whose tools set up the integration, check it, prove that one workspace cannot reach another's files, explain any Filelayer error code and return working code for each task.
{{claudeServer}}
## What it runs

The MCP server runs on your machine over stdio, started with `npx` from the npm package `@filelayer/mcp` at version {{version}}. It sends no telemetry and keeps no state. `init` shows the files it would write and writes them into your project only when called with `apply: true`. `check` and `prove_isolation` send requests to your running app, and `check` also tests the backend your settings name: the managed service with your API key, or your own database and bucket. It sends nothing anywhere else.

## Links

- Documentation: https://filelayer.dev
- Source: https://github.com/filelayer/filelayer
- License: Apache-2.0
