import {
  p384TlsPin,
  sha384Base64,
  sha512Base64,
  validateRsa4096EkSpki,
  verifyP384Signature,
  verifyRsaPssSha256,
} from '../ConcordCrypto';
import type { AuthorityCryptoBackend } from './backend';
import { b64d, b64e } from './bytes';

/**
 * Production RN/Hermes backend backed by native Swift/Kotlin ConcordAuthorityCrypto.
 * Zero usage of globalThis.crypto, Buffer, TextEncoder, btoa, or atob.
 */
export const nativeAuthorityBackend: AuthorityCryptoBackend = {
  async sha384(data: Uint8Array): Promise<Uint8Array> {
    return b64d(await sha384Base64(b64e(data)));
  },
  async sha512(data: Uint8Array): Promise<Uint8Array> {
    return b64d(await sha512Base64(b64e(data)));
  },
  async verifyP384(
    point97: Uint8Array,
    msg: Uint8Array,
    sig96: Uint8Array,
  ): Promise<boolean> {
    if (point97.length !== 97 || point97[0] !== 0x04 || sig96.length !== 96) {
      return false;
    }
    return verifyP384Signature(b64e(point97), b64e(msg), b64e(sig96));
  },
  async verifyLegacyPSS(
    spki550: Uint8Array,
    msg: Uint8Array,
    sig512: Uint8Array,
  ): Promise<boolean> {
    if (spki550.length !== 550 || sig512.length !== 512) return false;
    return verifyRsaPssSha256(b64e(spki550), b64e(msg), b64e(sig512));
  },
  async checkEkSpki(spki550: Uint8Array): Promise<boolean> {
    if (spki550.length !== 550) return false;
    return validateRsa4096EkSpki(b64e(spki550));
  },
  async tlsPin(point97: Uint8Array): Promise<Uint8Array> {
    return b64d(await p384TlsPin(b64e(point97)));
  },
};
