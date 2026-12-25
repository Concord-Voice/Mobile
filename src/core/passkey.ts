/**
 * Capability-gated native Passkey / WebAuthn MFA bridge interface
 * (ASAuthorizationController on iOS, CredentialManager on Android).
 *
 * Returns `false` cleanly until associated domains (`webcredentials:`),
 * AASA/assetlinks, and the native passkey module land.
 */
import { NativeModules } from 'react-native';

export interface PasskeyAssertionResult {
  readonly id: string;
  readonly rawId: string;
  readonly type: 'public-key';
  readonly response: {
    readonly authenticatorData: string;
    readonly clientDataJSON: string;
    readonly signature: string;
    readonly userHandle?: string;
  };
}

interface NativePasskeyModule {
  isSupported?(): boolean;
  assert?(optionsJson: string): Promise<PasskeyAssertionResult>;
}

function getNativePasskey(): NativePasskeyModule | null {
  const mod = (NativeModules as { ConcordPasskeyModule?: NativePasskeyModule })
    .ConcordPasskeyModule;
  return mod ?? null;
}

export function isPasskeyMfaSupported(): boolean {
  const mod = getNativePasskey();
  if (!mod || typeof mod.isSupported !== 'function') {
    return false;
  }
  return mod.isSupported() === true;
}

export async function assertPasskeyMfa(
  optionsJson: string,
): Promise<PasskeyAssertionResult> {
  const mod = getNativePasskey();
  if (!mod || typeof mod.assert !== 'function' || !isPasskeyMfaSupported()) {
    throw new Error('Passkey sign-in is not yet available in this build.');
  }
  return mod.assert(optionsJson);
}
