import { Alert, AppState } from 'react-native';
import {
  canonicalOrigin,
  claimRealm,
  confirmNewAccount,
  forgetServer,
  knowsRealm,
  recallAccount,
  rememberAccount,
  SignInStoppedError,
} from '../e2ee/accountMemory';
import { device, native, nativeError, spkiOf } from './support/splitCrypto';

jest.mock(
  '../ConcordCrypto',
  () => jest.requireActual('./support/splitCrypto').native,
);

const A = 'https://a.test';
const B = 'https://b.test';
const REALM_1 = '0b9f6d0e-5f5c-4a35-9d0c-3f1f4a6f2b11';
const REALM_2 = '1b9f6d0e-5f5c-4a35-9d0c-3f1f4a6f2b11';
const KEY_1 = spkiOf('one');
const KEY_2 = spkiOf('two');

const alert = jest.spyOn(Alert, 'alert');
let choice: 'go' | 'stop' | 'dismiss' = 'stop';

beforeEach(() => {
  jest.clearAllMocks();
  device.memory = null;
  choice = 'stop';
  alert.mockImplementation((_title, _message, buttons, options) => {
    if (choice === 'dismiss') options?.onDismiss?.();
    else buttons?.[choice === 'go' ? 1 : 0].onPress?.();
  });
});

it('spells each address in one way', () => {
  expect(canonicalOrigin('https://A.Test:443')).toBe(A);
  expect(canonicalOrigin('http://localhost:80')).toBe('http://localhost');
  expect(canonicalOrigin('https://a.test:8443')).toBe('https://a.test:8443');
  expect(canonicalOrigin('https://a.test:80')).toBe('https://a.test:80');
});

