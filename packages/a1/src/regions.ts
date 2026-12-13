// Managed regions are configuration, not code (Director, 8 Dec). The service keeps a list: each
// entry is an id, the Postgres of that region and its bucket. EU and US at launch; another region
// is one more entry. Nothing in the package or the spec lists region ids.
import { Core, REGION_ID, type CoreOptions } from './core.ts';
import type { Database } from './db.ts';
import { projectScoped } from './project-scope.ts';
import type { StorageAdapter } from './storage.ts';

export interface Region {
  /** Lower-case letters, digits and hyphens, as the service names its regions. */
  id: string;
  /** The region's Postgres, connected as the app role (row security applies). */
  database: Database;
  /** The region's bucket. */
  storage: StorageAdapter;
}

/** Checks a list of regions once, at start: ids well formed and unique, at least one. */
export function regionList(regions: Region[]): ReadonlyMap<string, Region> {
  if (!regions.length) throw new Error('filelayer: the list of regions is empty');
  const out = new Map<string, Region>();
  for (const r of regions) {
    if (!REGION_ID.test(r.id)) throw new Error(`filelayer: region id ${JSON.stringify(r.id)} is not lower-case letters, digits and hyphens`);
    if (out.has(r.id)) throw new Error(`filelayer: region ${r.id} is listed twice`);
    out.set(r.id, r);
  }
  return out;
}

/**
 * The core for one project, on its region's database and bucket only. The service resolves the
 * region from the key (the key's format does not carry it). An id not in the list is an error, not
 * a fallback to another region.
 */
export function coreInRegion(
  regions: ReadonlyMap<string, Region>,
  project: { id: string; region: string },
  options: Omit<CoreOptions, 'database' | 'storage' | 'projectId' | 'region' | 'migrations'>,
): Core {
  const region = regions.get(project.region);
  if (!region) throw new Error(`filelayer: region ${JSON.stringify(project.region)} is not in the list of regions`);
  return new Core({ ...options, database: projectScoped(region.database, project.id, { strict: true }), storage: region.storage, region: region.id, migrations: 'deploy' });
}
