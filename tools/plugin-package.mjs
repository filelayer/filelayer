#!/usr/bin/env node
/**
 * THE PLUGIN FOLDER: claude-plugin/, the one folder the plugin directories scan.
 *
 *     node tools/plugin-package.mjs            # check, exit 1 on any difference
 *     node tools/plugin-package.mjs --write    # rewrite claude-plugin/ from its sources
 *     node tools/plugin-package.mjs --self-test
 *
 * WHY THIS FOLDER. Claude's plugin directory holds a submission of
 * claude-plugin/ from this repository, and a submission cannot move to another
 * folder. So the single plugin of D089 (the skill and the build-time MCP
 * server, for Claude Code and Cowork and for Codex and ChatGPT) is built here,
 * and the directory picks each change up as a new version of that listing.
 *
 * WHY A SUBFOLDER. The directory scans every file under the folder it is given.
 * Pointed at the repository root it refused a local MCP server (.mcp.json,
 * which only verified organizations may ship there), scripts, a package.json
 * with scripts and the fake S3 keys of the test suite. This folder holds only
 * .md and .json files and the icon.
 *
 * TWO SWITCHES, in plugin-src/state.json:
 *
 *   release        "0.37": the folder is the skill-only plugin of @filelayer/core
 *                  0.37, built from the root manifest, as it has been since
 *                  19 Nov. "a1": the D089 plugin, built from plugin-src/ and
 *                  packages/mcp. Changed in the commit that releases A1.
 *   claudeServer   false: Claude's manifest carries no mcpServers, because the
 *                  directory refuses a local MCP server from an unverified
 *                  organization; the Codex manifest carries it. true once the
 *                  organization is verified. Only meaningful for "a1".
 *
 * Outputs for "a1", all generated:
 *
 *     claude-plugin/.claude-plugin/plugin.json   Claude's manifest
 *     claude-plugin/.claude-plugin/icon.png      the icon
 *     claude-plugin/.codex-plugin/plugin.json    OpenAI's manifest, the only file in that folder
 *     claude-plugin/.mcp.json                    the build-time MCP server, pinned to the
 *                                                exact version of @filelayer/mcp
 *     claude-plugin/README.md                    at least 40 words outside code blocks
 *     claude-plugin/skills/<skill>/              the skill, .md and .json files only
 *
 * This builds and checks the folder; it submits nothing.
 */
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'claude-plugin';
const ALLOWED = /\.(md|json)$/;
const read = (p) => readFileSync(join(ROOT, p));
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const json = (v) => Buffer.from(JSON.stringify(v, null, 2) + '\n');
const tracked = (prefix) =>
  execFileSync('git', ['ls-files', '-z', '--', prefix], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);

// The skill's .md and .json files, under skills/<name>/ in the folder.
function skillFiles(src, name) {
  const files = new Map();
  for (const f of tracked(src)) if (ALLOWED.test(f)) files.set(`${OUT}/skills/${name}/${f.slice(src.length + 1)}`, read(f));
  return files;
}

// ---- release "0.37": the skill-only plugin, unchanged since 19 Nov ---------

const README_037 = (version) => `# Filelayer, the Agent Skill

This plugin installs one skill, \`filelayer-integration\`, for adding user files to
a SaaS application with [\`@filelayer/core\`](https://www.npmjs.com/package/@filelayer/core):
private uploads, per-user and per-organization permissions, share links that
expire and can be revoked, and an audit trail of every allowed and refused
access, on the application's own Postgres and S3 or R2 bucket.

The skill first decides whether a library is the right answer at all, then
finds what the project already has, mounts the routes that match its runtime,
and checks the result with \`auditIntegration()\`. It describes
\`@filelayer/core\` ${version}; if your installed version differs, copy the skill
from \`node_modules/@filelayer/core/skills/\` instead.

The skill, the library and its MCP server run on your own machines and
infrastructure. They do not collect, store or send any data to Filelayer. The
only network connections they make are to the Postgres database and the S3 or
R2 endpoint you configure, and the credentials you set are used for your own
database and bucket and nothing else.

The library is Apache-2.0: https://github.com/filelayer/filelayer. This folder is
generated from the repository's \`packages/core/skills/filelayer-integration\` by
\`tools/plugin-package.mjs\`.
`;

