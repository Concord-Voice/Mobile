import {
  deleteSession,
  persistIdentityWithPreferences,
  releaseKey,
  rewrapIdentityWithPassword,
  type KeyHandle,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import { createSessionStore } from '../state/session';

const ID_HANDLE = 'id-handle-1' as KeyHandle;
const PREFS_HANDLE = 'prefs-handle-1' as KeyHandle;
const NEW_PREFS_HANDLE = 'prefs-handle-2' as KeyHandle;
const RECOVERED_HANDLE = 'recovered-handle-1' as KeyHandle;

jest.mock('../ConcordCrypto', () => ({
  clearAttachments: jest.fn(async () => {}),
  createIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: 'id-handle-1',
    preferencesKeyHandle: 'prefs-handle-1',
    publicKeySpkiBase64: 'PUB==',
    wrappedPrivateKeyBase64: 'WRAP==', // pragma: allowlist secret
    keyDerivationSalt: 'SALT==',
    keyDerivationAlg: 'argon2id',
  })),
  createSessionBindingKey: jest.fn(async () => 'bind-1'),
  deleteAllSessionBindingKeys: jest.fn(async () => {}),
  deleteIdentity: jest.fn(async () => {}),
  deleteSession: jest.fn(async () => {}),
  deleteSessionBindingKey: jest.fn(async () => {}),
  loadIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: 'id-handle-1',
    preferencesKeyHandle: 'prefs-handle-1',
    publicKeySpkiBase64: 'PUB==',
  })),
  loadSession: jest.fn(async () => null),
  nativeErrorCode: (err: unknown) => {
    const code = (err as { code?: unknown } | null)?.code;
    return typeof code === 'string' && code.startsWith('E_CONCORD_CRYPTO')
      ? code
      : null;
  },
  persistIdentityWithPreferences: jest.fn(async () => {}),
  randomId: jest.fn(async () => '00000000-0000-4000-8000-000000000001'),
  releaseAll: jest.fn(async () => {}),
  releaseKey: jest.fn(async () => {}),
  rewrapIdentityWithPassword: jest.fn(async () => ({
    publicKeySpkiBase64: 'PUB==',
    wrappedPrivateKeyBase64: 'REWRAP==', // pragma: allowlist secret
    keyDerivationSalt: 'RESALT==',
    keyDerivationAlg: 'argon2id',
    preferencesKeyHandle: 'prefs-handle-2',
  })),
  saveSession: jest.fn(async () => {}),
  signSessionRefreshProof: jest.fn(async () => 'proof'),
  unlockIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: 'id-handle-1',
    preferencesKeyHandle: 'prefs-handle-1',
    publicKeySpkiBase64: 'PUB==',
  })),
  unwrapKeysWithRecoveryKey: jest.fn(async () => ({
    privateKeyHandle: 'recovered-handle-1',
    preferencesKeyHandle: 'prefs-handle-1',
  })),
}));

jest.mock('../e2ee/e2eeService', () => ({
  e2eeService: {
    initialize: jest.fn(),
    clearKeys: jest.fn(),
    updateHandles: jest.fn(),
  },
}));

function makeFakeApi(overrides: Partial<ConcordApi> = {}) {
  return {
    wsReconnect: { retire: jest.fn() },
    userId: 'user-1',
    sessionId: 'sess-1',
    onExpired: null,
    onRotated: null,
    onTokenRefreshed: null,
    login: jest.fn(async () => ({
      kind: 'signed_in' as const,
      keys: {
        wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
        keyDerivationSalt: 'SALT==',
        keyDerivationAlg: 'argon2id' as const,
      },
    })),
    logout: jest.fn(async () => {}),
    exportSession: jest.fn(() => null),
    recoveryBegin: jest.fn(async () => ({ format: 'token' as const })),
    recoveryVerify: jest.fn(async () => ({
      kind: 'mfa' as const,
      challengeToken: 'mfa-chal-1',
      methods: ['totp'],
    })),
    verifyRecoveryMfa: jest.fn(async () => 'rec-tok-fallback'),
    verifyRecoveryMfaDetailed: jest.fn(async () => ({
      kind: 'verified' as const,
      recoveryToken: 'rec-tok-detailed',
      hasRecoveryKey: true,
      hasTrustedDevices: true,
      recoveryWrappedPrivateKey: 'WRAP_PK', // pragma: allowlist secret
      recoveryKeySalt: 'SALT_PK',
      recoveryWrappedPrefsKey: 'WRAP_PREFS', // pragma: allowlist secret
      recoveryPrefsKeySalt: 'SALT_PREFS',
    })),
    recoveryResetPassword: jest.fn(async () => {}),
    upgradeIdentityKeys: jest.fn(async () => {}),
    ...overrides,
  } as unknown as ConcordApi;
}

