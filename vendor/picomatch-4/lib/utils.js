/*global navigator*/
'use strict';

const {
  REGEX_BACKSLASH,
  REGEX_SPECIAL_CHARS,
  REGEX_SPECIAL_CHARS_GLOBAL
} = require('./constants');

exports.isObject = val => val !== null && typeof val === 'object' && !Array.isArray(val);
exports.hasRegexChars = str => REGEX_SPECIAL_CHARS.test(str);
exports.isRegexChar = str => str.length === 1 && exports.hasRegexChars(str);
exports.escapeRegex = str => str.replace(REGEX_SPECIAL_CHARS_GLOBAL, '\\$1');
exports.toPosixSlashes = str => str.replace(REGEX_BACKSLASH, '/');

exports.isWindows = () => {
  if (typeof navigator !== 'undefined' && navigator.platform) {
    const platform = navigator.platform.toLowerCase();
    return platform === 'win32' || platform === 'windows';
  }

  if (typeof process !== 'undefined' && process.platform) {
    return process.platform === 'win32';
  }

  return false;
};

// Concord patch: same result as upstream's
// str.replace(/(?:\[.*?[^\\]\]|\\(?=.))/g, match => (match === '\\' ? '' : match))
// without its quadratic time on many unclosed `[`. See vendor/picomatch-2/README.md.
exports.removeBackslashes = str => {
  const isEol = ch => ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
  let output = '';
  let unclosedUntil = 0; // no `[` before this index has a closing `]`
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '[' && i >= unclosedUntil) {
      let end = i + 2;
      while (end < str.length && (str[end] !== ']' || str[end - 1] === '\\') && !isEol(str[end - 1])) {
        end++;
      }
      if (str[end] === ']' && str[end - 1] !== '\\') {
        output += str.slice(i, end + 1);
        i = end;
        continue;
      }
      unclosedUntil = end - 1;
    }
    if (str[i] === '\\' && i + 1 < str.length && !isEol(str[i + 1])) continue;
    output += str[i];
  }
  return output;
};

exports.escapeLast = (input, char, lastIdx) => {
  const idx = input.lastIndexOf(char, lastIdx);
  if (idx === -1) return input;
  if (input[idx - 1] === '\\') return exports.escapeLast(input, char, idx - 1);
  return `${input.slice(0, idx)}\\${input.slice(idx)}`;
};

exports.removePrefix = (input, state = {}) => {
  let output = input;
  if (output.startsWith('./')) {
    output = output.slice(2);
    state.prefix = './';
  }
  return output;
};

exports.wrapOutput = (input, state = {}, options = {}) => {
  const prepend = options.contains ? '' : '^';
  const append = options.contains ? '' : '$';

  let output = `${prepend}(?:${input})${append}`;
  if (state.negated === true) {
    output = `(?:^(?!${output}).*$)`;
  }
  return output;
};

exports.basename = (path, { windows } = {}) => {
  const segs = path.split(windows ? /[\\/]/ : '/');
  const last = segs[segs.length - 1];

  if (last === '') {
    return segs[segs.length - 2];
  }

  return last;
};
