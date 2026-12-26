/**
 * Injectable crypto backend for Account-Key Authority v1.
 * Production (Hermes iOS/Android) uses native Swift/Kotlin primitives via ConcordCryptoModule;
 * Node/Jest parity vector tests use webCryptoAuthorityBackend.
 */
export interface AuthorityCryptoBackend {
  sha384(data: Uint8Array): Promise<Uint8Array>;
  sha512(data: Uint8Array): Promise<Uint8Array>;
  verifyP384(
    point97: Uint8Array,
    msg: Uint8Array,
    sig96: Uint8Array,
  ): Promise<boolean>;
  verifyLegacyPSS(
    spki550: Uint8Array,
    msg: Uint8Array,
    sig512: Uint8Array,
  ): Promise<boolean>;
  checkEkSpki(spki550: Uint8Array): Promise<boolean>;
  tlsPin(point97: Uint8Array): Promise<Uint8Array>;
}

let activeBackend: AuthorityCryptoBackend | null = null;

export function setAuthorityCryptoBackend(
  backend: AuthorityCryptoBackend | null,
): void {
  activeBackend = backend;
}

export function getAuthorityCryptoBackend(): AuthorityCryptoBackend {
  if (activeBackend) return activeBackend;
  throw new Error(
    'AuthorityCryptoBackend not configured. Call setAuthorityCryptoBackend() before invoking authority primitives.',
  );
}
