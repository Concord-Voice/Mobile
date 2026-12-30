# Patched picomatch 2.3.2

This directory and `vendor/picomatch-4` hold local copies of picomatch 2.3.2
and 4.0.7 with the upstream fix for CVE-2026-138148. No npm release contains the
fix (checked 2026-12-30). Jest, Metro and React Native's build tools use both
lines. Neither copy has an install script or a runtime dependency.

Two copies are necessary. micromatch 4.0.8 passes its own 1,954 tests with the
patched 2.3.2, but fails 34 of them with the patched 4.0.7.

## Provenance

- Upstream: https://github.com/micromatch/picomatch (MIT, see `LICENSE`)
- `picomatch-2`: https://registry.npmjs.org/picomatch/-/picomatch-2.3.2.tgz
  - Integrity: `sha512-V7+vQEJ06Z+c5tSye8S+nHUfI51xoXIXjHQ99cQtKUkQqqO1kO/KCJUfZXuB47h/YBlDhah2H3hdUGXn8ie0oA==`
  - Original `lib/parse.js` SHA-256: `3a91656f440069aa8f8e15c9d695b9f6b2209df1eab2be8127c72cbcca45ff5f`
- `picomatch-4`: https://registry.npmjs.org/picomatch/-/picomatch-4.0.7.tgz
  - Integrity: `sha512-qcJu88Q2IWqJsDD529JKMdwGm/dvInW4HvQnRwiH9JtihJvzGOscDtHE3x1pBKeUOTysQ8kVmLnJ2kJu7yhcGA==`
  - Original `lib/parse.js` SHA-256: `4e1e05447668aa1e94366c5516a2bcd8f5fff800cc92b1d0cd7d77703b8618c4`
- Fix: https://github.com/micromatch/picomatch/pull/202 (merge commit
  `838c9d791cbd0e7c92e858f71ae38f6597416c09`)

## Security change

`**` compiled to a regular expression whose `.` does not match line terminators,
so a path that contains a newline could avoid a `**` deny pattern. The two
`globstar` helpers in `lib/parse.js` now use `[\s\S]`.

`removeBackslashes` in `lib/utils.js` is a local change that is not upstream.
CodeQL reported its regular expression as quadratic on patterns with many
unclosed `[` characters. A linear scan replaces it. Before the change was
committed, both versions gave the same result for every string of up to 7
characters from `[`, `]`, `\`, `a` and two line terminators, and for 300,000
longer random strings.

These are the only changes to the published code, in both copies. The upstream
README and package metadata are not copied.

CVE-2026-112366 also names these versions. Its GitHub advisory was withdrawn on
2026-11-18 and this patch does not address it.

## Overrides

- `picomatch@2` uses the root development dependency, as `deepmerge` does.
- `tinyglobby` gets the 4.x copy. npm resolves that `file:` path from the
  installed `tinyglobby` directory, which is why it starts with `../../`.
- The `fdir` entry keeps its own peer range. Without it, npm cannot resolve the
  optional peer against the nested path.
- The `+concord.1` build suffix keeps the versions inside the ranges that
  consumers declare. A `-concord.1` prerelease suffix would not.
- `npm ls picomatch` marks the 4.x link as invalid. `npm ci` accepts it and keeps
  the lockfile unchanged.

## Verification and removal

`npm run test:dependency-compat` checks that each consumer loads the patched copy
and that the fix works. Scanners do not match advisories against linked
packages, so `concord.reviewBy` in each `package.json` sets a date to check
upstream again. The test fails after that date.

Delete both directories, their overrides and the `picomatch` development
dependency when picomatch publishes the fix for the 2.x and 4.x lines. If only
one line gets a release, remove that copy.
