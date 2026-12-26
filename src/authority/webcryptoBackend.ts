import type { AuthorityCryptoBackend } from './backend';
import { buf, equalBytes } from './bytes';

// Minimal structural WebCrypto types so RN's DOM-free tsconfig compiles cleanly.
interface MinimalCryptoKey {
  readonly algorithm: {
    readonly name?: string;
    readonly modulusLength?: number;
    readonly publicExponent?: Uint8Array;
  };
}
interface MinimalSubtleCrypto {
  digest(alg: string, data: ArrayBuffer): Promise<ArrayBuffer>;
  importKey(
    format: string,
    keyData: ArrayBuffer,
    alg: Record<string, unknown>,
    extractable: boolean,
    usages: string[],
  ): Promise<MinimalCryptoKey>;
  exportKey(format: string, key: MinimalCryptoKey): Promise<ArrayBuffer>;
  verify(
    alg: Record<string, unknown>,
    key: MinimalCryptoKey,
    sig: ArrayBuffer,
    data: ArrayBuffer,
  ): Promise<boolean>;
}

function subtle(): MinimalSubtleCrypto {
  const c = (globalThis as unknown as { crypto?: { subtle?: MinimalSubtleCrypto } })
    .crypto;
  if (!c?.subtle) {
    throw new Error('WebCrypto subtle API is unavailable in this runtime');
  }
  return c.subtle;
}

async function importP384Point(b: Uint8Array): Promise<MinimalCryptoKey> {
  if (b.length !== 97 || b[0] !== 0x04) {
    throw new Error('point_prefix');
  }
  return subtle().importKey(
    'raw',
    buf(b),
    { name: 'ECDSA', namedCurve: 'P-384' },
    true,
    ['verify'],
  );
}

/**
 * WebCrypto backend used in Node/Jest to verify 100% of Desktop's 573 parity vectors.
 */
export const webCryptoAuthorityBackend: AuthorityCryptoBackend = {
  async sha384(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await subtle().digest('SHA-384', buf(data)));
  },
  async sha512(data: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await subtle().digest('SHA-512', buf(data)));
  },
  async checkEkSpki(spki550: Uint8Array): Promise<boolean> {
    if (spki550.length !== 550) return false;
    try {
      const key = await subtle().importKey(
        'spki',
        buf(spki550),
        { name: 'RSA-OAEP', hash: 'SHA-256' },
        true,
        ['encrypt'],
      );
      const alg = key.algorithm;
      if (alg.modulusLength !== 4096) return false;
      if (
        !alg.publicExponent ||
        !equalBytes(alg.publicExponent, new Uint8Array([1, 0, 1]))
      ) {
        return false;
      }
      return equalBytes(
        new Uint8Array(await subtle().exportKey('spki', key)),
        spki550,
      );
    } catch {
      return false;
    }
  },
  async verifyP384(
    point97: Uint8Array,
    msg: Uint8Array,
    sig96: Uint8Array,
  ): Promise<boolean> {
    if (point97.length !== 97 || point97[0] !== 0x04 || sig96.length !== 96) {
      return false;
    }
    try {
      const key = await importP384Point(point97);
      return await subtle().verify(
        { name: 'ECDSA', hash: 'SHA-384' },
        key,
        buf(sig96),
        buf(msg),
      );
    } catch {
      return false;
    }
  },
  async verifyLegacyPSS(
    spki550: Uint8Array,
    msg: Uint8Array,
    sig512: Uint8Array,
  ): Promise<boolean> {
    if (!(await this.checkEkSpki(spki550)) || sig512.length !== 512) return false;
    try {
      const key = await subtle().importKey(
        'spki',
        buf(spki550),
        { name: 'RSA-PSS', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      return await subtle().verify(
        { name: 'RSA-PSS', saltLength: 32 },
        key,
        buf(sig512),
        buf(msg),
      );
    } catch {
      return false;
    }
  },
  async tlsPin(point97: Uint8Array): Promise<Uint8Array> {
    const key = await importP384Point(point97);
    const spki = new Uint8Array(await subtle().exportKey('spki', key));
    return new Uint8Array(await subtle().digest('SHA-384', buf(spki)));
  },
};
