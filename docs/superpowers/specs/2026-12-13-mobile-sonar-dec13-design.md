# Mobile Sonar dependency review

## Decision

[Main at 692995e](https://github.com/Concord-Voice/Mobile/runs/151226019605) failed the native Sonar gate on December 13, 2026. The dependency severity score was 10 against a limit of 9. The issue list contained seven Low and four Informational package and advisory pairs. The analysis upload succeeded.

Replace the URI resolver only for Ajv 6.15.0 in the app's development graph and the separate SARIF formatter installation. Both use ESLint 8 and its config loader. Ajv is the only direct consumer of uri-js in either lock. No production npm package, Android lock, scanner threshold, exclusion or risk status changes.

[Ajv 6.15.0](https://github.com/ajv-validator/ajv/blob/v6.15.0/lib/compile/resolve.js) uses parse, serialize and resolve for schema references. Its uri-js dependency has no newer npm release than 4.4.1. The npm alias supplies [fast-uri 3.1.9](https://www.npmjs.com/package/fast-uri/v/3.1.9) under the requested module name. This release dates to October 19 and belongs to the resolver line used by [Ajv 8.20.0](https://www.npmjs.com/package/ajv/v/8.20.0?activeTab=dependencies). ESLint 8 also reads Ajv 6's draft-04 schema and private options. Forcing Ajv 8 would change that contract.

The two override baselines record the version mismatch between the original uri-js range and the replacement package. The lockfile name and installed resolver identity matter because the import path still says uri-js. Compatibility is limited to the schema handling used by these tools. In particular, mailto handling and malformed URIs can differ. Do not use this substitution as a general URI migration. A new consumer or Ajv version requires review. Remove the overrides and matching baseline entries when the lint stack supplies a maintained resolver directly.

## Findings and follow-up

These are the open [Sonar issue and release pairs](https://sonarcloud.io/dependency-risks?id=Concord-Voice_Mobile&branch=main&riskStatuses=OPEN%2CCONFIRM) on the base revision. The actions below are recommendations. Security has not accepted or dismissed any of these findings in this change.

| Severity | Package | Advisory | Exposure and proposed action |
| --- | --- | --- | --- |
| Low | uri-js 4.4.1 | CVE-2026-103387, CVE-2026-93690, CVE-2026-93751 | Lint and formatter installations. Replace the resolver in both, then verify all three rows on the next main analysis. |
| Low | minimatch 3.1.5 | CVE-2026-118764 | Legacy ESLint, test-exclude and plugin callers. The [reviewed advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249) starts at 7.0.0 and ends before 11.0.1. The modern callers already use 11.0.12. Security should review the version mismatch before any Sonar disposition. |
| Low | OkHttp 4.12.0 | CVE-2026-129482 | Android release runtime. The [advisory](https://osv.dev/vulnerability/CVE-2026-129482) concerns CertificatePinner. No app-owned configuration of that class was found. Transitive use remains unverified. Android maintainers should review the transport path and test a confirmed fixed release when available. |
| Low, Informational | picomatch 2.3.2 and 4.0.7 | CVE-2026-138148 (Low), CVE-2026-112366 (Informational), each on both versions | React Native brings in Metro and tinyglobby. Both versions survive npm's production filter. Check each release line for a published fix. A source commit alone cannot establish package remediation. |
| Informational | braces 3.0.3 | CVE-2026-93687 | Metro via micromatch. No fix listed. Mobile tooling maintainers should recheck the next micromatch or braces update. |
| Informational | ESLint 8.57.1 | CVE-2025-50537 | Both lint roots. Schedule a separate migration with a compatible SARIF formatter. The current formatter 3.1.0 requires ESLint 8. |

The npm production graph is evidence of dependency inclusion only. It does not establish reachability in a bundled app. Recheck unresolved entries at the next weekly dependency review. The protected PR scan and a successful uploader cannot establish the main-branch dependency verdict.
