const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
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
      ['foo\r\nbar/a', '**/*'],
      ['foo\nbar/baz', '**/baz'],
      ['src/a\nb/secret.key', 'src/**/secret.{key,pem}'],
    ]) {
      assert.equal(picomatch.isMatch(input, pattern), true, pattern);
      // The deny path: the input equals its own glob, so only `ignore` decides.
      assert.equal(
        picomatch.isMatch(input, input, { ignore: pattern }),
        false,
        pattern,
      );
    }
    assert.equal(picomatch.isMatch('a/.hidden\n/b', '**/b'), false);
    assert.equal(picomatch.isMatch('src/a.ts', 'src/**/*.js'), false);
  });
}

for (const line of ['2', '4']) {
  test(`picomatch ${line}.x removes backslashes in linear time`, () => {
    const { removeBackslashes } = require(
      `../vendor/picomatch-${line}/lib/utils`,
    );
    // Reference: the upstream expression, which is quadratic on unclosed `[`.
    const upstream = str =>
      str.replace(/(?:\[.*?[^\\]\]|\\(?=.))/g, m => (m === '\\' ? '' : m));
    const check = (str, depth) => {
      assert.equal(removeBackslashes(str), upstream(str), JSON.stringify(str));
      if (depth === 0) return;
      for (const ch of ['[', ']', '\\', 'a', '\n']) check(str + ch, depth - 1);
    };
    check('', 5);

    const hostile = '['.repeat(1_000_000);
    const start = process.hrtime.bigint();
    assert.equal(removeBackslashes(hostile), hostile);
    assert.ok(process.hrtime.bigint() - start < 5_000_000_000n);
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
