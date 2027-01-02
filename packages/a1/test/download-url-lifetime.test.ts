// A signed download URL lives 10 seconds by default, down from 60 in the alphas, so a URL handed
// out just before a link is revoked or a file is trashed stops sooner. What the handler checks is
// when a request ARRIVES: a download that started inside the lifetime runs to its end however long
// it takes, and a request that arrives after it, a Range request to resume included, answers 404.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { filelayer, MemoryStorage, type ActorContext, type Settings, type StorageAdapter } from '../src/index.ts';

const APP = 'http://app.test';
const actor: ActorContext = { user: 'ana', workspace: 'org_1', role: 'member' };
const opened: PGlite[] = [];
after(async () => { for (const db of opened) await db.close(); });

/** A store whose reads stop after the first chunk until `release()`: a download that is still running. */
function slowStore(): { storage: StorageAdapter; release: () => void; firstChunk: Promise<void> } {
  const inner = new MemoryStorage();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let sawFirst!: () => void;
  const firstChunk = new Promise<void>((r) => { sawFirst = r; });
  const storage = new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop !== 'read') {
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      }
      return async (key: string, range?: unknown) => {
        const whole = new Uint8Array(await new Response(await target.read(key, range as never)).arrayBuffer());
        const half = Math.floor(whole.length / 2);
        let step = 0;
        return new ReadableStream<Uint8Array>({
          async pull(c) {
            if (step === 0) { step = 1; c.enqueue(whole.slice(0, half)); sawFirst(); return; }
            if (step === 1) { step = 2; await gate; c.enqueue(whole.slice(half)); return; }
            c.close();
          },
        });
      };
    },
  }) as StorageAdapter;
  return { storage, release, firstChunk };
}

async function setup(storage: StorageAdapter, settings: Settings = {}) {
  const db = new PGlite();
  opened.push(db);
  const fl = filelayer({ database: db, storage, publicUrl: APP, signingSecret: 'lifetime-signing-secret-32-characters', resolveActor: () => actor, settings });
  await fl.ready();
  const body = new TextEncoder().encode('0123456789abcdefghij');
  const u = await fl.uploads.create({ actor, name: 'a.txt', size: body.length, contentType: 'text/plain', access: 'workspace' }) as any;
  const sent = await fl.handlers.fetch(new Request(u.put.url, { method: 'PUT', headers: u.put.headers, body }));
  assert.equal(sent.status, 200, await sent.text());
  const file = await fl.uploads.complete(u.id, { actor }) as any;
  return { fl, file, body };
}

/** Moves the clock the core reads (Date.now) forward, until the returned function puts it back. */
function advance(ms: number): () => void {
  const real = Date.now;
  Date.now = () => real() + ms;
  return () => { Date.now = real; };
}

test('the default lifetime of a download URL is 10 seconds', async () => {
  const { fl, file } = await setup(new MemoryStorage());
  const before = Date.now();
  const d = await fl.files.downloadUrl(file.id, { actor }) as any;
  const lives = Date.parse(d.expiresAt) - before;
  assert.ok(lives > 9_000 && lives <= 10_500, `expiresAt is ${lives} ms away, not 10 s`);
  assert.equal((await fl.handlers.fetch(new Request(d.url))).status, 200);
});

test('downloadUrlLifetime still sets it', async () => {
  const { fl, file } = await setup(new MemoryStorage(), { downloadUrlLifetime: '60s' });
  const before = Date.now();
  const d = await fl.files.downloadUrl(file.id, { actor }) as any;
  const lives = Date.parse(d.expiresAt) - before;
  assert.ok(lives > 59_000 && lives <= 60_500, `expiresAt is ${lives} ms away, not 60 s`);
});

test('a request that arrives after 10 seconds answers 404, a Range request to resume included', async () => {
  const { fl, file } = await setup(new MemoryStorage());
  const d = await fl.files.downloadUrl(file.id, { actor }) as any;
  const restore = advance(10_001);
  try {
    assert.equal((await fl.handlers.fetch(new Request(d.url))).status, 404);
    assert.equal((await fl.handlers.fetch(new Request(d.url, { headers: { range: 'bytes=10-' } }))).status, 404);
  } finally { restore(); }
});

test('a download that started inside the 10 seconds runs to its end after them', async () => {
  const slow = slowStore();
  const { fl, file, body } = await setup(slow.storage);
  const d = await fl.files.downloadUrl(file.id, { actor }) as any;
  const r = await fl.handlers.fetch(new Request(d.url));
  assert.equal(r.status, 200);
  const reading = new Response(r.body).arrayBuffer();
  await slow.firstChunk;
  const restore = advance(60_000);
  try {
    slow.release();
    assert.deepEqual(new Uint8Array(await reading), body, 'the whole file, though the URL expired while it was being sent');
    assert.equal((await fl.handlers.fetch(new Request(d.url))).status, 404, 'and the same URL, asked again now, is refused');
  } finally { restore(); }
});