function build037() {
  const version = readJson('packages/core/package.json').version;
  const { mcpServers, skills, ...rest } = readJson('.claude-plugin/plugin.json');
  // The root manifest's description names the MCP server; this folder has none.
  const WITH_SERVER = ' This plugin adds the integration skill and the filelayer-mcp server.';
  if (!rest.description.endsWith(WITH_SERVER)) {
    throw new Error(`.claude-plugin/plugin.json description no longer ends with "${WITH_SERVER.trim()}"; update tools/plugin-package.mjs`);
  }
  const description = rest.description.slice(0, -WITH_SERVER.length) + ' This plugin adds the integration skill.';
  const files = new Map();
  files.set(`${OUT}/.claude-plugin/plugin.json`, json({ ...rest, description, version, skills: ['./skills/filelayer-integration'] }));
  files.set(`${OUT}/.claude-plugin/icon.png`, read('.claude-plugin/icon.png'));
  files.set(`${OUT}/README.md`, Buffer.from(README_037(version)));
  // The source is the package's copy since D217 (30 Dec 2026): the root skills/ holds the current
  // package's skill, and 0.38's lives only in packages/core, where it ships.
  for (const [k, v] of skillFiles('packages/core/skills/filelayer-integration', 'filelayer-integration')) files.set(k, v);
  return files;
}

// ---- release "a1": the D089 plugin ------------------------------------------

// Claude's directory blocks a package launcher that is not pinned to an exact
// version ("Unpinned npx launcher"). The pin is written here from
// packages/mcp/package.json, so the plugin and the package cannot drift.
const pin = (servers, version) =>
  Object.fromEntries(Object.entries(servers).map(([k, s]) => [k, { ...s, args: s.args.map((a) => (a === '@filelayer/mcp' ? `@filelayer/mcp@${version}` : a)) }]));

const wordsOutsideCode = (md) => md.replace(/```[\s\S]*?```/g, '').split(/\s+/).filter(Boolean).length;

export function buildA1({ src, readme, version, state, skill, icon }) {
  const { mcpServers: unpinned, descriptionWithServer, descriptionSkillOnly, ...listing } = src;
  const mcpServers = pin(unpinned, version);
  const skills = `./skills/${state.skillName}`;
  const claude = state.claudeServer
    ? { ...listing, description: descriptionWithServer, version, skills: [skills], mcpServers: './.mcp.json' }
    : { ...listing, description: descriptionSkillOnly, version, skills: [skills] };
  const codex = { ...listing, description: descriptionWithServer, version, skills: './skills/', mcpServers: './.mcp.json' };
  const files = new Map();
  files.set(`${OUT}/.claude-plugin/plugin.json`, json(claude));
  files.set(`${OUT}/.claude-plugin/icon.png`, icon);
  files.set(`${OUT}/.codex-plugin/plugin.json`, json(codex));
  files.set(`${OUT}/.mcp.json`, json({ mcpServers }));
  // In Claude Code and Cowork the plugin starts no server until the
  // organization is verified, so the README says how to add it by hand.
  const claudeServer = state.claudeServer
    ? ''
    : `\nIn Claude Code and Cowork this plugin installs the skill only. Add the server with:\n\n\`\`\`sh\nclaude mcp add filelayer -- npx -y @filelayer/mcp@${version}\n\`\`\`\n`;
  files.set(`${OUT}/README.md`, Buffer.from(readme.replaceAll('{{version}}', version).replace('{{claudeServer}}', claudeServer)));
  for (const [k, v] of skill) files.set(k, v);
  return files;
}

function currentA1(state) {
  return buildA1({
    src: readJson('plugin-src/plugin.json'),
    readme: readFileSync(join(ROOT, 'plugin-src/README.md'), 'utf8'),
    version: readJson('packages/mcp/package.json').version,
    state,
    skill: skillFiles(state.skillSource, state.skillName),
    icon: read('.claude-plugin/icon.png'),
  });
}

// ---- checks -------------------------------------------------------------------