describe('session E2EE recovery & legacy key upgrade', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('populates recoveryData and hasTrustedDevices via verifyRecoveryMfaDetailed', async () => {
    const api = makeFakeApi();
    const useSession = createSessionStore(() => api);
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().beginRecovery('https://chat.example.test', 'alice@example.test');
    await useSession.getState().verifyRecovery({ token: 'tok-123' });
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_mfa',
      challengeToken: 'mfa-chal-1',
      methods: ['totp'],
    });

    await useSession.getState().verifyRecoveryMfa('totp', ' 123456 ');
    expect(api.verifyRecoveryMfaDetailed).toHaveBeenCalledWith('mfa-chal-1', 'totp', '123456');
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_reset',
      recoveryToken: 'rec-tok-detailed',
      hasRecoveryKey: true,
      hasTrustedDevices: true,
      recoveryData: {
        wrappedPrivateKey: 'WRAP_PK', // pragma: allowlist secret
        keySalt: 'SALT_PK',
        wrappedPrefsKey: 'WRAP_PREFS', // pragma: allowlist secret
        prefsKeySalt: 'SALT_PREFS',
      },
    });
  });

  it('completeRecoveryWithKey guards missing recoveryData and completes happy path', async () => {
    const api = makeFakeApi();
    const useSession = createSessionStore(() => api);

    // Guard when recoveryData is absent
    useSession.setState({
      api,
      stage: { kind: 'recovery_reset', recoveryToken: 'rec-tok', hasRecoveryKey: false },
    });
    await useSession.getState().completeRecoveryWithKey('base58-key', 'new-password-123');
    expect(useSession.getState().error).toBeTruthy();

    // Happy path
    useSession.setState({
      api,
      error: null,
      stage: {
        kind: 'recovery_reset',
        recoveryToken: 'rec-tok',
        hasRecoveryKey: true,
        recoveryData: {
          wrappedPrivateKey: 'WRAP_PK', // pragma: allowlist secret
          keySalt: 'SALT_PK',
        },
      },
    });
    await useSession.getState().completeRecoveryWithKey('base58-key', 'new-password-123');
    expect(api.recoveryResetPassword).toHaveBeenCalledWith({
      recoveryToken: 'rec-tok',
      newPassword: 'new-password-123',
      wrappedPrivateKey: 'REWRAP==', // pragma: allowlist secret
      keyDerivationSalt: 'RESALT==',
    });
    expect(deleteSession).toHaveBeenCalled();
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
    expect(useSession.getState().notice).toBe('Account recovered. Log in with your new password.');
  });

  it('completeRecoveryWithDeviceHandle guards stage and completes happy path', async () => {
    const api = makeFakeApi();
    const useSession = createSessionStore(() => api);

    // Guard outside recovery_reset
    useSession.setState({ api, stage: { kind: 'signed_out' } });
    await useSession.getState().completeRecoveryWithDeviceHandle(RECOVERED_HANDLE, 'new-pw-123');
    expect(useSession.getState().error).toBeTruthy();

    // Happy path
    useSession.setState({
      api,
      error: null,
      stage: { kind: 'recovery_reset', recoveryToken: 'rec-dev', hasRecoveryKey: false },
    });
    await useSession.getState().completeRecoveryWithDeviceHandle(RECOVERED_HANDLE, 'new-pw-123');
    expect(api.recoveryResetPassword).toHaveBeenCalled();
    expect(releaseKey).toHaveBeenCalledWith(RECOVERED_HANDLE);
    expect(deleteSession).toHaveBeenCalled();
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
    expect(useSession.getState().notice).toBe('Account recovered. Log in with your new password.');
  });

  it('handles legacy PBKDF2 sign-in, upgradeLegacyKeys happy/error paths, and KDF downgrade floor', async () => {
    const pbkdf2Api = makeFakeApi({
      login: jest.fn(async () => ({
        kind: 'signed_in' as const,
        keys: {
          wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
          keyDerivationSalt: 'SALT==',
          keyDerivationAlg: 'pbkdf2' as const,
        },
      })),
    });
    const useSession = createSessionStore(() => pbkdf2Api);
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().signIn('https://chat.example.test', 'alice@example.test', 'pw-12345');
    expect(useSession.getState().stage).toEqual({ kind: 'signed_in', userId: 'user-1' });
    expect(useSession.getState().needsKeyUpgrade).toBe(true);
    expect(persistIdentityWithPreferences).not.toHaveBeenCalled();

    // Error path during upgrade releases newly created prefs handle
    (pbkdf2Api.upgradeIdentityKeys as jest.Mock).mockRejectedValueOnce(new Error('network fail'));
    await useSession.getState().upgradeLegacyKeys('pw-12345', ' 123456 ');
    expect(releaseKey).toHaveBeenCalledWith(NEW_PREFS_HANDLE);
    expect(useSession.getState().needsKeyUpgrade).toBe(true);
    expect(useSession.getState().error).toBeTruthy();

    // Happy path upgrades to Argon2id, updates handles, releases old prefs handle, and persists
    jest.clearAllMocks();
    await useSession.getState().upgradeLegacyKeys('pw-12345', ' 654321 ');
    expect(rewrapIdentityWithPassword).toHaveBeenCalledWith(ID_HANDLE, 'pw-12345');
    expect(pbkdf2Api.upgradeIdentityKeys).toHaveBeenCalledWith({
      publicKey: 'PUB==',
      wrappedPrivateKey: 'REWRAP==', // pragma: allowlist secret
      keyDerivationSalt: 'RESALT==',
      currentPassword: 'pw-12345',
      mfaCode: '654321',
    });
    expect(e2eeService.updateHandles).toHaveBeenCalledWith(ID_HANDLE, NEW_PREFS_HANDLE);
    expect(releaseKey).toHaveBeenCalledWith(PREFS_HANDLE);
    expect(useSession.getState().needsKeyUpgrade).toBe(false);
    expect(useSession.getState().preferencesKeyHandle).toBe(NEW_PREFS_HANDLE);
    expect(useSession.getState().notice).toBe('Encryption key format upgraded to Argon2id.');

    // Subsequent sign-in claiming pbkdf2 for the same account is rejected by KDF floor
    await useSession.getState().signOut();
    jest.clearAllMocks();
    await useSession.getState().signIn('https://chat.example.test', 'alice@example.test', 'pw-12345');
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
    expect(useSession.getState().error).toBeTruthy();
  });
});
