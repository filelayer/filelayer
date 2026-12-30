---
path: /guides/agent-skill
title: Filelayer Agent Skill, and rules for Cursor, CLAUDE.md and AGENTS.md
description: The Agent Skill that ships inside the filelayer package, how to copy it into a project, and its rules as blocks to paste into a Cursor project rule, CLAUDE.md or AGENTS.md.
replaces: web/skill.html
---

# Filelayer Agent Skill, and rules for Cursor, CLAUDE.md and AGENTS.md

> **Alpha.** This page is written against `filelayer@1.0.0-alpha.6`. What may still change before 1.0 is in the [stability policy](/stability).

The `filelayer` package ships an Agent Skill: a folder with a `SKILL.md` that a coding agent loads when a task looks like one it covers. It covers adding user files to a SaaS app: uploads, private files per workspace, share links, public assets and trash. The agent decides whether to load it from its description, which each block below carries as the package ships it.

## Copy the skill into your project

The skill is in the package, so you take it from your own `node_modules`. That copy is the skill of the version you installed, not of whatever is newest.

```sh
npm install filelayer@next pg
mkdir -p .claude/skills
cp -r node_modules/filelayer/skills/filelayer .claude/skills/
```

`.claude/skills/` is where Claude Code reads a project's skills from. Other agents look in other places, and their own documentation says where.

## Or install it from the repository

The `skills` command line installs a skill from a GitHub repository:

```sh
npx skills add filelayer/filelayer
```

This repository lists one skill to it, `filelayer`, this one. To name it, add `--skill filelayer`. The skill of the earlier library is in the same repository and is not listed unless you name it.

That copy comes from the repository's main branch, not from the version you installed, so it can describe API your version does not have yet. If the two differ, the copy in `node_modules` above is the one that matches your code.

## Or paste its rules into your agent's rules file

An agent that does not load skills reads a rules file instead. Each block below is the Rules section of the skill in `filelayer@1.0.0-alpha.6`, generated from the `SKILL.md` that version ships, with the skill's description. Paste the one for your agent. Each block says which version it comes from, so a copy that has gone stale after an upgrade can be told apart.

### Cursor

A project rule in `.cursor/rules/`. The front matter is Cursor's; its documentation is the authority on the format.

{{rules: .cursor/rules/filelayer.mdc}}

### Claude Code

A section of the project's `CLAUDE.md`.

{{rules: CLAUDE.md}}

### Agents that read AGENTS.md

A section of the project's `AGENTS.md`.

{{rules: AGENTS.md}}

## What the rules leave out

The rules are the part an agent must not get wrong: where the user and the workspace come from, what not to build around the API, and what to run before shipping. The skill also has the setup, the roles table, the operations, the storage adapters and what to do when something fails. An agent that only has the rules can read those in the package: `node_modules/filelayer/skills/filelayer/SKILL.md`, and the longer `node_modules/filelayer/llms-full.txt`.

To check what the agent built, in your running app, read [Prove isolation](/prove-isolation).