export function problemsOf(files, state) {
  const p = [];
  for (const k of files.keys()) {
    if (!(ALLOWED.test(k) || k === `${OUT}/.claude-plugin/icon.png`)) p.push(`${k}: only .md, .json and the icon belong in ${OUT}/`);
  }
  const claudeKey = `${OUT}/.claude-plugin/plugin.json`;
  const claude = JSON.parse(files.get(claudeKey) ?? '{}');
  const readme = files.get(`${OUT}/README.md`)?.toString();
  if (readme && /\{\{\w+\}\}/.test(readme)) p.push(`${OUT}/README.md keeps an unfilled {{placeholder}}`);
  if (!readme || wordsOutsideCode(readme) < 40) p.push(`${OUT}/README.md is missing or has fewer than 40 words outside code blocks`);
  const skillMd = [...files.keys()].filter((k) => k.endsWith('/SKILL.md'));
  if (skillMd.length !== 1) p.push(`${OUT}/ must hold exactly one SKILL.md, not ${skillMd.length}`);

  if (state.release === '0.37') {
    if ('mcpServers' in claude) p.push(`${claudeKey} declares mcpServers, which the plugin directory refuses for an unverified organization`);
    for (const k of files.keys()) if (k.startsWith(`${OUT}/.codex-plugin/`) || k === `${OUT}/.mcp.json`) p.push(`${k} belongs to the A1 plugin, not to release 0.37`);
    return p;
  }

  const codexKey = `${OUT}/.codex-plugin/plugin.json`;
  const codex = JSON.parse(files.get(codexKey) ?? '{}');
  const version = claude.version;
  for (const k of new Set([...Object.keys(claude), ...Object.keys(codex)])) {
    if (['skills', 'mcpServers', 'description'].includes(k)) continue;
    if (JSON.stringify(claude[k]) !== JSON.stringify(codex[k])) p.push(`the two manifests disagree on "${k}"`);
  }
  if (codex.mcpServers !== './.mcp.json') p.push(`${codexKey} must point mcpServers at ./.mcp.json`);
  if (state.claudeServer && claude.mcpServers !== './.mcp.json') p.push(`${claudeKey} must point mcpServers at ./.mcp.json once the organization is verified`);
  if (!state.claudeServer && 'mcpServers' in claude) p.push(`${claudeKey} declares mcpServers, which the plugin directory refuses for an unverified organization`);
  const mcp = JSON.parse(files.get(`${OUT}/.mcp.json`) ?? '{}');
  const servers = Object.values(mcp.mcpServers ?? {});
  if (servers.length !== 1 || !servers[0].args?.some((a) => a.startsWith('@filelayer/mcp'))) p.push('.mcp.json must start exactly one server, @filelayer/mcp');
  for (const s of servers) for (const a of s.args ?? []) {
    if (a.startsWith('@filelayer/mcp') && a !== `@filelayer/mcp@${version}`) p.push(`.mcp.json runs ${a}, not the exact version @filelayer/mcp@${version}`);
  }
  // Written here, so they carry no em dash. The skill is copied as it is.
  for (const k of [claudeKey, codexKey, `${OUT}/.mcp.json`, `${OUT}/README.md`]) {
    if (/—/.test(files.get(k)?.toString() ?? '')) p.push(`an em dash in ${k}`);
  }
  return p;
}

function diff(want, have) {
  const p = [];
  for (const [rel, bytes] of want) {
    const got = have.get(rel);
    if (!got) p.push(`${rel} is missing`);
    else if (!got.equals(bytes)) p.push(`${rel} differs from its source`);
  }
  for (const rel of have.keys()) if (!want.has(rel)) p.push(`${rel} has no source`);
  return p;
}

function onDisk(want) {
  const have = new Map();
  for (const f of tracked(OUT)) if (existsSync(join(ROOT, f))) have.set(f, read(f));
  // An untracked file in the folder would be submitted too, but is invisible
  // to git; read what is on disk for the expected paths as well.
  for (const rel of want.keys()) if (!have.has(rel) && existsSync(join(ROOT, rel))) have.set(rel, read(rel));
  return have;
}

const state = readJson('plugin-src/state.json');
if (!['0.37', 'a1'].includes(state.release)) throw new Error(`plugin-src/state.json: release is "${state.release}", not "0.37" or "a1"`);
const want = state.release === 'a1' ? currentA1(state) : build037();

