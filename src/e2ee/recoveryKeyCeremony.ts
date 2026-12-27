/**
 * Recovery Key Ceremony & Account Recovery helpers over native ConcordCrypto handles.
 */

import {
  generateRecoveryKey,
  type KeyHandle,
  releaseKey,
  rewrapIdentityWithPassword,
  unwrapKeysWithRecoveryKey,
  wrapKeysWithRecoveryKey,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';

export interface RecoveryKeyUploadBody {
  recovery_wrapped_private_key: string;
  recovery_key_salt: string;
  recovery_wrapped_prefs_key?: string;
  recovery_prefs_key_salt?: string;
}

export interface PreparedRecoveryKey {
  readonly recoveryKey: string;
  readonly body: RecoveryKeyUploadBody;
}

export type CommitRecoveryOutcome = 'created' | 'kept' | 'failed';

export interface RecoveryWrappedData {
  wrappedPrivateKey: string;
  keySalt: string;
  wrappedPrefsKey?: string;
  prefsKeySalt?: string;
}

function releaseBestEffort(handle: KeyHandle | null | undefined): void {
  if (handle) releaseKey(handle).catch(() => {});
}

export async function prepareRecoveryKeyCeremony(
  identityHandle: KeyHandle,
  preferencesHandle: KeyHandle | null,
): Promise<PreparedRecoveryKey> {
  const recoveryKey = await generateRecoveryKey();
  const wrapped = await wrapKeysWithRecoveryKey(
    identityHandle,
    preferencesHandle,
    recoveryKey,
  );
  const body: RecoveryKeyUploadBody = {
    recovery_wrapped_private_key: wrapped.wrappedPrivateKeyBase64,
    recovery_key_salt: wrapped.privateKeySaltBase64,
  };
  if (
    wrapped.wrappedPreferencesKeyBase64 &&
    wrapped.preferencesKeySaltBase64
  ) {
    body.recovery_wrapped_prefs_key = wrapped.wrappedPreferencesKeyBase64;
    body.recovery_prefs_key_salt = wrapped.preferencesKeySaltBase64;
  }
  return { recoveryKey, body };
}

export async function commitRecoveryKey(
  api: ConcordApi,
  prepared: PreparedRecoveryKey,
): Promise<CommitRecoveryOutcome> {
  const res = await api.putRecoveryKey(prepared.body);
  if (res.ok) return 'created';
  // Only a first-store request for additional proof confirms an existing key.
  if (res.stepUpRequired) return 'kept';
  return 'failed';
}

export async function completeAccountRecoveryWithHandle(
  api: ConcordApi,
  recoveryToken: string,
  privateKeyHandle: KeyHandle,
  newPassword: string,
): Promise<void> {
  let newPrefsHandle: KeyHandle | null = null;
  try {
    const rewrapped = await rewrapIdentityWithPassword(
      privateKeyHandle,
      newPassword,
    );
    newPrefsHandle = rewrapped.preferencesKeyHandle;
    await api.recoveryResetPassword({
      recoveryToken,
      newPassword,
      wrappedPrivateKey: rewrapped.wrappedPrivateKeyBase64,
      keyDerivationSalt: rewrapped.keyDerivationSalt,
    });
  } finally {
    releaseBestEffort(newPrefsHandle);
  }
}

export async function recoverAccountWithRecoveryKey(
  api: ConcordApi,
  recoveryToken: string,
  data: RecoveryWrappedData,
  recoveryKeyBase58: string,
  newPassword: string,
): Promise<void> {
  const recovered = await unwrapKeysWithRecoveryKey(
    data.wrappedPrivateKey,
    data.keySalt,
    data.wrappedPrefsKey ?? null,
    data.prefsKeySalt ?? null,
    recoveryKeyBase58,
  );
  try {
    await completeAccountRecoveryWithHandle(
      api,
      recoveryToken,
      recovered.privateKeyHandle,
      newPassword,
    );
  } finally {
    releaseBestEffort(recovered.privateKeyHandle);
    releaseBestEffort(recovered.preferencesKeyHandle);
  }
}
