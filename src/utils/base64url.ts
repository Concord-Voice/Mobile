/* eslint-disable no-bitwise -- RFC 4648 base64 bit packing */
/**
 * Pure-TS strict base64 and base64url codecs (RFC 4648).
 * Avoids browser `atob` / `btoa` globals for React Native Hermes portability.
 */
const ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DECODE_TABLE = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) {
  DECODE_TABLE[ALPHABET.charCodeAt(i)] = i;
}

const CANONICAL_BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += ALPHABET[(triple >> 18) & 0x3f];
    out += ALPHABET[(triple >> 12) & 0x3f];
    out += hasB1 ? ALPHABET[(triple >> 6) & 0x3f] : '=';
    out += hasB2 ? ALPHABET[triple & 0x3f] : '=';
  }
  return out;
}

function paddingLength(value: string): number {
  if (value.endsWith('==')) {
    return 2;
  }
  if (value.endsWith('=')) {
    return 1;
  }
  return 0;
}

export function base64ToBytes(value: string): Uint8Array {
  if (!CANONICAL_BASE64.test(value)) {
    throw new Error('Invalid base64');
  }
  if (value.length === 0) {
    return new Uint8Array(0);
  }
  const pad = paddingLength(value);
  const out = new Uint8Array((value.length / 4) * 3 - pad);
  let j = 0;
  for (let i = 0; i < value.length; i += 4) {
    const c0 = DECODE_TABLE[value.charCodeAt(i)];
    const c1 = DECODE_TABLE[value.charCodeAt(i + 1)];
    const c2 = value[i + 2] === '=' ? 0 : DECODE_TABLE[value.charCodeAt(i + 2)];
    const c3 = value[i + 3] === '=' ? 0 : DECODE_TABLE[value.charCodeAt(i + 3)];
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[j++] = (triple >> 16) & 0xff;
    if (value[i + 2] !== '=') {
      out[j++] = (triple >> 8) & 0xff;
    }
    if (value[i + 3] !== '=') {
      out[j++] = triple & 0xff;
    }
  }
  if (bytesToBase64(out) !== value) {
    throw new Error('Non-canonical base64');
  }
  return out;
}

export function base64urlToBuffer(base64url: string): ArrayBuffer {
  if (!/^[A-Za-z0-9_-]*$/.test(base64url)) {
    throw new Error('Invalid base64url');
  }
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const pad =
    base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
  const bytes = base64ToBytes(base64 + pad);
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

export function bufferToBase64url(buffer: ArrayBuffer): string {
  const encoded = bytesToBase64(new Uint8Array(buffer))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const pad = paddingLength(encoded);
  return pad === 0 ? encoded : encoded.slice(0, -pad);
}
