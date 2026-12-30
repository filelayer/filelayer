// WHICH FILES check:docs RUNS, in one place, because two tools ask.
//
// tools/check-doc-samples.mjs runs every `ts` block in these files. The site
// generator, tools/build-guides.mjs, tells the reader in a page's footer that
// the TypeScript on it is executed by CI, and that is true only of a page whose
// source is in this list. Until 30 December 2026 the generator asked instead
// whether the page had a `ts` block at all, so the first blog post with one
// (blog/ is not in this list) would have carried the sentence while nothing
// ran its code. Both tools now read the list from here, so they cannot drift.
//
// Discovered, not listed: see the header of check-doc-samples.mjs for why.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export function docSampleFiles(root, { published = false } = {}) {
  // `README.md` is excluded from the guides directory because it is the index,
  // and an index of guides contains no samples of its own.
  const guides = readdirSync(join(root, 'docs/guides'))
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .map((f) => `docs/guides/${f}`);
  const topDocs = readdirSync(join(root, 'docs'))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => `docs/${f}`);
  // packages/core/README.md as well since it stopped being a copy of README.md
  // (24 December 2026): before, running the root one ran both.
  return { guides, files: published ? guides : ['README.md', 'packages/core/README.md', ...topDocs, ...guides] };
}
