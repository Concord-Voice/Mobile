import { NativeModules } from 'react-native';

/**
 * Mobile client attestation bridge: Apple App Attest on iOS (ADR-0010 D17) and
 * optional reflection-backed Play Integrity on Android.
 */
export type AttestPlatform = 'ios' | 'android';

export type AttestReason =
  | 'supported'
  | 'unsupported_hardware'
  | 'play_services_unavailable'
  | 'sdk_not_linked'
  | 'unconfigured';

export type Attester = {
  info(): Promise<AttestInfo>;
  /** Makes a new key and remembers it, replacing any previous one (iOS). */
  generateKey(): Promise<string>;
  forgetKey(): Promise<void>;
  attestKey(keyId: string, challengeBase64: string): Promise<string>;
  generateAssertion(keyId: string, challengeBase64: string): Promise<string>;
  /** Requests a version-bound Play Integrity token (Android, when supported). */
  requestIntegrityToken?(
    challengeBase64: string,
    cloudProjectNumber?: string,
  ): Promise<string>;
};

export type AttestInfo = {
  supported: boolean;
  platform?: AttestPlatform;
  /** Client-reported "1.0.0(5)"; the server uses it for revocation only. */
  version: string;
  keyId: string | null;
  reason?: string;
};

/** Native rejection when Apple no longer accepts the stored key. */
export const INVALID_KEY = 'E_CONCORD_ATTEST_INVALIDKEY';

type NativeAttest = {
  info(): Promise<unknown>;
  generateKey(): Promise<unknown>;
  forgetKey(): Promise<unknown>;
  attestKey(keyId: string, challengeBase64: string): Promise<unknown>;
  generateAssertion(keyId: string, challengeBase64: string): Promise<unknown>;
  requestIntegrityToken?(
    challengeBase64: string,
    cloudProjectNumber?: string,
  ): Promise<unknown>;
};

const BASE64 =
  /^(?=.)(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function base64(value: unknown): string {
  if (typeof value !== 'string' || !BASE64.test(value)) {
    throw new Error('Invalid native attest output');
  }
  return value;
}

export function wrapAttester(module: NativeAttest): Attester {
  const attester: Attester = {
    async info() {
      const value = await module.info();
      const r = (value ?? {}) as Record<string, unknown>;
      if (typeof r.supported !== 'boolean' || typeof r.version !== 'string') {
        throw new TypeError('Invalid native attest output');
      }
      const info: AttestInfo = {
        supported: r.supported,
        version: r.version,
        keyId: r.keyId == null ? null : base64(r.keyId),
      };
      if (r.platform === 'ios' || r.platform === 'android') {
        info.platform = r.platform;
      }
      if (typeof r.reason === 'string') {
        info.reason = r.reason;
      }
      return info;
    },
    async generateKey() {
      return base64(await module.generateKey());
    },
    async forgetKey() {
      await module.forgetKey();
    },
    async attestKey(keyId, challenge) {
      return base64(await module.attestKey(keyId, challenge));
    },
    async generateAssertion(keyId, challenge) {
      return base64(await module.generateAssertion(keyId, challenge));
    },
  };
  if (typeof module.requestIntegrityToken === 'function') {
    attester.requestIntegrityToken = async (challengeBase64, cloudProjectNumber) => {
      const token = await module.requestIntegrityToken?.(
        challengeBase64,
        cloudProjectNumber,
      );
      if (typeof token !== 'string' || token.length === 0) {
        throw new Error('Invalid native attest output');
      }
      return token;
    };
  }
  return attester;
}

/** The native attester, or null where the module is absent (tests). */
export function nativeAttester(): Attester | null {
  const module = (NativeModules as { ConcordAttestModule?: NativeAttest })
    .ConcordAttestModule;
  return module ? wrapAttester(module) : null;
}
