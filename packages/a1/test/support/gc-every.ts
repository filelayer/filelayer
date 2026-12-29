// The GC pass (CI, Node 22.18): loaded with --import into every test file's process, it runs the
// garbage collector every FILELAYER_GC_EVERY_MS milliseconds for the life of the process. On Node 22
// a fetch made with redirect 'error' stopped acting on its abort signal once the collector had run
// (29 Dec 2026); a suite run with the collector this busy is where such a fault shows. Without the
// variable this file does nothing. test/gc/gc-pass.test.ts fails if a pass ran without it.
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

const every = Number(process.env.FILELAYER_GC_EVERY_MS ?? 0);
if (every > 0) {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const state = { runs: 0, every };
  (globalThis as { __filelayerGcPass?: typeof state }).__filelayerGcPass = state;
  setInterval(() => { gc(); state.runs += 1; }, every).unref();
}
