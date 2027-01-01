# Legacy glob compatibility adapter

This private local package preserves the callable CommonJS `glob` API needed by
Mobile development and test tools that still declare `glob@7` (`jest-config`,
`jest-runtime`, `@jest/reporters`, `test-exclude` 6, and `rimraf` 3). It has no
install script, runtime dependency, or network operation, and is usable with
`npm ci --ignore-scripts`.

## Supported upstream range

- Root `package.json` anchors the adapter at `"glob": "file:./vendor/glob-compat"`
  and owns the upstream dependency under `"glob-modern": "npm:glob@^15.0.14"`.
- `"overrides": { "glob@7": "$glob" }` routes only `glob@7` consumers through
  this adapter.
- `vendor/glob-compat/package.json` declares `"peerDependencies": { "glob-modern": "^15.0.14" }`.
- `isPatchedGlob()` in `scripts/glob-compat.test.cjs` enforces stable `glob 15`
  releases (`>=15.0.14 <16.0.0`) and rejects older majors, prereleases, and
  unreviewed majors across all three lockfiles.

## Supported API and options

Only the CommonJS functions used by the supported callers are exposed:

- `glob(pattern, [options], callback)`
- `glob.sync(pattern, [options])`
- `glob.hasMagic(pattern, [options])` (sets `magicalBraces: true`)

Option handling in `index.cjs`:

- Forwarded options: `cwd`, `dot`, `nodir`, `ignore`, `mark`, `nocase`.
- Legacy accepted (ignored) options: `nosort`, `silent` (`nosort` skips the
  default `'en'` `localeCompare` sort in `finish()`).
- Defaults: `nocase: false` on every platform (matching `glob` 7; `glob` 15
  defaults to `true` on macOS/Windows), and
  `windowsPathsNoEscape: process.platform === 'win32'`.
- Validation: non-string patterns, non-object/null/array options (except
  `glob()` defaulting null/undefined via `options ??= {}`), unsupported option
  keys, and missing callbacks on `glob()` fail immediately with `TypeError`.

## Traversal and error compatibility

- `checkedTraversal()` in `index.cjs` wraps `lstatSync`, `promises.lstat`,
  `readdir` (both 2-arg `(dir, cb)` and 3-arg `(dir, opts, cb)` forms),
  `readdirSync`, and `promises.readdir` so `path-scurry@4` cannot silently
  swallow unexpected filesystem errors and return a partial tree.
- `ENOTDIR` and `ENOTSUP` are recorded when `directory` resolves to `cwd`
  (including non-directory/non-symlink `cwd` `lstat` results).
- `ENOENT`, `ELOOP`, `ENAMETOOLONG`, and `UNKNOWN` (plus non-`cwd` `ENOTDIR`,
  such as `file/**`) are ignored as ordinary non-matches.
- Any other filesystem error rejects/throws the whole traversal.
- `glob()` uses separate `.then(onFulfilled, onRejected)` handlers so a throwing
  caller callback cannot cause a second callback invocation.
- `windowsMatches()` in `windows.cjs` converts backslashes to forward slashes on
  Windows only (preserving literal backslashes in POSIX filenames) and restores
  the caller's drive/UNC root casing.

## Verification and removal

Run `node --test scripts/glob-compat.test.cjs` (or `npm run test:dependency-compat`)
to verify consumer resolution, lockfile version floors, `test-exclude`/`rimraf`
compatibility, option validation, single-callback error delivery, `nosort`
preservation (via `require.cache` stubbing for `glob 15`'s `module-sync` ESM
namespace), subdirectory `readdir`/`readdirSync` `EACCES` rejection, `file/**`
on plain files, `ignore: ['.']`/`['./']`, and Windows root casing.

Remove this adapter, its `glob-modern` alias, and the `"glob@7": "$glob"`
override once all development and test dependencies migrate off `glob@7`.
