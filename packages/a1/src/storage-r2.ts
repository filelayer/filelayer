// Cloudflare R2 through a Worker binding. The bytes go to R2 from the Worker; no S3 credentials.
import { TooLarge, concat, type ByteRange, type StorageAdapter, type StoredObject } from './storage.ts';

/** The part of a Worker's R2Bucket binding the adapter uses. */
export interface R2BucketLike {
  put(key: string, value: ReadableStream | ArrayBuffer | ArrayBufferView | null, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  head(key: string): Promise<{ size: number; httpMetadata?: { contentType?: string } } | null>;
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<{ body: ReadableStream<Uint8Array> } | null>;
  delete(key: string): Promise<void>;
}

type FixedLengthStreamCtor = new (length: number) => TransformStream<Uint8Array, Uint8Array>;

export class R2Storage implements StorageAdapter {
  readonly provider = 'r2';
  readonly #bucket: R2BucketLike;

  constructor(bucket: R2BucketLike) {
    if (!bucket || typeof bucket.put !== 'function') throw new TypeError('r2() takes the R2 bucket binding of the Worker (env.BUCKET).');
    this.#bucket = bucket;
  }

  /**
   * R2 takes a stream only when its length is known. In a Worker, FixedLengthStream gives it the
   * length and refuses a body of any other size without holding it in memory. Elsewhere (tests
   * against a local R2), the body is read whole, up to the limit.
   */
  async write(key: string, body: ReadableStream<Uint8Array>, contentType: string, limit: number): Promise<number> {
    const Fixed = (globalThis as { FixedLengthStream?: FixedLengthStreamCtor }).FixedLengthStream;
    const httpMetadata = { contentType };
    if (Fixed) {
      const fixed = new Fixed(limit);
      const piped = body.pipeTo(fixed.writable);
      try {
        await Promise.all([this.#bucket.put(key, fixed.readable, { httpMetadata }), piped]);
      } catch {
        await this.#bucket.delete(key).catch(() => {});
        throw new TooLarge();
      }
      return limit;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > limit) throw new TooLarge();
      chunks.push(chunk);
    }
    await this.#bucket.put(key, concat(chunks), { httpMetadata });
    return size;
  }

  async head(key: string): Promise<StoredObject | null> {
    const o = await this.#bucket.head(key);
    return o ? { size: o.size, contentType: o.httpMetadata?.contentType ?? 'application/octet-stream' } : null;
  }

  async read(key: string, range?: ByteRange): Promise<ReadableStream<Uint8Array>> {
    const o = await this.#bucket.get(key, range ? { range: { offset: range.start, length: range.end - range.start + 1 } } : undefined);
    if (!o) throw new Error(`r2: ${key} is not in the bucket`);
    return o.body;
  }

  async delete(key: string): Promise<void> {
    await this.#bucket.delete(key);
  }
}

/** The storage adapter for R2 from a Worker: r2(env.BUCKET). */
export const r2 = (bucket: R2BucketLike): StorageAdapter => new R2Storage(bucket);
