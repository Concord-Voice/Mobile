# Mobile lint resolver remediation

1. Review the [design and exposure table](../specs/2026-12-13-mobile-sonar-dec13-design.md) against the base revision. Trace the two Ajv installations, npm production graph, Android runtime lock and minimatch advisory range.
2. Limit the fast-uri alias to Ajv 6.15.0 in the root and formatter manifests. Regenerate both locks and the two override-range records. Compare package identities, sources and production dependency inventory.
3. Exercise schema references, rejected inputs and the installed dependency identity. Run clean installs, lint, SARIF generation, tests, typecheck, audits, override and pin checks, and commit hooks.
4. Check the protected scans and native Sonar verdict on the PR head. After an authorized merge, inspect the main analysis for all three uri-js entries and recheck the remaining risks. Keep the advisory status unchanged pending separate security review.

If schema validation or report generation changes unexpectedly, revert both overrides, lock changes, range records and the corresponding tests together.
