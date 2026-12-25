// npx filelayer export: what a self-hosted app needs to leave Filelayer (each file's current version,
// its access, the links without secrets, the audit trail), in standard formats, so it can drop the tables. Read only: one REPEATABLE READ READ ONLY transaction for the whole
// database part, so the export is one coherent picture and the database refuses any write. Every query
// names its columns (never SELECT *), so no secret column can come along: not a link's secret hash, not
// the audit key. Objects go to objects/<fileId>, never to a path built from a name a user typed, and the
// real name is only in files.jsonl. Each file written is read back and checked against the manifest's
// sha256 before the command says it is done. A message never carries DATABASE_URL or a key.

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Queryable } from '../schema.ts';
import type { StorageAdapter } from '../storage.ts';
import { DiskStorage } from '../storage-disk.ts';
import { S3Storage, COPY_PROBE_PREFIX } from '../storage-s3.ts';
import { encodeId } from '../ids.ts';
import { FilelayerError } from '../errors.ts';

export interface ExportInput {
  /** The folder to write. It must not exist yet, or be empty. Default ./filelayer-export. */
  out?: string;
  /** The bucket is a folder (disk()) at this path, instead of S3_* variables. */
  disk?: string;
  /** Also export files in the trash. Default: only ready files. */
  includeTrashed?: boolean;
}

export interface ExportOutput {
  ok: boolean;
  out: string;
  counts: { files: number; links: number; auditEvents: number; objects: number };
  /** Objects the database names and the bucket no longer holds (purged between, or removed outside). */
  errors: Array<{ fileId: string; error: string }>;
  next: string[];
}

/** The connections export reads through; tests hand their own, the CLI builds them from the environment. */
export interface ExportSources {
  database: Queryable & { end?: () => Promise<void> };
  storage: StorageAdapter;
  /** The prefix the bucket's keys are under, if any, for the closing message. */
  prefix?: string;
}

const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

async function fileSha(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** A CSV cell: quoted, quotes doubled, and a leading = + - @ tab or CR made inert for spreadsheets. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d === null || d === undefined ? null : new Date(String(d)).toISOString());

/** The secrets a message must never carry, taken from the environment, for redaction. */
function redactor(env: Record<string, string | undefined>): (s: string) => string {
  const secrets = ['DATABASE_URL', 'S3_SECRET_ACCESS_KEY', 'S3_ACCESS_KEY_ID', 'FILELAYER_SIGNING_SECRET'].map((n) => env[n]).filter((v): v is string => Boolean(v && v.length >= 4));
  return (s) => secrets.reduce((acc, v) => acc.split(v).join('[redacted]'), s);
}

/** The CLI's sources: the app's own pg at DATABASE_URL, and the bucket from S3_* or a folder. */
export function sourcesFromEnvironment(input: ExportInput, options: { cwd: string; env: Record<string, string | undefined> }): ExportSources | { error: string; fix: string } {
  const { cwd, env } = options;
  if (!env['DATABASE_URL'] && env['FILELAYER_API_KEY']) return { error: 'This app uses Managed (FILELAYER_API_KEY), and export covers self-hosted apps only.', fix: 'Managed\'s export is not built; see LIMITATIONS.md, "Leaving".' };
  if (!env['DATABASE_URL']) return { error: 'DATABASE_URL is not set.', fix: 'Run export where the app runs, with its DATABASE_URL.' };
  let pg: { Client: new (c: { connectionString: string; connectionTimeoutMillis?: number }) => Queryable & { connect(): Promise<void>; end(): Promise<void> } };
  try { pg = createRequire(join(cwd, 'package.json'))('pg'); } catch { return { error: 'pg is not installed in this project.', fix: 'npm i pg, the driver the app uses.' }; }
  const client = new pg.Client({ connectionString: env['DATABASE_URL'], connectionTimeoutMillis: 10_000 });
  const database = Object.assign(client, { connected: client.connect() });
  const query: Queryable['query'] = async (sql, params) => { await database.connected; return client.query(sql, params); };
  let storage: StorageAdapter;
  let prefix: string | undefined;
  if (input.disk) storage = new DiskStorage(resolve(cwd, input.disk));
  else {
    const missing = ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].filter((n) => !env[n]);
    if (missing.length) return { error: `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set.`, fix: 'Set the bucket\'s S3_* variables as the app has them, or pass --disk <folder> for a bucket on disk.' };
    prefix = env['S3_PREFIX'] || undefined;
    storage = new S3Storage({ endpoint: env['S3_ENDPOINT']!, bucket: env['S3_BUCKET']!, region: env['S3_REGION'] || 'auto', accessKeyId: env['S3_ACCESS_KEY_ID']!, secretAccessKey: env['S3_SECRET_ACCESS_KEY']!, ...(prefix ? { prefix } : {}) });
  }
  return { database: { query, end: async () => { await database.connected.catch(() => {}); await client.end().catch(() => {}); } }, storage, ...(prefix ? { prefix } : {}) };
}

