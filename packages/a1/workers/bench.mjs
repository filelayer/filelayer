// M4 and M6 of the Workers trial: server time and database queries per operation, read from the
// Server-Timing header of each answer, over many calls.
//   FILELAYER_A1_URL=... FILELAYER_A1_TRIAL_SECRET_FILE=... node bench.mjs [calls per operation]
// Prints one line per operation: p50 and p95 of total and database time, and queries per call.
// The bearer secret is read from the file and never printed.
import { readFileSync } from 'node:fs';

const base = process.env.FILELAYER_A1_URL?.replace(/\/+$/, '');
const secret = readFileSync(process.env.FILELAYER_A1_TRIAL_SECRET_FILE ?? '', 'utf8').trim();
const calls = Number(process.argv[2] ?? 200);
if (!base || !secret) throw new Error('set FILELAYER_A1_URL and FILELAYER_A1_TRIAL_SECRET_FILE');

const run = `b${Math.random().toString(36).slice(2, 8)}`;
const actor = { 'x-test-user': `${run}_ana`, 'x-test-workspace': `${run}_ws` };
const auth = { authorization: `Bearer ${secret}` };

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${base}/api/filelayer${path}`, {
    method,
    headers: { ...auth, ...actor, ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const timing = res.headers.get('server-timing') ?? '';
  const m = /total;dur=([\d.]+), db;dur=([\d.]+);desc="(\d+) queries"/.exec(timing);
  const text = await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
  return { status: res.status, json: text && res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null, total: Number(m?.[1]), db: Number(m?.[2]), queries: Number(m?.[3]) };
}

const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

// One file to read, list and share.
const up = await call('POST', '/uploads', { name: 'bench.txt', size: 4, contentType: 'text/plain' });
const put = await fetch(up.json.put.url, { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'abcd' });
if (put.status !== 200) throw new Error(`PUT ${put.status}`);
const file = (await call('POST', `/uploads/${up.json.id}/complete`)).json;

const ops = {
  'files.get': () => call('GET', `/files/${file.id}`),
  'files.list': () => call('GET', '/files?limit=20'),
  'shares.list': () => call('GET', `/files/${file.id}/shares`),
  'files.downloadUrl': () => call('POST', `/files/${file.id}/download-url`, {}),
  'uploads.create': () => call('POST', '/uploads', { name: 'x.txt', size: 1 }),
  'shares.link': () => call('POST', `/files/${file.id}/shares`, {}),
};

console.log(`calls per operation: ${calls}; times in ms of server time`);
for (const [name, fn] of Object.entries(ops)) {
  const rows = [];
  for (let i = 0; i < calls; i++) rows.push(await fn());
  const total = rows.map((r) => r.total);
  const db = rows.map((r) => r.db);
  const q = rows.map((r) => r.queries);
  console.log(`${name.padEnd(18)} total p50 ${pct(total, 50).toFixed(1)} p95 ${pct(total, 95).toFixed(1)} | db p50 ${pct(db, 50).toFixed(1)} p95 ${pct(db, 95).toFixed(1)} | queries ${Math.min(...q)}-${Math.max(...q)}`);
}
