/**
 * PROGRESSIVE DISCLOSURE -- the tiered surface.
 *
 * This file exists to answer one question:
 *
 *   "A developer who only needs a public avatar should be able to use an
 *    extremely simple version. A developer who needs a multi-tenant document
 *    system should be able to turn on the advanced capabilities."
 *
 * WHAT THIS FILE IS
 * -----------------
 * A thin, additive facade over `Filelayer`. It provisions the concepts the
 * developer did not ask for (a workspace, a service identity, a membership) so
 * that the trivial case costs one line, and it names the concepts the developer
 * DID ask for (an owner, an org, a role) so that the advanced case is reachable
 * by adding an option rather than by rewriting.
 *
 * WHAT THIS FILE IS NOT
 * ---------------------
 * It contains **no authorization logic**. Every call below goes through the same
 * `authz.ts` engine as the full API, with the same audit guarantee. Grep it: the
 * only `if` statements are about which identifier to resolve, never about
 * whether access is permitted.
 *
 * THE FOUR SECURITY PROPERTIES, AND HOW EACH SURVIVES THE ERGONOMICS
 * -----------------------------------------------------------------
 * P1 (deny by default, no public boolean).
 *     `{ public: true }` does NOT set a flag. It creates an `anonymous` grant
 *     row -- the same row `share({subject:{type:'anonymous'}})` creates -- which
 *     is explicit, listable, revocable and audited. `unpublish()` revokes it.
 *     There is still no `file.public` column and there never will be.
 *
 * P2 (no ambient authority).
 *     Auto-provisioning creates IDENTITIES, never PERMISSIONS beyond the file
 *     the caller is creating. A user auto-registered by `put({owner})` gets the
 *     `member` role, and `member` + the default `private` visibility means they
 *     can read exactly their own files and nothing else. Reads never
 *     auto-provision: an unknown `as:` is a 404, not a silent downgrade to
 *     anonymous. That last rule is the one that would have been easy to get
 *     wrong and is tested explicitly.
 *
 * P3 (tenant isolation is structural).
 *     Untouched. Every file still has a real `org_id`. The "no org" experience
 *     is a DEFAULT org, not a NULL one -- see ARCHITECTURE-PROGRESSIVE.md for
 *     the measurement showing that a nullable `org_id` silently disables the
 *     composite foreign key that P3 rests on.
 *
 * P4 (a URL never outlives its permission).
 *     The public URL is `/f/:id` served by our own delivery path, which
 *     re-authorizes on every request. Revoke the anonymous grant and the URL is
 *     dead on the next request. This is the property a public S3 bucket and
 *     Supabase's `getPublicUrl` cannot offer at any price. It is ALSO the
 *     property that CDN caching would weaken -- see `delivery.ts`, which
 *     defaults to `no-store` for that reason.
 */

import {
  FilelayerError,
  type Filelayer,
  type FileListPage,
  type FileRecord,
  type ShareResult,
  type ShareSubject,
} from './filelayer.ts';
import { DEFAULT_PROJECT_ID } from './store.ts';
import { ORG_ROLES, checkExternalId, decodeCursor, guardInputErrors, listCapability, listLimit, oneOf, refuseLoneSurrogate } from './argument-checks.ts';
import { MEMBERSHIP_BY_EXTERNAL_ID } from './facade-keys.ts';
import type { Capability, FileVisibility, OrgRole, Principal } from './authz.ts';

/**
 * The org every file lands in when the developer never mentioned an org.
 *
 * A reserved `external_id`, not a magic NULL. Tier 3 is reached by naming a
 * different org, not by turning a boundary on.
 */
export const DEFAULT_WORKSPACE = '__filelayer_workspace__';

/**
 * The identity that owns files uploaded with no `owner:`.
 *
 * It is the `owner` of the default org, `__filelayer_workspace__` (so tier 1
 * works with no user model at all), and a plain `member` of any org the
 * developer names (so it does NOT acquire admin read over a real tenant's
 * documents as a side effect of being used for an unowned upload).
 */
export const SYSTEM_ACTOR = '__filelayer_system__';

export interface PutOptions {
  /** Defaults to `file`. Cosmetic; used for Content-Disposition. */
  name?: string;
  /** Sniffed from magic bytes when omitted; `application/octet-stream` if unknown. */
  contentType?: string;

  // --- tier 1 ---------------------------------------------------------------
  /**
   * Create an anonymous read grant alongside the file, and return a URL.
   *
   * This is one line of sugar over `share({subject:{type:'anonymous'}})`. It is
   * not a flag on the file. `unpublish()` takes it away, immediately, for URLs
   * already in the wild.
   */
  public?: boolean;

  // --- tier 2 ---------------------------------------------------------------
  /**
   * Your own user id. Auto-registered on first use and made a `member` of the
   * target workspace. With the default `private` visibility this means: they
   * can read their own files, and nobody else's.
   */
  owner?: string;

  // --- tier 3 ---------------------------------------------------------------
  /**
   * Your own tenant id. Defaults to the workspace. Must already exist: create
   * it with `orgs.create`, which names its owner. An unknown org throws
   * `not_found` with reason `unknown_org` (since 0.36.0; it used to be created).
   */
  org?: string;
  /** `private` (default) = owner + org admins. `org` = every member may read. */
  visibility?: FileVisibility;

  // --- tier 4 ---------------------------------------------------------------
  expiresIn?: number;
  retainFor?: number;
  metadata?: Record<string, unknown>;
}

export interface PutResult {
  id: string;
  name: string;
  contentType: string;
  size: number;
  /** Present only for `public: true` files, and only when `baseUrl` is set. */
  url?: string;
}

export interface AsOption {
  /**
   * Act as this user. Omit for an anonymous caller, which can read only files
   * carrying an anonymous grant.
   *
   * An `as:` naming a user we have never seen is a DENIAL, not an anonymous
   * read. Falling back would be the exact "ambient authority" failure P2 exists
   * to prevent.
   */
  as?: string;

  /**
   * Audit context, recorded against every event this call produces.
   *
   * ---------------------------------------------------------------------------
   * WHY THESE ARE HERE
   * ---------------------------------------------------------------------------
   *
   * `Principal` has carried `ip` and `userAgent` since the beginning and the
   * route layer passes them, but this tier did not expose them, so a call made
   * through `files.*` or `shares.*` wrote an event with no idea where it came
   * from. That was survivable while every caller was a web request. It stopped
   * being survivable with an MCP server: "the partner opened this document" and
   * "the partner's AI assistant opened this document" are different facts, and
   * a compliance auditor reading the chain could not tell them apart because
   * the library gave the caller nowhere to say which it was.
   *
   * ---------------------------------------------------------------------------
   * THESE ARE ASSERTIONS, NOT MEASUREMENTS
   * ---------------------------------------------------------------------------
   *
   * Both values are whatever the caller passed. Nothing verifies them, and
   * nothing can: this is a library call, not a socket. They are recorded
   * because an unverified attribution is still worth more than none to someone
   * reconstructing an incident, and they are worth exactly nothing as an
   * authorization input. **No authorization decision reads either field**, and
   * none ever should -- that would make the audit context a credential.
   *
   * The same reasoning is why `deliveryFetch` refuses to read
   * `X-Forwarded-For` by itself and makes you pass `clientIp`: a value the
   * caller chose should be labelled as such at the point it enters.
   */
  ip?: string;
  userAgent?: string;
}

