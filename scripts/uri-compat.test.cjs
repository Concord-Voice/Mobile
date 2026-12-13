const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const fromEslint = createRequire(require.resolve('eslint'));
const Ajv = fromEslint('ajv');
const fromAjv = createRequire(fromEslint.resolve('ajv'));
const ROOT = path.join(__dirname, '..');

function lockAt(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath)));
}

function resolverEntries(lock) {
  return Object.entries(lock.packages).filter(
    ([location, entry]) =>
      location.endsWith('/node_modules/uri-js') ||
      location === 'node_modules/uri-js' ||
      entry.name === 'uri-js',
  );
}

test('ESLint Ajv resolves uri-js through the fast-uri alias', () => {
  const resolver = fromAjv('uri-js');
  assert.equal(typeof resolver.resolve, 'function');
  assert.equal(fromAjv('uri-js/package.json').name, 'fast-uri');
});

test('root and formatter lockfiles contain no uri-js package identity', () => {
  for (const lockPath of [
    'package-lock.json',
    '.github/tools/eslint-formatter/package-lock.json',
  ]) {
    const entries = resolverEntries(lockAt(lockPath));
    assert.ok(entries.length > 0, `${lockPath} does not record Ajv's resolver`);
    for (const [, entry] of entries) {
      assert.equal(
        entry.name,
        'fast-uri',
        `${lockPath} resolver is not fast-uri`,
      );
    }
  }
});

test('draft-07 resolves local, relative and encoded-fragment references', () => {
  const ajv = new Ajv({ allErrors: true, schemaId: 'auto' });
  ajv.addSchema({
    $id: 'https://schemas.concord.test/common.json',
    definitions: {
      label: { type: 'string', minLength: 1 },
      'space label': { type: 'string', pattern: '^mobile%20safe$' },
      member: {
        type: 'object',
        required: ['label', 'encoded'],
        additionalProperties: false,
        properties: {
          label: { $ref: '#/definitions/label' },
          encoded: { $ref: '#/definitions/space%20label' },
        },
      },
    },
  });
  const validate = ajv.compile({
    $id: 'https://schemas.concord.test/config/root.json',
    type: 'object',
    required: ['member'],
    additionalProperties: false,
    properties: {
      member: { $ref: '../common.json#/definitions/member' },
    },
  });
  assert.equal(
    validate({ member: { label: 'mobile', encoded: 'mobile%20safe' } }),
    true,
  );
  assert.equal(
    validate({ member: { label: '', encoded: 'mobile%20safe' } }),
    false,
  );
  assert.ok(validate.errors?.some(error => error.keyword === 'minLength'));
  assert.equal(
    validate({
      member: { label: 'mobile', encoded: 'mobile safe', unexpected: true },
    }),
    false,
  );
  assert.ok(
    validate.errors?.some(error => error.keyword === 'additionalProperties'),
  );
  assert.ok(validate.errors?.some(error => error.keyword === 'pattern'));
});

test('draft-07 rejects duplicate IDs and invalid ESLint options', async () => {
  const ajv = new Ajv({ schemaId: 'auto' });
  ajv.addSchema({
    $id: 'https://schemas.concord.test/duplicate.json',
    type: 'string',
  });
  assert.throws(
    () =>
      ajv.addSchema({
        $id: 'https://schemas.concord.test/duplicate.json',
        type: 'number',
      }),
    /already exists/,
  );

  const { ESLint } = require('eslint');
  const eslint = new ESLint({
    useEslintrc: false,
    overrideConfig: { rules: { eqeqeq: ['error', 'definitely-invalid'] } },
  });
  await assert.rejects(
    eslint.lintText('const value = 1;'),
    /Configuration.*invalid|Severity/i,
  );
});
