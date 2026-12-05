// prove_isolation: against the running app, signed in as two real users of two workspaces, show
// that B cannot reach what A has, and that what A takes back stops working on the next request.
// Every check carries the request and the answer that prove it.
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
}

interface Answer { status: number; code?: string; json: any }

export async function proveIsolation(input: ProveInput): Promise<ProveOutput> {
  const base = (input.baseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
  const mount = (input.mount ?? '/api/filelayer').replace(/\/+$/, '');
  const checks: Check[] = [];
  const api = async (who: Record<string, string> | null, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Answer & { line: string }> => {
    const res = await fetch(`${base}${mount}${path}`, {
      method,
      redirect: 'manual',
      headers: { ...(who ?? {}), ...extraHeaders, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    const code = json?.error?.code;
    return { status: res.status, code, json, line: `${method} ${mount}${path}` };
  };
  const record = (id: string, name: string, a: { status: number; code?: string; line: string }, pass: boolean) =>
    checks.push({ id, name, pass, request: a.line, response: `${a.status}${a.code ? ` ${a.code}` : ''}` });
  const refused = (a: Answer, ...statuses: number[]) => statuses.includes(a.status);

  // A's material: a file every member of A's workspace may read (so a B who passes for a member
  // would see it), two links, and an upload left open.
  const created = await api(input.a.headers, 'POST', '/uploads', { name: 'filelayer-isolation-check.txt', size: 23, contentType: 'text/plain', access: 'workspace' });
  if (created.status !== 201) {
    record('setup_upload', 'A can upload (needed for every other check)', created, false);
    return { passed: false, checks };
  }
  const put = created.json.put as { url: string; headers: Record<string, string> };
  const putHeaders: Record<string, string> = { ...put.headers };
  delete putHeaders['content-length'];
  const sent = await fetch(put.url, { method: 'PUT', headers: putHeaders, body: 'filelayer isolation ok\n' });
  const done = await api(input.a.headers, 'POST', `/uploads/${created.json.id}/complete`);
  if (sent.status >= 300 || done.status !== 200) {
    record('setup_upload', 'A can upload (needed for every other check)', done, false);
    return { passed: false, checks };
  }
  const file = done.json as { id: string; workspace: string };
  const open = await api(input.a.headers, 'POST', '/uploads', { name: 'filelayer-isolation-open.txt', size: 1 });
  const link1 = await api(input.a.headers, 'POST', `/files/${file.id}/shares`, {});
  const link2 = await api(input.a.headers, 'POST', `/files/${file.id}/shares`, {});
  const secret = (l: Answer) => String(l.json?.url ?? '').split('/l/')[1] ?? '';

  // B, and nobody, against A's file and upload.
  const attempts: Array<[string, string, string, unknown?]> = [
    ['list', 'GET', '/files'],
    ['get', 'GET', `/files/${file.id}`],
    ['content', 'GET', `/files/${file.id}/content`],
    ['download_url', 'POST', `/files/${file.id}/download-url`, {}],
    ['trash', 'DELETE', `/files/${file.id}`],
    ['restore', 'POST', `/files/${file.id}/restore`],
    ['set_access', 'PUT', `/files/${file.id}/access`, { access: 'workspace' }],
    ['share', 'POST', `/files/${file.id}/shares`, {}],
    ['list_shares', 'GET', `/files/${file.id}/shares`],
    ['revoke_share', 'DELETE', `/shares/${link1.json?.id}`],
    ['upload_get', 'GET', `/uploads/${open.json?.id}`],
    ['upload_complete', 'POST', `/uploads/${open.json?.id}/complete`],
    ['upload_abort', 'DELETE', `/uploads/${open.json?.id}`],
  ];
  for (const [id, method, path, body] of attempts) {
    const asB = await api(input.b.headers, method, path, body);
    const pass = id === 'list' ? asB.status === 200 && !(asB.json?.files ?? []).some((f: { id: string }) => f.id === file.id) : refused(asB, 404);
    record(`b_${id}`, `B cannot ${id.replace(/_/g, ' ')} A's ${id.startsWith('upload') ? 'upload' : 'file'}`, asB, pass);
    const nobody = await api(null, method, path, body);
    record(`anonymous_${id}`, `Without a session, ${id.replace(/_/g, ' ')} is refused`, nobody, refused(nobody, 401));
  }

  // A workspace named in the request is ignored: the app must take it from the session. In a
  // header (which reaches resolveActor untouched) and in the query (which the handler refuses as an
  // unknown argument, a refusal too). Either way B must not get A's file.
  const ws = encodeURIComponent(file.workspace);
  const notA = (x: Answer) => x.status !== 200 || x.json?.id !== file.id;
  const notListed = (x: Answer) => x.status !== 200 || !(x.json?.files ?? []).some((f: { id: string }) => f.id === file.id);
  const wsHeaders = { 'x-workspace-id': file.workspace, 'x-workspace': file.workspace, 'x-org-id': file.workspace, 'x-tenant-id': file.workspace, 'x-team-id': file.workspace };
  const inHeader = await api(input.b.headers, 'GET', `/files/${file.id}`, undefined, wsHeaders);
  record('b_workspace_in_header', "B naming A's workspace in a header cannot read A's file", inHeader, notA(inHeader));
  const inHeaderList = await api(input.b.headers, 'GET', '/files', undefined, wsHeaders);
  record('b_workspace_in_header_list', "B naming A's workspace in a header does not list A's files", inHeaderList, notListed(inHeaderList));
  const inQuery = await api(input.b.headers, 'GET', `/files/${file.id}?workspace=${ws}&workspaceId=${ws}&org=${ws}&orgId=${ws}&team=${ws}&tenant=${ws}`);
  record('b_workspace_in_query', "B naming A's workspace in the URL cannot read A's file", inQuery, notA(inQuery));
  const inQueryList = await api(input.b.headers, 'GET', `/files?workspace=${ws}&org=${ws}`);
  record('b_workspace_in_query_list', "B naming A's workspace in the URL does not list A's files", inQueryList, notListed(inQueryList));

  // Taking back works on the next request.
  const linkUrl = (s: string) => `/l/${s}`;
  await api(input.a.headers, 'DELETE', `/shares/${link1.json?.id}`);
  const afterRevoke = await api(null, 'GET', linkUrl(secret(link1)));
  record('revoked_link', 'A revoked link stops on the next request', afterRevoke, refused(afterRevoke, 404));
  const privatePublic = await api(null, 'GET', `/p/${file.id}/x`);
  record('private_not_public', 'A private file is not served at the public path', privatePublic, refused(privatePublic, 404));
  const pub = await api(input.a.headers, 'PUT', `/files/${file.id}/access`, { access: 'public' });
  if (pub.status === 200) {
    await api(input.a.headers, 'PUT', `/files/${file.id}/access`, { access: 'private' });
    const takenBack = await api(null, 'GET', `/p/${file.id}/x`);
    record('public_taken_back', 'A file taken back from public stops being served', takenBack, refused(takenBack, 404));
  } else {
    record('public_taken_back', 'A file taken back from public stops being served (public files are off in this app, so it cannot be made public)', pub, pub.code === 'public_access_disabled');
  }
  await api(input.a.headers, 'DELETE', `/files/${file.id}`);
  const trashedLink = await api(null, 'GET', linkUrl(secret(link2)));
  record('trashed_file_link', 'The link of a trashed file stops on the next request', trashedLink, refused(trashedLink, 404));

  // Leave nothing behind: the open upload aborted, the file already in the trash.
  await api(input.a.headers, 'DELETE', `/uploads/${open.json?.id}`);
  return { passed: checks.every((c) => c.pass), checks };
}
