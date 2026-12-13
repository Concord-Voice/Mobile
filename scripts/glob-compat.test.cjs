const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { test } = require('node:test');
const semver = require('semver');

const glob = require('glob');
const ROOT = path.join(__dirname, '..');

async function withFixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-glob-'));
  try {
    return await run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function lockAt(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath)));
}

function resolvedGlobEntries(lock) {
  return Object.entries(lock.packages).filter(([location, entry]) => {
    if (entry.link && entry.resolved === 'vendor/glob-compat') return false;
    return (
      entry.name === 'glob' ||
      /(^|\/)node_modules\/glob(-modern)?$/.test(location)
    );
  });
}

test('legacy consumers resolve the root compatibility implementation', () => {
  assert.equal(require('glob/package.json').name, '@concordvoice/glob-compat');
  for (const consumer of [
    'jest-config',
    'jest-runtime',
    '@jest/reporters',
    'rimraf',
    'test-exclude',
  ]) {
    const packagePath = require.resolve(`${consumer}/package.json`);
    const fromConsumer = createRequire(packagePath);
    assert.equal(
      fromConsumer('glob'),
      glob,
      `${consumer} bypassed glob-compat`,
    );
  }
});

test('all three lockfiles resolve only patched glob releases', () => {
  const roots = [
    ['package-lock.json', 'root'],
    ['.github/tools/eslint-formatter/package-lock.json', 'formatter'],
    ['.github/tools/license-checker/package-lock.json', 'license checker'],
  ];
  for (const [lockPath, label] of roots) {
    const entries = resolvedGlobEntries(lockAt(lockPath));
    for (const [location, entry] of entries) {
      assert.ok(
        semver.gte(entry.version, '14.0.6'),
        `${label} retains vulnerable glob at ${location}: ${entry.version}`,
      );
    }
  }

  const root = lockAt('package-lock.json');
  assert.deepEqual(root.packages['node_modules/glob'], {
    resolved: 'vendor/glob-compat',
    link: true,
  });
  assert.equal(root.packages['node_modules/glob-modern'].name, 'glob');
  assert.equal(
    root.packages['vendor/glob-compat']?.name,
    '@concordvoice/glob-compat',
  );
  assert.ok(
    semver.gte(root.packages['node_modules/glob-modern']?.version, '14.0.6'),
  );

  const formatter = resolvedGlobEntries(
    lockAt('.github/tools/eslint-formatter/package-lock.json'),
  );
  assert.equal(
    formatter.length,
    0,
    'formatter should be glob-free via flat-cache 4',
  );

  const license = lockAt('.github/tools/license-checker/package-lock.json');
  assert.ok(
    semver.gte(license.packages['node_modules/glob']?.version, '14.0.6'),
    'license checker must resolve its direct patched glob',
  );
});

test('test-exclude preserves synchronous and callback glob behaviour', async () => {
  await withFixture(async root => {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(
      path.join(root, 'src', 'covered.js'),
      'module.exports = 1;',
    );
    fs.writeFileSync(
      path.join(root, 'src', 'covered.test.js'),
      'module.exports = 2;',
    );
    const TestExclude = require('test-exclude');
    const exclude = new TestExclude({
      cwd: root,
      extension: ['.js'],
      exclude: ['**/*.test.js'],
    });
    assert.deepEqual(exclude.globSync(), ['src/covered.js']);
    assert.deepEqual(await exclude.glob(), ['src/covered.js']);
  });
});

test('absolute ignores remain effective in a directory with literal braces', async () => {
  await withFixture(async root => {
    const cwd = path.join(root, 'suite-{unit}');
    fs.mkdirSync(cwd);
    const omitted = path.join(cwd, 'omitted.js');
    fs.writeFileSync(omitted, '');
    fs.writeFileSync(path.join(cwd, 'chosen.js'), '');
    const options = { cwd, ignore: [omitted.split(path.sep).join('/')] };
    assert.deepEqual(glob.sync('*.js', options), ['chosen.js']);
    assert.deepEqual(await promisify(glob)('*.js', options), ['chosen.js']);
  });
});

test('rimraf keeps brace patterns and hasMagic for the legacy callable API', async () => {
  await withFixture(async root => {
    const rimraf = require('rimraf');
    for (const name of ['one', 'two']) {
      fs.writeFileSync(path.join(root, `remove-${name}.tmp`), name);
    }
    assert.equal(glob.hasMagic('remove-{one,two}.tmp'), true);
    await promisify(rimraf)(path.join(root, 'remove-{one,two}.tmp'));
    for (const name of ['one', 'two']) {
      assert.equal(fs.existsSync(path.join(root, `remove-${name}.tmp`)), false);
    }
  });
});

test('readme discovery options preserve nocase, mark and invalid-cwd errors', async () => {
  await withFixture(async root => {
    fs.writeFileSync(path.join(root, 'README.MD'), 'fixture');
    fs.mkdirSync(path.join(root, 'docs'));
    const callbackGlob = promisify(glob);
    assert.deepEqual(
      await callbackGlob('{README,README.*}', {
        cwd: root,
        nocase: true,
        mark: true,
      }),
      ['README.MD'],
    );
    assert.deepEqual(glob.sync('docs', { cwd: root, mark: true }), ['docs/']);

    const file = path.join(root, 'not-a-directory');
    fs.writeFileSync(file, 'fixture');
    await assert.rejects(
      callbackGlob('**', { cwd: file }),
      error => error?.code === 'ENOTDIR',
    );
    assert.throws(() => glob.sync('**', { cwd: file }), {
      code: 'ENOTDIR',
    });
  });
});
