/** Types for the JS test harness. Test-only; excluded from LOC counts. */
export interface LocalS3Object {
  body: Buffer;
  contentType: string;
  lastModified: Date;
}
export interface LocalS3LogEntry {
  method: string;
  key: string;
  query: Record<string, string>;
  presigned: boolean;
  at: number;
}
export interface LocalS3 {
  server: import('node:http').Server;
  objects: Map<string, LocalS3Object>;
  uploads: Map<string, unknown>;
  requestLog: LocalS3LogEntry[];
  listen(port?: number): Promise<number>;
  close(): Promise<void>;
  endpoint(): string;
  bucket: string;
  deactivateAccessKey(id: string): void;
  activateAccessKey(id: string): void;
  /** header: present, or with a leading '!' absent. presigned: only presigned requests, or only header-signed ones. */
  injectFault(f: { key?: string; method?: string; header?: string; presigned?: boolean; times?: number; status?: number; code?: string }): void;
  clearFaults(): void;
  /** N323: what an unsigned x-amz-copy-source on a PUT does: kept body (default), a copy, or a 400. */
  setAnonymous(a: { read?: boolean; list?: boolean }): void;
  setBucketSettings(x: Partial<Record<'publicAccessBlock' | 'versioning' | 'lifecycle', { body: string } | { status?: number; code: string }>>): void;
  setCopySource(mode: 'ignore' | 'copy' | 'refuse' | 'mangle', refusal?: { status: number; code: string | null }): void;
}
export function createLocalS3(opts: {
  accessKeyId: string;
  secretAccessKey: string;
  bucket?: string;
  now?: () => number;
  /** Served under this path (e.g. /storage/v1/s3); endpoint() includes it. */
  basePath?: string;
}): LocalS3;
