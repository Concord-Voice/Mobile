module.exports = {
  root: true,
  extends: '@react-native',
  overrides: [
    {
      files: ['scripts/native-runtime-probe/*.mjs'],
      env: { node: true },
      parserOptions: { ecmaVersion: 2022 },
    },
    {
      files: ['src/authority/**/*.ts'],
      rules: {
        'no-bitwise': 'off',
        '@typescript-eslint/no-shadow': 'off',
      },
    },
  ],
};
