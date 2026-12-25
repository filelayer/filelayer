/**
 * The steps of `npm run verify` that CI deliberately does not run.
 *
 * One list, read by two gates: check-ci-coverage, which allows exactly these
 * to be missing from the workflow, and check-version-claims, which subtracts
 * them when it measures the number of checks TRUST.md says CI runs. When the
 * list was a constant inside check-ci-coverage, the public figure counted the
 * release stamp as a check CI runs, and it was one too high.
 *
 * Declared rather than exempted silently, and checked for deadness by
 * check-ci-coverage: an entry naming a step that is no longer in `verify`
 * fails, which is the same rule every other list in this repository follows.
 */
export const NOT_IN_CI = {
  'stamp:verified': {
    why:
      'a stamp attests that a chain ran HERE, against this working tree, and it is ' +
      'what `prepublishOnly` reads before allowing an upload. CI does not publish, ' +
      'and a stamp written on a runner would attest to a tree nobody is about to ' +
      'release from. `.measured/` is ignored for the same reason.',
  },
};
