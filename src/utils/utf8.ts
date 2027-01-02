/* eslint-disable no-bitwise -- UTF-8 byte-level bit manipulation */
/**
 * Pure-TS strict UTF-8 encoder/decoder/byte-length helpers.
 * Works identically in Node/Jest and React Native Hermes without relying on
 * browser TextEncoder / TextDecoder globals.
 */

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function surrogatePairByteLength(value: string, index: number): number {
  const next =
    index + 1 < value.length ? (value.codePointAt(index + 1) ?? 0) : 0;
  if (isLowSurrogate(next)) {
    return 4;
  }
  throw new Error('Invalid UTF-16: lone high surrogate');
}

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (isHighSurrogate(code)) {
      bytes += surrogatePairByteLength(value, i);
      i += 1;
    } else if (isLowSurrogate(code)) {
      throw new Error('Invalid UTF-16: lone low surrogate');
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function utf8Encode(value: string): Uint8Array {
  const out = new Uint8Array(utf8ByteLength(value));
  let offset = 0;
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i);
    if (code < 0x80) {
      out[offset++] = code;
    } else if (code < 0x800) {
      out[offset++] = 0xc0 | (code >> 6);
      out[offset++] = 0x80 | (code & 0x3f);
    } else if (isHighSurrogate(code)) {
      const next = value.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      out[offset++] = 0xf0 | (code >> 18);
      out[offset++] = 0x80 | ((code >> 12) & 0x3f);
      out[offset++] = 0x80 | ((code >> 6) & 0x3f);
      out[offset++] = 0x80 | (code & 0x3f);
    } else {
      out[offset++] = 0xe0 | (code >> 12);
      out[offset++] = 0x80 | ((code >> 6) & 0x3f);
      out[offset++] = 0x80 | (code & 0x3f);
    }
  }
  return out;
}

function readContinuation(bytes: Uint8Array, index: number): number {
  const b = bytes[index];
  if ((b & 0xc0) !== 0x80) {
    throw new Error('Invalid UTF-8: bad continuation byte');
  }
  return b & 0x3f;
}

function decode2Byte(b0: number, bytes: Uint8Array, i: number): string {
  if (i >= bytes.length) {
    throw new Error('Invalid UTF-8: truncated sequence');
  }
  const code = ((b0 & 0x1f) << 6) | readContinuation(bytes, i);
  if (code < 0x80) {
    throw new Error('Invalid UTF-8: overlong encoding');
  }
  return String.fromCodePoint(code);
}

function decode3Byte(b0: number, bytes: Uint8Array, i: number): string {
  if (i + 1 >= bytes.length) {
    throw new Error('Invalid UTF-8: truncated sequence');
  }
  const b1 = readContinuation(bytes, i);
  const b2 = readContinuation(bytes, i + 1);
  const code = ((b0 & 0x0f) << 12) | (b1 << 6) | b2;
  if (code < 0x800) {
    throw new Error('Invalid UTF-8: overlong encoding');
  }
  if (code >= 0xd800 && code <= 0xdfff) {
    throw new Error('Invalid UTF-8: surrogate code point');
  }
  return String.fromCodePoint(code);
}

function decode4Byte(b0: number, bytes: Uint8Array, i: number): string {
  if (i + 2 >= bytes.length) {
    throw new Error('Invalid UTF-8: truncated sequence');
  }
  const b1 = readContinuation(bytes, i);
  const b2 = readContinuation(bytes, i + 1);
  const b3 = readContinuation(bytes, i + 2);
  const code = ((b0 & 0x07) << 18) | (b1 << 12) | (b2 << 6) | b3;
  if (code < 0x10000 || code > 0x10ffff) {
    throw new Error('Invalid UTF-8: out-of-range code point');
  }
  return String.fromCodePoint(code);
}

export function utf8Decode(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      result += String.fromCodePoint(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      result += decode2Byte(b0, bytes, i);
      i += 1;
    } else if ((b0 & 0xf0) === 0xe0) {
      result += decode3Byte(b0, bytes, i);
      i += 2;
    } else if ((b0 & 0xf8) === 0xf0) {
      result += decode4Byte(b0, bytes, i);
      i += 3;
    } else {
      throw new Error('Invalid UTF-8: unexpected leading byte');
    }
  }
  return result;
}

/** Length, smallest code point and first bits of the sequence that `b0` starts. */
function leadByte(b0: number): [length: number, min: number, bits: number] {
  if (b0 >= 0xf0) return [4, 0x10000, b0 & 0x0f];
  if (b0 >= 0xe0) return [3, 0x800, b0 & 0x0f];
  if (b0 >= 0xc0) return [2, 0x80, b0 & 0x1f];
  return [1, 0, b0 >= 0x80 ? -1 : b0];
}

/** Like `utf8Decode`, but bad bytes become U+FFFD, for text from other people's sites. */
export function utf8DecodeLossy(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  while (i < bytes.length) {
    const [length, min, bits] = leadByte(bytes[i]);
    let code = bits;
    for (let k = 1; k < length && code >= 0; k += 1) {
      const b = bytes[i + k];
      code = (b & 0xc0) === 0x80 ? (code << 6) | (b & 0x3f) : -1;
    }
    const valid =
      code >= min && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    result += valid ? String.fromCodePoint(code) : '\ufffd';
    i += valid ? length : 1;
  }
  return result;
}
