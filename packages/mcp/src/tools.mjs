/**
 * The build-time tools. Their names, descriptions and schemas are the
 * generated build-tools.json, unchanged; this file only answers calls.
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

export function explainError(bt, { code }) {
  const e = bt.errors[code];
  if (!e) {
    const near = Object.keys(bt.errors)
      .map((k) => [k, distance(code, k)])
      .sort((x, y) => x[1] - y[1])
      .slice(0, 3)
      .map(([k]) => k);
    return fail('unknown_code', `"${code}" is not a Filelayer error code.`, { near });
  }
  return text({ code, status: e.status, meaning: e.meaning, fix: e.fix, retry: e.retry });
}

export function example(bt, { task = 'setup', framework = 'next', auth = 'custom' }) {
  if (!A1.framework.includes(framework) || !A1.auth.includes(auth)) {
    return fail('unsupported_combo', `This release covers framework ${A1.framework.join(' or ')} and auth ${A1.auth.join(', ')}.`, { framework, auth });
  }
  // The examples are the specification's guides.examples, parsed as
  // TypeScript before they are generated, and arrive in the generated file.
  if (!bt.examples) return fail('not_available', 'This version of @filelayer/mcp carries no examples. Nothing was read or written.');
  const files = bt.examples[task]?.[framework]?.[auth];
  if (!files) return fail('unknown_task', `No example for the task "${task}".`, { tasks: Object.keys(bt.examples) });
  return text({ files });
}

// The core's build functions, named by the generated file (tool.import). This
// version does not call them yet, so it says which one it would run.
const fromCore = (tool) => () => {
  const at = tool.import ? `${tool.import.export} from ${tool.import.module}` : 'a build function of @filelayer/core';
  return fail('not_available', `${tool.name} runs ${at}, which this version of @filelayer/mcp does not call yet. Nothing was read or written.`);
};

export function handlers(bt) {
  const tool = (name) => bt.tools.find((x) => x.name === name) ?? { name };
  return {
    init: fromCore(tool('init')),
    check: fromCore(tool('check')),
    prove_isolation: fromCore(tool('prove_isolation')),
    explain_error: (args) => explainError(bt, args),
    example: (args) => example(bt, args),
  };
}

export function toolList(bt) {
  return bt.tools.map(({ name, description, inputSchema, outputSchema }) => ({ name, description, inputSchema, outputSchema }));
}