if (process.argv.includes('--self-test')) {
  const a1State = { ...state, release: 'a1', claudeServer: false };
  const a1 = currentA1(a1State);
  const edit = (m, k, fn) => { const n = new Map(m); n.set(k, Buffer.from(fn(n.get(k).toString()))); return n; };
  const setJson = (m, k, fn) => edit(m, k, (s) => JSON.stringify(fn(JSON.parse(s))));
  const claudeKey = `${OUT}/.claude-plugin/plugin.json`;
  const cases = [
    ['release 0.37 as built', build037(), { release: '0.37' }, true],
    ['release a1 as built', a1, a1State, true],
    ['release a1 verified as built', currentA1({ ...a1State, claudeServer: true }), { ...a1State, claudeServer: true }, true],
    ['0.37: mcpServers in the manifest', setJson(build037(), claudeKey, (m) => ({ ...m, mcpServers: './.mcp.json' })), { release: '0.37' }, false],
    ['0.37: an A1 file in the folder', new Map([...build037(), [`${OUT}/.mcp.json`, Buffer.from('{}')]]), { release: '0.37' }, false],
    ['a1 unverified: mcpServers in Claude\'s manifest', setJson(a1, claudeKey, (m) => ({ ...m, mcpServers: './.mcp.json' })), a1State, false],
    ['a1 verified: no mcpServers in Claude\'s manifest', a1, { ...a1State, claudeServer: true }, false],
    ['manifests disagree', setJson(a1, `${OUT}/.codex-plugin/plugin.json`, (m) => ({ ...m, homepage: 'https://example.com' })), a1State, false],
    ['a second MCP server', setJson(a1, `${OUT}/.mcp.json`, () => ({ mcpServers: { a: { args: ['@filelayer/mcp@0.0.0'] }, b: { args: ['x'] } } })), a1State, false],
    ['an unpinned launcher', setJson(a1, `${OUT}/.mcp.json`, () => ({ mcpServers: { filelayer: { command: 'npx', args: ['-y', '@filelayer/mcp'] } } })), a1State, false],
    ['a pin to another version', setJson(a1, `${OUT}/.mcp.json`, () => ({ mcpServers: { filelayer: { command: 'npx', args: ['-y', '@filelayer/mcp@9.9.9'] } } })), a1State, false],
    ['an em dash in a manifest', edit(a1, claudeKey, (s) => s.replace('"name"', '"x": "a — b", "name"')), a1State, false],
    ['a README under 40 words', new Map([...a1, [`${OUT}/README.md`, Buffer.from('# Filelayer\n\nShort.\n```\n' + 'word '.repeat(80) + '\n```\n')]]), a1State, false],
    ['an unfilled placeholder', new Map([...a1, [`${OUT}/README.md`, Buffer.concat([a1.get(`${OUT}/README.md`), Buffer.from('\n{{version}}\n')])]]), a1State, false],
    ['no SKILL.md', new Map([...a1].filter(([k]) => !k.endsWith('/SKILL.md'))), a1State, false],
    ['a script in the folder', new Map([...a1, [`${OUT}/run.mjs`, Buffer.from('x')]]), a1State, false],
  ];
  let bad = 0;
  for (const [name, files, st, ok] of cases) {
    const clean = problemsOf(files, st).length === 0;
    if (clean !== ok) { bad++; console.error(`  self-test FAILED: ${name} was ${clean ? 'accepted' : 'refused'}`); }
  }
  const skill = [...want.keys()].find((k) => k.endsWith('/SKILL.md'));
  const copy = (fn) => { const m = new Map(want); fn(m); return m; };
  const diffs = [
    ['an edited copy', copy((m) => m.set(skill, Buffer.concat([want.get(skill), Buffer.from('\nedited in the copy only\n')]))), 1],
    ['a missing file', copy((m) => m.delete(skill)), 1],
    ['an extra file', copy((m) => m.set(`${OUT}/notes.md`, Buffer.from('x'))), 1],
    ['an identical copy', new Map(want), 0],
  ];
  for (const [name, have, n] of diffs) if (diff(want, have).length !== n) { bad++; console.error(`  self-test FAILED: ${name}`); }
  if (bad) process.exit(1);
  console.log(`plugin-package --self-test: ${cases.length + diffs.length} cases correct, for releases 0.37 and a1 and for Claude's manifest before and after verification.`);
  process.exit(0);
}

const problems = problemsOf(want, state);
if (problems.length) {
  console.error(`plugin-package: FAILED\n${problems.map((x) => `  - ${x}`).join('\n')}`);
  process.exit(1);
}
if (process.argv.includes('--write')) {
  rmSync(join(ROOT, OUT), { recursive: true, force: true });
  for (const [rel, bytes] of want) {
    mkdirSync(dirname(join(ROOT, rel)), { recursive: true });
    writeFileSync(join(ROOT, rel), bytes);
  }
  console.log(`plugin-package: wrote ${want.size} file(s) under ${OUT}/ (release ${state.release}).`);
  process.exit(0);
}
const d = diff(want, onDisk(want));
if (d.length) {
  console.error(`plugin-package: FAILED\n${d.map((x) => `  - ${x}`).join('\n')}\n  Run node tools/plugin-package.mjs --write.`);
  process.exit(1);
}
console.log(`plugin-package: clean. ${OUT}/ is release ${state.release}${state.release === 'a1' ? `, Claude's manifest ${state.claudeServer ? 'with' : 'without'} the MCP server` : ''}; ${want.size} file(s) match their sources.`);
