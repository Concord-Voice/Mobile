// Byte helpers for the account-key authority contract (design of record §2.3).
// Runtime-neutral: no Buffer, TextEncoder, btoa, or atob (Hermes-safe). Base64 is
// the strict RFC 4648 §3.5 form plus the EN5 rule that a value must re-encode
// to the identical string.

import { utf8Encode } from '../utils/utf8';
import { Malformed } from './errors';

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.codePointAt(i) ?? 0] = i;
}

export const utf8 = (s: string): Uint8Array => utf8Encode(s);

export function b64e(b: Uint8Array): string {
  const parts: string[] = [];
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    parts.push(
      B64_CHARS[(n >>> 18) & 63],
      B64_CHARS[(n >>> 12) & 63],
      B64_CHARS[(n >>> 6) & 63],
      B64_CHARS[n & 63],
    );
  }
  const rem = b.length - i;
  if (rem === 1) {
    const n = b[i] << 16;
    parts.push(B64_CHARS[(n >>> 18) & 63], B64_CHARS[(n >>> 12) & 63], '==');
  } else if (rem === 2) {
    const n = (b[i] << 16) | (b[i + 1] << 8);
    parts.push(
      B64_CHARS[(n >>> 18) & 63],
      B64_CHARS[(n >>> 12) & 63],
      B64_CHARS[(n >>> 6) & 63],
      '=',
    );
  }
  return parts.join('');
}

function b64PadLength(s: string): number {
  if (s.endsWith('==')) return 2;
  if (s.endsWith('=')) return 1;
  return 0;
}

function decodeB64Quad(s: string, i: number): [number, number, number, number, number, number] {
  const c0 = B64_LOOKUP[s.codePointAt(i) ?? 0];
  const c1 = B64_LOOKUP[s.codePointAt(i + 1) ?? 0];
  const ch2 = s.codePointAt(i + 2) ?? 61;
  const ch3 = s.codePointAt(i + 3) ?? 61;
  const c2 = ch2 === 61 ? 0 : B64_LOOKUP[ch2];
  const c3 = ch3 === 61 ? 0 : B64_LOOKUP[ch3];
  if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) throw new Malformed('base64 form');
  return [c0, c1, c2, c3, ch2, ch3];
}

export function b64d(s: string): Uint8Array {
  if (!B64_RE.test(s)) throw new Malformed('base64 form');
  if (s.length === 0) return new Uint8Array(0);
  const pad = b64PadLength(s);
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const [c0, c1, c2, c3, ch2, ch3] = decodeB64Quad(s, i);
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[o++] = (n >>> 16) & 0xff;
    if (ch2 !== 61) out[o++] = (n >>> 8) & 0xff;
    if (ch3 !== 61) out[o++] = n & 0xff;
  }
  if (b64e(out) !== s) throw new Malformed('base64 canonical');
  return out;
}

/** Early-exit compare: public data only, never secrets or MACs. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export function concat(...parts: ArrayLike<number>[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Code-unit order, the order of the reference's `<` comparisons. */
export function cmp(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function fromHex(h: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})*$/.test(h)) throw new Malformed('hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** Web Crypto wants a BufferSource backed by an ArrayBuffer; copy views onto one. */
export const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer;
