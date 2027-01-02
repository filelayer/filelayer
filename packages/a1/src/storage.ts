// Where the bytes go. The core never builds a key from anything a user sent: keys are made of ids.
// Stores that cannot sign URLs (disk, memory) receive and serve bytes through the mounted handler,
// on routes authorised by a short-lived token the core signs; an S3 store signs its own URLs.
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

/** The store holds no upload under this id: it was completed or aborted, by us or by someone else. */
export class UploadGone extends Error {}

/** A signed request the browser makes straight to a store that signs URLs. */
export interface SignedPut {
  method: 'PUT' | 'GET';
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
}

export interface UploadedPart {
  partNumber: number;
  size: number;
  etag: string;
}

/**
 * A store that signs URLs for the browser: s3(), for AWS S3 or R2 through its S3 API (the r2()
 * binding does not sign). With one, uploads go straight to the store
 * and downloads are redirects to short-lived signed URLs: the bytes never pass through the app.
 */
export interface SigningStorage extends StorageAdapter {
  readonly signs: true;
  signPut(key: string, size: number, contentType: string, expiresIn: number): SignedPut;
  signPart(key: string, uploadId: string, partNumber: number, size: number, expiresIn: number): SignedPut;
  signGet(key: string, expiresIn: number, response: { contentType: string; disposition: string }): string;
  createMultipart(key: string, contentType: string): Promise<string>;
  listParts(key: string, uploadId: string): Promise<UploadedPart[]>;
  completeMultipart(key: string, uploadId: string, parts: UploadedPart[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** Multipart uploads open in the store under a key prefix, with when each began. */
  listOpenUploads(prefix?: string): Promise<Array<{ key: string; uploadId: string; initiated: Date }>>;
  /** N323: whether the store acts on an unsigned x-amz-copy-source on a signed part PUT. Optional. */
  copiesOnUnsignedHeader?(): Promise<boolean>;
}

export const signs = (s: StorageAdapter): s is SigningStorage => (s as Partial<SigningStorage>).signs === true;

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
    this.#objects.set(key, { bytes: concat(chunks), contentType });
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


/** Joins chunks without Buffer, so this file runs in any runtime. */
export function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
