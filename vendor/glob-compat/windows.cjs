'use strict';
const nodePath = require('node:path');

// Glob 7 exposes forward slashes, including directory marks. Only call
// this on Windows so literal backslashes in POSIX filenames are preserved.
module.exports = function windowsMatches(matches, pattern, cwd) {
  const inputRoot = nodePath.win32
    .parse(nodePath.win32.isAbsolute(pattern) ? pattern : cwd)
    .root.replace(/\\/g, '/');
  return matches.map(match => {
    const outputRoot = nodePath.win32.parse(match).root.replace(/\\/g, '/');
    const normalized = match.replace(/\\/g, '/');
    // path-scurry uppercases drive/UNC roots. Retain the caller's spelling,
    // as glob 7 does, without altering case-sensitive path components.
    return outputRoot && outputRoot.toLowerCase() === inputRoot.toLowerCase()
      ? inputRoot + normalized.slice(outputRoot.length)
      : normalized;
  });
};
