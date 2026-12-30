/**
 * Tests for session app-lock lifecycle:
 * - lockSessionKeys() sets locked=true, clears E2EE keys, nulls handles, calls releaseAll()
 * - reunlockWithBiometrics() re-hydrates handles and unlocks security store
 * - reunlockWithPassword() opens the account key again with the descriptor and wrapped key that only the closure holds
 */
jest.mock(
  '../ConcordCrypto',
  () => jest.requireActual('./support/splitCrypto').native,
);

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

import type { ConcordApi } from '../core/ConcordApi';
import { e2eeService } from '../e2ee/e2eeService';
import { createSessionStore } from '../state/session';
import { useSecurityStore } from '../stores/securityStore';
import { device, live, native } from './support/splitCrypto';
import { splitAccount } from './support/splitServer';

const mockedE2ee = jest.mocked(e2eeService);

describe('session app-lock lifecycle', () => {
  beforeEach(() => {
    useSecurityStore.getState().resetLockState();
    jest.clearAllMocks();
    live.clear();
    device.memory = null;
  });

  it('locks keys, re-unlocks with biometrics, re-unlocks with password, and clears on signOut', async () => {
    const server = splitAccount('a@b.c', 'secret');
    const fakeApi = server.api();
    const store = createSessionStore(() => fakeApi as unknown as ConcordApi);

    await store.getState().signIn('https://api.example.test', 'a@b.c', 'secret');
    expect(store.getState().stage.kind).toBe('signed_in');

    // Lock clears JS handles, calls releaseAll, and sets locked=true.
    await store.getState().lockSessionKeys();
    expect(useSecurityStore.getState().locked).toBe(true);
    expect(store.getState().identity).toBeNull();
    expect(store.getState().preferencesKeyHandle).toBeNull();
    expect(mockedE2ee.clearKeys).toHaveBeenCalled();
    expect(native.releaseAll).toHaveBeenCalled();
    expect(native.clearAttachments).toHaveBeenCalled();

    // Biometric re-unlock restores handles and clears lock state.
    const bioOk = await store.getState().reunlockWithBiometrics();
    expect(bioOk).toBe(true);
    expect(useSecurityStore.getState().locked).toBe(false);
    const bio = store.getState();
    expect(live.get(bio.identity as string)).toBe('saved key');
    expect(mockedE2ee.initialize).toHaveBeenLastCalledWith(
      fakeApi,
      bio.identity,
      bio.preferencesKeyHandle,
    );

    // Lock again and re-unlock with password using what only the closure holds.
    await store.getState().lockSessionKeys();
    await store.getState().reunlockWithPassword('secret');
    expect(useSecurityStore.getState().locked).toBe(false);
    const pwd = store.getState();
    expect(live.get(pwd.identity as string)).toBe(server.accountKey);
    expect([...live.keys()].sort()).toEqual(
      [pwd.identity, pwd.preferencesKeyHandle].sort(),
    );
    // Nothing went to the server for it.
    expect(server.requests).toHaveLength(2);

    // Wrong password surfaces error and keeps lock active.
    await store.getState().lockSessionKeys();
    await expect(
      store.getState().reunlockWithPassword('bad'),
    ).rejects.toBeTruthy();
    expect(live.size).toBe(0);
    expect(useSecurityStore.getState().locked).toBe(true);

    // Sign out forgets the wrapped key and lock state.
    await store.getState().signOut();
    expect(store.getState().stage.kind).toBe('signed_out');
    expect(useSecurityStore.getState().locked).toBe(false);
    await expect(
      store.getState().reunlockWithPassword('secret'),
    ).rejects.toThrow('Password unlock unavailable');
  });
});
