// Loads a registry component as a user's project would run it, in a DOM, with
// shadcn's base components replaced by plain elements and the Filelayer client
// replaced by a fake whose every call waits until the test lets it answer. That
// is what makes "two at once" testable: the test decides the order in which
// the answers arrive.
//
// FL_SABOTAGE names one guard to remove from the source before it is loaded
// (SABOTAGE below). test/sabotage.mjs runs the tests once per guard and fails
// unless each removal makes a test fail: a guard no test notices is a guard
// nobody checked.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

GlobalRegistrator.register({ url: 'http://localhost/' });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const REGISTRY = join(dirname(fileURLToPath(import.meta.url)), '..');
// Inside node_modules, so 'react' and 'filelayer/client' resolve from the build and git never sees it.
const BUILD = join(REGISTRY, 'node_modules', '.cache', 'filelayer-registry-test');

/** Each guard, and the edit that removes it. The edit must match exactly once. */
export const SABOTAGE = {
  'share: one action at a time': ['share-dialog', 'if (inFlight.current) return false', 'if (false) return false'],
  'share: drop an older list': ['share-dialog', 'if (mine === generation.current) setShares(list)', 'setShares(list)'],
  'share: no result in another file': ['share-dialog', '      if (!stillHere(forFile)) return\n      setCreated(share)', '      setCreated(share)'],
  'share: drop a list once closed': ['share-dialog', '      generation.current++\n      setCreated(null)', '      setCreated(null)'],
  'share: forget the file once closed': ['share-dialog', '      setCreated(null)\n      setCopied(false)\n      setError(null)\n      setShares(null)\n      return', '      return'],
  'share: no revoke result in another file': ['share-dialog', '      await fl.unshare(shareId)\n      if (!stillHere(forFile)) return\n', '      await fl.unshare(shareId)\n'],
  'share: drop an older error': ['share-dialog', 'if (mine === generation.current) setError(message(err))', 'setError(message(err))'],
  'audit: one page at a time': ['audit-log', 'if (after && more.current) return', 'if (false) return'],
  'audit: drop a page of older filters': ['audit-log', 'if (mine !== generation.current) return\n', ''],
  'audit: free Load more after a page': ['audit-log', 'if (after) more.current = false', 'if (false) more.current = false'],
  'audit: clear the old list on new filters': ['audit-log', '        setEvents([])\n        setCursor(null)\n', ''],
};

const UI = `import * as React from "react"
const el = (tag) => (props) => React.createElement(tag, props)
export const Button = ({ variant, size, asChild, ...p }) => React.createElement("button", p)
// Keeps its content mounted when closed, as an animated dialog does for a moment, so a test can see what a closed dialog still holds.
export const Dialog = ({ open, onOpenChange, children }) => React.createElement("div", { role: "dialog", hidden: !open }, children)
export const DialogContent = el("div"), DialogHeader = el("div"), DialogTitle = el("h2"), DialogDescription = el("p")
export const Input = el("input"), Label = el("label")
export const Table = el("table"), TableHeader = el("thead"), TableBody = el("tbody"), TableRow = el("tr"), TableHead = el("th"), TableCell = el("td")
`;

export async function load(item) {
  let src = readFileSync(join(REGISTRY, item, `${item}.tsx`), 'utf8');
  const s = process.env.FL_SABOTAGE;
  if (s) {
    const [target, from, to] = SABOTAGE[s] ?? [];
    if (!target) throw new Error(`no sabotage named ${s}`);
    if (target === item) {
      if (src.split(from).length !== 2) throw new Error(`sabotage "${s}" does not match ${item}.tsx exactly once`);
      src = src.replace(from, to);
    }
  }
  src = src.replace(/"@\/components\/ui\/[a-z-]+"/g, '"./ui.mjs"');
  const js = ts.transpileModule(src, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  mkdirSync(BUILD, { recursive: true });
  writeFileSync(join(BUILD, 'ui.mjs'), UI);
  const out = join(BUILD, `${item}-${s ? s.replace(/\W+/g, '-') : 'plain'}.mjs`);
  writeFileSync(out, js);
  return import(pathToFileURL(out).href);
}

/** A call that answers when the test says so. */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** A fake filelayer/client: every call is recorded and waits for the test to answer it. */
export function fakeClient() {
  const calls = [];
  const call = (name) => (...args) => {
    const d = deferred();
    calls.push({ name, args, ...d });
    return d.promise;
  };
  const files = { share: call('share'), shares: call('shares'), unshare: call('unshare') };
  return { client: { ...files, files, audit: { list: call('audit.list') } }, calls, pending: (name) => calls.filter((c) => c.name === name) };
}
