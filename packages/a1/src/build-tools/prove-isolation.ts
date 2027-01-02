// prove_isolation: against the running app, signed in as two real users of two workspaces, show
// that B cannot reach what A has, and that what A takes back stops working on the next request.
// Every check carries the request and the answer that prove it. Whatever happens, the run cleans up
// after itself in A's workspace and says what it leaves there.
export interface ProveInput {
  baseUrl?: string;
  mount?: string;
  a: { headers: Record<string, string> };
  b: { headers: Record<string, string> };
}

export interface Check {
  id: string;
  name: string;
  pass: boolean;
  request?: string;
  response?: string;
}

export interface ProveOutput {
  passed: boolean;
  checks: Check[];
  leaves: string[];
}

interface Answer { status: number; code?: string; json: any; line: string }

/**
 * D250 (area 4, finding 1): the origin of a baseUrl that is not this machine, or null for
 * localhost, a name under .localhost, 127.0.0.0/8 and [::1]. Through MCP, prove_isolation sends the
 * sessions only to this machine or to an origin the person named in FILELAYER_PROVE_ORIGINS (cli.ts).
 * Throws a TypeError for a baseUrl that is not a URL.
 */
export function remoteOrigin(baseUrl: string): string | null {
  const u = new URL(baseUrl);
  const h = u.hostname.toLowerCase();
  const local = h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
  return local ? null : u.origin;
}

