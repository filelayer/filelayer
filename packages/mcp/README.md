# @filelayer/mcp

The build-time MCP server for [Filelayer](https://filelayer.dev). A coding agent calls its tools while it adds Filelayer to an application: set it up, check it, prove that one workspace cannot reach another's files, and look up what an error means.

It runs on your machine over stdio, sends no telemetry and keeps no state between calls. The only requests it makes are the ones a tool exists to make: `check` and `prove_isolation` call your running app, and `check` also tests the backend your settings name (the managed service with your API key, or your own database and bucket).

## Add it to your agent

Claude Code:

```sh
claude mcp add filelayer -- npx -y @filelayer/mcp
```

Cursor, in `.cursor/mcp.json`:

```json
{ "mcpServers": { "filelayer": { "command": "npx", "args": ["-y", "@filelayer/mcp"] } } }
```

Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.filelayer]
command = "npx"
args = ["-y", "@filelayer/mcp"]
```

The Filelayer plugin for Claude Code, Cowork, Codex and ChatGPT installs this server together with the Filelayer integration skill, so you do not need both.

Requires Node.js 22 or later. The command the package installs is `filelayer-build-mcp`, so it never shadows the `filelayer-mcp` runtime server that `@filelayer/core` installs.

## Tools

| Tool | What it does |
| :- | :- |
| `init` | Detects the framework and the auth library, writes the Filelayer setup file and the route that mounts the handler, and lists the environment variables to set. With `dryRun: true` it writes nothing. |
| `check` | Verifies the integration and says what to fix: the settings load, the handler answers, `resolveActor` returns a user and a workspace without reading them from the request, and the backend is reachable. |
| `prove_isolation` | Runs the isolation suite against the running app as two real users of two different workspaces, and reports each check with the request and the answer that proves it. You supply the two sessions. |
| `explain_error` | What a Filelayer error code means, what causes it and the change that fixes it. An unknown code returns the three nearest codes. |
| `example` | The working code for one operation, or for the whole setup, for a framework and an auth library. |

`example` covers Next.js (App Router) and Express, with Clerk, Auth.js or your own session code. Any other combination is refused by name with `unsupported_combo`; it is never answered with a guess.

The tool names, descriptions, input and output schemas and the error catalogue are generated from the Filelayer specification and shipped in this package as `build-tools.json`. Nothing in them is written by hand.

## Status in this version

`init`, `check` and `prove_isolation` run the build operations of `@filelayer/core` 1.0. Until this package carries them, each one answers `not_available` and reads or writes nothing. `example` answers `not_available` until the package carries the examples, which are run in CI before they ship. `explain_error` works now.

## How it answers

A successful call returns the result as `structuredContent`, matching the tool's output schema, and as JSON text for clients that read only text. A refused call sets `isError` and returns `{ code, message }` with any detail beside them, for example `near` for an unknown error code.

## License

Apache-2.0
