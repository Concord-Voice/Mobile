/**
 * Capability-gated native SSO bridge interface (Google & Sign in with Apple).
 *
 * Returns `false` cleanly until native entitlements, mobile OAuth client IDs,
 * and server-side mobile redirect URI support land.
 */
import { NativeModules } from 'react-native';

export type SsoProvider = 'google' | 'apple';

export interface SsoSignInResult {
  readonly idToken: string;
  readonly state: string;
  readonly appleUserData?: string;
}

interface NativeSsoModule {
  isSupported?(provider: SsoProvider): boolean;
  signIn?(
    provider: SsoProvider,
    serverBase: string,
    nonce: string,
  ): Promise<SsoSignInResult>;
}

function getNativeSso(): NativeSsoModule | null {
  const mod = (NativeModules as { ConcordSsoModule?: NativeSsoModule })
    .ConcordSsoModule;
  return mod ?? null;
}

export function isSsoSupported(provider: SsoProvider): boolean {
  const mod = getNativeSso();
  if (!mod || typeof mod.isSupported !== 'function') {
    return false;
  }
  return mod.isSupported(provider) === true;
}

export async function startNativeSso(
  provider: SsoProvider,
  serverBase: string,
  nonce: string,
): Promise<SsoSignInResult> {
  const mod = getNativeSso();
  if (!mod || typeof mod.signIn !== 'function' || !isSsoSupported(provider)) {
    throw new Error('SSO is not yet available in this build.');
  }
  return mod.signIn(provider, serverBase, nonce);
}