export async function proveIsolation(input: ProveInput): Promise<ProveOutput> {
  const base = (input.baseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
  const mount = (input.mount ?? '/api/filelayer').replace(/\/+$/, '');
  // Every request goes to base + mount + a path: its origin must be baseUrl's. A mount such as
  // "@evil.example" made http://localhost:3000@evil.example, whose host is evil.example (06, C4.1).
  const origin = new URL(base).origin;
  const requested = new URL(`${base}${mount}/uploads`).origin;
  if (requested !== origin) throw new TypeError(`mount sends the requests to ${requested}, not to baseUrl's ${origin}. Nothing was sent. mount is a path that starts with one "/", such as /api/filelayer.`);
  const checks: Check[] = [];
  const api = async (who: Record<string, string> | null, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Answer> => {
    const line = `${method} ${mount}${path}`;
    try {
      const res = await fetch(`${base}${mount}${path}`, {
        method,
        redirect: 'manual',
        headers: { ...(who ?? {}), ...extraHeaders, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      return { status: res.status, code: json?.error?.code, json, line };
    } catch (e) {
      return { status: 0, code: `network: ${(e as Error).message}`, json: null, line };
    }
  };
  const record = (id: string, name: string, a: Answer, pass: boolean) =>
    checks.push({ id, name, pass, request: a.line, response: `${a.status}${a.code ? ` ${a.code}` : ''}` });
  // A refusal is the answer the spec gives for it, never a 5xx, a redirect or a network failure.
  const notFound = (a: Answer) => a.status === 404;
  const unauthenticated = (a: Answer) => a.status === 401;
  const listedWithout = (a: Answer, id: string) => (a.status === 200 && Array.isArray(a.json?.files) && !a.json.files.some((f: { id: string }) => f.id === id)) || [401, 403, 404].includes(a.status);

  // What the run created in A's workspace, so the cleanup knows what to take back.
  let fileId: string | null = null;
  let trashed = false;
  const links: string[] = [];
  const uploads: string[] = [];
  const leaves: string[] = [];

  try {
    // A's material: a file every member of A's workspace may read (so a B who passes for a member
    // would see it), two links, and an upload left open.
    const created = await api(input.a.headers, 'POST', '/uploads', { name: 'filelayer-isolation-check.txt', size: 23, contentType: 'text/plain', access: 'workspace' });
    if (created.status !== 201) { record('setup_upload', 'A can upload (needed for every other check)', created, false); return finish(); }
    uploads.push(created.json.id);
    const put = created.json.put as { url: string; headers: Record<string, string> };
    const putHeaders: Record<string, string> = { ...put.headers };
    delete putHeaders['content-length'];
    const sent = await fetch(put.url, { method: 'PUT', headers: putHeaders, body: 'filelayer isolation ok\n' }).catch(() => null);
    const done = await api(input.a.headers, 'POST', `/uploads/${created.json.id}/complete`);
    if (!sent || sent.status >= 300 || done.status !== 200) { record('setup_upload', 'A can upload (needed for every other check)', done, false); return finish(); }
    uploads.pop();
    fileId = done.json.id as string;
    const workspace = done.json.workspace as string;
    const open = await api(input.a.headers, 'POST', '/uploads', { name: 'filelayer-isolation-open.txt', size: 1 });
    if (open.status !== 201) { record('setup_open_upload', 'A can open an upload', open, false); return finish(); }
    uploads.push(open.json.id);
    const link1 = await api(input.a.headers, 'POST', `/files/${fileId}/shares`, {});
    if (link1.status !== 201) { record('setup_link', 'A can create a link', link1, false); return finish(); }
    links.push(link1.json.id);
    const link2 = await api(input.a.headers, 'POST', `/files/${fileId}/shares`, {});
    if (link2.status !== 201) { record('setup_link', 'A can create a link', link2, false); return finish(); }
    links.push(link2.json.id);
    const secret = (l: Answer) => String(l.json?.url ?? '').split('/l/')[1] ?? '';

    // B, and nobody, against A's file and upload: 404 for B, 401 without a session.
    const attempts: Array<[string, string, string, unknown?]> = [
      ['get', 'GET', `/files/${fileId}`],
      ['content', 'GET', `/files/${fileId}/content`],
      ['download_url', 'POST', `/files/${fileId}/download-url`, {}],
      ['trash', 'DELETE', `/files/${fileId}`],
      ['restore', 'POST', `/files/${fileId}/restore`],
      ['set_access', 'PUT', `/files/${fileId}/access`, { access: 'workspace' }],
      ['share', 'POST', `/files/${fileId}/shares`, {}],
      ['list_shares', 'GET', `/files/${fileId}/shares`],
      ['revoke_share', 'DELETE', `/shares/${link1.json.id}`],
      ['upload_get', 'GET', `/uploads/${open.json.id}`],
      ['upload_complete', 'POST', `/uploads/${open.json.id}/complete`],
      ['upload_abort', 'DELETE', `/uploads/${open.json.id}`],
    ];
    const listB = await api(input.b.headers, 'GET', '/files');
    record('b_list', "B's list does not hold A's file", listB, listedWithout(listB, fileId));
    const listNobody = await api(null, 'GET', '/files');
    record('anonymous_list', 'Without a session, listing is refused', listNobody, unauthenticated(listNobody));
    for (const [id, method, path, body] of attempts) {
      const asB = await api(input.b.headers, method, path, body);
      record(`b_${id}`, `B cannot ${id.replace(/_/g, ' ')} A's ${id.startsWith('upload') ? 'upload' : 'file'}`, asB, notFound(asB));
      const nobody = await api(null, method, path, body);
      record(`anonymous_${id}`, `Without a session, ${id.replace(/_/g, ' ')} is refused`, nobody, unauthenticated(nobody));
    }

    // A workspace named in the request is ignored: the app must take it from the session. In a
    // header, which reaches resolveActor untouched, B must get 404. In the query the handler refuses
    // an unknown argument (400 invalid_argument) before it can matter, and that refusal counts too.
    const ws = encodeURIComponent(workspace);
    const wsHeaders = { 'x-workspace-id': workspace, 'x-workspace': workspace, 'x-org-id': workspace, 'x-tenant-id': workspace, 'x-team-id': workspace };
    const inHeader = await api(input.b.headers, 'GET', `/files/${fileId}`, undefined, wsHeaders);
    record('b_workspace_in_header', "B naming A's workspace in a header cannot read A's file", inHeader, notFound(inHeader));
    const inHeaderList = await api(input.b.headers, 'GET', '/files', undefined, wsHeaders);
    record('b_workspace_in_header_list', "B naming A's workspace in a header does not list A's files", inHeaderList, listedWithout(inHeaderList, fileId));
    const inQuery = await api(input.b.headers, 'GET', `/files/${fileId}?workspace=${ws}&workspaceId=${ws}&org=${ws}&orgId=${ws}&team=${ws}&tenant=${ws}`);
    record('b_workspace_in_query', "B naming A's workspace in the URL cannot read A's file", inQuery, notFound(inQuery) || (inQuery.status === 400 && inQuery.code === 'invalid_argument'));
    const inQueryList = await api(input.b.headers, 'GET', `/files?workspace=${ws}&org=${ws}`);
    record('b_workspace_in_query_list', "B naming A's workspace in the URL does not list A's files", inQueryList, listedWithout(inQueryList, fileId) || (inQueryList.status === 400 && inQueryList.code === 'invalid_argument'));

    // Taking back works on the next request.
    await api(input.a.headers, 'DELETE', `/shares/${link1.json.id}`);
    const afterRevoke = await api(null, 'GET', `/l/${secret(link1)}`);
    record('revoked_link', 'A revoked link stops on the next request', afterRevoke, notFound(afterRevoke));
    const privatePublic = await api(null, 'GET', `/p/${fileId}/x`);
    record('private_not_public', 'A file that is not public is not served at the public path', privatePublic, notFound(privatePublic));
    const pub = await api(input.a.headers, 'PUT', `/files/${fileId}/access`, { access: 'public' });
    if (pub.status === 200) {
      await api(input.a.headers, 'PUT', `/files/${fileId}/access`, { access: 'private' });
      const takenBack = await api(null, 'GET', `/p/${fileId}/x`);
      record('public_taken_back', 'A file taken back from public stops being served', takenBack, notFound(takenBack));
    } else {
      record('public_taken_back', 'A file taken back from public stops being served (public files are off in this app, so it cannot be made public)', pub, pub.status === 403 && pub.code === 'public_access_disabled');
    }
    // Before the trash, the file is made private, so it never sits in the trash readable by A's workspace.
    await api(input.a.headers, 'PUT', `/files/${fileId}/access`, { access: 'private' });
    const trash = await api(input.a.headers, 'DELETE', `/files/${fileId}`);
    trashed = trash.status === 204;
    const trashedLink = await api(null, 'GET', `/l/${secret(link2)}`);
    record('trashed_file_link', 'The link of a trashed file stops on the next request', trashedLink, notFound(trashedLink));
  } catch (e) {
    checks.push({ id: 'run_interrupted', name: 'The run finished', pass: false, response: (e as Error).message });
  } finally {
    // Take back everything the run made, also when it stopped half way. Each step on its own, so one
    // that fails does not skip the rest, and leaves says only what the app confirmed.
    const step = async (method: string, path: string, body?: unknown): Promise<number> => {
      try {
        return (await api(input.a.headers, method, path, body)).status;
      } catch {
        return 0;
      }
    };
    const revoked: string[] = [];
    const pending: string[] = [];
    for (const id of links) ((await step('DELETE', `/shares/${id}`)) === 204 ? revoked : pending).push(`link ${id}`);
    const aborted: string[] = [];
    for (const id of uploads) {
      const status = await step('DELETE', `/uploads/${id}`);
      (status === 204 ? aborted : pending).push(`upload ${id}`);
    }
    if (fileId && !trashed) {
      const madePrivate = (await step('PUT', `/files/${fileId}/access`, { access: 'private' })) === 200;
      if (!madePrivate) pending.push(`making file ${fileId} private`);
      trashed = (await step('DELETE', `/files/${fileId}`)) === 204;
    }
    if (fileId) {
      if (trashed) leaves.push(`The file filelayer-isolation-check.txt (${fileId}) in the trash of A's workspace, private, until it is purged.`);
      else pending.push(`moving file ${fileId} to the trash`);
    }
    if (revoked.length) leaves.push(`Revoked: ${revoked.join(', ')}.`);
    if (aborted.length) leaves.push(`Aborted: ${aborted.join(', ')}.`);
    if (pending.length) leaves.push(`Not confirmed by the app, still to take back by hand: ${pending.join(', ')}.`);
    leaves.push("Audit events in A's workspace: A's own actions, and B's and anonymous refusals. They are this run, not an attack.");
  }
  return finish();

  function finish(): ProveOutput {
    return { passed: checks.length > 0 && checks.every((c) => c.pass), checks, leaves };
  }
}