/**
 * The audit fields of an `AsOption`, as a spreadable object.
 *
 * Returns the keys only when they were passed, so a caller that said nothing
 * produces `{ actorId }` exactly as before rather than `{ actorId, ip:
 * undefined, userAgent: undefined }`. That matters because those two shapes
 * serialize differently and the audit row is hashed into a chain.
 */
function auditContext(opts: AsOption): { ip?: string; userAgent?: string } {
  const out: { ip?: string; userAgent?: string } = {};
  if (opts.ip !== undefined) out.ip = opts.ip;
  if (opts.userAgent !== undefined) out.userAgent = opts.userAgent;
  return out;
}

export interface GetResult {
  id: string;
  name: string;
  contentType: string;
  body: Uint8Array;
  /** The response headers these bytes must be served with. See delivery.ts. */
  headers: Record<string, string>;
}

// -----------------------------------------------------------------------------
// Content sniffing
// -----------------------------------------------------------------------------
//
// Deliberately a short, conservative list of formats with unambiguous magic
// bytes. Everything else is `application/octet-stream`, which -- combined with
// the `X-Content-Type-Options: nosniff` and sandbox CSP headers in delivery.ts
// -- means an unrecognised upload is downloaded rather than executed. SVG is
// absent on purpose: it has no reliable magic number and it is a script
// execution context. Pass `contentType` explicitly if you need one.