/** A failure of the whole export, answered as JSON with a code and a fix; its message is redacted. */
export class ExportFailure extends Error {
  readonly code: 'database_unreachable' | 'export_failed';
  readonly fix: string;
  constructor(code: 'database_unreachable' | 'export_failed', message: string, fix: string) { super(message); this.code = code; this.fix = fix; }
}

export async function exportData(input: ExportInput, sources: ExportSources, options: { cwd: string; env?: Record<string, string | undefined>; version?: string | null }): Promise<ExportOutput> {
  const redact = redactor(options.env ?? {});
  const out = resolve(options.cwd, input.out ?? 'filelayer-export');
  if (existsSync(out) && readdirSync(out).length) throw new FilelayerError('invalid_argument', `${input.out ?? 'filelayer-export'} is not empty. Name a new folder with --out, or empty this one. Nothing was written.`, { param: 'out' });
  const db = sources.database;
  const states = input.includeTrashed ? ['ready', 'trashed'] : ['ready'];
  const written: Record<string, string> = {};
  const counts = { files: 0, links: 0, auditEvents: 0, objects: 0 };
  const errors: ExportOutput['errors'] = [];
  let schemaVersion: number | null = null;

  // The folder is made only once the database has opened the transaction: a database that does not
  // answer leaves nothing behind, so the same --out works on the next try.
  try {
    await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  } catch (e) {
    await db.end?.().catch(() => {});
    throw new ExportFailure('database_unreachable', redact(`The database at DATABASE_URL did not accept a connection or a read-only transaction (${(e as { code?: string }).code ?? 'no answer'}).`), 'Check DATABASE_URL, that the database runs and this machine can reach it, and that its role can read the filelayer schema. Nothing was written.');
  }
  try {
    mkdirSync(join(out, 'objects'), { recursive: true });
    schemaVersion = (await db.query<{ v: number | null }>('SELECT max(version) AS v FROM filelayer.schema_version')).rows[0]?.v ?? null;
    const files = (await db.query<{ id: string; name: string; state: string; metadata: unknown; created_at: unknown; updated_at: unknown; trashed_at: unknown; workspace: string; uploaded_by: string | null; storage_key: string | null; content_type: string | null; size_bytes: string | number | null; access: string }>(
      `SELECT f.id, f.name, f.state, f.metadata, f.created_at, f.updated_at, f.trashed_at,
              w.external_id AS workspace, a.external_id AS uploaded_by,
              v.storage_key, v.content_type, v.size_bytes,
              CASE WHEN EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type = 'anonymous') THEN 'public'
                   WHEN EXISTS (SELECT 1 FROM filelayer."grant" g WHERE g.file_id = f.id AND g.revoked_at IS NULL AND g.subject_type = 'workspace') THEN 'workspace'
                   ELSE 'private' END AS access
         FROM filelayer.file f
         JOIN filelayer.workspace w ON w.id = f.workspace_id
         LEFT JOIN filelayer.actor a ON a.id = f.owner_id
         LEFT JOIN filelayer.file_version v ON v.id = f.current_version_id
        WHERE f.state = ANY($1::text[])
        ORDER BY f.id`, [states])).rows;
    const fileLines: string[] = [];
    const accessLines: string[] = [];
    const csv = [['id', 'workspace', 'name', 'uploadedBy', 'contentType', 'size', 'state', 'access', 'createdAt', 'object'].map(csvCell).join(',')];
    for (const f of files) {
      const id = encodeId('file', f.id);
      const object = `objects/${id}`;
      const record = { id, workspace: f.workspace, name: f.name, uploadedBy: f.uploaded_by, contentType: f.content_type, size: Number(f.size_bytes ?? 0), state: f.state, access: f.access, metadata: f.metadata ?? {}, createdAt: iso(f.created_at), updatedAt: iso(f.updated_at), trashedAt: iso(f.trashed_at), object };
      fileLines.push(JSON.stringify(record));
      accessLines.push(JSON.stringify({ fileId: id, access: f.access }));
      csv.push([record.id, record.workspace, record.name, record.uploadedBy, record.contentType, record.size, record.state, record.access, record.createdAt, object].map(csvCell).join(','));
      counts.files++;
      if (!f.storage_key) { errors.push({ fileId: id, error: 'no stored object recorded' }); continue; }
      try {
        const stream = await sources.storage.read(f.storage_key);
        const path = join(out, object);
        await pipeline(Readable.fromWeb(stream as import('node:stream/web').ReadableStream<Uint8Array>), createWriteStream(path));
        written[object] = await fileSha(path);
        counts.objects++;
      } catch (e) {
        errors.push({ fileId: id, error: redact(`the bucket does not hold it (${(e as { code?: string }).code ?? (e as Error).name ?? 'error'})`) });
      }
    }
    const links = (await db.query<{ id: string; file_id: string; expires_at: unknown; max_downloads: number | null; download_count: number; revoked_at: unknown; revoke_reason: string | null; created_at: unknown }>(
      `SELECT g.id, g.file_id, g.expires_at, g.max_downloads, g.download_count, g.revoked_at, g.revoke_reason, g.created_at
         FROM filelayer."grant" g WHERE g.subject_type = 'link' ORDER BY g.id`)).rows;
    const linkLines = links.map((l) => JSON.stringify({ id: encodeId('shr', l.id), fileId: encodeId('file', l.file_id), expiresAt: iso(l.expires_at), maxDownloads: l.max_downloads, downloadCount: Number(l.download_count), revokedAt: iso(l.revoked_at), revokeReason: l.revoke_reason, createdAt: iso(l.created_at) }));
    counts.links = links.length;
    const audit = (await db.query<{ id: string; occurred_at: unknown; action: string; decision: string; reason: string | null; file_id: string | null; grant_id: string | null; upload_id: string | null; request_id: string | null; actor_ext: string | null; workspace_ext: string | null; external: boolean | null }>(
      `SELECT e.id::text AS id, e.occurred_at, e.action, e.decision, e.reason, e.file_id, e.grant_id, e.upload_id, e.request_id,
              a.external_id AS actor_ext, w.external_id AS workspace_ext, e.external
         FROM filelayer.audit_event e
         LEFT JOIN filelayer.actor a ON a.id = e.actor_id
         LEFT JOIN filelayer.workspace w ON w.id = e.workspace_id
        ORDER BY e.id`)).rows;
    const auditLines = audit.map((e) => JSON.stringify({ id: `aud_${e.id}`, at: iso(e.occurred_at), action: e.action, decision: e.decision, reason: e.reason, actor: e.actor_ext, workspace: e.workspace_ext, fileId: e.file_id ? encodeId('file', e.file_id) : null, shareId: e.grant_id ? encodeId('shr', e.grant_id) : null, uploadId: e.upload_id ? encodeId('upl', e.upload_id) : null, external: e.external === true, requestId: e.request_id }));
    counts.auditEvents = audit.length;
    for (const [name, lines] of [['files.jsonl', fileLines], ['access.jsonl', accessLines], ['links.jsonl', linkLines], ['audit.jsonl', auditLines]] as const) {
      const text = lines.length ? `${lines.join('\n')}\n` : '';
      writeFileSync(join(out, name), text);
      written[name] = sha256(text);
    }
    const csvText = `${csv.join('\r\n')}\r\n`;
    writeFileSync(join(out, 'files.csv'), csvText);
    written['files.csv'] = sha256(csvText);
  } catch (e) {
    if (e instanceof FilelayerError || e instanceof ExportFailure) throw e;
    throw new ExportFailure('export_failed', redact(`The export stopped (${(e as { code?: string }).code ?? (e as Error).message}).`), `Nothing in the database changed. Run export again into a new folder: ${input.out ?? 'filelayer-export'} holds a partial export.`);
  } finally {
    // Nothing was written to the database: ROLLBACK ends a read-only transaction the same as COMMIT.
    await db.query('ROLLBACK').catch(() => {});
    await db.end?.();
  }

  const manifest = { format: 'filelayer-export/1', package: 'filelayer', version: options.version ?? null, schemaVersion, includeTrashed: Boolean(input.includeTrashed), counts, errors, sha256: written };
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  // Read every file back: a disk that lost a write, or an object cut short, fails here and not later.
  for (const [name, expected] of Object.entries(written)) {
    const got = await fileSha(join(out, name));
    if (got !== expected) errors.push({ fileId: name, error: `read back with sha256 ${got}, not the ${expected} written` });
  }
  const prefix = sources.prefix ?? '';
  const next = errors.length ? ['Not complete: see errors. Do not delete anything until every object is exported.'] : [
    'Keep this folder: each file\'s current version, its access, the links and the audit trail. manifest.json has the sha256 of every file in it.',
    'To delete Filelayer: DROP SCHEMA filelayer CASCADE in the database;',
    `in the bucket, the objects under ${prefix}w/ and ${prefix}${COPY_PROBE_PREFIX}, and on S3 or R2 any unfinished multipart uploads under those two;`,
    'then remove the package. Nothing was deleted by this command.',
  ];
  return { ok: errors.length === 0, out, counts, errors, next };
}

/** For tests: the text of a file in an export. */
export const readExported = (out: string, name: string) => readFileSync(join(out, name), 'utf8');
