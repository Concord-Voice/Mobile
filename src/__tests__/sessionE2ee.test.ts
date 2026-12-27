import {
  deleteSession,
  persistIdentityWithPreferences,
  releaseKey,
  unlockIdentityWithPreferences,
  type KeyHandle,
} from '../ConcordCrypto';
import { ConcordApi, type Fetch } from '../core/ConcordApi';
import { createSessionStore } from '../state/session';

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
    ...overrides,
  } as unknown as ConcordApi;
}

describe('session E2EE recovery and legacy key sign-in', () => {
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

  it('keeps a legacy PBKDF2 identity in memory after password unlock without a replacement request', async () => {
    const calls: { url: string; method: string }[] = [];
    const fetchImpl: Fetch = jest.fn(async (input, init) => {
      calls.push({
        url: typeof input === 'string' ? input : String(input),
        method: init?.method ?? 'GET',
      });
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          user: { id: 'user-1', email: 'alice@example.test' },
          access_token: 'tok-1',
          refresh_token: 'ref-1',
          session_id: 'sess-1',
          expires_in: 3600,
          e2ee_keys: {
            wrapped_private_key: 'WRAP==', // pragma: allowlist secret
            key_derivation_salt: 'SALT==',
            key_derivation_alg: 'pbkdf2',
          },
        }),
      } as unknown as Response;
    }) as unknown as Fetch;
    const api = new ConcordApi(
      'https://chat.example.test',
      '00000000-0000-4000-8000-000000000002',
      fetchImpl,
    );
    const useSession = createSessionStore(() => api);
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().signIn('https://chat.example.test', 'alice@example.test', 'pw-12345');
    expect(useSession.getState().stage).toEqual({ kind: 'signed_in', userId: 'user-1' });
    expect(useSession.getState().needsKeyUpgrade).toBe(true);
    expect(useSession.getState().canUnlockWithPassword).toBe(true);
    expect(unlockIdentityWithPreferences).toHaveBeenCalledWith(
      'pw-12345',
      'SALT==',
      'WRAP==',
      'pbkdf2',
    );
    expect(persistIdentityWithPreferences).not.toHaveBeenCalled();
    expect(calls).toEqual([
      { url: 'https://chat.example.test/api/v1/auth/login', method: 'POST' },
    ]);
    expect(calls).not.toContainEqual({
      url: 'https://chat.example.test/api/v1/users/me/keys',
      method: 'PUT',
    });
    expect(useSession.getState().notice).toBe(
      'Use your password to sign in. Biometric unlock is unavailable for this key format.',
    );
  });

  it('rejects a legacy downgrade after observing an Argon2id identity for the account', async () => {
    const api = makeFakeApi({
      login: jest.fn()
        .mockResolvedValueOnce({
          kind: 'signed_in' as const,
          keys: {
            wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
            keyDerivationSalt: 'SALT==',
            keyDerivationAlg: 'argon2id' as const,
          },
        })
        .mockResolvedValueOnce({
          kind: 'signed_in' as const,
          keys: {
            wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
            keyDerivationSalt: 'SALT==',
            keyDerivationAlg: 'pbkdf2' as const,
          },
        }),
    });
    const useSession = createSessionStore(() => api);
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().signIn('https://chat.example.test', 'alice@example.test', 'pw-12345');
    await useSession.getState().signOut();
    await useSession.getState().signIn('https://chat.example.test', 'alice@example.test', 'pw-12345');
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
    expect(useSession.getState().error).toBeTruthy();
  });
});