const MAGIC: Array<[number[], string]> = [
  [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'],
  [[0xff, 0xd8, 0xff], 'image/jpeg'],
  [[0x47, 0x49, 0x46, 0x38], 'image/gif'],
  [[0x25, 0x50, 0x44, 0x46], 'application/pdf'],
];

export function sniffContentType(body: Uint8Array): string {
  for (const [sig, type] of MAGIC) {
    if (sig.every((b, i) => body[i] === b)) return type;
  }
  // RIFF....WEBP
  if (
    body[0] === 0x52 && body[1] === 0x49 && body[2] === 0x46 && body[3] === 0x46 &&
    body[8] === 0x57 && body[9] === 0x45 && body[10] === 0x42 && body[11] === 0x50
  ) {
    return 'image/webp';
  }
  return 'application/octet-stream';
}

// -----------------------------------------------------------------------------
// Identity resolution
// -----------------------------------------------------------------------------


/**
 * An external id about to reach a lookup must be a string with no NUL byte
 * (0.37.1). Postgres refused a NUL (22021) and the guard maps that, but an
 * object was taken as text by PGlite 0.6 (its `toString()`), so `{}` silently
 * named the org "[object Object]". The type is checked here, once, for every
 * lookup by external id; an empty string still just finds nothing.
 */
function checkIdText(field: string, value: unknown): void {
  if (typeof value !== 'string' || value.includes('\u0000')) {
    throw new FilelayerError('invalid_argument', `${field} must be a string with no NUL byte.`);
  }
  refuseLoneSurrogate(field, value);
}


/** The subset of `Filelayer` this facade drives. Declared to keep the import graph one-way. */
type Core = Filelayer;

class Identities {
  private readonly fl: Core;

  constructor(fl: Core) {
    this.fl = fl;
  }

  /** The project this facade resolves identities in. See P8 in schema.sql. */
  private get project(): string {
    return this.fl.projectId ?? DEFAULT_PROJECT_ID;
  }

  /**
   * Get-or-create an org by the customer's own id.
   *
   * `ON CONFLICT (project_id, external_id)` rather than a read-then-write, so
   * two cold requests racing to publish the first avatar cannot produce a
   * duplicate-key error in the developer's face.
   *
   * P8 (THE CUSTOMER'S ID SPACE IS THE CUSTOMER'S), AND THIS IS THE SHARPEST
   * EDGE OF IT. When `external_id` was globally
   * unique, this exact statement was a cross-tenant compromise: customer B
   * calling `put({ org: 'acme' })` did not get an error, it got customer A's
   * org id -- and `membership()` below then added B's user to A's tenant. The
   * conflict target is now the (project, external_id) pair, so "acme" in one
   * customer's application and "acme" in another are different rows that can
   * never resolve to each other.
   */
  async org(
    externalId: string,
    opts: { name?: string; ownerActorId?: string } = {},
  ): Promise<{ id: string; created: boolean }> {
    checkIdText('org', externalId);
    // `xmax = 0` is true only on the INSERT arm of an upsert, which is the one
    // bit this function was missing. Without it there is no way to tell "I made
    // this tenant" from "this tenant already belonged to someone", and the
    // caller below bootstrapped an OWNER either way.
    const { rows } = await this.fl.store.db.query<{ id: string; created: boolean }>(
      `INSERT INTO org (project_id, external_id, name) VALUES ($3, $1, $2)
         ON CONFLICT (project_id, external_id) DO UPDATE SET external_id = EXCLUDED.external_id
       RETURNING id, (xmax = 0) AS created`,
      [externalId, opts.name ?? externalId, this.project],
    );
    const { id, created } = rows[0]!;
    // ONLY ON CREATION. Bootstrapping an owner into an org that already existed
    // is how `orgs.create('acme', { owner: 'mallory' })` handed an outsider the
    // keys to someone else's tenant -- private files, the audit log, and the
    // power to evict the real owner -- with no principal and no authorization.
    // Found 2026-10-02 by adversarial review. P2 of this file already said it:
    // auto-provisioning creates IDENTITIES, never PERMISSIONS.
    if (opts.ownerActorId && created) {
      await this.membership(id, opts.ownerActorId, 'owner', true);
    }
    return { id, created };
  }

  /**
   * Get-or-create an identity by the customer's own id, within this project.
   *
   * FAILS CLOSED ON A DELETED IDENTITY. Auto-provisioning must never resurrect
   * someone who has been deleted: `ON CONFLICT DO UPDATE` would otherwise hand
   * back a soft-deleted actor's id, and the caller would go on to create a file
   * owned by a person the system has been told no longer exists. Access would
   * still be denied downstream (P7 kills their role and their grants), so the
   * failure is fail-closed either way -- but silently owning rows to a deleted
   * identity is a data-integrity mess, not a security decision we should be
   * making by accident.
   */
  async actor(externalId: string): Promise<string> {
    checkIdText('id', externalId);
    const { rows } = await this.fl.store.db.query<{ id: string; deleted_at: string | null }>(
      `INSERT INTO actor (project_id, external_id) VALUES ($2, $1)
         ON CONFLICT (project_id, external_id) DO UPDATE SET external_id = EXCLUDED.external_id
       RETURNING id, deleted_at`,
      [externalId, this.project],
    );
    const row = rows[0]!;
    if (row.deleted_at !== null) {
      throw new FilelayerError('not_found', 'deleted_actor');
    }
    return row.id;
  }

  /** Read-only lookup. Returns null for an unknown id -- callers must fail closed. */
  /**
   * An org's internal id, or null. LOOKUP ONLY: it never creates one, which is
   * what separates it from `org()` above.
   */
  async findOrg(externalId: string): Promise<string | null> {
    checkIdText('id', externalId);
    const { rows } = await this.fl.store.db.query<{ id: string }>(
      `SELECT o.id FROM org o
         JOIN project p ON p.id = o.project_id
        WHERE o.external_id = $1
          AND o.project_id = $2
          AND o.deleted_at IS NULL
          AND p.deleted_at IS NULL`,
      [externalId, this.project],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * An actor's internal id, or null. LOOKUP ONLY, which is what separates it
   * from `actor()` above -- and that difference is the whole reason this
   * exists.
   *
   * `actor()` UPSERTS. It is the right thing when an external id is arriving to
   * own a file or be given a grant, because the identity is whatever the host
   * application says it is. It is the wrong thing on a read path: filtering an
   * audit trail by a name that has never been seen would CREATE that actor as a
   * side effect of a question. A read must not write.
   *
   * SOFT-DELETED ACTORS RESOLVE HERE, which is why this is a SEPARATE METHOD
   * from `findActor` below and not a widening of it.
   *
   * Auditing somebody who has left is not an edge case, it is the main case:
   * the trail exists precisely so that what a departed employee did remains
   * answerable, and `audit_event.actor_id` carries no foreign key for exactly
   * that reason ("an audit log that forgets who did something is not an audit
   * log", as schema.sql puts it). A filter that excluded them would answer "no
   * events" about the person most likely to be investigated, which is not an
   * empty result but a false exoneration.
   *
   * AND THE REASON IT IS NOT ONE METHOD WITH THE WIDER BEHAVIOUR. `findActor`
   * also resolves the principal that ACTS -- `resolveActorOrDeny` calls it for
   * every `as:` on this tier -- where `deleted_at IS NULL` is what stops a
   * deactivated user from continuing to operate. Relaxing it there would be a
   * privilege escalation reached through a convenience, and the first draft of
   * this change did exactly that by writing one method and expecting the other
   * callers not to mind. Two semantics, two names, and the longer name is the
   * one that bypasses a deletion check so that nobody reaches for it by accident.
   */
  async findActorIncludingDeleted(externalId: string): Promise<string | null> {
    checkIdText('id', externalId);
    const { rows } = await this.fl.store.db.query<{ id: string }>(
      `SELECT a.id FROM actor a
         JOIN project p ON p.id = a.project_id
        WHERE a.external_id = $1
          AND a.project_id = $2
          AND p.deleted_at IS NULL`,
      [externalId, this.project],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * The same, but a miss DENIES AND IS RECORDED.
   *
   * Two classes carried an identical copy of this query and of the audit write
   * beside it, under two different method names -- `requireOrg` and
   * `requireOrgId` -- which is how a duplication survives a search for one.
   * One copy is one place to get the project scoping wrong.
   */
  async requireOrg(externalId: string): Promise<string> {
    const id = await this.findOrg(externalId);
    if (id) return id;
    await this.recordUnknownOrg(externalId);
    throw new FilelayerError('not_found', 'unknown_org');
  }

  /**
   * The audit half of a miss, for a caller that answers it some other way:
   * `files.list()` answers a missing org with an empty page (since 0.37.0).
   *
   * See `resolveActorOrDeny`: an org-name sweep was equally invisible, and
   * the org cannot be charged for the event because the org is what could
   * not be resolved.
   */
  async recordUnknownOrg(externalId: string): Promise<void> {
    await this.fl.store.audit({
      orgId: null,
      action: 'org.access',
      decision: 'deny',
      reason: 'unknown_org',
      actorId: null,
      fileId: null,
      context: { org: String(externalId).slice(0, 128) },
    });
  }

  async findActor(externalId: string): Promise<string | null> {
    checkIdText('id', externalId);
    const { rows } = await this.fl.store.db.query<{ id: string }>(
      `SELECT id FROM actor
        WHERE external_id = $1 AND project_id = $2 AND deleted_at IS NULL`,
      [externalId, this.project],
    );
    return rows[0]?.id ?? null;
  }

  /**
   * Ensure a membership exists, WITHOUT ever downgrading an existing one.
   *
   * `DO NOTHING` and not `DO UPDATE`: auto-provisioning must never be able to
   * demote an admin a developer deliberately promoted, nor promote a member.
   * Deliberate role changes go through `orgs.setRole`, which is authorized.
   */
  async membership(orgId: string, actorId: string, role: OrgRole, bootstrap = false): Promise<void> {
    const { rows } = await this.fl.store.db.query<{ inserted: boolean }>(
      `INSERT INTO membership (org_id, actor_id, role) VALUES ($1,$2,$3)
         ON CONFLICT (org_id, actor_id) DO NOTHING
       RETURNING true AS inserted`,
      [orgId, actorId, role],
    );
    // P5: an identity acquiring standing in an org is a privilege change and is
    // audited like any other, even though it was implicit.
    if (rows.length > 0) {
      await this.fl.store.audit({
        orgId,
        action: bootstrap ? 'member.bootstrap' : 'member.add',
        decision: 'allow',
        actorId,
        fileId: null,
        context: { targetActorId: actorId, toRole: role, via: 'auto_provision' },
      });
    }
  }
}

/**
 * `{ as }` on a method that requires it, or `invalid_argument` naming the
 * method. Found 2026-11-11 by a cold first-user run: `orgs.setRole(org, user,
 * role)` with no options object was a raw "Cannot read properties of
 * undefined (reading 'as')". Since 0.36.0.
 */
function requireAs(method: string, opts: unknown): string {
  const as = opts !== null && typeof opts === 'object' ? (opts as { as?: unknown }).as : undefined;
  // No NUL either (0.37.1): `as` is checked before the org is looked up, and a
  // NUL reaching the actor lookup was a 400 for an org that exists only.
  if (typeof as === 'string' && as.length > 0 && !as.includes('\u0000')) {
    refuseLoneSurrogate('as', as);
    return as;
  }
  throw new FilelayerError('invalid_argument',
    `${method} needs { as: <the acting user's id> }` +
      (opts === undefined ? ', and no options object was passed.' : `, got as: ${typeof as}.`),
  );
}

// -----------------------------------------------------------------------------
// files.*
// -----------------------------------------------------------------------------

export class FilesApi {
  private readonly fl: Core;
  private readonly ids: Identities;

  constructor(fl: Core) {
    this.fl = fl;
    this.ids = new Identities(fl);
  }

  /**
   * TIER 1: `put(bytes, { public: true })`      -> a URL, no other concepts.
   * TIER 2: `put(bytes, { owner: userId })`     -> adds an owner.
   * TIER 3: `put(bytes, { org, owner })`        -> adds a tenant.
   * TIER 4: `+ expiresIn / retainFor / metadata`
   */
  async put(body: Uint8Array, opts: PutOptions = {}): Promise<PutResult> {
    // The owner before the org is looked up (0.37.1): a malformed one reaching
    // the actor lookup was a 400 for an org that exists and a 404 for a
    // missing one.
    if (opts.owner !== undefined) checkExternalId('owner', opts.owner);
    // A string body is the common slip (`put('hello')`), and it failed as a raw
    // TypeError somewhere in sniffing or storage. Since 0.36.0 it is named.
    if (!(body instanceof Uint8Array)) {
      throw new FilelayerError('invalid_argument',
        typeof body === 'string'
          ? 'files.put body is a string. Pass bytes: new TextEncoder().encode(text), or a Buffer.'
          : (body as unknown) instanceof ArrayBuffer
            ? 'files.put body is an ArrayBuffer. Pass new Uint8Array(buffer).'
            : `files.put body must be a Uint8Array or a Buffer, got ${(body as unknown) === null ? 'null' : typeof body}.`,
      );
    }
    if (opts === null || typeof opts !== 'object') {
      throw new FilelayerError('invalid_argument', `files.put options must be an object, got ${opts === null ? 'null' : typeof opts}.`);
    }
    const contentType = opts.contentType ?? sniffContentType(body);
    const name = opts.name ?? 'file';

    // Resolve the tenant. Naming an org is what promotes you from tier 2 to
    // tier 3; not naming one puts you in the default org (`__filelayer_workspace__`), which is a real
    // org with a real id, not a hole in the model.
    //
    // A NAMED ORG MUST ALREADY EXIST. Until 0.36.0 `put({ org })` created an
    // unknown org on the spot, with no owner, and joined the uploader to it as
    // a `member`. Nobody could then manage it (`setRole` found no owner), and
    // an application that let users type the org name let the first uploader
    // claim a name before the real customer's `orgs.create` (which then failed
    // with org_exists). Found 2026-11-11 by a cold first-user run (D058). Orgs
    // are created by `orgs.create`, which names the owner; `put` only resolves.
    const isDefaultWorkspace = opts.org === undefined;
    const system = await this.ids.actor(SYSTEM_ACTOR);
    const resolved = isDefaultWorkspace
      ? await this.ids.org(DEFAULT_WORKSPACE, { name: 'workspace', ownerActorId: system })
      : { id: await this.ids.requireOrg(opts.org!), created: false };
    const orgId = resolved.id;

    // Resolve the owner. `owner:` auto-registers, because the developer is
    // asserting the identity exists in their system; we are not inventing it.
    let ownerId: string;
    if (opts.owner !== undefined) {
      // REGISTERED ONLY ONCE THE PUT MAY PROCEED, since 0.37.0. Registering
      // first meant a refused put into an org that exists left the owner
      // registered and one into a missing org did not, and `files.list({ as })`
      // then told the two apart (an empty page against `404 unknown_actor`).
      // An owner never registered is not a member of a named org, so the
      // membership check can read it with `findActor`.
      const known = await this.ids.findActor(opts.owner);
      // JOINING IS NOT THE SAME AS BEING REGISTERED.
      //
      // In the DEFAULT org, auto-join is the design: a tier-1/tier-2
      // application has one implicit tenant and every user belongs to it.
      //
      // In a NAMED org it was a hole. `put({ org: 'acme', owner: 'mallory' })`
      // -- one byte into somebody else's tenant -- added mallory as a `member`
      // of acme with no authorization, which is read access to every
      // `visibility: 'org'` file in it and a listing of the tenant's documents.
      // `addMember`, the verbose equivalent, denies that exact call. Found
      // 2026-10-02 by adversarial review.
      //
      // `resolved.created` is true only for the default org's first
      // upload; a named org is never created here (see above).
      const mayJoin =
        isDefaultWorkspace ||
        resolved.created ||
        (known !== null && (await this.fl.store.getMembership(orgId, known)) !== null);
      // NOT IN THE ORG IS ANSWERED AS NOT THERE, since 0.37.0 (D081). Until
      // then this was `403 forbidden` while a missing org was `404 not_found`,
      // so the status told a stranger which org ids exist (LIMITATIONS.md
      // entry 18). The same 404 for both; the true reason stays on the error
      // for the developer and goes on the org's own chain, where its admins
      // see that somebody tried to write into it.
      if (!mayJoin) {
        await this.fl.store.audit({
          orgId,
          action: 'org.access',
          decision: 'deny',
          reason: 'no_membership',
          actorId: known,
          fileId: null,
          // The owner's own id, so a refusal of somebody never registered
          // still says who it was.
          context: { operation: 'files.put', owner: String(opts.owner).slice(0, 128) },
        });
        throw new FilelayerError('not_found', 'no_membership');
      }
      ownerId = known ?? (await this.ids.actor(opts.owner));
      await this.ids.membership(orgId, ownerId, 'member');
    } else {
      ownerId = system;
      // In a NAMED org the service identity is only a `member`, so an unowned
      // upload into a customer tenant does not hand us admin read over that
      // tenant's documents. In the default org (`__filelayer_workspace__`) it is the owner, because
      // somebody has to be.
      if (!isDefaultWorkspace) await this.ids.membership(orgId, system, 'member');
    }

    // The uploader is a Principal, not a bare id: ownership is derived from the
    // authorized identity, never supplied beside it. See the note on the
    // signature of `upload()` in filelayer.ts.
    const file = await this.fl.upload({ actorId: ownerId }, orgId, {
      name,
      contentType,
      body,
      ...(opts.visibility ? { visibility: opts.visibility } : {}),
      ...(opts.expiresIn !== undefined ? { expiresIn: opts.expiresIn } : {}),
      ...(opts.retainFor !== undefined ? { retainFor: opts.retainFor } : {}),
      ...(opts.metadata ? { metadata: opts.metadata } : {}),
    });

    let url: string | undefined;
    if (opts.public) {
      // P1 intact: this is a grant row, not a flag. The uploader mints it, so
      // it goes through `authorizeShare` and is audited as `grant.create`.
      await this.fl.share({ actorId: ownerId }, file.id, { subject: { type: 'anonymous' } });
      url = this.publicUrl(file.id);
    }

    return {
      id: file.id,
      name: file.name,
      contentType: file.contentType,
      size: file.sizeBytes ?? body.byteLength,
      ...(url ? { url } : {}),
    };
  }

  /**
   * Read a file as a user (`{ as }`), or anonymously (no options).
   *
   * `headers` is carried through from the delivery layer so that the simple
   * tier is exactly as safe as the full one. A tier-2 app that writes
   * `res.writeHead(200, { 'content-type': f.contentType })` re-opens the
   * stored-XSS path; `res.writeHead(200, f.headers)` does not.
   */
  async get(fileId: string, opts: AsOption = {}): Promise<GetResult> {
    const principal = await this.principal(opts);
    const { file, body, headers } = await this.fl.read(principal, fileId);
    return { id: file.id, name: file.name, contentType: file.contentType, body, headers };
  }

  async delete(fileId: string, opts: AsOption = {}): Promise<void> {
    await this.fl.delete(await this.principal(opts), fileId);
  }

  /** Make an existing file publicly readable. Same grant row as `put({public:true})`. */
  async publish(fileId: string, opts: AsOption = {}): Promise<{ url: string; grantId: string }> {
    const principal = await this.principal(opts, { orSystem: true });
    const g = await this.fl.share(principal, fileId, { subject: { type: 'anonymous' } });
    return { url: this.publicUrl(fileId), grantId: g.grantId };
  }

  /**
   * Withdraw public access. Revokes every live anonymous grant on the file.
   *
   * This is the operation a public bucket cannot perform: after it returns, a
   * URL that has been printed, indexed and shared stops working on the very
   * next request, because delivery re-authorizes every time.
   */
  async unpublish(fileId: string, opts: AsOption = {}): Promise<{ revoked: number }> {
    const principal = await this.principal(opts, { orSystem: true });
    // DELEGATES NOW, and used to carry its own loop. The loop was correct and
    // it was the only place in the library that knew "stop this access" means
    // revoking every grant that grants it, rather than one row. That knowledge
    // belonged in the engine; keeping it here is why the named-user case went
    // without it for eight releases. See `Filelayer.revokeFor`.
    const { revoked } = await this.fl.revokeFor(principal, fileId, { type: 'anonymous' });
    return { revoked: revoked.length };
  }

  /**
   * The delivery URL for a public file. Meaningless without an anonymous grant.
   *
   * IT ALWAYS BUILDS ON `/f`, so whatever serves it has to be mounted there.
   * `deliveryHandler(fl)` is -- its `filePrefix` defaults to `/f`. But
   * `fileDownloadRoute(fl, { principal })` mounted on its own defaults to a
   * `prefix` of `/files`, and a URL from here would 404 against it. Either
   * mount `deliveryHandler`, or pass `prefix: '/f'` to `fileDownloadRoute`.
   */
  publicUrl(fileId: string): string {
    return `${this.fl.baseUrl ?? ''}/f/${fileId}`;
  }

  /**
   * Metadata only, no bytes, authorized identically to `get`.
   *
   * This used to call `read()` (fetching the whole object) and then
   * `getFileRecord()` (unauthorized, and now private). It calls the authorized
   * `stat()` instead, which means a metadata lookup no longer moves the bytes
   * and -- since the cap counts bytes leaving (P6) -- no longer spends a
   * download from a capped grant.
   */
  async stat(fileId: string, opts: AsOption = {}): Promise<FileRecord> {
    return this.fl.stat(await this.principal(opts), fileId);
  }

  /**
   * "Which files may this caller see?", keyed on YOUR identifiers.
   *
   * -------------------------------------------------------------------------
   * WHY THIS METHOD EXISTS
   * -------------------------------------------------------------------------
   *
   * It did not, and its absence was the most expensive hole in this facade.
   * The core `fl.listFiles(principal, orgId, …)` takes an INTERNAL actor uuid
   * and an INTERNAL org uuid, while every other call a developer makes takes
   * their own string ids. So a listing screen -- the single most ordinary
   * screen in a file product -- was the one feature that forced you out of
   * this facade and into managing Filelayer's internal identifiers yourself.
   *
   * Three separate agents given an integration task hit it and worked around
   * it the same way: keep a `Map` from your user id to an internal one, and
   * harvest the values out of `FileRecord.ownerId` and
   * `GrantSummary.subjectId`, because those are the only two places the
   * public API lets them escape. One of them observed the consequence
   * precisely: a listing is then **impossible for any identity the library
   * auto-provisioned**, because there is no call that recovers its id.
   *
   * That is what this method removes. `fl.ids` (see `IdsApi`) exists for the
   * cases that genuinely need the internal value, so the escape hatch is a
   * documented method rather than a trick with two other calls.
   *
   * `org` defaults to the workspace, so tier 1 and tier 2 never name one.
   */
  async list(
    opts: AsOption & {
      /**
       * Your own tenant id. Defaults to the workspace. An org that does not exist
       * lists as an empty page, the answer for one the caller cannot read.
       */
      org?: string;
      /** Which capability the caller must hold. Default `read`. */
      capability?: Capability;
      limit?: number;
      cursor?: string | null;
    } = {},
  ): Promise<FileListPage> {
    const principal = await this.principal(opts);
    // `findOrg`, not `org()`: a listing must not CREATE a tenant as a side
    // effect of somebody mistyping one.
    //
    // A MISSING ORG IS AN EMPTY PAGE, since 0.37.0 (D081), because an org
    // the caller cannot read is one: until then the first was `404
    // unknown_org`, which told a stranger the second exists. The miss is
    // still recorded. The arguments are checked exactly as the listing checks
    // them, or a bad cursor would be refused on a real org and accepted on a
    // missing one.
    const external = opts.org ?? DEFAULT_WORKSPACE;
    const orgId = await this.ids.findOrg(external);
    if (orgId === null) {
      listCapability(opts.capability);
      listLimit(opts.limit);
      decodeCursor(opts.cursor);
      await this.ids.recordUnknownOrg(external);
      return { files: [], nextCursor: null };
    }
    return this.fl.listFiles(principal, orgId, {
      // `!== undefined`, not truthiness: `''`, `null`, `0` and `false` are
      // checked (and refused) here as on the missing-org path above, rather
      // than quietly becoming the default `read` on this path only.
      ...(opts.capability !== undefined ? { capability: opts.capability } : {}),
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
      ...(opts.cursor !== undefined ? { cursor: opts.cursor } : {}),
    });
  }

  /**
   * External user id -> Principal.
   *
   * FAILS CLOSED. An `as:` we cannot resolve is 404, never a silent demotion to
   * an anonymous principal -- which would turn a typo in a user id into a read
   * of every public file, and, worse, would make the audit log attribute it to
   * nobody.
   */
  private async principal(opts: AsOption, cfg: { orSystem?: boolean } = {}): Promise<Principal> {
    const audit = auditContext(opts);
    if (opts.as === undefined) {
      if (!cfg.orSystem) return { actorId: null, ...audit };
      // publish/unpublish with no `as` is a server-side administrative action in
      // the default org (`__filelayer_workspace__`), performed by the service identity that owns it.
      return { actorId: await this.ids.actor(SYSTEM_ACTOR), ...audit };
    }
    const actorId = await resolveActorOrDeny(this.fl, this.ids, opts.as, 'file.access');
    return { actorId, ...audit };
  }
}

/**
 * Resolve an external `as:` to an internal actor id, or DENY AND RECORD IT.
 *
 * ---------------------------------------------------------------------------
 * THE DEFECT THIS CLOSES
 * ---------------------------------------------------------------------------
 *
 * Six places in this file did `findActor()` and threw `404 not_found` (reason
 * `unknown_actor`) when it came back null. The status was right and the
 * refusal was right. What was missing is that the throw happened BEFORE the
 * engine ran, so **no audit event was written** -- while the same refusal on
 * the core API writes one.
 *
 * Measured on the published `0.11.0`:
 *
 *     facade, unknown external id  -> 404 not_found (reason unknown_actor)   deny events 0 -> 0
 *     core, well-formed actor uuid -> 404 not_found (reason no_membership)   deny events 0 -> 1
 *
 * `schema.sql` is explicit that this is a defect, in a comment on the very
 * column that makes the fix possible. It explains that `audit_event.actor_id`
 * carries NO foreign key precisely so that "a caller presenting a WELL-FORMED
 * BUT UNREGISTERED actor id" is still recorded, and calls the alternative "a
 * serious defect in two directions at once". The engine was changed to honour
 * that. The facade -- the API everybody actually uses -- reopened the same hole
 * one level up, for EXTERNAL ids, which is the id space an attacker sweeps
 * because it is the one they can guess.
 *
 * So an actor-id sweep against a known file id left nothing an administrator
 * could read, on the surface where it was easiest to mount.
 *
 * ---------------------------------------------------------------------------
 * WHY THE EVENT LOOKS THE WAY IT DOES
 * ---------------------------------------------------------------------------
 *
 *  - **The system chain** (`orgId: null`). No tenant can be confirmed: we have
 *    a file id at most, and resolving it to an org before authorizing anybody
 *    would be a tenant oracle. `authorizeOrg` already routes an unconfirmable
 *    org here for the same reason.
 *  - **`reason: 'unknown_actor'` is kept.** Returning a random uuid and letting
 *    the engine audit it would also have recorded the attempt, and would have
 *    recorded it as `no_membership` -- losing the one fact that matters, which
 *    is that the id does not exist.
 *  - **The presented id goes in `context.as`**, because "which ids were tried"
 *    is the whole value of the record. It is the caller's own id space, the
 *    same treatment `rawFileId` already gets on the NUL-probe path.
 *  - **Outside a transaction.** It is a lone deny event with no mutation to be
 *    atomic with; `audit_append()` holds its own advisory lock. `upload()`
 *    documents this exact case.
 *  - **The response is unchanged**: still an opaque `404 not_found`.
 */
async function resolveActorOrDeny(
  fl: Core,
  ids: Identities,
  as: string,
  action: string,
  fileId: string | null = null,
): Promise<string> {
  const actorId = await ids.findActor(as);
  if (actorId) return actorId;
  await fl.store.audit({
    orgId: null,
    action,
    decision: 'deny',
    reason: 'unknown_actor',
    actorId: null,
    fileId,
    context: { as: String(as).slice(0, 128) },
  });
  throw new FilelayerError('not_found', 'unknown_actor');
}

/**
 * ids.* -- YOUR identifiers to Filelayer's, and back.
 *
 * ---------------------------------------------------------------------------
 * WHY IT IS PUBLIC NOW
 * ---------------------------------------------------------------------------
 *
 * Everything in `fl.files`, `fl.orgs` and `fl.shares` speaks your id space.
 * The core API speaks internal uuids. Until `0.13.0` there was no bridge, and
 * `docs/QUICKSTART.md` said so in one line about one method -- while the gap
 * actually bit on two others, including mounting the library's own HTTP route
 * for authenticated reads, which simply could not be done without one.
 *
 * Measured rather than assumed: four integration tasks were given to agents
 * holding only the published tarball, and three of them hit this and invented
 * the same workaround -- a `Map`, filled by harvesting ids out of
 * `FileRecord.ownerId` and `GrantSummary.subjectId`, the only two places the
 * public API let an internal id escape. One noted the consequence exactly: an
 * identity the library auto-provisioned has an id that **cannot be recovered
 * at all**.
 *
 * ---------------------------------------------------------------------------
 * IT IS NOT A SECURITY BOUNDARY, AND NEVER WAS
 * ---------------------------------------------------------------------------
 *
 * Withholding it protected nothing. These are in-process calls in your own
 * application, resolving ids YOU chose, in a database you own. The internal
 * uuid is not a credential: P2 says it is not an input to any decision, which
 * is the same reason a file id is safe to put in a URL. What stops a caller
 * reading somebody else's file is `authorize()`, not the obscurity of a
 * primary key.
 *
 * What it DID protect against is a developer wiring their own SQL around the
 * engine. That risk is unchanged and is answered where it belongs: in the
 * warning that queries you write yourself run no authorization and write no
 * audit event.
 *
 * PREFER NOT TO NEED IT. `fl.files.list()` and the `{ as }` form of
 * `deliveryHandler`'s principal both landed in `0.13.0` precisely so the
 * common cases do not.
 */
export class IdsApi {
  private readonly ids: Identities;

  constructor(fl: Core) {
    this.ids = new Identities(fl);
  }

  /**
   * Your user id -> internal actor id, or **null** if this project has never
   * seen it. Lookup only: it creates nothing.
   */
  async actorId(externalId: string): Promise<string | null> {
    return this.ids.findActor(externalId);
  }

  /** Your tenant id -> internal org id, or null. Lookup only. */
  async orgId(externalId: string): Promise<string | null> {
    return this.ids.findOrg(externalId);
  }

  /**
   * Your user id -> internal actor id, CREATING the identity if this project
   * has not seen it.
   *
   * Separate from `actorId()` and named for what it does, because "resolve"
   * and "provision" are different operations and a method that silently did
   * both would be the wrong default for a read path. It creates an identity
   * and no permission: a bare actor row grants nothing anywhere.
   *
   * Idempotent -- it is an upsert. `Filelayer.createActor()` on the core API is
   * a bare insert and throws on a second call, which is why that method is the
   * wrong one to build an id cache on.
   */
  async ensureActor(externalId: string): Promise<string> {
    return this.ids.actor(externalId);
  }
}

// -----------------------------------------------------------------------------
// orgs.*  -- tier 3
// -----------------------------------------------------------------------------

export class OrgsApi {
  private readonly fl: Core;
  private readonly ids: Identities;

  constructor(fl: Core) {
    this.fl = fl;
    this.ids = new Identities(fl);
  }

  /**
   * Create a tenant with its first owner.
   *
   * The owner is created WITH the org for the same reason `createOrg` does it:
   * there is never a memberless org for someone to walk into.
   *
   * IDEMPOTENT FOR A RETRY, AND ONLY FOR A RETRY. Calling this again with the
   * same owner returns the same tenant, so a client that retries a timed-out
   * request is safe. Calling it with a DIFFERENT owner is refused.
   *
   * Until 0.6.0 it was idempotent in the dangerous direction: the second call
   * returned the existing tenant and bootstrapped the named identity as an
   * OWNER of it. Since the method is documented as idempotent, the natural way
   * to use it is on every signup -- so any caller who controlled the tenant slug
   * became owner of an existing tenant, read its private files, read its audit
   * log, and could evict the real owner. `Filelayer.createOrg` refused the same
   * call with a unique violation; the facade was more permissive than the engine
   * it wraps, which is the one thing a facade must never be.
   *
   * It worked on the implicit single-tenant workspace too, so a tier-2
   * application that had never heard the word "org" was equally exposed.
   */
  async create(externalId: string, opts: { name?: string; owner: string }): Promise<{ id: string }> {
    // The org's id first: checked only inside ids.org, after the owner's actor
    // had been written, a refused org id left that actor behind (0.38.1).
    checkIdText('org', externalId);
    const ownerActorId = await this.ids.actor(opts.owner);
    const { id, created } = await this.ids.org(externalId, {
      ...(opts.name ? { name: opts.name } : {}),
      ownerActorId,
    });

    if (!created) {
      // The retry case: the caller is already the owner, so this is the same
      // request arriving twice and the answer is the same id. Anything else is
      // somebody asking for standing in a tenant that is not theirs.
      const role = await this.fl.store.getMembership(id, ownerActorId);
      if (role !== 'owner') {
        throw new FilelayerError('org_exists', 'not_owner');
      }
    }
    return { id };
  }

  /**
   * Add or change a member's role.
   *
   * `as` is REQUIRED and is not defaulted. Membership is the privilege that
   * confers every other privilege; there is no convenience worth an unauthorized
   * path to it. This is the one place where the tiered API is deliberately no
   * shorter than the full API.
   */
  async setRole(
    org: string,
    user: string,
    role: OrgRole,
    opts: { as: string },
  ): Promise<void> {
    // The role is checked BEFORE the org is looked up, so a bad one is the
    // same `invalid_argument` whether the org exists or not (0.37.0).
    // `addMember` checks it again; this one is for the order.
    oneOf('role', role, ORG_ROLES);
    // The target the same way, before the org (0.37.1, cold review of f55e585):
    // checked only in the core, after the lookup, it was a 400 for an org that
    // exists and a 404 for one that does not.
    checkExternalId('user', user);
    const { orgId, principal } = await this.pair(org, requireAs('orgs.setRole', opts));
    await this.fl[MEMBERSHIP_BY_EXTERNAL_ID](principal, orgId, user, role);
  }

  async removeMember(org: string, user: string, opts: { as: string }): Promise<void> {
    checkExternalId('user', user); // before the org, as in setRole
    const { orgId, principal } = await this.pair(org, requireAs('orgs.removeMember', opts));
    await this.fl[MEMBERSHIP_BY_EXTERNAL_ID](principal, orgId, user, null);
  }

  /**
   * Audit trail for a tenant. Requires `read_audit`, i.e. admin or owner.
   *
   * ALL FIVE FILTER FIELDS, since 0.28.0. This took `decision` and `limit` and
   * dropped the other three that `AuditFilter` has always had, on the tier the
   * README, the quickstart, the guides and the Agent Skill all teach. So the
   * documented way to use this library could not ask "who read this file's
   * history" or "what did this person do" -- the two questions an investigator
   * starts from. Found when a draft test passed `action` and typecheck refused
   * it, which is the type system doing its job about a gap nobody had named.
   *
   * `user` AND `file` SPEAK THE FACADE'S VOCABULARY, like everything else here:
   * `user` is your own external id and is resolved; `file` is the id this API
   * handed you from `files.put()`, which is already the internal one.
   *
   * AN UNKNOWN `user` THROWS rather than returning nothing, and that is a
   * deliberate asymmetry with `file`, which is passed through unchecked. The
   * reason is what a wrong answer would mean. A mistyped name silently matching
   * no events reads as "this person did nothing", which in an audit context is
   * not an empty result, it is a false exoneration. A file id, by contrast, is
   * an opaque uuid a caller got from this API rather than typed, and -- more
   * importantly -- a DELETED file still has events: requiring it to exist would
   * break auditing the one thing most worth auditing.
   */
  async audit(
    org: string,
    opts: AsOption & {
      as: string;
      decision?: 'allow' | 'deny';
      limit?: number;
      action?: string;
      file?: string;
      user?: string;
      /** See `AuditFilter.since`: half-open with `until`, so windows tile. */
      since?: Date;
      until?: Date;
    },
  ) {
    // `as` is checked BEFORE the org is looked up, so a call without one is
    // the same `invalid_argument` whether the org exists or not (0.37.0).
    const as = requireAs('orgs.audit', opts);
    if (opts.user !== undefined) checkExternalId('user', opts.user); // before the org, as `as`
    const orgId = await this.requireOrg(org);
    const principal = await this.requirePrincipal(as, opts);
    let actorId: string | undefined;
    if (opts.user !== undefined) {
      const found = await this.ids.findActorIncludingDeleted(opts.user);
      if (found === null) {
        throw new FilelayerError('not_found', 'unknown_actor');
      }
      actorId = found;
    }
    return this.fl.auditLog(principal, orgId, {
      ...(opts.decision ? { decision: opts.decision } : {}),
      ...(opts.action !== undefined ? { action: opts.action } : {}),
      ...(opts.file !== undefined ? { fileId: opts.file } : {}),
      ...(actorId !== undefined ? { actorId } : {}),
      ...(opts.since !== undefined ? { since: opts.since } : {}),
      ...(opts.until !== undefined ? { until: opts.until } : {}),
      // `opts.limit ? ...` is a TRUTHINESS test, so `limit: 0` was discarded and
      // the caller got the default page instead of nothing. The verbose
      // `fl.auditLog` handles 0 correctly, which made the two documented
      // surfaces disagree about the same argument on the same data.
      ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
    });
  }

  async verifyAudit(org: string, opts: AsOption & { as: string }) {
    const as = requireAs('orgs.verifyAudit', opts); // before the lookup, as in `audit`
    const orgId = await this.requireOrg(org);
    return this.fl.verifyAuditChain(await this.requirePrincipal(as, opts), orgId);
  }

  /**
   * The org and the caller. The TARGET is not resolved here any more (0.37.1):
   * the core registers it, if it is new, only once the change is authorized.
   */
  private async pair(org: string, as: string) {
    const orgId = await this.requireOrg(org);
    const principal = await this.requirePrincipal(as); // the CALLER may not be new
    return { orgId, principal };
  }

  private async requireOrg(externalId: string): Promise<string> {
    return this.ids.requireOrg(externalId);
  }

  private async requirePrincipal(as: string, opts: AsOption = {}): Promise<Principal> {
    const actorId = await resolveActorOrDeny(this.fl, this.ids, as, 'org.access');
    return { actorId, ...auditContext(opts) };
  }
}

// -----------------------------------------------------------------------------
// shares.*  -- tier 4, expressed in external ids
// -----------------------------------------------------------------------------

export interface ShareOptions extends AsOption {
  as: string;
  expiresIn?: number;
  maxDownloads?: number;
  password?: string;
  /**
   * YOUR OWN NAME FOR ONE ACT OF SHARING, so that retrying it is not a second
   * share. Pass a request id, an outbox row id, or anything that identifies
   * the ATTEMPT -- not the file and not the recipient.
   *
   * A repeat of the same key on the same file returns the grant that already
   * exists, with its original expiry and cap, and `replayed: true`. The same
   * key arriving for a different recipient is refused with
   * `idempotency_key_reused` rather than resolved.
   *
   * Without it, a double-clicked share button gives one reader two grants, and
   * revoking the id you are holding leaves the other live. That is the trap
   * `unshare()` also exists to avoid; this is the other half of it.
   */
  idempotencyKey?: string;
  /** Share with a named user instead of minting a link. */
  withUser?: string;
  /**
   * Share with EVERY MEMBER of an organization -- your own tenant id for it,
   * the same string you pass as `org:` to `files.put`. May name a DIFFERENT org
   * from the file's own ("the company that posted this job may read this CV");
   * it must be an org in the same project.
   *
   * Resolution is a join against membership, evaluated per request: add or
   * remove a member and their access changes on the very next call, with no
   * grant row touched. Nothing is fanned out.
   */
  withOrg?: string;
  /**
   * With `withOrg`, narrows the grant to members at this role or above --
   * `shares.create(id, { as, withOrg: 'acme', minRole: 'admin' })` is "admins
   * of acme only". Omit it and every member matches, at any role.
   *
   * The four roles are the existing `viewer | member | admin | owner`. There
   * are no custom roles: this is a floor over that enum, nothing more.
   */
  minRole?: OrgRole;
  capabilities?: Capability[];
}

export class SharesApi {
  private readonly fl: Core;
  private readonly ids: Identities;

  constructor(fl: Core) {
    this.fl = fl;
    this.ids = new Identities(fl);
  }

  /**
   * A share with neither `withUser` nor `withOrg` is a LINK, and a link always
   * carries a secret -- so this overload says so, and `redeem(share.secret)`
   * typechecks without a non-null assertion.
   *
   * WHY THIS IS A TYPE FIX AND NOT A DOCUMENTATION FIX. `ShareResult.secret` is
   * optional because an `actor`, `org` or `role` grant has nothing to hand out:
   * the subject is already identified. But the link case is the one the
   * quickstart and the homepage lead with, and there `secret` is always present.
   * Leaving it optional for that call meant the shortest correct version of our
   * own headline example needed a `!`, which reads as the library's types being
   * wrong about the library. Found by audit, 2026-09-29, as a website sample
   * that does not compile under `--strict`.
   */
  async create(
    fileId: string,
    opts: ShareOptions & { withUser?: undefined; withOrg?: undefined },
  ): Promise<ShareResult & { secret: string }>;
  async create(fileId: string, opts: ShareOptions): Promise<ShareResult>;
  async create(fileId: string, opts: ShareOptions): Promise<ShareResult> {
    const actorId = await resolveActorOrDeny(this.fl, this.ids, requireAs('shares.create', opts), 'grant.create', fileId);
    if (opts.withUser && opts.withOrg) {
      throw new FilelayerError('ambiguous_subject', 'withUser_and_withOrg');
    }
    if (opts.minRole && !opts.withOrg) {
      throw new FilelayerError('ambiguous_subject', 'minRole_without_withOrg');
    }
    // Checked before the org is looked up (0.37.0): a role outside the four
    // reached SQL as `org_role` and came back as a raw Postgres error carrying
    // the INSERT and internal ids, and only for an org that exists.
    if (opts.minRole !== undefined) oneOf('minRole', opts.minRole, ORG_ROLES);
    const subject: ShareSubject = opts.withUser
      ? { type: 'actor', actorId: await this.ids.actor(opts.withUser) }
      : opts.withOrg
        ? // The subject org must ALREADY exist. `withOrg` is not a
          // get-or-create: auto-provisioning a tenant here would mean a typo in
          // an org name silently mints a grant to an empty organization that
          // anybody could later be added to, which is a permission granted to a
          // population nobody has audited. Unknown org is 404, like `as:`.
          opts.minRole
          ? { type: 'role', orgId: await this.requireOrgId(opts.withOrg), minRole: opts.minRole }
          : { type: 'org', orgId: await this.requireOrgId(opts.withOrg) }
        : { type: 'link' };
    return this.fl.share({ actorId, ...auditContext(opts) }, fileId, {
      subject,
      ...(opts.capabilities ? { capabilities: opts.capabilities } : {}),
      ...(opts.expiresIn !== undefined ? { expiresIn: opts.expiresIn } : {}),
      ...(opts.maxDownloads !== undefined ? { maxDownloads: opts.maxDownloads } : {}),
      ...(opts.password !== undefined ? { password: opts.password } : {}),
      ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
    });
  }

  /**
   * Revoke ONE grant, by the id `create()` returned.
   *
   * Correct, and usually not what you want. A grant id is not a person's
   * access: `create()` is not idempotent, so two calls for the same file and
   * the same recipient leave two live grants, and revoking the id you were
   * handed last leaves the other one working while telling you it succeeded.
   *
   * Use `unshare()` to remove a named user's access. Use this when you are
   * revoking a specific share link whose secret you handed out.
   */
  async revoke(grantId: string, opts: AsOption & { as: string }) {
    const actorId = await resolveActorOrDeny(this.fl, this.ids, requireAs('shares.revoke', opts), 'grant.revoke');
    return this.fl.revoke({ actorId, ...auditContext(opts) }, grantId);
  }

  /**
   * STOP SHARING THIS FILE WITH THIS USER. Every live grant naming them, in one
   * transaction, however many `create()` calls produced them.
   *
   * This is the operation a share endpoint needs and the one that was missing.
   * See `Filelayer.revokeFor` for what its absence cost and how it was found.
   *
   * Idempotent: unsharing from somebody who already cannot read it returns
   * `{ revoked: 0 }` rather than failing, so a retried unshare is safe.
   *
   * An unknown `user` is `{ revoked: 0 }` too, and deliberately not a 404 --
   * "make sure this person cannot read it" is satisfied by their not existing,
   * and answering 404 would turn this into an identity oracle.
   */
  async unshare(
    fileId: string,
    opts: AsOption & { as: string; user: string },
  ): Promise<{ revoked: number }> {
    const actorId = await resolveActorOrDeny(this.fl, this.ids, requireAs('shares.unshare', opts), 'grant.revoke', fileId);
    const target = await this.ids.findActor(opts.user);
    if (!target) return { revoked: 0 };
    const { revoked } = await this.fl.revokeFor({ actorId, ...auditContext(opts) }, fileId, {
      type: 'actor',
      actorId: target,
    });
    return { revoked: revoked.length };
  }

  async list(fileId: string, opts: AsOption & { as: string }) {
    const actorId = await resolveActorOrDeny(this.fl, this.ids, requireAs('shares.list', opts), 'grant.list', fileId);
    return this.fl.listGrants({ actorId, ...auditContext(opts) }, fileId);
  }

  /** Redeem a share link. No identity required -- the secret is the credential. */
  async redeem(secret: string, opts: { password?: string; ip?: string } = {}) {
    return this.fl.redeem(secret, opts);
  }

  /**
   * External org id -> internal id, within this project. Read-only and
   * fail-closed, exactly like `Identities.findActor`.
   */
  private async requireOrgId(externalId: string): Promise<string> {
    return this.ids.requireOrg(externalId);
  }
}

// Every public async method of the facade: an input error leaves as
// `invalid_argument` (see `inputError` in argument-checks.ts).
for (const api of [FilesApi, IdsApi, OrgsApi, SharesApi]) guardInputErrors(api.prototype);
