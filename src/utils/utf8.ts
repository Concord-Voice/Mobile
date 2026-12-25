/**
 * Pure-TS strict UTF-8 encoder/decoder/byte-length helpers.
 * Works identically in Node/Jest and React Native Hermes without relying on
 * browser TextEncoder / TextDecoder globals.
 */

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        throw new Error('Invalid UTF-16: lone high surrogate');
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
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
    } else if (code >= 0xd800 && code <= 0xdbff) {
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

export function utf8Decode(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      result += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0) {
      if (i >= bytes.length) throw new Error('Invalid UTF-8: truncated sequence');
      const b1 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80) throw new Error('Invalid UTF-8: bad continuation byte');
      const code = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
      if (code < 0x80) throw new Error('Invalid UTF-8: overlong encoding');
      result += String.fromCharCode(code);
    } else if ((b0 & 0xf0) === 0xe0) {
      if (i + 1 >= bytes.length) throw new Error('Invalid UTF-8: truncated sequence');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8: bad continuation byte');
      }
      const code = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
      if (code < 0x800) throw new Error('Invalid UTF-8: overlong encoding');
      if (code >= 0xd800 && code <= 0xdfff) throw new Error('Invalid UTF-8: surrogate code point');
      result += String.fromCharCode(code);
    } else if ((b0 & 0xf8) === 0xf0) {
      if (i + 2 >= bytes.length) throw new Error('Invalid UTF-8: truncated sequence');
      const b1 = bytes[i++];
      const b2 = bytes[i++];
      const b3 = bytes[i++];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) {
        throw new Error('Invalid UTF-8: bad continuation byte');
      }
      const code =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      if (code < 0x10000 || code > 0x10ffff) {
        throw new Error('Invalid UTF-8: out-of-range code point');
      }
      const adj = code - 0x10000;
      result += String.fromCharCode(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
    } else {
      throw new Error('Invalid UTF-8: unexpected leading byte');
    }
  }
  return result;
}
