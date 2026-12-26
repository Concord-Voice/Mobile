/**
 * Tests for session app-lock lifecycle:
 * - lockSessionKeys() sets locked=true, clears E2EE keys, nulls handles, calls releaseAll()
 * - reunlockWithBiometrics() re-hydrates handles and unlocks security store
 * - reunlockWithPassword() re-derives handles from closure-only activeLoginKeys and clears on signOut
 */
jest.mock('../ConcordCrypto', () => ({
  clearAttachments: jest.fn(async () => undefined),
  createIdentityWithPreferences: jest.fn(),
  createSessionBindingKey: jest.fn(async () => ({
    keyId: 'bind-1',
    jwkThumbprint: 'thumb',
  })),
  deleteAllSessionBindingKeys: jest.fn(async () => undefined),
  deleteIdentity: jest.fn(async () => undefined),
  deleteSession: jest.fn(async () => undefined),
  deleteSessionBindingKey: jest.fn(async () => undefined),
  loadIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: 'bio-id-handle',
    preferencesKeyHandle: 'bio-prefs-handle',
    publicKeySpkiBase64: 'spki',
  })),
  loadSession: jest.fn(async () => null),
  nativeErrorCode: () => null,
  persistIdentityWithPreferences: jest.fn(async () => undefined),
  randomId: jest.fn(async () => 'machine-1'),
  releaseAll: jest.fn(async () => undefined),
  releaseKey: jest.fn(async () => undefined),
  rewrapIdentityWithPassword: jest.fn(),
  saveSession: jest.fn(async () => undefined),
  signSessionRefreshProof: jest.fn(async () => 'proof'),
  unlockIdentityWithPreferences: jest.fn(async () => ({
    privateKeyHandle: 'pwd-id-handle',
    preferencesKeyHandle: 'pwd-prefs-handle',
    publicKeySpkiBase64: 'spki',
  })),
}));

jest.mock('../e2ee/e2eeService', () => ({
  e2eeService: {
    initialize: jest.fn(),
    clearKeys: jest.fn(),
  },
}));

jest.mock('../ConcordAttest', () => ({
  nativeAttester: () => null,
}));

jest.mock('../ConcordSecurity', () => ({
  DEFAULT_SECURITY_PREFS: {
    appLockEnabled: false,
    inactivityTimeoutSec: 300,
    privacyScreenEnabled: true,
  },
  getSecurityPrefs: jest.fn(async () => ({
    appLockEnabled: false,
    inactivityTimeoutSec: 300,
    privacyScreenEnabled: true,
  })),
  setSecurityPrefs: jest.fn(async () => undefined),
}));

import * as ConcordCrypto from '../ConcordCrypto';
import type { ConcordApi, LoginKeys } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import { createSessionStore } from '../state/session';
import { useSecurityStore } from '../stores/securityStore';

const mockedCrypto = jest.mocked(ConcordCrypto);
const mockedE2ee = jest.mocked(e2eeService);

function makeFakeApi(): ConcordApi {
  const loginKeys: LoginKeys = {
    wrappedPrivateKey: 'wrap-b64',
    keyDerivationSalt: 'salt-b64',
    keyDerivationAlg: 'argon2id',
  };
  return {
    userId: 'user-1',
    wsReconnect: { retire: jest.fn() },
    onExpired: undefined,
    onTokenRefreshed: undefined,
    login: jest.fn(async () => ({ kind: 'signed_in' as const, keys: loginKeys })),
    logout: jest.fn(async () => undefined),
    saved: jest.fn(() => ({
      accessToken: 'a1',
      refreshToken: 'r1',
      sessionId: 's1',
      userId: 'user-1',
    })),
    restore: jest.fn(),
    attest: jest.fn(async () => undefined),
    ensureAttested: jest.fn(async () => undefined),
  } as unknown as ConcordApi;
}

describe('session app-lock lifecycle', () => {
  beforeEach(() => {
    useSecurityStore.getState().resetLockState();
    jest.clearAllMocks();
  });

  it('locks keys, re-unlocks with biometrics, re-unlocks with password, and clears on signOut', async () => {
    const fakeApi = makeFakeApi();
    const store = createSessionStore(() => fakeApi);

    await store.getState().signIn('https://api.example.test', 'a@b.c', 'secret');
    expect(store.getState().stage.kind).toBe('signed_in');

    // Lock clears JS handles, calls releaseAll, and sets locked=true.
    await store.getState().lockSessionKeys();
    expect(useSecurityStore.getState().locked).toBe(true);
    expect(store.getState().identity).toBeNull();
    expect(store.getState().preferencesKeyHandle).toBeNull();
    expect(mockedE2ee.clearKeys).toHaveBeenCalled();
    expect(mockedCrypto.releaseAll).toHaveBeenCalled();
    expect(mockedCrypto.clearAttachments).toHaveBeenCalled();

    // Biometric re-unlock restores handles and clears lock state.
    const bioOk = await store.getState().reunlockWithBiometrics();
    expect(bioOk).toBe(true);
    expect(useSecurityStore.getState().locked).toBe(false);
    expect(store.getState().identity).toBe('bio-id-handle');
    expect(mockedE2ee.initialize).toHaveBeenCalledWith(
      fakeApi,
      'bio-id-handle',
      'bio-prefs-handle',
    );

    // Lock again and re-unlock with password using closure-only activeLoginKeys.
    await store.getState().lockSessionKeys();
    await store.getState().reunlockWithPassword('secret');
    expect(useSecurityStore.getState().locked).toBe(false);
    expect(store.getState().identity).toBe('pwd-id-handle');

    // Wrong password surfaces error and keeps lock active.
    await store.getState().lockSessionKeys();
    mockedCrypto.unlockIdentityWithPreferences.mockRejectedValueOnce(
      new Error('Wrong password'),
    );
    await expect(
      store.getState().reunlockWithPassword('bad'),
    ).rejects.toThrow('Wrong password');
    expect(useSecurityStore.getState().locked).toBe(true);

    // Sign out clears activeLoginKeys and lock state.
    await store.getState().signOut();
    expect(store.getState().stage.kind).toBe('signed_out');
    expect(useSecurityStore.getState().locked).toBe(false);
    await expect(
      store.getState().reunlockWithPassword('secret'),
    ).rejects.toThrow('Password unlock unavailable');
  });
});
