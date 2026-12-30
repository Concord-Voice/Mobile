const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const lock = require('../package-lock.json');

const PATCHED = '@concordvoice/picomatch-';
const consumers = {
  anymatch: '2',
  micromatch: '2',
  'jest-util': '2',
  tinyglobby: '4',
};

for (const [consumer, line] of Object.entries(consumers)) {
  test(`${consumer} loads the patched picomatch ${line}.x`, () => {
    const fromConsumer = createRequire(require.resolve(consumer));
    const picomatch = fromConsumer('picomatch');
    assert.equal(
      fromConsumer('picomatch/package.json').name,
      `${PATCHED}${line}`,
    );
    // CVE-2026-138148: `**` must match across line terminators. The first
    // two patterns use parse.fastpaths, the others use the full parser.
    for (const [input, pattern] of [
      ['a\nb', '**'],
      ['foo/a\r\nb', '**/*'],
      ['foo\nbar/baz', '**/baz'],
      ['src/a\nb/secret.key', 'src/**/secret.{key,pem}'],
    ]) {
      assert.equal(picomatch.isMatch(input, pattern), true, pattern);
      assert.equal(picomatch.isMatch(input, `!${pattern}`), false, pattern);
    }
    assert.equal(picomatch.isMatch('a/.hidden\n/b', '**/b'), false);
    assert.equal(picomatch.isMatch('src/a.ts', 'src/**/*.js'), false);
  });
}

test('no lockfile entry installs picomatch from the registry', () => {
  const copies = Object.entries(lock.packages).filter(([location]) =>
    location.endsWith('node_modules/picomatch'),
  );
  assert.ok(copies.length >= 2);
  for (const [location, entry] of copies) {
    assert.equal(entry.link, true, location);
    assert.match(entry.resolved, /^vendor\/picomatch-[24]$/, location);
  }
});

test('patched copies are inside their upstream re-check window', t => {
  if (process.env.CONCORD_SKIP_REVIEW_DEADLINE === '1') {
    assert.ok(!process.env.GITHUB_ACTIONS, 'not allowed in CI');
    t.skip('CONCORD_SKIP_REVIEW_DEADLINE=1');
    return;
  }
  for (const line of ['2', '4']) {
    const { concord } = require(path.join(
      '..',
      'vendor',
      `picomatch-${line}`,
      'package.json',
    ));
    assert.match(concord.reviewBy, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(
      Date.parse(concord.reviewBy) > Date.now(),
      `vendor/picomatch-${line} is past its ${concord.reviewBy} upstream re-check`,
    );
  }
});
