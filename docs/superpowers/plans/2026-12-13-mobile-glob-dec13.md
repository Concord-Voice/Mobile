# Mobile glob remediation

1. Reproduce the three OSV rows at ebb5149 and inventory each glob caller.
2. Add the root glob 7 adapter under vendor and register its exact manifest.
   Update the isolated cache and metadata readers. Regenerate all three
   locks, removing glob from the formatter and using patched glob 14 elsewhere.
3. Add compatibility tests to the existing npm test path. Test independent
   CI installs before installing app dependencies and compare license output.
4. Validate pins, override ranges, npm audit, OSV and app CI commands.
   Check any native Sonar failures separately from upload success.
5. Publish the PR with test evidence. Reconcile feedback against its final
   commit and stop for approval before merge.

To roll back, revert the full change together, including the adapter, guard,
fixtures, override baselines, NOTICE and three dependency graphs. Reverting
will restore the original advisory exposure.
