/* eslint-env jest */
// index.js installs the same URL on the device. Node's own would hide its differences.
require('react-native-url-polyfill/auto');
// Native safe-area module is absent under Jest; use the package's own mock (zero insets).
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

// Lightweight react-native-svg mock so Lucide vector icons render cleanly under Jest.
jest.mock('react-native-svg', () => {
  const React = require('react');
  const host = name => props =>
    React.createElement(name, props, props.children);
  return {
    __esModule: true,
    default: host('Svg'),
    Svg: host('Svg'),
    Path: host('Path'),
    Circle: host('Circle'),
    Line: host('Line'),
    Polyline: host('Polyline'),
    Polygon: host('Polygon'),
    Rect: host('Rect'),
    G: host('G'),
  };
});
