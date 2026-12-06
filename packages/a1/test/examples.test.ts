// The setup code init writes, run as written: its resolveActor, with the auth library replaced by a
// stub, mounted on a real instance. What a Clerk organization role outside the mapping can read.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, memory, type ActorContext } from '../src/index.ts';
import { EXAMPLES } from '../src/generated/examples.ts';

const db = new PGlite();
after(() => db.close());
const APP = 'http://app.test';

type Clerk = { userId: string | null; orgId: string | null; orgRole?: string };
const stub = globalThis as unknown as { __clerk: Clerk };

/** The example's setup file, with filelayer() returning its options and Clerk answering the stub. */
async function exampleResolveActor(framework: 'next' | 'express'): Promise<(request: unknown) => Promise<ActorContext | null> | ActorContext | null> {
  const file = EXAMPLES['setup']![framework]!['clerk']!.find((f) => f.path.endsWith('filelayer.ts'))!;
  const code = file.code
    .replace('import { filelayer } from "filelayer";', 'const filelayer = (options: unknown) => options;')
    .replace('import { auth } from "@clerk/nextjs/server";', 'const auth = async () => (globalThis as any).__clerk;')
    .replace('import { getAuth } from "@clerk/express";', 'const getAuth = (_req: unknown) => (globalThis as any).__clerk;');
  assert.doesNotMatch(code, /from "@clerk/, 'every Clerk import was replaced');
  const dir = mkdtempSync(join(tmpdir(), 'fl-example-'));
  writeFileSync(join(dir, 'setup.ts'), code);
  const mod = await import(pathToFileURL(join(dir, 'setup.ts')).href) as { fl: { resolveActor: (r: unknown) => Promise<ActorContext | null> | ActorContext | null } };
  return mod.fl.resolveActor;
}

for (const framework of ['next', 'express'] as const) {
  test(`${framework}/clerk: a Clerk role outside the mapping reads nothing`, async () => {
    const resolveActor = await exampleResolveActor(framework);
    const org = `org_${framework}`;
    const as = (orgRole: string) => ({ userId: `user_${orgRole}`, orgId: org, orgRole });

    stub.__clerk = as('org:billing');
    assert.equal((await resolveActor({}))?.role, null, 'no role for a Clerk role it does not map');
    stub.__clerk = as('constructor');
    assert.equal((await resolveActor({}))?.role, null, 'nor for a name Object.prototype carries');

    const fl = filelayer({ database: db, storage: memory(), publicUrl: APP, signingSecret: 'examples', resolveActor });
    const at = (path: string) => `${APP}${fl.options.mount}${path}`;
    const json = (method: string, path: string, body?: unknown) => fl.handlers.fetch(new Request(at(path), { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }));

    stub.__clerk = as('org:member');
    const u = await (await json('POST', '/uploads', { name: 'team.txt', size: 3, access: 'workspace' })).json();
    const put = await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body: new TextEncoder().encode('abc') }));
    assert.equal(put.status, 200);
    const file = await (await json('POST', `/uploads/${u.id}/complete`)).json();
    assert.equal(file.access, 'workspace');
    assert.equal((await (await json('GET', '/files')).json()).files.length, 1, 'a member reads the workspace file');

    stub.__clerk = as('org:billing');
    const list = await json('GET', '/files');
    assert.equal(list.status, 404, 'the unmapped role is not a member: not_found');
    assert.equal((await list.json()).error.code, 'not_found');
    assert.equal((await json('GET', `/files/${file.id}`)).status, 404);
    assert.equal((await fl.handlers.fetch(new Request(at(`/files/${file.id}/content`)))).status, 404);
  });
}
