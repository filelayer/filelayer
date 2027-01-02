// The three account operations 09 asked for (account.usageHistory, projects.rename,
// account.requestDeletion) are served by Managed, not by the test account service. What this package
// owns is the CLI's half: the command line a person types becomes the request the spec names, with
// the account token, the method, the path and the body. A local server records the request and
// answers with the spec's own example, and the CLI's output must be that answer.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseArgs, run } from '../src/build-tools/cli.ts';
import { generateAccountToken } from '../src/keys.ts';

const spec = parse(readFileSync(join(import.meta.dirname, '..', 'spec', 'filelayer.yaml'), 'utf8')) as { operations: Record<string, { examples?: Array<{ response: { status: number; body: unknown } }> }> };
const example = (op: string, n = 0) => spec.operations[op]!.examples![n]!.response;
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('account usage_history, projects rename and account request_deletion send the request the spec names, with the account token', async () => {
  const seen: Array<{ method: string; url: string; auth: string; body: unknown }> = [];
  let answer = { status: 200, body: {} as unknown };
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization ?? '', body: raw ? JSON.parse(raw) : null });
    res.writeHead(answer.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const apiUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const home = mkdtempSync(join(tmpdir(), 'fl-account-ops-'));
    dirs.push(home);
    const token = generateAccountToken();
    mkdirSync(join(home, '.config', 'filelayer'), { recursive: true });
    writeFileSync(join(home, '.config', 'filelayer', 'credentials'), JSON.stringify({ apiUrl, accountToken: token, expiresAt: '2099-01-01T00:00:00Z', account: { id: 'acc_1', email: 'ana@example.com' } }), { mode: 0o600 });
    const opts = { cwd: home, apiUrl, env: { HOME: home } };
    const cases: Array<[string, string, string, string, unknown, number?]> = [
      ['account usage_history --limit 3', 'account.usageHistory', 'GET', '/v1/account/usage?limit=3', null],
      ['projects rename prj_01jdz3v8k5r3y8n0d6v7x1c2bf --name Client portal', 'projects.rename', 'PATCH', '/v1/projects/prj_01jdz3v8k5r3y8n0d6v7x1c2bf', { name: 'Client portal' }],
      // 202: the link was mailed; 200: already confirmed. Both are a success the spec lists.
      ['account request_deletion --confirm ana@example.com', 'account.requestDeletion', 'POST', '/v1/account/deletion', { confirm: 'ana@example.com' }, 0],
      ['account request_deletion --confirm ana@example.com', 'account.requestDeletion', 'POST', '/v1/account/deletion', { confirm: 'ana@example.com' }, 1],
    ];
    assert.deepEqual([example('account.requestDeletion', 0).status, example('account.requestDeletion', 1).status], [202, 200]);
    for (const [line, op, method, url, body, n] of cases) {
      answer = example(op, n ?? 0);
      const argv = line.split(' ');
      // --name takes the rest of the line as one value here, as a shell would with quotes.
      const at = argv.indexOf('--name');
      const parsed = parseArgs(at >= 0 ? [...argv.slice(0, at + 1), argv.slice(at + 1).join(' ')] : argv);
      const r = await run(parsed.tool, parsed.input, opts);
      assert.equal(r.ok, true, `${line}: ${JSON.stringify(r.output)}`);
      assert.deepEqual(r.output, answer.body, line);
      const got = seen.at(-1)!;
      assert.equal(got.method, method, line);
      assert.equal(got.url, url, line);
      assert.equal(got.auth, `Bearer ${token}`, line);
      assert.deepEqual(got.body, body, line);
    }
    assert.equal(seen.length, cases.length, 'one request per command, no retry');
  } finally {
    server.close();
  }
});
