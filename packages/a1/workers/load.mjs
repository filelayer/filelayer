// M3 and M8 of the Workers trial.
//   FILELAYER_A1_URL=... FILELAYER_A1_TRIAL_SECRET_FILE=... node load.mjs isolation [workspaces]
//   FILELAYER_A1_URL=... FILELAYER_A1_TRIAL_SECRET_FILE=... node load.mjs bytes
// isolation: workspaces upload, share and read at once, then each tries every other workspace's
// files; every one of those reads must be 404 with the same body, and every list only its own.
// bytes: 1 MB, 20 MB and 100 MB through upload and download, compared by sha256, the large ones
// resumed after their first part, plus a Range read.
// The bearer secret is read from the file and never printed.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const base = process.env.FILELAYER_A1_URL?.replace(/\/+$/, '');
const secret = readFileSync(process.env.FILELAYER_A1_TRIAL_SECRET_FILE ?? '', 'utf8').trim();
const [mode, arg] = process.argv.slice(2);
const run = `l${randomBytes(3).toString('hex')}`;
const auth = { authorization: `Bearer ${secret}` };

async function api(who, method, path, body) {
  const res = await fetch(`${base}/api/filelayer${path}`, {
    method,
    headers: { ...auth, 'x-test-user': who.user, 'x-test-workspace': who.workspace, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text && res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null, text };
}

async function put(request, bytes) {
  const headers = { ...request.headers };
  delete headers['content-length'];
  const res = await fetch(request.url, { method: 'PUT', headers, body: bytes });
  if (res.status !== 200) throw new Error(`PUT ${res.status} ${await res.text()}`);
}

async function upload(who, name, bytes, extra = {}, { resume = false } = {}) {
  const u = await api(who, 'POST', '/uploads', { name, size: bytes.length, ...extra });
  if (u.status !== 201) throw new Error(`create ${u.status} ${u.text}`);
  if (u.json.strategy === 'single') await put(u.json.put, bytes);
  else {
    const parts = u.json.parts;
    const send = async (part) => { const from = (part.partNumber - 1) * u.json.partSize; await put(part.put, bytes.subarray(from, from + part.size)); };
    await send(parts[0]);
    if (resume) {
      const state = await api(who, 'GET', `/uploads/${u.json.id}`);
      if (JSON.stringify(state.json.received) !== '[1]') throw new Error(`resume: received ${JSON.stringify(state.json.received)}`);
      const rest = await api(who, 'POST', `/uploads/${u.json.id}/parts`, { partNumbers: parts.slice(1).map((p) => p.partNumber) });
      for (const p of rest.json.parts) await send(p);
    } else for (const p of parts.slice(1)) await send(p);
  }
  const done = await api(who, 'POST', `/uploads/${u.json.id}/complete`);
  if (done.status !== 200) throw new Error(`complete ${done.status} ${done.text}`);
  return { file: done.json, strategy: u.json.strategy, parts: u.json.partCount ?? 1 };
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

if (mode === 'isolation') {
  const n = Number(arg ?? 20);
  const teams = Array.from({ length: n }, (_, i) => ({ user: `${run}_u${i}`, workspace: `${run}_w${i}` }));
  const own = await Promise.all(teams.map(async (who, i) => {
    const priv = await upload(who, `p${i}.txt`, new TextEncoder().encode(`private ${i}`));
    const shared = await upload(who, `s${i}.txt`, new TextEncoder().encode(`shared ${i}`), { access: 'workspace' });
    const link = await api(who, 'POST', `/files/${shared.file.id}/shares`, {});
    if (link.status !== 201) throw new Error(`link ${link.status}`);
    return [priv.file.id, shared.file.id];
  }));
  let cross = 0;
  let leaked = 0;
  const bodies = new Set();
  await Promise.all(teams.map(async (who, i) => {
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      for (const id of own[j]) {
        for (const [method, path] of [['GET', `/files/${id}`], ['GET', `/files/${id}/content`], ['GET', `/files/${id}/shares`]]) {
          const a = await api(who, method, path);
          cross += 1;
          if (a.status !== 404) leaked += 1;
          else bodies.add(JSON.stringify({ ...a.json.error, requestId: 0 }));
        }
      }
    }
    const list = await api(who, 'GET', '/files?limit=100');
    const ids = list.json.files.map((f) => f.id).sort();
    if (JSON.stringify(ids) !== JSON.stringify([...own[i]].sort())) leaked += 1;
  }));
  console.log(`workspaces ${n}; cross-workspace reads ${cross}; succeeded ${leaked}; distinct refusal bodies ${bodies.size}`);
  process.exitCode = leaked === 0 && bodies.size === 1 ? 0 : 1;
}

if (mode === 'bytes') {
  const who = { user: `${run}_u`, workspace: `${run}_w` };
  let bad = 0;
  for (const mb of [1, 20, 100]) {
    const bytes = randomBytes(mb * 1024 * 1024);
    const t0 = Date.now();
    const { file, strategy, parts } = await upload(who, `f${mb}.bin`, bytes, {}, { resume: mb > 1 });
    const t1 = Date.now();
    const res = await fetch(`${base}/api/filelayer/files/${file.id}/content`, { headers: { ...auth, 'x-test-user': who.user, 'x-test-workspace': who.workspace } });
    const got = new Uint8Array(await res.arrayBuffer());
    const t2 = Date.now();
    const same = sha(got) === sha(bytes);
    const range = await fetch(`${base}/api/filelayer/files/${file.id}/content`, { headers: { ...auth, 'x-test-user': who.user, 'x-test-workspace': who.workspace, range: 'bytes=1000-1999' } });
    const part = new Uint8Array(await range.arrayBuffer());
    const rangeOk = range.status === 206 && sha(part) === sha(bytes.subarray(1000, 2000));
    if (!same || !rangeOk) bad += 1;
    console.log(`${String(mb).padStart(3)} MB ${strategy} (${parts} part(s)${mb > 1 ? ', resumed after part 1' : ''}): up ${t1 - t0} ms, down ${t2 - t1} ms, sha256 ${same ? 'same' : 'DIFFERENT'}, range ${rangeOk ? 'ok' : 'WRONG'}`);
  }
  process.exitCode = bad === 0 ? 0 : 1;
}
