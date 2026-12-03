// Where the bytes go. The core never builds a key from anything a user sent: keys are made of ids.
// Stores that cannot sign URLs (disk, memory) receive and serve bytes through the mounted handler,
// on routes authorised by a short-lived token the core signs; an S3 store signs its own URLs.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';

export interface StoredObject {
  size: number;
  contentType: string;
}

export interface ByteRange {
  start: number;
  end: number; // inclusive
}

export interface StorageAdapter {
  readonly provider: string;
  /** Write an object from a stream, refusing more than `limit` bytes. Returns the bytes written. */
  write(key: string, body: ReadableStream<Uint8Array>, contentType: string, limit: number): Promise<number>;
  head(key: string): Promise<StoredObject | null>;
  read(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>>;
  delete(key: string): Promise<void>;
}

export class TooLarge extends Error {}

/** For tests and examples. Nothing survives the process. */
export class MemoryStorage implements StorageAdapter {
  readonly provider = 'memory';
  readonly #objects = new Map<string, { bytes: Uint8Array; contentType: string }>();

  async write(key: string, body: ReadableStream<Uint8Array>, contentType: string, limit: number): Promise<number> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > limit) throw new TooLarge();
      chunks.push(chunk);
    }
    this.#objects.set(key, { bytes: Buffer.concat(chunks), contentType });
    return size;
  }

  async head(key: string): Promise<StoredObject | null> {
    const o = this.#objects.get(key);
    return o ? { size: o.bytes.byteLength, contentType: o.contentType } : null;
  }

  async read(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const o = this.#objects.get(key);
    if (!o) throw new Error(`no object ${key}`);
    const bytes = range ? o.bytes.subarray(range.start, range.end + 1) : o.bytes;
    return new Blob([new Uint8Array(bytes)]).stream();
  }

  async delete(key: string): Promise<void> {
    this.#objects.delete(key);
  }
}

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
