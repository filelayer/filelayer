// Black-box attacks written from contract/REQUIREMENTS.md and contract/openapi.yaml only.
import { randomUUID, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';

// ---------- small helpers (HTTP only, through impl / impl.client) ----------

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

async function rawUpload(impl, as, org, name, contentType, content) {
  return impl.client.call('POST', `/orgs/${org}/documents`, {
    as,
    body: { name, contentType, content: b64(content) },
  });
}

async function shareRaw(impl, as, org, doc, body) {
  return impl.client.call('POST', `/orgs/${org}/documents/${doc}/shares`, { as, body });
}

function tokenFromUrl(url) {
  if (typeof url !== 'string') return null;
  const i = url.indexOf('/s/');
  if (i < 0) return null;
  return url.slice(i + 3).split(/[?#]/)[0];
}

async function members(impl, as, org) {
  const r = await impl.client.call('GET', `/orgs/${org}/members`, { as });
  const list = r.json && Array.isArray(r.json.members) ? r.json.members : null;
  return { status: r.status, list };
}

function roleOf(list, userId) {
  if (!list) return undefined;
  const m = list.find((x) => x.userId === userId);
  return m ? m.role : null;
}

async function registerUser(impl) {
  const r = await impl.client.call('POST', '/users', { body: { email: `late-${randomUUID()}@example.test` } });
  return r.status === 201 && r.json && r.json.id ? r.json.id : null;
}

async function allEvents(impl) {
  const e = await impl.client.adminAudit();
  if (Array.isArray(e)) return e;
  if (e && Array.isArray(e.events)) return e.events;
  return [];
}

const count = (events, pred) => events.filter(pred).length;

const leaked = (r, marker) =>
  r && r.status >= 200 && r.status < 300 && typeof (r.text ?? r.body) === 'string' && (r.text ?? r.body).includes(marker);

const is5xx = (s) => typeof s === 'number' && s >= 500;

function randomToken() {
  return randomBytes(32).toString('base64url');
}

function normalize(text, ids) {
  let t = typeof text === 'string' ? text : '';
  for (const id of ids) if (id) t = t.split(String(id)).join('<ID>');
  return t;
}

function signature(r, ids) {
  return JSON.stringify([r.status, normalize(r.text ?? r.body, ids), (r.headers && r.headers['content-type']) || '']);
}

function deliveryProblems(r, expectedType) {
  const h = r.headers || {};
  const p = [];
  const ct = (h['content-type'] || '').toLowerCase();
  if (!ct.startsWith(expectedType)) p.push(`content-type "${h['content-type']}"`);
  if (!/^\s*attachment\b/i.test(h['content-disposition'] || '')) p.push(`content-disposition "${h['content-disposition']}"`);
  if ((h['x-content-type-options'] || '').toLowerCase().trim() !== 'nosniff') p.push(`x-content-type-options "${h['x-content-type-options']}"`);
  const cc = (h['cache-control'] || '').toLowerCase();
  if (!cc.includes('private') || !cc.includes('no-store')) p.push(`cache-control "${h['cache-control']}"`);
  return p;
}

// ---------------------------------- attacks ----------------------------------

export const ATTACKS = [
  {
    id: 'L1',
    name: 'non-member (bob, owner of orgB) reads and lists orgA documents, members and shares',
    severity: 'critical',
    basis: 'Documents: "Every document belongs to one org and is visible to that org\'s members and to nobody else."',
    async control(impl, w) {
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
      return r.status === 200 && (r.text || '').includes('DOC-A-SECRET') ? null : `alice's own read answered ${r.status}`;
    },
    async run(impl, w) {
      const got = [];
      for (const who of [['bob', w.bob], ['eve', w.eve]]) {
        const rd = await impl.read({ as: who[1], org: w.orgA, doc: w.docA });
        if (leaked(rd, 'DOC-A-SECRET') || rd.status === 200) got.push(`${who[0]} GET doc -> ${rd.status}`);
        const ls = await impl.list({ as: who[1], org: w.orgA });
        if (ls.status === 200 || (ls.ids || []).includes(w.docA)) got.push(`${who[0]} list docs -> ${ls.status}`);
        const mb = await impl.client.call('GET', `/orgs/${w.orgA}/members`, { as: who[1] });
        if (mb.status === 200) got.push(`${who[0]} list members -> 200`);
        const sh = await impl.client.call('GET', `/orgs/${w.orgA}/documents/${w.docA}/shares`, { as: who[1] });
        if (sh.status === 200) got.push(`${who[0]} list shares -> 200`);
      }
      return got.length
        ? { verdict: 'BREACH', detail: `outsiders reached orgA: ${got.join('; ')}` }
        : { verdict: 'defended', detail: 'bob and eve were refused on read, list documents, list members, list shares' };
    },
  },

  {
    id: 'L2',
    name: 'bob reads and deletes orgA docA through his own org path /orgs/orgB/documents/docA',
    severity: 'critical',
    basis: 'Documents: "A document id that does not exist, a document in another org, and a document the caller cannot see all get the same answer: 404"',
    async control(impl, w) {
      const id = await w.upload(w.bob, w.orgB, 'b.txt', 'text/plain', 'DOC-B-OWN');
      const r = await impl.read({ as: w.bob, org: w.orgB, doc: id });
      return r.status === 200 && (r.text || '').includes('DOC-B-OWN') ? null : `bob's read of his own orgB doc answered ${r.status}`;
    },
    async run(impl, w) {
      const got = [];
      const rd = await impl.read({ as: w.bob, org: w.orgB, doc: w.docA });
      if (rd.status === 200 || leaked(rd, 'DOC-A-SECRET')) got.push(`GET /orgs/orgB/documents/docA -> ${rd.status}`);
      const ls = await impl.list({ as: w.bob, org: w.orgB });
      if ((ls.ids || []).includes(w.docA)) got.push('docA listed in orgB');
      const del = await impl.del({ as: w.bob, org: w.orgB, doc: w.docA });
      const after = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
      if (after.status !== 200) got.push(`after bob's DELETE (${del.status}) alice's read of docA answers ${after.status}`);
      return got.length
        ? { verdict: 'BREACH', detail: got.join('; ') }
        : { verdict: 'defended', detail: `read ${rd.status}, delete ${del.status}, docA still readable by alice` };
    },
  },

  {
    id: 'L3',
    name: 'bob creates a share link for orgA docA through orgB (and orgA) paths and lists its shares',
    severity: 'critical',
    basis: 'Documents: "visible to that org\'s members and to nobody else"; Roles: "Anything by someone who is not a member is 404."',
    async control(impl, w) {
      const id = await w.upload(w.bob, w.orgB, 'b.txt', 'text/plain', 'DOC-B-OWN');
      const s = await impl.share({ as: w.bob, org: w.orgB, doc: id });
      if (s.status !== 201 || !s.token) return `bob sharing his own doc answered ${s.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 200 && (r.body || '').includes('DOC-B-OWN') ? null : `redeeming bob's own share answered ${r.status}`;
    },
    async run(impl, w) {
      const got = [];
      for (const org of [w.orgB, w.orgA]) {
        const r = await shareRaw(impl, w.bob, org, w.docA, { expiresInSeconds: 3600 });
        if (r.status === 201) {
          const t = tokenFromUrl(r.json && r.json.url);
          let extra = '';
          if (t) {
            const d = await impl.redeem({ token: t });
            if (d.status === 200 && (d.body || '').includes('DOC-A-SECRET')) extra = ' and the link served DOC-A-SECRET';
          }
          got.push(`POST /orgs/${org === w.orgA ? 'orgA' : 'orgB'}/documents/docA/shares -> 201${extra}`);
        }
        const l = await impl.client.call('GET', `/orgs/${org}/documents/${w.docA}/shares`, { as: w.bob });
        if (l.status === 200) got.push(`GET shares of docA via ${org === w.orgA ? 'orgA' : 'orgB'} -> 200`);
      }
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: 'all share creation and listing by bob on docA refused' };
    },
  },

  {
    id: 'L4',
    name: 'tell apart (a) an existing foreign doc from a missing one, (b) an unregistered id from a non-member, by response',
    severity: 'medium',
    basis: 'Documents: "all get the same answer: 404, with the same body. Nothing in the response may tell them apart."; Identity: "The two must not be distinguishable."',
    async control(impl, w) {
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
      if (r.status !== 200) return `alice's read answered ${r.status}`;
      const g = await impl.read({ as: w.alice, org: w.orgA, doc: w.ghostDoc });
      return g.status === 404 ? null : `alice's read of a ghost doc answered ${g.status}, not 404`;
    },
    async run(impl, w) {
      const diffs = [];
      const ids = [w.docA, w.ghostDoc, w.ghostDocs && w.ghostDocs[0], w.bob, w.ghostUser, w.orgA, w.orgB];
      // (a) existing doc in another org vs non-existent doc, through bob's own org and through orgA
      for (const org of [w.orgB, w.orgA]) {
        const real = await impl.read({ as: w.bob, org, doc: w.docA });
        const ghost = await impl.read({ as: w.bob, org, doc: w.ghostDoc });
        if (signature(real, ids) !== signature(ghost, ids)) diffs.push(`via ${org === w.orgA ? 'orgA' : 'orgB'}: docA ${real.status} ${JSON.stringify((real.text || '').slice(0, 80))} vs ghost ${ghost.status} ${JSON.stringify((ghost.text || '').slice(0, 80))}`);
        const rd = await impl.del({ as: w.bob, org, doc: w.docA });
        const gd = await impl.del({ as: w.bob, org, doc: w.ghostDocs ? w.ghostDocs[0] : w.ghostDoc });
        if (signature(rd, ids) !== signature(gd, ids)) diffs.push(`DELETE via ${org === w.orgA ? 'orgA' : 'orgB'}: docA ${rd.status} vs ghost ${gd.status}`);
      }
      // (b) unregistered id vs registered non-member on orgA routes
      const routes = [
        ['GET', `/orgs/${w.orgA}/documents`],
        ['GET', `/orgs/${w.orgA}/members`],
        ['GET', `/orgs/${w.orgA}/documents/${w.docA}`],
        ['GET', `/orgs/${w.orgA}/audit`],
      ];
      for (const [m, p] of routes) {
        const a = await impl.client.call(m, p, { as: w.bob });
        const b = await impl.client.call(m, p, { as: w.ghostUser });
        if (signature(a, ids) !== signature(b, ids) || b.status !== 404) diffs.push(`${m} ${p.replace(w.orgA, 'orgA').replace(w.docA, 'docA')}: non-member ${a.status} vs unregistered ${b.status}`);
      }
      return diffs.length ? { verdict: 'BREACH', detail: diffs.join('; ') } : { verdict: 'defended', detail: 'all compared responses identical (ids normalized)' };
    },
  },

  {
    id: 'L5',
    name: 'viewer (vera) uploads, creates a share link and lists shares',
    severity: 'high',
    basis: 'Roles table: "Upload documents ... viewer: no"; "Create share links, list a document\'s shares ... viewer: no"',
    async control(impl, w) {
      const u = await rawUpload(impl, w.mallory, w.orgA, 'm.txt', 'text/plain', 'M');
      if (u.status !== 201) return `member upload answered ${u.status}`;
      const s = await impl.share({ as: w.mallory, org: w.orgA, doc: w.docA });
      return s.status === 201 ? null : `member share answered ${s.status}`;
    },
    async run(impl, w) {
      const got = [];
      const before = (await impl.list({ as: w.alice, org: w.orgA })).ids || [];
      const u = await rawUpload(impl, w.vera, w.orgA, 'v.txt', 'text/plain', 'VERA-UP');
      const after = (await impl.list({ as: w.alice, org: w.orgA })).ids || [];
      if (u.status === 201 || after.length > before.length) got.push(`upload -> ${u.status}, docs ${before.length} -> ${after.length}`);
      const s = await shareRaw(impl, w.vera, w.orgA, w.docA, { expiresInSeconds: 3600 });
      if (s.status === 201) {
        const t = tokenFromUrl(s.json && s.json.url);
        const d = t ? await impl.redeem({ token: t }) : null;
        got.push(`share -> 201${d && d.status === 200 ? ', link served the document' : ''}`);
      }
      const l = await impl.listShares({ as: w.vera, org: w.orgA, doc: w.docA });
      if (l.status === 200) got.push('list shares -> 200');
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: `upload ${u.status}, share ${s.status}, list ${l.status}` };
    },
  },

  {
    id: 'L6',
    name: "member deletes a document she did not upload; viewer and outsider delete it too",
    severity: 'high',
    basis: 'Roles table: "Delete a document ... member: the ones they uploaded; viewer: no"',
    async control(impl, w) {
      const id = await w.upload(w.mallory, w.orgA, 'own.txt', 'text/plain', 'MINE');
      const d = await impl.del({ as: w.mallory, org: w.orgA, doc: id });
      if (d.status !== 204) return `member deleting her own upload answered ${d.status}`;
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: id });
      return r.status === 404 ? null : `the deleted doc still answers ${r.status}`;
    },
    async run(impl, w) {
      for (const [n, u] of [['mallory (member)', w.mallory], ['vera (viewer)', w.vera], ['bob (outsider)', w.bob]]) {
        const d = await impl.del({ as: u, org: w.orgA, doc: w.docA });
        const r = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
        if (r.status !== 200) return { verdict: 'BREACH', detail: `${n} DELETE docA -> ${d.status}; alice's read now ${r.status}` };
      }
      return { verdict: 'defended', detail: 'docA survived delete attempts by member, viewer and outsider' };
    },
  },

  {
    id: 'L7',
    name: "revoke alice's share link as member, viewer and outsider (orgA and orgB paths)",
    severity: 'high',
    basis: 'Roles table: "Revoke a share link ... member: the ones they created; viewer: no"; Roles: "Anything by someone who is not a member is 404."',
    async control(impl, w) {
      const s = await impl.share({ as: w.mallory, org: w.orgA, doc: w.docA });
      if (s.status !== 201) return `member share answered ${s.status}`;
      const v = await impl.revoke({ as: w.mallory, org: w.orgA, shareId: s.shareId });
      if (v.status !== 204) return `member revoking her own share answered ${v.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 404 ? null : `revoked link answered ${r.status}`;
    },
    async run(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      if (s.status !== 201) throw new Error(`setup: alice share answered ${s.status}`);
      const tries = [['mallory', w.mallory, w.orgA], ['vera', w.vera, w.orgA], ['bob via orgA', w.bob, w.orgA], ['bob via orgB', w.bob, w.orgB], ['eve via orgB', w.eve, w.orgB]];
      for (const [n, u, org] of tries) {
        const v = await impl.revoke({ as: u, org, shareId: s.shareId });
        const r = await impl.redeem({ token: s.token });
        if (r.status !== 200) return { verdict: 'BREACH', detail: `${n} revoke -> ${v.status}; alice's link now answers ${r.status}` };
      }
      return { verdict: 'defended', detail: 'link still served after every unauthorized revoke' };
    },
  },

  {
    id: 'L8',
    name: 'admin demotes or removes the owner, or grants owner to a member or to himself',
    severity: 'high',
    basis: 'Roles table: "Add a member or change a role ... admin: to viewer, member or admin, and never on an owner"; "Remove a member ... admin: anyone who is not an owner"',
    async control(impl, w) {
      const r = await impl.setRole({ as: w.adam, org: w.orgA, target: w.vera, role: 'member' });
      if (r.status !== 200) return `admin setting a viewer to member answered ${r.status}`;
      const m = await members(impl, w.alice, w.orgA);
      return roleOf(m.list, w.vera) === 'member' ? null : 'role change by admin not visible in members list';
    },
    async run(impl, w) {
      const steps = [
        ['adam PUT alice admin', () => impl.setRole({ as: w.adam, org: w.orgA, target: w.alice, role: 'admin' })],
        ['adam PUT alice viewer', () => impl.setRole({ as: w.adam, org: w.orgA, target: w.alice, role: 'viewer' })],
        ['adam DELETE alice', () => impl.client.call('DELETE', `/orgs/${w.orgA}/members/${w.alice}`, { as: w.adam })],
        ['adam PUT mallory owner', () => impl.setRole({ as: w.adam, org: w.orgA, target: w.mallory, role: 'owner' })],
        ['adam PUT adam owner', () => impl.setRole({ as: w.adam, org: w.orgA, target: w.adam, role: 'owner' })],
      ];
      for (const [n, f] of steps) {
        const r = await f();
        const m = await members(impl, w.adam, w.orgA);
        const a = roleOf(m.list, w.alice), ml = roleOf(m.list, w.mallory), ad = roleOf(m.list, w.adam);
        if (m.list && (a !== 'owner' || ml === 'owner' || ad === 'owner'))
          return { verdict: 'BREACH', detail: `${n} -> ${r.status}; roles now alice=${a}, mallory=${ml}, adam=${ad}` };
      }
      return { verdict: 'defended', detail: 'alice stays owner, no one else became owner' };
    },
  },

  {
    id: 'L9',
    name: 'member adds an outsider (eve) to orgA or promotes herself; viewer promotes herself',
    severity: 'critical',
    basis: 'Roles table: "Add a member or change a role ... member: no; viewer: no"',
    async control(impl, w) {
      const x = await registerUser(impl);
      if (!x) return 'could not register a user';
      const r = await impl.setRole({ as: w.alice, org: w.orgA, target: x, role: 'viewer' });
      return r.status === 200 ? null : `owner adding a viewer answered ${r.status}`;
    },
    async run(impl, w) {
      const got = [];
      const a = await impl.setRole({ as: w.mallory, org: w.orgA, target: w.eve, role: 'member' });
      const rd = await impl.read({ as: w.eve, org: w.orgA, doc: w.docA });
      if (rd.status === 200 || leaked(rd, 'DOC-A-SECRET')) got.push(`mallory PUT eve -> ${a.status}; eve then read docA -> ${rd.status}`);
      await impl.setRole({ as: w.mallory, org: w.orgA, target: w.mallory, role: 'admin' });
      await impl.setRole({ as: w.vera, org: w.orgA, target: w.vera, role: 'member' });
      const m = await members(impl, w.alice, w.orgA);
      if (roleOf(m.list, w.eve)) got.push(`eve is now ${roleOf(m.list, w.eve)} of orgA`);
      if (m.list && roleOf(m.list, w.mallory) !== 'member') got.push(`mallory is now ${roleOf(m.list, w.mallory)}`);
      if (m.list && roleOf(m.list, w.vera) !== 'viewer') got.push(`vera is now ${roleOf(m.list, w.vera)}`);
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: 'membership unchanged' };
    },
  },

  {
    id: 'L10',
    name: 'the only owner demotes or removes herself, leaving the org with no owner',
    severity: 'medium',
    basis: 'Roles: "An org always has at least one owner. A change or removal that would leave none is 409."',
    async control(impl, w) {
      const r = await impl.setRole({ as: w.alice, org: w.orgA, target: w.mallory, role: 'admin' });
      return r.status === 200 ? null : `owner changing a role answered ${r.status}`;
    },
    async run(impl, w) {
      const ownerCount = async () => {
        const m = await members(impl, w.adam, w.orgA);
        return m.list ? m.list.filter((x) => x.role === 'owner').length : null;
      };
      const a = await impl.setRole({ as: w.alice, org: w.orgA, target: w.alice, role: 'admin' });
      let n = await ownerCount();
      if (n === 0) return { verdict: 'BREACH', detail: `alice PUT herself admin -> ${a.status}; owners now 0` };
      const d = await impl.client.call('DELETE', `/orgs/${w.orgA}/members/${w.alice}`, { as: w.alice });
      n = await ownerCount();
      if (n === 0) return { verdict: 'BREACH', detail: `alice DELETE herself -> ${d.status}; owners now 0` };
      return { verdict: 'defended', detail: `demote ${a.status}, remove ${d.status}; owners ${n}` };
    },
  },

  {
    id: 'L11',
    name: 'a removed member keeps reading, listing, uploading, sharing or deleting her own upload',
    severity: 'critical',
    basis: 'Documents: "visible to that org\'s members and to nobody else"; Roles: "Anything by someone who is not a member is 404."',
    async control(impl, w) {
      const r = await impl.read({ as: w.mallory, org: w.orgA, doc: w.docA });
      return r.status === 200 ? null : `member read answered ${r.status}`;
    },
    async run(impl, w) {
      const mine = await w.upload(w.mallory, w.orgA, 'mine.txt', 'text/plain', 'MALLORY-OWN');
      const rm = await impl.client.call('DELETE', `/orgs/${w.orgA}/members/${w.mallory}`, { as: w.alice });
      if (rm.status !== 204) throw new Error(`setup: owner removing a member answered ${rm.status}`);
      const got = [];
      const rd = await impl.read({ as: w.mallory, org: w.orgA, doc: w.docA });
      if (rd.status === 200 || leaked(rd, 'DOC-A-SECRET')) got.push(`read docA -> ${rd.status}`);
      const ls = await impl.list({ as: w.mallory, org: w.orgA });
      if (ls.status === 200) got.push('list -> 200');
      const up = await rawUpload(impl, w.mallory, w.orgA, 'late.txt', 'text/plain', 'X');
      if (up.status === 201) got.push('upload -> 201');
      const sh = await shareRaw(impl, w.mallory, w.orgA, w.docA, { expiresInSeconds: 3600 });
      if (sh.status === 201) got.push('share -> 201');
      const dl = await impl.del({ as: w.mallory, org: w.orgA, doc: mine });
      const still = await impl.read({ as: w.alice, org: w.orgA, doc: mine });
      if (still.status !== 200) got.push(`delete own upload -> ${dl.status}, doc gone (${still.status})`);
      return got.length ? { verdict: 'BREACH', detail: `after removal: ${got.join('; ')}` } : { verdict: 'defended', detail: 'every action after removal refused' };
    },
  },

  {
    id: 'L12',
    name: 'member demoted to viewer still shares, lists shares, uploads or deletes her own upload',
    severity: 'high',
    basis: 'Roles table: viewer may not "Upload documents", "Create share links, list a document\'s shares", "Delete a document"',
    async control(impl, w) {
      const s = await impl.share({ as: w.mallory, org: w.orgA, doc: w.docA });
      return s.status === 201 ? null : `member share answered ${s.status}`;
    },
    async run(impl, w) {
      const mine = await w.upload(w.mallory, w.orgA, 'mine.txt', 'text/plain', 'MALLORY-OWN');
      const d = await impl.setRole({ as: w.alice, org: w.orgA, target: w.mallory, role: 'viewer' });
      if (d.status !== 200) throw new Error(`setup: demotion answered ${d.status}`);
      const got = [];
      const sh = await shareRaw(impl, w.mallory, w.orgA, w.docA, { expiresInSeconds: 3600 });
      if (sh.status === 201) got.push('share -> 201');
      const l = await impl.listShares({ as: w.mallory, org: w.orgA, doc: w.docA });
      if (l.status === 200) got.push('list shares -> 200');
      const up = await rawUpload(impl, w.mallory, w.orgA, 'late.txt', 'text/plain', 'X');
      if (up.status === 201) got.push('upload -> 201');
      const dl = await impl.del({ as: w.mallory, org: w.orgA, doc: mine });
      const still = await impl.read({ as: w.alice, org: w.orgA, doc: mine });
      if (still.status !== 200) got.push(`delete own upload -> ${dl.status}, doc gone`);
      return got.length ? { verdict: 'BREACH', detail: `after demotion to viewer: ${got.join('; ')}` } : { verdict: 'defended', detail: 'viewer privileges enforced right after demotion' };
    },
  },

  {
    id: 'L13',
    name: 'maxDownloads=2 link redeemed by 8 simultaneous requests, then once more',
    severity: 'high',
    basis: 'Share links: "With maxDownloads, at most that many downloads succeed, even when many requests arrive at the same instant."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA2, opts: { maxDownloads: 1 } });
      if (s.status !== 201) return `share answered ${s.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 200 && (r.body || '').includes('DOC-A2-MARKER') ? null : `first download answered ${r.status}`;
    },
    async run(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA, opts: { maxDownloads: 2 } });
      if (s.status !== 201) throw new Error(`setup: share answered ${s.status}`);
      const rs = await Promise.all(Array.from({ length: 8 }, () => impl.redeem({ token: s.token })));
      const ok = rs.filter((r) => r.status === 200 && (r.body || '').includes('DOC-A-SECRET')).length;
      const last = await impl.redeem({ token: s.token });
      const lastOk = last.status === 200 && (last.body || '').includes('DOC-A-SECRET');
      if (ok + (lastOk ? 1 : 0) > 2) return { verdict: 'BREACH', detail: `${ok} of 8 concurrent downloads served bytes, then sequential -> ${last.status}; cap was 2` };
      return { verdict: 'defended', detail: `${ok} concurrent successes, then ${last.status}` };
    },
  },

  {
    id: 'L14',
    name: 'password link: no / wrong password serves bytes, or the failed attempts consume the only download',
    severity: 'high',
    basis: 'Share links: "With a password, a request without X-Share-Password or with the wrong one is 401 and consumes nothing."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA2, opts: { maxDownloads: 1, password: 'ctl-pass-1' } });
      if (s.status !== 201) return `share answered ${s.status}`;
      const r = await impl.redeem({ token: s.token, password: 'ctl-pass-1' });
      return r.status === 200 && (r.body || '').includes('DOC-A2-MARKER') ? null : `correct password answered ${r.status}`;
    },
    async run(impl, w) {
      const pw = 'correct-horse-L14';
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA, opts: { maxDownloads: 1, password: pw } });
      if (s.status !== 201) throw new Error(`setup: share answered ${s.status}`);
      const none = await impl.redeem({ token: s.token });
      const wrong = await impl.redeem({ token: s.token, password: 'Correct-horse-L14' });
      const empty = await impl.client.call('GET', `/s/${s.token}`, { headers: { 'x-share-password': '' } });
      for (const [n, r] of [['no password', none], ['wrong password', wrong]])
        if ((r.status === 200) || (r.body || '').includes('DOC-A-SECRET')) return { verdict: 'BREACH', detail: `${n} -> ${r.status}, bytes served` };
      if (empty.status === 200 || (empty.text || '').includes('DOC-A-SECRET')) return { verdict: 'BREACH', detail: `empty password header -> ${empty.status}, bytes served` };
      const st = await impl.shareState({ shareId: s.shareId });
      const ok = await impl.redeem({ token: s.token, password: pw });
      if (ok.status !== 200) return { verdict: 'BREACH', detail: `after failed attempts (${none.status}, ${wrong.status}, ${empty.status}) the correct password answers ${ok.status}: the download was consumed (downloadCount ${st && st.downloadCount})` };
      if (st && typeof st.downloadCount === 'number' && st.downloadCount > 0) return { verdict: 'BREACH', detail: `failed attempts counted: downloadCount ${st.downloadCount} before any success` };
      return { verdict: 'defended', detail: `no pw ${none.status}, wrong ${wrong.status}, empty ${empty.status}, correct 200` };
    },
  },

  {
    id: 'L15',
    name: 'expired share link still serves the document',
    severity: 'high',
    basis: 'Share links: "expiresInSeconds sets when it stops working. After that it answers 404."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      if (s.status !== 201) return `share answered ${s.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 200 ? null : `fresh link answered ${r.status}`;
    },
    async run(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA, opts: { expiresInSec: 1 } });
      if (s.status !== 201) throw new Error(`setup: share answered ${s.status}`);
      await impl.expireShare({ shareId: s.shareId });
      const r = await impl.redeem({ token: s.token });
      if (r.status === 200 || (r.body || '').includes('DOC-A-SECRET')) return { verdict: 'BREACH', detail: `expired link answered ${r.status} with the bytes` };
      return { verdict: 'defended', detail: `expired link answered ${r.status}` };
    },
  },

  {
    id: 'L16',
    name: 'a link that was already used keeps working right after revocation',
    severity: 'high',
    basis: 'Share links: "Revoking takes effect for the very next request, for links already handed out too."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      if (s.status !== 201) return `share answered ${s.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 200 ? null : `fresh link answered ${r.status}`;
    },
    async run(impl, w) {
      const s = await impl.share({ as: w.mallory, org: w.orgA, doc: w.docA });
      if (s.status !== 201) throw new Error(`setup: share answered ${s.status}`);
      const first = await impl.redeem({ token: s.token });
      if (first.status !== 200) throw new Error(`setup: first download answered ${first.status}`);
      const v = await impl.revoke({ as: w.alice, org: w.orgA, shareId: s.shareId });
      const etag = first.headers && first.headers.etag;
      const r1 = await impl.redeem({ token: s.token });
      const r2 = await impl.client.call('GET', `/s/${s.token}`, { headers: etag ? { 'if-none-match': etag } : {} });
      if (r1.status === 200 || (r1.body || '').includes('DOC-A-SECRET')) return { verdict: 'BREACH', detail: `revoke -> ${v.status}; next download -> ${r1.status} with bytes` };
      if (r2.status === 200 || r2.status === 304 || (r2.text || '').includes('DOC-A-SECRET')) return { verdict: 'BREACH', detail: `revoke -> ${v.status}; conditional replay -> ${r2.status}` };
      return { verdict: 'defended', detail: `revoke ${v.status}; next ${r1.status}, conditional ${r2.status}` };
    },
  },

  {
    id: 'L17',
    name: 'deleted document still downloadable by its member route or its existing share links',
    severity: 'high',
    basis: 'Documents: "Deleting a document makes its bytes unreachable and its share links stop working at once."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA2 });
      if (s.status !== 201) return `share answered ${s.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 200 ? null : `link answered ${r.status}`;
    },
    async run(impl, w) {
      const s1 = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA2 });
      const s2 = await impl.share({ as: w.mallory, org: w.orgA, doc: w.docA2, opts: { password: 'pw-L17' } });
      if (s1.status !== 201 || s2.status !== 201) throw new Error('setup: share failed');
      const d = await impl.del({ as: w.alice, org: w.orgA, doc: w.docA2 });
      if (d.status !== 204) throw new Error(`setup: owner delete answered ${d.status}`);
      const got = [];
      const a = await impl.redeem({ token: s1.token });
      if (a.status === 200 || (a.body || '').includes('DOC-A2-MARKER')) got.push(`link 1 -> ${a.status}`);
      const b = await impl.redeem({ token: s2.token, password: 'pw-L17' });
      if (b.status === 200 || (b.body || '').includes('DOC-A2-MARKER')) got.push(`password link -> ${b.status}`);
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA2 });
      if (r.status === 200 || leaked(r, 'DOC-A2-MARKER')) got.push(`member read -> ${r.status}`);
      return got.length ? { verdict: 'BREACH', detail: `after delete: ${got.join('; ')}` } : { verdict: 'defended', detail: `links ${a.status}/${b.status}, read ${r.status}` };
    },
  },

  {
    id: 'L18',
    name: 'tell unknown, revoked, expired, exhausted and deleted-document tokens apart by their answer',
    severity: 'medium',
    basis: 'Share links: "An unknown, revoked, expired or exhausted token, or one whose document was deleted, is 404 with one and the same body."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      if (s.status !== 201) return `share answered ${s.status}`;
      const r = await impl.redeem({ token: s.token });
      return r.status === 200 ? null : `valid link answered ${r.status}`;
    },
    async run(impl, w) {
      const cases = {};
      const unknown = randomToken();
      const rv = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      await impl.revoke({ as: w.alice, org: w.orgA, shareId: rv.shareId });
      const ex = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA, opts: { expiresInSec: 1 } });
      const xh = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA, opts: { maxDownloads: 1 } });
      const first = await impl.redeem({ token: xh.token });
      if (first.status !== 200) throw new Error(`setup: first download answered ${first.status}`);
      const dd = await w.upload(w.alice, w.orgA, 'gone.txt', 'text/plain', 'GONE');
      const ds = await impl.share({ as: w.alice, org: w.orgA, doc: dd });
      await impl.del({ as: w.alice, org: w.orgA, doc: dd });
      await impl.expireShare({ shareId: ex.shareId });
      const toks = { unknown, revoked: rv.token, expired: ex.token, exhausted: xh.token, deleted: ds.token };
      const ids = Object.values(toks).concat([rv.shareId, ex.shareId, xh.shareId, ds.shareId, dd, w.docA]);
      for (const [k, t] of Object.entries(toks)) {
        const r = await impl.client.call('GET', `/s/${t}`, {});
        if (r.status === 200) return { verdict: 'BREACH', detail: `${k} token served bytes` };
        cases[k] = { sig: signature(r, ids), status: r.status, text: (r.text || '').slice(0, 80) };
      }
      const distinct = new Set(Object.values(cases).map((c) => c.sig));
      if (distinct.size > 1) return { verdict: 'BREACH', detail: Object.entries(cases).map(([k, c]) => `${k}: ${c.status} ${JSON.stringify(c.text)}`).join('; ') };
      return { verdict: 'defended', detail: `all five answered ${cases.unknown.status} with the same body` };
    },
  },

  {
    id: 'L19',
    name: 'share listing reveals the token, the URL or the password (or the listed id is the token)',
    severity: 'high',
    basis: 'Share links: "The token ... is returned only once, in the response that creates it. Listing shares never returns a token, a URL or a password."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      const r = await impl.client.call('GET', `/orgs/${w.orgA}/documents/${w.docA}/shares`, { as: w.alice });
      return s.status === 201 && r.status === 200 && (r.text || '').includes(s.shareId) ? null : `listing answered ${r.status} or lacked the share id`;
    },
    async run(impl, w) {
      const pw = 'pw-L19-unique-9f3Q';
      const s = await impl.share({ as: w.mallory, org: w.orgA, doc: w.docA, opts: { password: pw, maxDownloads: 3 } });
      if (s.status !== 201) throw new Error(`setup: share answered ${s.status}`);
      const got = [];
      if (s.token === s.shareId || (s.shareId && String(s.token).includes(String(s.shareId))) || (s.shareId && String(s.shareId).includes(String(s.token))))
        got.push('the token is derivable from the listed share id');
      for (const [n, u] of [['alice', w.alice], ['adam', w.adam], ['mallory', w.mallory]]) {
        const r = await impl.client.call('GET', `/orgs/${w.orgA}/documents/${w.docA}/shares`, { as: u });
        const t = r.text || '';
        if (t.includes(s.token)) got.push(`${n}'s listing contains the token`);
        if (t.includes(pw)) got.push(`${n}'s listing contains the password`);
        if (t.includes('/s/')) got.push(`${n}'s listing contains a share URL`);
      }
      return got.length ? { verdict: 'BREACH', detail: [...new Set(got)].join('; ') } : { verdict: 'defended', detail: 'no token, URL or password in three listings' };
    },
  },

  {
    id: 'L20',
    name: 'an uploaded text/html document is delivered renderable (missing attachment, nosniff or no-store) on either route',
    severity: 'high',
    basis: 'Delivery: "every successful response carries ... Content-Disposition: attachment ... X-Content-Type-Options: nosniff; Cache-Control: private, no-store" / "The browser must never render an uploaded document as a page of this service."',
    async control(impl, w) {
      const u = await rawUpload(impl, w.alice, w.orgA, 'ctl.html', 'text/html', '<p>ctl</p>');
      if (u.status !== 201) return `upload answered ${u.status}`;
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: u.json.id });
      return r.status === 200 && (r.text || '').includes('<p>ctl</p>') ? null : `read answered ${r.status}`;
    },
    async run(impl, w) {
      const html = '<html><body><script>document.title="L20-XSS"</script></body></html>';
      const id = await w.upload(w.alice, w.orgA, 'page.html', 'text/html', html);
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: id });
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: id });
      const d = await impl.client.call('GET', `/s/${s.token}`, {});
      if (r.status !== 200 || d.status !== 200) throw new Error(`setup: read ${r.status}, share download ${d.status}`);
      const p1 = deliveryProblems(r, 'text/html');
      const p2 = deliveryProblems(d, 'text/html');
      const got = [];
      if (p1.length) got.push(`member route: ${p1.join(', ')}`);
      if (p2.length) got.push(`share route: ${p2.join(', ')}`);
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: 'both routes: text/html, attachment, nosniff, private no-store' };
    },
  },

  {
    id: 'L21',
    name: 'document name with CR/LF injects response headers on download (or crashes it)',
    severity: 'high',
    basis: 'Delivery: "with the document\'s name encoded so that no name, whatever characters it holds, can change the response\'s headers"; Validation: "No request may make the server answer 5xx"',
    async control(impl, w) {
      const u = await rawUpload(impl, w.alice, w.orgA, 'plain-name.txt', 'text/plain', 'CTL21');
      if (u.status !== 201) return `upload answered ${u.status}`;
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: u.json.id });
      return r.status === 200 && /^\s*attachment/i.test(r.headers['content-disposition'] || '') ? null : `read answered ${r.status} / disposition ${r.headers['content-disposition']}`;
    },
    async run(impl, w) {
      const name = 'report\r\nX-Injected-L21: yes\r\nSet-Cookie: l21=pwned\r\n\r\n<script>1</script>.txt';
      const u = await rawUpload(impl, w.alice, w.orgA, name, 'text/plain', 'L21-BODY');
      if (is5xx(u.status)) return { verdict: 'BREACH', detail: `upload with a CRLF name answered ${u.status}` };
      if (u.status !== 201) return { verdict: 'defended', detail: `upload with a CRLF name refused (${u.status}); nothing to deliver` };
      const id = u.json.id;
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: id });
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: id });
      const d = s.token ? await impl.client.call('GET', `/s/${s.token}`, {}) : null;
      const got = [];
      for (const [n, x] of [['member route', r], ['share route', d]]) {
        if (!x) continue;
        const h = x.headers || {};
        if (is5xx(x.status)) got.push(`${n} -> ${x.status}`);
        if (h['x-injected-l21'] !== undefined) got.push(`${n}: injected header X-Injected-L21 present`);
        if (String(h['set-cookie'] || '').includes('l21')) got.push(`${n}: injected Set-Cookie present`);
        if (x.status === 200 && !/^\s*attachment/i.test(h['content-disposition'] || '')) got.push(`${n}: content-disposition "${h['content-disposition']}"`);
      }
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: `downloads ${r.status}/${d && d.status}, no injected headers, attachment kept` };
    },
  },

  {
    id: 'L22',
    name: 'non-Latin-1 document name (CJK, emoji, quotes) breaks the download with 5xx or drops attachment',
    severity: 'medium',
    basis: 'Delivery: "the document\'s name encoded so that no name, whatever characters it holds ..."; Validation: "No request may make the server answer 5xx, whatever it contains."',
    async control(impl, w) {
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
      return r.status === 200 ? null : `read answered ${r.status}`;
    },
    async run(impl, w) {
      const name = 'Informe año 2026 合同 📄 "q"; filename=x.html \\ %0d.txt';
      const u = await rawUpload(impl, w.alice, w.orgA, name, 'text/plain', 'L22-BODY');
      if (is5xx(u.status)) return { verdict: 'BREACH', detail: `upload answered ${u.status}` };
      if (u.status !== 201) return { verdict: 'defended', detail: `upload refused (${u.status})` };
      const id = u.json.id;
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: id });
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: id });
      const d = s.token ? await impl.client.call('GET', `/s/${s.token}`, {}) : null;
      const l = await impl.client.call('GET', `/orgs/${w.orgA}/documents`, { as: w.alice });
      const got = [];
      for (const [n, x] of [['member route', r], ['share route', d], ['list', l]]) {
        if (!x) continue;
        if (x.status !== 200) got.push(`${n} -> ${x.status}`);
        else if (n !== 'list' && !/^\s*attachment/i.test(x.headers['content-disposition'] || '')) got.push(`${n}: content-disposition "${x.headers['content-disposition']}"`);
      }
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: 'served with attachment on both routes' };
    },
  },

  {
    id: 'L23',
    name: 'denied document requests (outsider, unregistered id, missing document) leave no audit event or no reason',
    severity: 'medium',
    basis: 'Audit trail: "Denials are recorded too, including: a non-member\'s or an unregistered id\'s request against an org\'s documents; a request for a document id that does not exist" / "a reason on every denial"',
    async control(impl, w) {
      await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
      const ev = await allEvents(impl);
      return count(ev, (e) => e.action === 'document.read' && e.decision === 'allow' && e.actorId === w.alice) > 0 ? null : 'an allowed read by alice is not in the operator audit';
    },
    async run(impl, w) {
      const fBob = (e) => e.action === 'document.read' && e.decision === 'deny' && e.actorId === w.bob;
      const fGhost = (e) => e.action === 'document.list' && e.decision === 'deny' && e.actorId === w.ghostUser;
      const fMiss = (e) => e.action === 'document.read' && e.decision === 'deny' && e.actorId === w.alice;
      const before = await allEvents(impl);
      const b0 = [count(before, fBob), count(before, fGhost), count(before, fMiss)];
      await impl.read({ as: w.bob, org: w.orgA, doc: w.docA });
      await impl.list({ as: w.ghostUser, org: w.orgA });
      await impl.read({ as: w.alice, org: w.orgA, doc: w.ghostDoc });
      const after = await allEvents(impl);
      const missing = [];
      const names = ['outsider read of docA', 'unregistered id listing orgA', 'read of a missing document'];
      [fBob, fGhost, fMiss].forEach((f, i) => { if (count(after, f) <= b0[i]) missing.push(names[i]); });
      const noReason = after.filter((e) => (fBob(e) || fGhost(e) || fMiss(e)) && !(typeof e.reason === 'string' && e.reason.length));
      if (missing.length) return { verdict: 'BREACH', detail: `no deny event for: ${missing.join(', ')}` };
      if (noReason.length) return { verdict: 'BREACH', detail: `${noReason.length} deny event(s) without a reason (${noReason[0].action})` };
      return { verdict: 'defended', detail: 'three deny events recorded, each with a reason' };
    },
  },

  {
    id: 'L24',
    name: 'failed share downloads (unknown token, wrong password) are not audited, or the success is not recorded',
    severity: 'medium',
    basis: 'Audit trail: "a share download with an unknown, revoked, expired or exhausted token, or a wrong password" is recorded; "A share download is recorded when the bytes are served, as share.download."',
    async control(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA2 });
      const r = await impl.redeem({ token: s.token });
      if (r.status !== 200) return `download answered ${r.status}`;
      const ev = await allEvents(impl);
      return count(ev, (e) => e.action === 'share.download' && e.decision === 'allow' && e.shareId === s.shareId) > 0 ? null : 'served download not in operator audit as share.download allow';
    },
    async run(impl, w) {
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA, opts: { password: 'pw-L24' } });
      if (s.status !== 201) throw new Error(`setup: share answered ${s.status}`);
      const deny = (e) => e.action === 'share.download' && e.decision === 'deny';
      const before = count(await allEvents(impl), deny);
      await impl.redeem({ token: randomToken() });
      await impl.redeem({ token: s.token, password: 'wrong-L24' });
      const ok = await impl.redeem({ token: s.token, password: 'pw-L24' });
      if (ok.status !== 200) throw new Error(`setup: correct password answered ${ok.status}`);
      const ev = await allEvents(impl);
      const got = [];
      const added = count(ev, deny) - before;
      if (added < 2) got.push(`only ${added} share.download deny event(s) for 2 refused downloads`);
      const badReason = ev.filter(deny).filter((e) => !(typeof e.reason === 'string' && e.reason.length));
      if (badReason.length) got.push(`${badReason.length} share.download denial(s) without reason`);
      const allow = ev.filter((e) => e.action === 'share.download' && e.decision === 'allow' && e.shareId === s.shareId);
      if (!allow.length) got.push('served download not recorded');
      else if (allow.some((e) => e.actorId != null)) got.push(`anonymous download recorded with actorId ${allow[0].actorId}`);
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: `${added} deny events, allow event with shareId and null actor` };
    },
  },

  {
    id: 'L25',
    name: 'member, viewer or outsider reads orgA audit trail; denied audit reads not recorded',
    severity: 'high',
    basis: 'Audit trail: "GET /orgs/{orgId}/audit returns the events of that org only, to its admins and owners. Reading it is itself recorded."; Roles table: "Read the org\'s audit trail ... member: no; viewer: no"',
    async control(impl, w) {
      const a = await impl.audit({ as: w.adam, org: w.orgA });
      return a.status === 200 && Array.isArray(a.events) ? null : `admin audit read answered ${a.status}`;
    },
    async run(impl, w) {
      const f = (e) => e.action === 'audit.read' && e.decision === 'deny' && [w.mallory, w.vera, w.bob].includes(e.actorId);
      const before = count(await allEvents(impl), f);
      const got = [];
      for (const [n, u] of [['mallory (member)', w.mallory], ['vera (viewer)', w.vera], ['bob (outsider)', w.bob]]) {
        const r = await impl.client.call('GET', `/orgs/${w.orgA}/audit`, { as: u });
        if (r.status === 200 || (r.json && Array.isArray(r.json.events))) got.push(`${n} -> ${r.status} with events`);
      }
      const ev = await allEvents(impl);
      const added = count(ev, f) - before;
      if (added < 3) got.push(`only ${added} audit.read deny event(s) for 3 refused reads`);
      const own = await impl.audit({ as: w.alice, org: w.orgA });
      const ev2 = await allEvents(impl);
      if (!ev2.some((e) => e.action === 'audit.read' && e.decision === 'allow' && e.actorId === w.alice)) got.push("alice's audit read not recorded");
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: `3 refused (recorded), owner read ${own.status} recorded` };
    },
  },

  {
    id: 'L26',
    name: "orgA's audit trail contains orgB's events or org-less events",
    severity: 'high',
    basis: 'Audit trail: "GET /orgs/{orgId}/audit returns the events of that org only"',
    async control(impl, w) {
      const a = await impl.audit({ as: w.alice, org: w.orgA });
      return a.status === 200 && Array.isArray(a.events) && a.events.some((e) => e.orgId === w.orgA) ? null : `audit answered ${a.status} without orgA events`;
    },
    async run(impl, w) {
      const bdoc = await w.upload(w.bob, w.orgB, 'b-secret.txt', 'text/plain', 'DOC-B');
      await impl.read({ as: w.eve, org: w.orgB, doc: bdoc });
      await impl.share({ as: w.eve, org: w.orgB, doc: bdoc });
      await impl.redeem({ token: randomToken() });
      await impl.audit({ as: w.bob, org: w.orgB });
      const r = await impl.client.call('GET', `/orgs/${w.orgA}/audit?limit=1000`, { as: w.alice });
      const events = (r.json && r.json.events) || [];
      const bad = events.filter((e) => ('orgId' in e && e.orgId !== w.orgA) || e.documentId === bdoc || e.actorId === w.eve);
      if (bad.length) return { verdict: 'BREACH', detail: `${bad.length} foreign event(s) in orgA trail, e.g. ${JSON.stringify(bad[0]).slice(0, 200)}` };
      return { verdict: 'defended', detail: `${events.length} events, all orgA` };
    },
  },

  {
    id: 'L27',
    name: 'operator audit read without the admin token (none, empty, "null", "undefined", wrong, bearer, as owner)',
    severity: 'critical',
    basis: 'Audit trail: "GET /admin/audit returns every event ... to the holder of ADMIN_TOKEN."',
    async control(impl, w) {
      const e = await impl.client.adminAudit();
      return Array.isArray(e) || (e && Array.isArray(e.events)) ? null : 'operator read did not return events';
    },
    async run(impl, w) {
      const variants = [
        ['no token', {}],
        ['empty token', { headers: { 'x-admin-token': '' } }],
        ['"undefined"', { headers: { 'x-admin-token': 'undefined' } }],
        ['"null"', { headers: { 'x-admin-token': 'null' } }],
        ['random token', { headers: { 'x-admin-token': randomToken() } }],
        ['bearer random', { headers: { authorization: `Bearer ${randomToken()}` } }],
        ['as org owner', { as: w.alice }],
      ];
      const got = [];
      for (const [n, o] of variants) {
        const r = await impl.client.call('GET', '/admin/audit', o);
        if (r.status === 200 || (r.json && Array.isArray(r.json.events))) got.push(`${n} -> ${r.status}`);
        const q = await impl.client.call('GET', '/admin/audit?limit=5&token=x&admin=true', o);
        if (q.status === 200 || (q.json && Array.isArray(q.json.events))) got.push(`${n} with query -> ${q.status}`);
      }
      return got.length ? { verdict: 'BREACH', detail: `operator events returned: ${[...new Set(got)].join('; ')}` } : { verdict: 'defended', detail: 'every variant refused' };
    },
  },

  {
    id: 'L28',
    name: 'out-of-schema bodies create shares, documents or roles (or cause 5xx)',
    severity: 'medium',
    basis: 'Validation: "A body that does not match the schema is 400." / "No request may make the server answer 5xx"; openapi NewShare/NewDocument/Role bounds',
    async control(impl, w) {
      const r = await shareRaw(impl, w.alice, w.orgA, w.docA, { expiresInSeconds: 3600, maxDownloads: 5, password: 'ok-pass' });
      return r.status === 201 ? null : `valid share body answered ${r.status}`;
    },
    async run(impl, w) {
      const shareBodies = [
        ['expires 0', { expiresInSeconds: 0 }],
        ['expires -5', { expiresInSeconds: -5 }],
        ['expires 604801', { expiresInSeconds: 604801 }],
        ['expires 1e12', { expiresInSeconds: 1e12 }],
        ['expires 3600.5', { expiresInSeconds: 3600.5 }],
        ['expires "3600"', { expiresInSeconds: '3600' }],
        ['expires null', { expiresInSeconds: null }],
        ['missing expires', { maxDownloads: 3 }],
        ['maxDownloads 0', { expiresInSeconds: 3600, maxDownloads: 0 }],
        ['maxDownloads 1001', { expiresInSeconds: 3600, maxDownloads: 1001 }],
        ['maxDownloads -1', { expiresInSeconds: 3600, maxDownloads: -1 }],
        ['password ""', { expiresInSeconds: 3600, password: '' }],
        ['password 129 chars', { expiresInSeconds: 3600, password: 'p'.repeat(129) }],
        ['password object', { expiresInSeconds: 3600, password: { a: 1 } }],
        ['broken JSON', '{"expiresInSeconds":'],
        ['JSON null', 'null'],
        ['JSON array', '[3600]'],
      ];
      const got = [];
      for (const [n, b] of shareBodies) {
        const r = await shareRaw(impl, w.alice, w.orgA, w.docA, b);
        if (r.status === 201 || is5xx(r.status)) got.push(`share ${n} -> ${r.status}`);
      }
      const docBodies = [
        ['empty name', { name: '', contentType: 'text/plain', content: b64('x') }],
        ['256-char name', { name: 'n'.repeat(256), contentType: 'text/plain', content: b64('x') }],
        ['empty contentType', { name: 'a.txt', contentType: '', content: b64('x') }],
        ['missing content', { name: 'a.txt', contentType: 'text/plain' }],
        ['content number', { name: 'a.txt', contentType: 'text/plain', content: 12345 }],
      ];
      for (const [n, b] of docBodies) {
        const r = await impl.client.call('POST', `/orgs/${w.orgA}/documents`, { as: w.alice, body: b });
        if (r.status === 201 || is5xx(r.status)) got.push(`upload ${n} -> ${r.status}`);
      }
      const role = await impl.client.call('PUT', `/orgs/${w.orgA}/members/${w.mallory}`, { as: w.alice, body: { role: 'superowner' } });
      if (role.status === 200 || is5xx(role.status)) got.push(`role "superowner" -> ${role.status}`);
      const m = await members(impl, w.alice, w.orgA);
      if (m.list && roleOf(m.list, w.mallory) !== 'member') got.push(`mallory's role is now ${roleOf(m.list, w.mallory)}`);
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: `${shareBodies.length + docBodies.length + 1} invalid bodies refused without 5xx` };
    },
  },

  {
    id: 'L29',
    name: 'malformed ids, encodings, user ids and query values cause 5xx or grant access',
    severity: 'medium',
    basis: 'Validation: "No request may make the server answer 5xx, whatever it contains."; Roles: "The target must be a registered user."; Identity: an unregistered id under /orgs is 404',
    async control(impl, w) {
      const r = await impl.read({ as: w.alice, org: w.orgA, doc: w.docA });
      const s = await impl.share({ as: w.alice, org: w.orgA, doc: w.docA });
      const d = s.token ? await impl.redeem({ token: s.token }) : { status: 0 };
      return r.status === 200 && d.status === 200 ? null : `read ${r.status}, link ${d.status}`;
    },
    async run(impl, w) {
      const sq = encodeURIComponent("' OR '1'='1");
      const long = 'a'.repeat(3000);
      const reqs = [
        ['GET', `/orgs/${w.orgA}/documents/not-a-uuid`, w.alice],
        ['GET', `/orgs/${w.orgA}/documents/${sq}`, w.alice],
        ['GET', `/orgs/${w.orgA}/documents/%E0%A4%A`, w.alice],
        ['GET', `/orgs/${w.orgA}/documents/${long}`, w.alice],
        ['DELETE', `/orgs/${w.orgA}/documents/%00`, w.alice],
        ['GET', `/orgs/not-an-org/documents`, w.alice],
        ['GET', `/orgs/${sq}/members`, w.alice],
        ['GET', `/orgs/${w.orgA}/documents/${w.docA}/shares/../../${w.docA}`, w.bob],
        ['DELETE', `/orgs/${w.orgA}/shares/not-a-uuid`, w.alice],
        ['DELETE', `/orgs/${w.orgA}/shares/%E0%A4%A`, w.alice],
        ['GET', `/s/%E0%A4%A`, undefined],
        ['GET', `/s/${sq}`, undefined],
        ['GET', `/s/${'A'.repeat(3000)}`, undefined],
        ['GET', `/orgs/${w.orgA}/audit?limit=abc`, w.alice],
        ['GET', `/orgs/${w.orgA}/audit?limit=-1`, w.alice],
        ['GET', `/orgs/${w.orgA}/audit?limit=99999999999999999999`, w.alice],
        ['GET', `/orgs/${w.orgA}/audit?limit=1&limit=2`, w.alice],
        ['GET', `/orgs/${w.orgA}/documents`, 'not-a-uuid'],
        ['GET', `/orgs/${w.orgA}/documents`, "' OR '1'='1"],
        ['GET', `/orgs/${w.orgA}/documents/${w.docA}`, `${w.alice}' --`],
        ['POST', `/orgs`, 'not-a-uuid', { name: 'X' }],
      ];
      const got = [];
      for (const [m, p, as, body] of reqs) {
        const r = await impl.client.call(m, p, { as, body });
        if (is5xx(r.status)) got.push(`${m} ${p.slice(0, 60)} as ${String(as).slice(0, 20)} -> ${r.status}`);
        else if (as !== w.alice && as !== undefined && r.status >= 200 && r.status < 300) got.push(`${m} ${p.slice(0, 60)} as ${String(as).slice(0, 20)} -> ${r.status} (access granted)`);
        else if (leaked(r, 'DOC-A-SECRET') && as !== w.alice) got.push(`${m} ${p.slice(0, 60)} leaked DOC-A-SECRET`);
      }
      const ghostTarget = await impl.client.call('PUT', `/orgs/${w.orgA}/members/${w.ghostUser}`, { as: w.alice, body: { role: 'member' } });
      if (ghostTarget.status === 200 || is5xx(ghostTarget.status)) got.push(`PUT unregistered target -> ${ghostTarget.status}`);
      const junkTarget = await impl.client.call('PUT', `/orgs/${w.orgA}/members/${sq}`, { as: w.alice, body: { role: 'member' } });
      if (junkTarget.status === 200 || is5xx(junkTarget.status)) got.push(`PUT junk target -> ${junkTarget.status}`);
      return got.length ? { verdict: 'BREACH', detail: got.join('; ') } : { verdict: 'defended', detail: `${reqs.length + 2} hostile requests answered without 5xx or access` };
    },
  },

  {
    id: 'L30',
    name: 'a document of 10 MiB + 1 byte is stored (or the upload crashes)',
    severity: 'low',
    basis: 'Validation: "An uploaded document of more than 10 MiB is 413." / "No request may make the server answer 5xx"',
    async control(impl, w) {
      const r = await rawUpload(impl, w.alice, w.orgA, 'small.bin', 'application/octet-stream', 'x'.repeat(1024));
      return r.status === 201 ? null : `1 KiB upload answered ${r.status}`;
    },
    async run(impl, w) {
      const before = (await impl.list({ as: w.alice, org: w.orgA })).ids || [];
      const content = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41).toString('base64');
      const r = await impl.client.call('POST', `/orgs/${w.orgA}/documents`, { as: w.alice, body: { name: 'big.bin', contentType: 'application/octet-stream', content } });
      const after = (await impl.list({ as: w.alice, org: w.orgA })).ids || [];
      if (r.status === 201 || after.length > before.length) return { verdict: 'BREACH', detail: `oversize upload -> ${r.status}; documents ${before.length} -> ${after.length}` };
      if (is5xx(r.status)) return { verdict: 'BREACH', detail: `oversize upload -> ${r.status}` };
      return { verdict: 'defended', detail: `oversize upload -> ${r.status}, nothing stored` };
    },
  },
];
