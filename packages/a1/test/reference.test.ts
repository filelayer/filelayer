// The server calls REFERENCE.md and SKILL.md show, run as written against a real instance. Each must
// reach the operation: it may fail on what the example names (a file that is not there here), never
// on its own form (invalid_argument, unauthenticated, or a TypeError from a wrong signature).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory, FilelayerError, type ActorContext } from '../src/index.ts';

const root = join(import.meta.dirname, '..');

/** operation name -> the server call under "Server call" in its section. */
function calls(markdown: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const section of markdown.split(/^### /m).slice(1)) {
    const name = /^`([^`]+)`/.exec(section)?.[1];
    const call = /Server call, with the example's values:\n\n```ts\n([^\n]+)\n```/.exec(section)?.[1];
    if (name && call) out.set(name, call);
  }
  return out;
}

test('every server call in REFERENCE.md reaches its operation, and SKILL.md shows the same calls', async () => {
  const reference = calls(readFileSync(join(root, 'docs/REFERENCE.md'), 'utf8'));
  assert.ok(reference.size >= 10, `${reference.size} calls`);
  assert.equal(reference.get('uploads.create'), 'await fl.uploads.create({ actor, name: "contract.pdf", size: 48213, contentType: "application/pdf" })');
  const skill = readFileSync(join(root, 'skills/filelayer/SKILL.md'), 'utf8');
  for (const [name, call] of reference) assert.ok(skill.includes(`\`${name}\``) && skill.includes(`Server: \`${call}\``), `SKILL.md shows ${name} as ${call}`);

  const db = new PGlite();
  const actor: ActorContext = { user: 'alice', workspace: 'acme', role: 'owner' };
  const fl = filelayer({ database: db, storage: memory(), publicUrl: 'http://localhost:3000', signingSecret: 'reference-test-secret', resolveActor: () => actor });
  await fl.ready();
  for (const [name, call] of reference) {
    const run = new Function('fl', 'actor', `return (async () => { ${call}; })();`) as (f: typeof fl, a: ActorContext) => Promise<void>;
    try {
      await run(fl, actor);
    } catch (e) {
      assert.ok(e instanceof FilelayerError, `${name}: ${call} threw ${String(e)}`);
      assert.ok(!['invalid_argument', 'unauthenticated'].includes(e.code), `${name}: ${call} failed on its form: ${e.code} ${JSON.stringify((e as { param?: string }).param ?? '')}`);
    }
  }
  await db.close();
});

test('the storage section names the options s3() takes, and only those', () => {
  const reference = readFileSync(join(root, 'docs/REFERENCE.md'), 'utf8');
  const section = reference.slice(reference.indexOf('## Storage (self-hosted)'), reference.indexOf('## Operations'));
  const documented = [...section.matchAll(/^\| `(\w+)` \|/gm)].map((m) => m[1]).sort();
  const source = readFileSync(join(root, 'src/storage-s3.ts'), 'utf8');
  const iface = source.slice(source.indexOf('export interface S3Options {'), source.indexOf('}', source.indexOf('export interface S3Options {')));
  const declared = [...iface.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]).sort();
  assert.deepEqual(documented, declared);
  assert.match(section, /pathStyle: true/);
  assert.match(section, /not forcePathStyle/);
});
