module.exports = {
  preset: '@react-native/jest-preset',
  setupFiles: ['./jest.setup.js'],
  // The preset transforms only react-native itself; react-native-url-polyfill ships as ESM.
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)(/|-url-polyfill/))',
  ],
  // The native runtime probe's runner tests use node:test (`node --test`), not Jest.
  testPathIgnorePatterns: [
    '/node_modules/',
    '/scripts/native-runtime-probe/',
    '/__tests__/support/',
  ],
};
