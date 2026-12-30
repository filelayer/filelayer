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
  'share: no action error in another file': ['share-dialog', 'if (stillHere(forFile)) setError(message(err))', 'setError(message(err))'],
  'audit: drop an error of older filters': ['audit-log', 'if (mine === generation.current) setError(message(err))', 'setError(message(err))'],
  // A name a stranger typed (a guest's upload, D216) is shown as text, never as markup.
  'share: the file name is text': ['share-dialog', '<DialogTitle>{fileName ? `Share ${fileName}` : "Share file"}</DialogTitle>', '<DialogTitle dangerouslySetInnerHTML={{ __html: fileName ? `Share ${fileName}` : "Share file" }} />'],
  'audit: a user id is text': ['audit-log', 'return renderUser ? renderUser(ev.actor) : ev.actor', 'return renderUser ? renderUser(ev.actor) : <span dangerouslySetInnerHTML={{ __html: ev.actor }} />'],
  'audit: a file id is text': ['audit-log', 'return renderFile ? renderFile(ev.fileId) : ev.fileId', 'return renderFile ? renderFile(ev.fileId) : <span dangerouslySetInnerHTML={{ __html: ev.fileId }} />'],
  'audit: a reason is text': ['audit-log', '<span className="text-muted-foreground"> ({ev.reason})</span>', '<span className="text-muted-foreground" dangerouslySetInnerHTML={{ __html: ` (${ev.reason})` }} />'],
  'upload: a file once': ['file-upload', 'if (known.has(key)) continue', 'if (false) continue'],
  'upload: a few at a time': ['file-upload', 'if (sending >= concurrency) break', 'if (false) break'],
  'upload: a cancel stays a cancel': ['file-upload', 'if (update(item.id, { state: "done", sent: item.file.size }, ["sending"]))', 'if (update(item.id, { state: "done", sent: item.file.size }))'],
  'upload: one retry at a time': ['file-upload', 'if (update(id, { state: "waiting", error: undefined }, ["failed"])) pump()', 'if (update(id, { state: "waiting", error: undefined })) pump()'],
  'upload: a new attempt is a new item': ['file-upload', 'id: nextId.current++,', 'id: 1,'],
  'upload: leaving starts nothing more': ['file-upload', '  const pump = React.useCallback(() => {\n    if (!mounted.current) return\n', '  const pump = React.useCallback(() => {\n'],
  'upload: leaving aborts': ['file-upload', 'for (const task of running.values()) void task.abort().catch(() => {})', ''],
};

const UI = `import * as React from "react"
const el = (tag) => (props) => React.createElement(tag, props)
export const Button = ({ variant, size, asChild, ...p }) => React.createElement("button", p)
// Keeps its content mounted when closed, as an animated dialog does for a moment, so a test can see what a closed dialog still holds.
export const Dialog = ({ open, onOpenChange, children }) => React.createElement("div", { role: "dialog", hidden: !open }, children)
export const DialogContent = el("div"), DialogHeader = el("div"), DialogTitle = el("h2"), DialogDescription = el("p")
export const Input = el("input"), Label = el("label")
export const Progress = ({ value }) => React.createElement("progress", { value: value ?? 0, max: 100 })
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
  // upload and resume answer with a task: a promise the test settles, with abort() and uploadId, as filelayer/client's UploadTask.
  const task = (name) => (...args) => {
    const d = deferred();
    const record = { name, args, ...d, aborted: 0, onProgress: args.at(-1)?.onProgress };
    const t = d.promise;
    t.abort = async () => { record.aborted++; };
    t.uploadId = Promise.resolve(name === 'resume' ? args[0] : `up_${calls.length}`);
    calls.push(record);
    return t;
  };
  const files = { share: call('share'), shares: call('shares'), unshare: call('unshare'), upload: task('upload'), resume: task('resume') };
  return { client: { ...files, files, audit: { list: call('audit.list') } }, calls, pending: (name) => calls.filter((c) => c.name === name) };
}
