// A directory on the local disk. Node only.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import { TooLarge, type ByteRange, type StorageAdapter, type StoredObject } from './storage.ts';

/** Files under one directory. Writes go to a temporary name first, so a half-written object never shows. */
export class DiskStorage implements StorageAdapter {
  readonly provider = 'disk';
  readonly #root: string;

  constructor(root: string) {
    this.#root = resolve(root);
  }

  #path(key: string): string {
    const p = resolve(this.#root, ...key.split('/'));
    if (!p.startsWith(this.#root + sep)) throw new Error('key outside the storage root');
    return p;
  }

  async write(key: string, body: ReadableStream<Uint8Array>, _contentType: string, limit: number): Promise<number> {
    const target = this.#path(key);
    await mkdir(dirname(target), { recursive: true });
    const temp = join(dirname(target), `.tmp-${randomUUID()}`);
    let size = 0;
    const counted = async function* (source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        size += chunk.byteLength;
        if (size > limit) throw new TooLarge();
        yield chunk;
      }
    };
    try {
      await pipeline(Readable.fromWeb(body as never), counted, createWriteStream(temp));
      await rename(temp, target);
    } catch (e) {
      await rm(temp, { force: true });
      throw e;
    }
    return size;
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const s = await stat(this.#path(key));
      return { size: s.size, contentType: 'application/octet-stream' };
    } catch {
      return null;
    }
  }

  async read(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const stream = createReadStream(this.#path(key), range ? { start: range.start, end: range.end } : {});
    return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
  }

  async delete(key: string): Promise<void> {
    await rm(this.#path(key), { force: true });
  }
}
