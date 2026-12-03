#!/usr/bin/env node
/**
 * THE SINGLE PLUGIN PACKAGE (D089): one folder, plugin/, installable in Claude
 * Code and Cowork and in Codex and ChatGPT.
 *
 *     node tools/plugin-package.mjs            # check, exit 1 on any difference
 *     node tools/plugin-package.mjs --write    # rebuild plugin/ from its sources
 *     node tools/plugin-package.mjs --self-test
 *
 * Sources: plugin-src/plugin.json (the listing fields and the MCP server),
 * plugin-src/README.md (the listing's description in Claude's directory),
 * packages/mcp/package.json (the version) and skills/filelayer-integration (the
 * skill). Outputs, all generated:
 *
 *     plugin/.claude-plugin/plugin.json   Claude's manifest
 *     plugin/.codex-plugin/plugin.json    OpenAI's manifest, the only file in that folder
 *     plugin/.mcp.json                    the build-time MCP server, shared by both,
 *                                         pinned to the exact version of @filelayer/mcp
 *     plugin/README.md                    at least 40 words outside code blocks
 *     plugin/skills/filelayer-integration the skill, .md and .json files only
 *
 * Both manifests name the same skill and the same .mcp.json, so the two
 * directories cannot describe different plugins. This only builds the folder;
 * it submits nothing.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = 'plugin';
const SKILL = 'skills/filelayer-integration';

function walk(dir, acc = []) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(md|json)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

// Claude's directory blocks a package launcher that is not pinned to an exact
// version ("Unpinned npx launcher"). The pin is written here from
// packages/mcp/package.json, so the plugin and the package cannot drift.
const pin = (servers, version) =>
  Object.fromEntries(Object.entries(servers).map(([k, s]) => [k, { ...s, args: s.args.map((a) => (a === '@filelayer/mcp' ? `@filelayer/mcp@${version}` : a)) }]));

const wordsOutsideCode = (md) => md.replace(/```[\s\S]*?```/g, '').split(/\s+/).filter(Boolean).length;

export function build(src, version, skillFiles, readme) {
  const { mcpServers: unpinned, ...listing } = src;
  const mcpServers = pin(unpinned, version);
  const files = new Map();
  const json = (v) => JSON.stringify(v, null, 2) + '\n';
  files.set(`${OUT}/.claude-plugin/plugin.json`, json({ ...listing, version, skills: [`./${SKILL}`], mcpServers: './.mcp.json' }));
  files.set(`${OUT}/.codex-plugin/plugin.json`, json({ ...listing, version, skills: './skills/', mcpServers: './.mcp.json' }));
  files.set(`${OUT}/.mcp.json`, json({ mcpServers }));
  files.set(`${OUT}/README.md`, readme);
  for (const [path, text] of skillFiles) files.set(`${OUT}/${path}`, text);
  return files;
}

function problemsOf(files) {
  const p = [];
  const claude = JSON.parse(files.get(`${OUT}/.claude-plugin/plugin.json`));
  const codex = JSON.parse(files.get(`${OUT}/.codex-plugin/plugin.json`));
  for (const k of new Set([...Object.keys(claude), ...Object.keys(codex)])) {
    if (k === 'skills') continue;
    if (JSON.stringify(claude[k]) !== JSON.stringify(codex[k])) p.push(`the two manifests disagree on "${k}"`);
  }
  const mcp = JSON.parse(files.get(`${OUT}/.mcp.json`));
  const servers = Object.values(mcp.mcpServers ?? {});
  const version = claude.version;
  if (servers.length !== 1 || !servers[0].args?.some((a) => a.startsWith('@filelayer/mcp'))) p.push('.mcp.json must start exactly one server, @filelayer/mcp');
  for (const s of servers) for (const a of s.args ?? []) {
    if (a.startsWith('@filelayer/mcp') && a !== `@filelayer/mcp@${version}`) p.push(`.mcp.json runs ${a}, not the exact version @filelayer/mcp@${version}`);
  }
  const readme = files.get(`${OUT}/README.md`);
  if (!readme || wordsOutsideCode(readme) < 40) p.push('plugin/README.md is missing or has fewer than 40 words outside code blocks');
  // The manifests and .mcp.json are written here, so they carry no em dash.
  // The skill is copied as it is: the 0.37 skill still has some, and the A1
  // skill generated from the specification replaces it.
  for (const k of [`${OUT}/.claude-plugin/plugin.json`, `${OUT}/.codex-plugin/plugin.json`, `${OUT}/.mcp.json`]) {
    if (/—/.test(files.get(k))) p.push(`an em dash in ${k}`);
  }
  if (!files.has(`${OUT}/${SKILL}/SKILL.md`)) p.push('the skill has no SKILL.md');
  return p;
}

function current() {
  const src = JSON.parse(readFileSync(join(ROOT, 'plugin-src/plugin.json'), 'utf8'));
  const version = JSON.parse(readFileSync(join(ROOT, 'packages/mcp/package.json'), 'utf8')).version;
  const skill = walk(SKILL).map((p) => [p, readFileSync(join(ROOT, p), 'utf8')]);
  const readme = readFileSync(join(ROOT, 'plugin-src/README.md'), 'utf8');
  return build(src, version, skill, readme);
}

if (process.argv.includes('--self-test')) {
  const base = current();
  const cases = [
    ['as built', (f) => f, true],
    ['manifests disagree', (f) => { const m = JSON.parse(f.get(`${OUT}/.codex-plugin/plugin.json`)); m.description = 'other'; f.set(`${OUT}/.codex-plugin/plugin.json`, JSON.stringify(m)); return f; }, false],
    ['a second MCP server', (f) => { f.set(`${OUT}/.mcp.json`, JSON.stringify({ mcpServers: { a: { args: ['@filelayer/mcp'] }, b: { args: ['x'] } } })); return f; }, false],
    ['an em dash in a manifest', (f) => { const k = `${OUT}/.claude-plugin/plugin.json`; f.set(k, f.get(k).replace('Private', 'Private — ')); return f; }, false],
    ['no SKILL.md', (f) => { f.delete(`${OUT}/${SKILL}/SKILL.md`); return f; }, false],
    ['an unpinned launcher', (f) => { f.set(`${OUT}/.mcp.json`, JSON.stringify({ mcpServers: { filelayer: { command: 'npx', args: ['-y', '@filelayer/mcp'] } } })); return f; }, false],
    ['a pin to another version', (f) => { f.set(`${OUT}/.mcp.json`, JSON.stringify({ mcpServers: { filelayer: { command: 'npx', args: ['-y', '@filelayer/mcp@9.9.9'] } } })); return f; }, false],
    ['a README under 40 words', (f) => { f.set(`${OUT}/README.md`, '# Filelayer\n\nShort.\n```\n' + 'word '.repeat(80) + '\n```\n'); return f; }, false],
  ];
  let bad = 0;
  for (const [name, mutate, ok] of cases) {
    const clean = problemsOf(mutate(new Map(base))).length === 0;
    if (clean !== ok) { bad++; console.error(`  self-test FAILED: ${name} was ${clean ? 'accepted' : 'refused'}`); }
  }
  if (bad) process.exit(1);
  console.log(`plugin-package --self-test: ${cases.length} cases; disagreeing manifests, a second server, an em dash, a missing skill, an unpinned or mispinned launcher and a short README are refused.`);
  process.exit(0);
}

const want = current();
const problems = problemsOf(want);
if (problems.length) {
  console.error(`plugin-package: FAILED\n${problems.map((x) => `  - ${x}`).join('\n')}`);
  process.exit(1);
}
const have = existsSync(join(ROOT, OUT)) ? walkAll(OUT) : [];
function walkAll(dir, acc = []) {
  for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkAll(p, acc);
    else acc.push(p);
  }
  return acc;
}
if (process.argv.includes('--write')) {
  rmSync(join(ROOT, OUT), { recursive: true, force: true });
  for (const [p, text] of want) {
    mkdirSync(dirname(join(ROOT, p)), { recursive: true });
    writeFileSync(join(ROOT, p), text);
  }
  console.log(`plugin-package: wrote ${want.size} file(s) under ${OUT}/.`);
} else {
  const diff = [];
  for (const [p, text] of want) if (!existsSync(join(ROOT, p)) || readFileSync(join(ROOT, p), 'utf8') !== text) diff.push(`${p} differs from its sources`);
  for (const p of have) if (!want.has(p)) diff.push(`${p} is not built from any source`);
  if (diff.length) {
    console.error(`plugin-package: FAILED\n${diff.map((x) => `  - ${x}`).join('\n')}\n  Run node tools/plugin-package.mjs --write.`);
    process.exit(1);
  }
  console.log(`plugin-package: clean. ${want.size} file(s) under ${OUT}/ match their sources; both manifests agree.`);
}
