import { NativeModules } from 'react-native';

export type SecurityPrefs = {
  appLockEnabled: boolean;
  inactivityTimeoutSec: number;
  privacyScreenEnabled: boolean;
};

export const DEFAULT_SECURITY_PREFS: SecurityPrefs = {
  appLockEnabled: false,
  inactivityTimeoutSec: 300,
  privacyScreenEnabled: true,
};

type NativeSecurity = {
  getSecurityPrefs?(): Promise<unknown>;
  setSecurityPrefs?(
    appLockEnabled: boolean,
    inactivityTimeoutSec: number,
    privacyScreenEnabled: boolean,
  ): Promise<unknown>;
  authenticateAppLock?(reason: string): Promise<unknown>;
};

function module(): NativeSecurity | null {
  return (
    (NativeModules as { ConcordCryptoModule?: NativeSecurity })
      .ConcordCryptoModule ?? null
  );
}

function validateTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 86_400) {
    throw new Error('Invalid inactivity timeout');
  }
  return value;
}

export async function getSecurityPrefs(): Promise<SecurityPrefs> {
  const mod = module();
  if (!mod || typeof mod.getSecurityPrefs !== 'function') {
    return { ...DEFAULT_SECURITY_PREFS };
  }
  const raw = (await mod.getSecurityPrefs()) as Record<string, unknown> | null;
  if (
    !raw ||
    typeof raw.appLockEnabled !== 'boolean' ||
    typeof raw.inactivityTimeoutSec !== 'number' ||
    typeof raw.privacyScreenEnabled !== 'boolean'
  ) {
    return { ...DEFAULT_SECURITY_PREFS };
  }
  return {
    appLockEnabled: raw.appLockEnabled,
    inactivityTimeoutSec: validateTimeout(raw.inactivityTimeoutSec),
    privacyScreenEnabled: raw.privacyScreenEnabled,
  };
}

export async function setSecurityPrefs(prefs: SecurityPrefs): Promise<void> {
  const timeout = validateTimeout(prefs.inactivityTimeoutSec);
  const mod = module();
  if (!mod || typeof mod.setSecurityPrefs !== 'function') return;
  await mod.setSecurityPrefs(
    Boolean(prefs.appLockEnabled),
    timeout,
    Boolean(prefs.privacyScreenEnabled),
  );
}

export async function authenticateAppLock(reason: string): Promise<void> {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new Error('Authentication reason is required');
  }
  const mod = module();
  if (!mod || typeof mod.authenticateAppLock !== 'function') {
    const err = new Error('App lock unavailable') as Error & { code?: string };
    err.code = 'E_CONCORD_CRYPTO_NOBIOMETRICS';
    throw err;
  }
  await mod.authenticateAppLock(reason);
}
