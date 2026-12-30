# The Agent Skill, which ships in the package

If a coding agent is going to do the integration, there is an
[Agent Skill](https://code.claude.com/docs/en/skills) for it, inside the npm
package:

```bash
mkdir -p .claude/skills
cp -r node_modules/@filelayer/core/skills/filelayer-integration .claude/skills/
```

Committed under `.claude/skills/` it applies to every session in that
repository, so a colleague's agent gets it too. `~/.claude/skills/` instead
makes it personal to one machine.

**Copy it out of your own `node_modules`, not out of a repository.** The copy
in the package carries the version it describes and cannot drift from what you
installed; a copy taken from the default branch describes whatever is newest,
which may be API your version does not have. In this repository the skill
lives in `packages/core/skills/filelayer-integration/`, the folder the package
ships, and a build gate keeps its version stamp current.

**From a skills directory.** `npx skills add filelayer/filelayer` installs the
skill of `filelayer`, the package that replaces this one, not this skill. This
one is marked `metadata.internal` so that the `skills` CLI does not list it
next to that one; name it to install it from the repository:

```bash
npx skills add filelayer/filelayer --skill filelayer-integration
```

That copy comes from this repository's default branch, so check the version
stamp at the top of its `SKILL.md` against the version in your `package.json`.
If they differ, copy it from `node_modules` instead, as above. `internal` is a
convention of that CLI; a skills directory that does not honour it may list
both skills, and there `--skill filelayer` picks the current one.

There is also a Claude Code plugin in this repository, installed from the
`claude-plugin/` folder
([its manifest](https://github.com/filelayer/filelayer/blob/main/claude-plugin/.claude-plugin/plugin.json)).
It holds the skill only, not the `filelayer-mcp` server: add the server as
[`docs/MCP.md`](MCP.md) says. Pointing `claude --plugin-dir` at the repository
root instead is for working on this repository: the root manifest also names the
server, and it loads two skills.

What it does: decides out loud whether a library is the right answer at all,
finds out what the project already has, picks the API tier, mounts the handler
that matches the runtime, and then proves the result with `auditIntegration()`
rather than declaring success. Graded blind against the same scenarios with and
without it, it scored 23/24 against 13/24; the numbers, what they do not
establish, and the mistakes found while measuring are in
[`skills/filelayer-integration/evals/MEASUREMENT.md`](https://github.com/filelayer/filelayer/blob/main/packages/core/skills/filelayer-integration/evals/MEASUREMENT.md).

---

Back to the [README](https://github.com/filelayer/filelayer/blob/main/README.md) · [Quickstart](https://github.com/filelayer/filelayer/blob/main/docs/QUICKSTART.md) · [what it does not do](https://github.com/filelayer/filelayer/blob/main/LIMITATIONS.md)
