/**
 * The build-time tools. Their names, descriptions and input schemas are the
 * specification's `buildTools`, unchanged; this file only answers calls.
 *
 * A tool whose work belongs to @filelayer/core (init, check, prove_isolation)
 * is listed, because the specification lists it, and answers `not_available`
 * until the core ships the operation it exposes. This server never does work
 * the API does not do (D089): it exposes the core's build operations, it does
 * not reimplement them.
 */

// A1's support matrix (Director, 3 Dec 2026). The specification's enums are
// wider; a combination outside A1 is refused by name rather than served with
// a guess.
export const A1 = { framework: ['next', 'express'], auth: ['clerk', 'authjs', 'custom'] };

// A tool that declares an outputSchema must return structuredContent that
// matches it (MCP); the text copy is for clients that read only text.
const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], structuredContent: value });
const fail = (code, message, extra = {}) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message, ...extra }, null, 2) }] });

// Edit distance, for "did you mean" on an unknown error code.
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export function explainError(spec, { code }) {
  const e = spec.errors[code];
  if (!e) {
    const near = Object.keys(spec.errors)
      .map((k) => [k, distance(code, k)])
      .sort((x, y) => x[1] - y[1])
      .slice(0, 3)
      .map(([k]) => k);
    return fail('unknown_code', `"${code}" is not a Filelayer error code.`, { near });
  }
  return text({ code, status: e.status, meaning: e.meaning, fix: e.fix, retry: e.retry });
}

// A guide code block names its file in its first line ("// filelayer.ts").
function filesFromGuide(spec) {
  const files = [];
  for (const step of spec.guides?.quickstart?.steps ?? []) {
    for (const [lang, code] of Object.entries(step.code ?? {})) {
      const first = code.split('\n')[0];
      const named = /^\/\/\s*([\w./-]+\.\w+)\s*$/.exec(first);
      files.push({ path: named ? named[1] : `${step.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${lang}`, code });
    }
  }
  return files;
}

export function example(spec, { operation, framework = 'next', auth = 'custom' }) {
  if (!A1.framework.includes(framework) || !A1.auth.includes(auth)) {
    return fail('unsupported_combo', `This release covers framework ${A1.framework.join(' or ')} and auth ${A1.auth.join(', ')}.`, { framework, auth });
  }
  if (operation === undefined) return text({ files: filesFromGuide(spec) });
  const op = spec.operations[operation];
  if (!op) return fail('unknown_operation', `"${operation}" is not an operation.`, { operations: Object.keys(spec.operations) });
  // Until the generator emits per-framework code, an operation's example is
  // the specification's own request and response for it.
  return text({
    files: (op.examples ?? []).map((x, i) => ({
      path: `examples/${operation}.${i + 1}.json`,
      code: JSON.stringify({ name: x.name, http: op.http, request: x.request, response: x.response }, null, 2),
    })),
  });
}

const fromCore = (name) => () =>
  fail('not_available', `${name} runs the build operation of @filelayer/core 1.0, which this version of @filelayer/mcp does not include yet. Nothing was read or written.`);

export function handlers(spec) {
  return {
    init: fromCore('init'),
    check: fromCore('check'),
    prove_isolation: fromCore('prove_isolation'),
    explain_error: (args) => explainError(spec, args),
    example: (args) => example(spec, args),
  };
}

export function toolList(spec) {
  return Object.entries(spec.buildTools).map(([name, t]) => ({
    name,
    description: t.details ? `${t.summary} ${t.details}` : t.summary,
    inputSchema: t.input,
    outputSchema: t.output,
  }));
}
