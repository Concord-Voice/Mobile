# Restore patched glob resolution for Mobile tooling

[The scheduled OSV scan](https://github.com/Concord-Voice/Mobile/actions/runs/49104120000/job/151048794197) reports [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g)
in the root, the SARIF formatter and the license checker. On the scanned commit, all
three lockfiles resolved glob 7.2.3. These are development and CI dependencies. A successful Sonar upload
does not establish a passing native quality gate or identify the affected packages.

## Design

Preserve Jest 29, test-exclude 6 and rimraf 3 at the app root. As
[PR #144](https://github.com/Concord-Voice/Mobile/pull/144) found, forcing
glob 14 on all consumers breaks the callable CommonJS API. Use one private
adapter for the app's glob 7 requests. The app owns the patched glob 14
development dependency under the glob-modern alias. The adapter declares
that alias as a peer so the existing app lock, pin audit and Dependabot
entry track the package that the tests actually load. The root and
license-checker locks expose glob 14 to the scanner. The formatter no longer
needs glob.

Support the observed synchronous, callback, promisified and hasMagic calls,
including ignored paths, brace patterns and filesystem errors. Use independent resolutions
for both tools. npm links outside a tool root cannot resolve the tool's
installed dependencies. Packing a file dependency instead would require
install settings that Mobile forbids. Keep the guard's exact manifest list
and add only vendor/glob-compat/package.json.

- The SARIF formatter uses flat-cache 4 through file-entry-cache 6.0.1.
  This removes rimraf and glob while retaining cache load, save and cleanup.
- The license checker uses read-package-json 7 through read-installed 4.0.3.
  It retains the callback reader and calls glob via its promise API. Resolve
  that dependency to patched glob 14 and compare production license output.

Leave the runtime dependency graph, scanner policies and accepted risks unchanged.
Remove each override when the respective consumers use a patched upstream
API, then remove the adapter when no caller needs it.

## Acceptance criteria

- Clean installs work independently in all three roots using the CI commands.
- No vulnerable glob version remains. A recursive scan clears the three
  observations with no new ignore or audit exception.
- Exercise real coverage selection, cleanup, package metadata discovery,
  SARIF generation and license checks. Run the app tests, lint and typecheck.
- Check protected OSV and the native Sonar PR gate separately. Recheck main
  after merge before closing the main-branch finding.

## Review boundaries

The tool baselines record the three cross-major overrides described above.
The root baseline records the existing typescript-estree minimatch override
from PR #144, reproduced on the unchanged base. No audit entries are added.
The metadata reader shortens seven source URLs. Preserve each original
GitHub tree link when its installed name, version, project and branch match.
Compare the full production package, version and license inventory to the
base when changing readers, then regenerate with scripts/update-mobile-notice.py.
