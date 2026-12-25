/* eslint-disable no-bitwise -- GF(256) Galois field arithmetic */
/**
 * Shamir's Secret Sharing over GF(256).
 * Ported from Desktop desktop/src/renderer/utils/crypto/shamir.ts.
 *
 * Callers supply a CSPRNG random-byte callback so this module never touches
 * WebCrypto globals directly (preserving Threat Model Objectives #1-#2).
 */

const EXP_TABLE = new Uint8Array(512);
const LOG_TABLE = new Uint8Array(256);

(function initTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP_TABLE[i] = x;
    LOG_TABLE[x] = i;
    x = x ^ (x << 1) ^ (x & 0x80 ? 0x11b : 0);
    x &= 0xff;
  }
  for (let i = 255; i < 512; i++) {
    EXP_TABLE[i] = EXP_TABLE[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) {
    return 0;
  }
  return EXP_TABLE[LOG_TABLE[a] + LOG_TABLE[b]];
}

function gfDiv(a: number, b: number): number {
  if (b === 0) {
    throw new Error('Division by zero in GF(256)');
  }
  if (a === 0) {
    return 0;
  }
  return EXP_TABLE[(LOG_TABLE[a] - LOG_TABLE[b] + 255) % 255];
}

function evaluatePolynomial(coeffs: Uint8Array, x: number): number {
  let result = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    result = gfMul(result, x) ^ coeffs[i];
  }
  return result;
}

export interface SecretShare {
  index: number;
  data: Uint8Array;
}

export function split(
  secret: Uint8Array,
  n: number,
  k: number,
  getRandomBytes: (length: number) => Uint8Array,
): SecretShare[] {
  if (!Number.isInteger(k) || k < 2) {
    throw new Error('Threshold must be at least 2');
  }
  if (!Number.isInteger(n) || n < k) {
    throw new Error('Number of shares must be >= threshold');
  }
  if (n > 255) {
    throw new Error('Maximum 255 shares');
  }

  const shares: SecretShare[] = [];
  for (let i = 0; i < n; i++) {
    shares.push({ index: i + 1, data: new Uint8Array(secret.length) });
  }

  const coeffs = new Uint8Array(k);
  for (let byteIdx = 0; byteIdx < secret.length; byteIdx++) {
    coeffs[0] = secret[byteIdx];
    const randomCoeffs = getRandomBytes(k - 1);
    if (randomCoeffs.length !== k - 1) {
      throw new Error('Random source returned unexpected length');
    }
    coeffs.set(randomCoeffs, 1);

    for (let i = 0; i < n; i++) {
      shares[i].data[byteIdx] = evaluatePolynomial(coeffs, i + 1);
    }
  }
  coeffs.fill(0);

  return shares;
}

function validateShares(shares: SecretShare[]): number {
  if (shares.length < 2) {
    throw new Error('Need at least 2 shares');
  }

  const secretLength = shares[0].data.length;
  const seen = new Set<number>();
  for (const share of shares) {
    if (share.data.length !== secretLength) {
      throw new Error('Share lengths must match');
    }
    if (!Number.isInteger(share.index) || share.index < 1 || share.index > 255) {
      throw new Error('Share index must be in 1..255');
    }
    if (seen.has(share.index)) {
      throw new Error('Duplicate share index');
    }
    seen.add(share.index);
  }
  return secretLength;
}

function lagrangeBasis(shares: SecretShare[], i: number): number {
  const xi = shares[i].index;
  let lagrange = 1;
  for (let j = 0; j < shares.length; j++) {
    if (i === j) {
      continue;
    }
    const xj = shares[j].index;
    lagrange = gfMul(lagrange, gfDiv(xj, xi ^ xj));
  }
  return lagrange;
}

function interpolateByte(shares: SecretShare[], byteIdx: number): number {
  let value = 0;
  for (let i = 0; i < shares.length; i++) {
    value ^= gfMul(shares[i].data[byteIdx], lagrangeBasis(shares, i));
  }
  return value;
}

export function combine(shares: SecretShare[]): Uint8Array {
  const secretLength = validateShares(shares);
  const result = new Uint8Array(secretLength);
  for (let byteIdx = 0; byteIdx < secretLength; byteIdx++) {
    result[byteIdx] = interpolateByte(shares, byteIdx);
  }
  return result;
}