describe('the identity of a server', () => {
  it('is stored without a question on a new device, and then expected', async () => {
    await claimRealm(A, REALM_1, null);
    await claimRealm('https://A.test:443', REALM_1, null);
    expect(alert).not.toHaveBeenCalled();
    expect(native.saveAccountMemory).toHaveBeenCalledTimes(1);
    expect(await knowsRealm(A)).toBe(true);
    expect(await knowsRealm(B)).toBe(false);
  });

  it('counts the keys of an address whose server is not known yet', async () => {
    await rememberAccount(A, ['me'], KEY_1, false);
    choice = 'go';
    await claimRealm(B, REALM_1, null);
    expect(alert.mock.calls[0][1]).toContain(A);
    expect(await recallAccount(B, ['me'])).toEqual({
      split: false,
      publicKeys: [],
      serverKeys: [KEY_1],
    });
    // Another server, once it is known, no longer counts.
    await claimRealm(A, REALM_2, null);
    expect((await recallAccount(B, ['me'])).serverKeys).toEqual([]);
  });

  it('names the other server when the new identity is one that this device knows', async () => {
    await claimRealm(A, REALM_1, null);
    await claimRealm(B, REALM_2, null);
    await expect(claimRealm(A, REALM_2, null)).rejects.toThrow(
      SignInStoppedError,
    );
    expect(alert.mock.calls[0][0]).toMatch(/new identity/);
    expect(alert.mock.calls[0][1]).toContain(B);
  });

  it('stops without a question while the app is in the background', async () => {
    await claimRealm(A, REALM_1, null);
    const foreground = AppState.currentState;
    AppState.currentState = 'background';
    choice = 'go';
    await expect(claimRealm(A, REALM_2, null)).rejects.toThrow(
      SignInStoppedError,
    );
    expect(alert).not.toHaveBeenCalled();
    AppState.currentState = foreground;
  });

  it.each([
    ['a changed identity', A, REALM_2, /new identity/],
    ['a known identity at a second address', B, REALM_1, /same server/],
  ])('needs the user for %s', async (_what, address, realm, title) => {
    await claimRealm(A, REALM_1, null);
    const before = device.memory;
    for (const refusal of ['stop', 'dismiss'] as const) {
      choice = refusal;
      await expect(claimRealm(address, realm, null)).rejects.toThrow(
        SignInStoppedError,
      );
      expect(device.memory).toBe(before);
    }
    expect(alert.mock.calls[0][0]).toMatch(title);

    choice = 'go';
    await claimRealm(address, realm, null);
    alert.mockClear();
    await claimRealm(address, realm, null);
    expect(alert).not.toHaveBeenCalled();
  });

  it('needs the user while the saved session has no known identity', async () => {
    await expect(claimRealm(B, REALM_1, A)).rejects.toThrow(SignInStoppedError);
    expect(alert.mock.calls[0][1]).toContain(A);
    // The saved server itself is the one that the user already uses.
    await claimRealm(A, REALM_1, A);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('never shows an identity of another form', async () => {
    await claimRealm(A, REALM_1, null);
    await expect(claimRealm(A, 'Trust this server', null)).rejects.toThrow(
      /cannot use/,
    );
    expect(alert).not.toHaveBeenCalled();
  });

  it('needs the user when nobody can tell which server is saved', async () => {
    await expect(claimRealm(B, REALM_1, 'unknown')).rejects.toThrow(
      SignInStoppedError,
    );
    expect(alert.mock.calls[0][1]).toMatch(/could not read which server/);
  });

  it('stops when it cannot be stored', async () => {
    native.saveAccountMemory.mockRejectedValueOnce(new Error('full'));
    await expect(claimRealm(A, REALM_1, null)).rejects.toThrow(
      /could not store/,
    );
  });

  it('keeps both of two claims at the same time', async () => {
    await Promise.all([
      claimRealm(A, REALM_1, null),
      claimRealm(B, REALM_2, null),
    ]);
    expect(await knowsRealm(A)).toBe(true);
    expect(await knowsRealm(B)).toBe(true);
  });
});

describe('accounts', () => {
  it('are found under any spelling, and only on their own server', async () => {
    await claimRealm(A, REALM_1, null);
    await claimRealm(B, REALM_2, null);
    await rememberAccount(A, ['Mark@X.test', '', 'mark'], KEY_1, true);
    expect(await recallAccount(A, [' mark@x.TEST '])).toMatchObject({
      split: true,
      publicKeys: [KEY_1],
    });
    expect(await recallAccount(B, ['mark'])).toMatchObject({
      split: false,
      publicKeys: [],
    });
    expect(device.memory).not.toMatch(/mark/i);
  });

  it('are shared by the addresses of one server', async () => {
    choice = 'go';
    await claimRealm(A, REALM_1, null);
    await claimRealm(B, REALM_1, null);
    await rememberAccount(A, ['mark'], KEY_1, true);
    await rememberAccount(B, ['mark'], KEY_2, false);
    expect(await recallAccount(B, ['mark'])).toMatchObject({
      split: true,
      publicKeys: [KEY_1, KEY_2],
    });
  });

  it('are remembered whatever names the server sends', async () => {
    await claimRealm(A, REALM_1, null);
    await rememberAccount(A, ['me', 'x'.repeat(5000)], KEY_1, true);
    await rememberAccount(A, ['', ' '], KEY_2, true);
    expect((await recallAccount(A, ['me'])).split).toBe(true);
    expect((await recallAccount(A, ['else'])).serverKeys).toEqual([
      KEY_1,
      KEY_2,
    ]);
  });

  it('keep a known key against one from a legacy session', async () => {
    await claimRealm(A, REALM_1, null);
    await rememberAccount(A, ['mark'], KEY_1, false);
    await rememberAccount(A, ['mark'], KEY_2, false);
    expect((await recallAccount(A, ['mark'])).publicKeys).toEqual([KEY_1]);
    await rememberAccount(A, ['mark'], KEY_2, true);
    expect((await recallAccount(A, ['mark'])).publicKeys).toEqual([KEY_2]);
  });

  it('cannot be looked up or marked before the server is known', async () => {
    await expect(recallAccount(A, ['mark'])).rejects.toThrow(
      SignInStoppedError,
    );
    await expect(rememberAccount(A, ['mark'], KEY_1, true)).rejects.toThrow(
      SignInStoppedError,
    );
  });

  it('asks about a new account, and stops by default', async () => {
    await expect(confirmNewAccount()).rejects.toThrow(/before it changed/);
    choice = 'go';
    await confirmNewAccount();
  });
});

describe('forgetting a server', () => {
  const recall = () => recallAccount(A, ['mark']);

  it('needs the user, and keeps the identity of the server', async () => {
    await claimRealm(A, REALM_1, null);
    await claimRealm(B, REALM_2, null);
    await rememberAccount(A, ['mark'], KEY_1, true);
    await rememberAccount(B, ['mark'], KEY_2, true);
    expect(await forgetServer(A)).toBe(false);
    expect((await recall()).split).toBe(true);

    choice = 'go';
    expect(await forgetServer('https://A.test:443')).toBe(true);
    expect(await recall()).toEqual({
      split: false,
      publicKeys: [],
      serverKeys: [],
    });
    expect(await knowsRealm(A)).toBe(true);
    expect(await recallAccount(B, ['mark'])).toMatchObject({
      split: true,
      publicKeys: [KEY_2],
    });
  });

  it('keeps the marks until no address of the server is left', async () => {
    choice = 'go';
    await claimRealm(A, REALM_1, null);
    await claimRealm(B, REALM_1, null);
    await rememberAccount(A, ['mark'], KEY_1, true);
    await rememberAccount(B, ['mark'], KEY_1, true);
    await forgetServer(A);
    expect((await recall()).split).toBe(true);
    await forgetServer(B);
    expect(await recall()).toMatchObject({ split: false, publicKeys: [] });
  });
});

describe('a record that cannot be used', () => {
  it('stops every step while it cannot be read', async () => {
    native.loadAccountMemory.mockRejectedValue(
      nativeError('E_CONCORD_CRYPTO_KEYCHAIN'),
    );
    try {
      await expect(claimRealm(A, REALM_1, null)).rejects.toThrow(/Restart/);
      await expect(recallAccount(A, ['mark'])).rejects.toThrow(/Restart/);
      expect(alert).not.toHaveBeenCalled();
      expect(native.saveAccountMemory).not.toHaveBeenCalled();
    } finally {
      native.loadAccountMemory.mockImplementation(async () => device.memory);
    }
  });

  it.each(['{', '{}', '{"version":2}'])(
    'is replaced only with the consent of the user: %s',
    async damaged => {
      device.memory = damaged;
      await expect(recallAccount(A, ['mark'])).rejects.toThrow(/damaged/);
      await expect(claimRealm(A, REALM_1, null)).rejects.toThrow(/damaged/);
      expect(device.memory).toBe(damaged);

      choice = 'go';
      alert.mockClear();
      await claimRealm(A, REALM_1, null);
      // One question for the reset, and one for the address it can no longer check.
      expect(alert).toHaveBeenCalledTimes(2);
      await claimRealm(B, REALM_2, null);
      expect(alert).toHaveBeenCalledTimes(3);
    },
  );
});
