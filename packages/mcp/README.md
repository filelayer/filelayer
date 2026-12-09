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

In Codex and ChatGPT, the Filelayer plugin installs this server together with the Filelayer integration skill. In Claude Code and Cowork the plugin installs the skill, and you add the server with the command above.

Requires Node.js 22 or later. The command the package installs is `filelayer-build-mcp`, so it never shadows the `filelayer-mcp` runtime server that `@filelayer/core` installs.

## Tools

| Tool | What it does |
| :- | :- |
| `init` | Detects the framework and the auth library, and shows the Filelayer setup file, the route that mounts the handler and the environment variables to set. It writes the files only when called with `apply: true`; by default it writes nothing. |
| `check` | Verifies the integration and says what to fix: the settings load, the handler answers, `resolveActor` returns a user and a workspace without reading them from the request, and the backend is reachable. |
| `prove_isolation` | Runs the isolation suite against the running app as two real users of two different workspaces, and reports each check with the request and the answer that proves it. You supply the two sessions. |
| `explain_error` | What a Filelayer error code means, what causes it and the change that fixes it. An unknown code returns the three nearest codes. |
| `example` | The working code for one task (`setup`, `upload`, `share` or `publicAsset`) for a framework and an auth library, as a list of files with their paths. `setup` is the whole quickstart. |

This release covers Next.js (App Router) and Express, with Clerk, Auth.js or your own session code. Any other combination is refused by name with `unsupported_combo`; it is never answered with a guess.

The tool names, descriptions, input and output schemas, the error catalogue and the examples are generated from the Filelayer specification and shipped in this package as `build-tools.json`. Nothing in them is written by hand, and every example is parsed as TypeScript before it is generated.

## Status in this version

`explain_error` and `example` work now. `init`, `check` and `prove_isolation` run the build functions of `@filelayer/core` 1.0 (`@filelayer/core/build`). Until this package calls them, each one answers `not_available`, names the function it would run, and reads or writes nothing.

## How it answers

A successful call returns the result as `structuredContent`, matching the tool's output schema, and as JSON text for clients that read only text. A refused call sets `isError` and returns `{ code, message }` with any detail beside them, for example `near` for an unknown error code.

## License

Apache-2.0
