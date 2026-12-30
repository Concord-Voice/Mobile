const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

// No dependencies: audit-allowlist-expiry.yml also runs this file weekly,
// without an install, so an expired date is reported when no PR is open.
const VENDOR_ROOT = path.join(__dirname, '..', 'vendor');
const REVIEW_WARNING_DAYS = 30;
const PATCHED = ['deepmerge', 'picomatch-2', 'picomatch-4'];

for (const name of PATCHED) {
  test(`vendor/${name} is inside its upstream advisory re-check window`, t => {
    // The lockfile links this package, so dependency scanners cannot match a
    // future upstream advisory against it. This deadline replaces them: re-check
    // upstream advisories and releases, then move reviewBy in its package.json.
    const { reviewBy } = JSON.parse(
      fs.readFileSync(path.join(VENDOR_ROOT, name, 'package.json'), 'utf8'),
    ).concord;
    assert.match(reviewBy, /^\d{4}-\d{2}-\d{2}$/);
    const deadline = new Date(`${reviewBy}T00:00:00Z`);
    assert.ok(
      !Number.isNaN(deadline.getTime()),
      `reviewBy ${reviewBy} is not a date`,
    );
    // new Date rolls impossible dates such as 2027-02-31 into the next month.
    assert.equal(deadline.toISOString().slice(0, 10), reviewBy);
    // CI=0 or CI=false (some shells export it) is a local run; Actions always
    // sets GITHUB_ACTIONS, so any value there counts.
    const ci = process.env.CI;
    const inCi =
      Boolean(process.env.GITHUB_ACTIONS) ||
      (Boolean(ci) && !/^(0|false)$/i.test(ci));
    if (process.env.CONCORD_SKIP_REVIEW_DEADLINE === '1') {
      // For bisecting or rebuilding a historical commit locally only.
      assert.ok(!inCi, 'CONCORD_SKIP_REVIEW_DEADLINE is not allowed in CI');
      t.skip('CONCORD_SKIP_REVIEW_DEADLINE=1');
      return;
    }
    const daysLeft = (deadline.getTime() - Date.now()) / 86_400_000;
    assert.ok(
      daysLeft > 0,
      `vendor/${name} is past its ${reviewBy} upstream advisory re-check`,
    );
    if (daysLeft <= REVIEW_WARNING_DAYS) {
      const days = Math.ceil(daysLeft);
      const message = `vendor/${name} upstream advisory re-check due ${reviewBy} (${days} day${
        days === 1 ? '' : 's'
      } left)`;
      t.diagnostic(message);
      if (process.env.GITHUB_ACTIONS === 'true') {
        // A workflow command becomes an annotation only at the start of a line;
        // the leading newline guarantees that. It reaches the log unprefixed
        // under the default spec reporter; --test-reporter=tap would prefix it
        // with "# " and GitHub would no longer show it.
        process.stdout.write(
          `\n::warning file=vendor/${name}/package.json::${message}\n`,
        );
      }
    }
  });
}
