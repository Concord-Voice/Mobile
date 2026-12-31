/** Sign-in with the split credential, and the upgrade of a legacy account (ADR-0051). */
import { Alert } from 'react-native';
import type { ConcordApi } from '../core/ConcordApi';
import {
  claimRealm,
  recallAccount,
  rememberAccount,
} from '../e2ee/accountMemory';
import { createSessionStore } from '../state/session';
import {
  device,
  live,
  native,
  nativeError,
  sealed,
  spkiOf,
} from './support/splitCrypto';
import { REALM, SplitServer, splitAccount } from './support/splitServer';

jest.mock(
  '../ConcordCrypto',
  () => jest.requireActual('./support/splitCrypto').native,
);

const ORIGIN = 'https://c.test';
const NAME = 'm@x.test';
const PASSWORD = 'correct horse battery'; // pragma: allowlist secret

const legacyAccount = (name = NAME) => new SplitServer(name, PASSWORD);

function storeFor(server: SplitServer, overrides = {}) {
  const api = server.api(overrides);
  const store = createSessionStore(() => api as unknown as ConcordApi);
  const signIn = (password = PASSWORD) =>
    store.getState().signIn(ORIGIN, server.name, password);
  return { api, store, signIn };
}

const UNUSABLE = 'This server sent sign-in details that this app cannot use.';

const paths = (server: SplitServer) => server.requests.map(r => r.path);

function expectSignedIn(
  server: SplitServer,
  store: ReturnType<typeof storeFor>['store'],
) {
  const { stage, identity, preferencesKeyHandle, error } = store.getState();
  expect(error).toBeNull();
  expect(stage).toEqual({ kind: 'signed_in', userId: server.userId });
  expect(live.get(identity as string)).toBe(server.accountKey);
  expect([...live.keys()].sort()).toEqual(
    [identity, preferencesKeyHandle].sort(),
  );
}

function expectStopped(
  store: ReturnType<typeof storeFor>['store'],
  message: RegExp | string,
) {
  expect(store.getState().stage.kind).not.toBe('signed_in');
  expect(store.getState().identity).toBeNull();
  expect(store.getState().error).toMatch(message);
  expect(live.size).toBe(0);
}

beforeEach(() => {
  jest.clearAllMocks();
  live.clear();
  device.memory = null;
});

describe('sign-in to a split account', () => {
  it('sends a legacy proof only while the device does not know the account', async () => {
    const server = splitAccount(NAME, PASSWORD);
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    expect(paths(server)).toEqual(['settings', 'login']);
    const proof = await native.computeLegacyLoginProof.mock.results[0].value;
    expect(server.requests[1].body.legacy_proof).toBe(proof);
    expect(await recallAccount(ORIGIN, [NAME])).toMatchObject({
      split: true,
      publicKeys: [spkiOf(server.accountKey)],
    });

    await store.getState().signOut();
    native.releaseAll.mockClear();
    await signIn();
    expectSignedIn(server, store);
    // The proof is still computed, so that the time does not show the difference.
    const unused = await native.computeLegacyLoginProof.mock.results[1].value;
    expect(server.requests[3].body.legacy_proof).not.toBe(unused);
    expect(JSON.stringify(server.requests)).not.toContain(PASSWORD);
  });

  it('knows the account by its other names too', async () => {
    const server = splitAccount(NAME, PASSWORD);
    await storeFor(server).signIn();
    expect((await recallAccount(ORIGIN, ['mark'])).split).toBe(true);
    expect((await recallAccount(ORIGIN, [server.userId])).split).toBe(true);
    expect((await recallAccount(ORIGIN, ['someone'])).split).toBe(false);
  });

  it('sends a username as an identifier in both requests', async () => {
    const server = splitAccount('mark', PASSWORD);
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    for (const { body } of server.requests) {
      expect(body.identifier).toBe('mark');
      expect(body).not.toHaveProperty('email');
    }
  });

  it('tells why a username can be refused after it moved to a legacy account', async () => {
    await claimRealm(ORIGIN, REALM, null);
    await rememberAccount(ORIGIN, ['mark', NAME], spkiOf('other'), true);
    const byName = storeFor(legacyAccount('mark'));
    await byName.signIn();
    expectStopped(byName.store, /sign in with the email address/);
    const byEmail = storeFor(legacyAccount());
    await byEmail.signIn();
    expectStopped(byEmail.store, /^Wrong email, password or code\.$/);
  });

  it('says when the server is too old, before it derives anything', async () => {
    const { store, signIn } = storeFor(splitAccount(NAME, PASSWORD), {
      credentialSettings: jest.fn(async () => null),
    });
    await signIn();
    expectStopped(store, /needs an update/);
    expect(native.deriveSplitCredential).not.toHaveBeenCalled();
  });

  it('says so when the device cannot remember the account', async () => {
    const server = splitAccount(NAME, PASSWORD);
    const { store, signIn } = storeFor(server);
    // The first write is the identity of the server.
    native.saveAccountMemory
      .mockImplementationOnce(async raw => {
        device.memory = raw;
      })
      .mockRejectedValueOnce(new Error('full'));
    native.persistIdentityWithPreferences.mockRejectedValueOnce(
      nativeError('E_CONCORD_CRYPTO_USERCANCELLED'),
    );
    await signIn();
    expectSignedIn(server, store);
    expect(store.getState().notice).toMatch(
      /could not remember[^]*was not turned on/,
    );
  });

  it.each<[string, object]>([
    ...[{ memory_kib: 8 }, { iterations: 1 }, { parallelism: 1 }].map(
      (weaker): [string, object] => [
        `weaker costs: ${Object.keys(weaker)}`,
        {
          legacy_kdf: {
            alg: 'argon2id',
            memory_kib: 65536,
            iterations: 3,
            parallelism: 4,
            ...weaker,
          },
        },
      ],
    ),
    ['a short nonce', { nonce: 'AAAA' }],
    ['a short salt', { legacy_salt: 'AAAA' }],
    ['text in place of a descriptor', { credential_descriptor: 'x' }],
    ['a descriptor of another form', { credential_descriptor: '["a","b"]' }],
  ])('derives nothing from settings with %s', async (_what, change) => {
    const server = splitAccount(NAME, PASSWORD);
    const { api, store, signIn } = storeFor(server, {
      credentialSettings: jest.fn(async (name: Record<string, string>) => ({
        ...((await server.credentialSettings(name)) as object),
        ...change,
      })),
    });
    await signIn();
    expectStopped(store, UNUSABLE);
    expect(native.deriveSplitCredential).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
  });
});

describe('upgrade of a legacy account', () => {
  it('moves the key and every document, then signs in again', async () => {
    const server = legacyAccount();
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    expect(paths(server)).toEqual([
      'settings',
      'login',
      'upgrade',
      'settings',
      'login',
    ]);
    const preferences = live.get(
      store.getState().preferencesKeyHandle as string,
    ) as string;
    for (const [name, { encrypted_data }] of Object.entries(server.documents))
      expect(sealed.unseal(preferences, encrypted_data)).toBe(`my ${name}`);
    expect(JSON.stringify(server.requests)).not.toContain(PASSWORD);
    expect((await recallAccount(ORIGIN, [NAME])).split).toBe(true);
  });

  it('asks for a second code, and says why', async () => {
    const server = legacyAccount();
    server.mfa = true;
    const { store, signIn } = storeFor(server);
    await signIn();
    expect(store.getState()).toMatchObject({
      stage: { kind: 'mfa' },
      notice: null,
    });
    await store.getState().verifyMfa('totp', '123456');
    expect(store.getState().stage.kind).toBe('mfa');
    expect(store.getState().notice).toBeTruthy();
    // Not marked before a key opened under the new credential.
    expect((await recallAccount(ORIGIN, [NAME])).split).toBe(false);
    expect(live.size).toBe(2);

    await store.getState().verifyMfa('totp', '123456');
    expectSignedIn(server, store);
    expect(store.getState().notice).toBeNull();
  });

  it('opens a key under the oldest key derivation', async () => {
    const server = legacyAccount();
    const offer = server.offer;
    server.offer = () => ({ ...offer(), key_derivation_alg: 'pbkdf2' });
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    expect(native.unlockIdentityWithPreferences).toHaveBeenCalledWith(
      PASSWORD,
      server.wrapSalt,
      expect.any(String),
      'pbkdf2',
    );
  });

  it.each([
    ['rewrapIdentityWithSplitWrapKey', native.rewrapIdentityWithSplitWrapKey],
    ['reencryptBlob', native.reencryptBlob],
  ])('shows no error when the user goes back during %s', async (_n, step) => {
    const server = legacyAccount();
    const { api, store, signIn } = storeFor(server);
    const real = (step as jest.Mock).getMockImplementation()!;
    (step as jest.Mock).mockImplementationOnce(async (...args: unknown[]) => {
      await store.getState().signOut();
      return real(...args);
    });
    await signIn();
    expect(store.getState().error).toBeNull();
    expect(server.submitCredentialUpgrade).not.toHaveBeenCalled();
    expect(api.logout).toHaveBeenCalledTimes(2);
    expect(live.size).toBe(0);
  });

  it('forgets the password when no code arrives', async () => {
    jest.useFakeTimers();
    try {
      const server = splitAccount(NAME, PASSWORD);
      server.mfa = true;
      const { store, signIn } = storeFor(server);
      await signIn();
      expect(live.size).toBe(2);
      await jest.advanceTimersByTimeAsync(15 * 60_000);
      expect(store.getState().stage.kind).toBe('signed_out');
      expectStopped(store, /waited too long for the code/);

      // A paused app runs no timer, so the code itself comes too late.
      await signIn();
      jest.setSystemTime(Date.now() + 16 * 60_000);
      await store.getState().verifyMfa('totp', '123456');
      expect(store.getState().stage.kind).toBe('signed_out');
      expectStopped(store, /waited too long for the code/);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends an empty document for one that is empty or that nobody can read', async () => {
    const server = legacyAccount();
    server.documents.presence_overrides.encrypted_data = 'not a ciphertext';
    server.documents.saved_gifs = { version: '0', encrypted_data: '' };
    server.documents.preferences.encrypted_data = sealed.seal('lost', 'x');
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    expect(server.documents.saved_gifs.encrypted_data).toBe('');
    expect(server.documents.preferences.encrypted_data).toBe('');
    expect(server.documents.presence_overrides.encrypted_data).toBe('');
  });

  it('stops, and changes nothing, when a document fails for another reason', async () => {
    const server = legacyAccount();
    const { store, signIn } = storeFor(server);
    native.reencryptBlob.mockRejectedValueOnce(
      nativeError('E_CONCORD_CRYPTO_NOTFOUND'),
    );
    await signIn();
    expectStopped(store, /./);
    expect(server.split).toBeNull();
  });

  describe('with a server that does not answer clearly', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('sends the same bytes again when the answer was lost', async () => {
      const server = legacyAccount();
      const submit = server.submitCredentialUpgrade.getMockImplementation()!;
      server.submitCredentialUpgrade
        .mockImplementationOnce(async body => {
          await submit(body);
          throw new Error('network');
        })
        .mockImplementationOnce(async () => ({
          status: 502,
          ok: false,
          data: null,
        }));
      const { store, signIn } = storeFor(server);
      const done = signIn();
      await jest.advanceTimersByTimeAsync(4_000);
      await done;
      expectSignedIn(server, store);
      const sent = server.submitCredentialUpgrade.mock.calls.map(([b]) =>
        JSON.stringify(b),
      );
      expect(sent).toHaveLength(3);
      expect(new Set(sent).size).toBe(1);
    });

    it('gives up after four tries, and does not say that nothing changed', async () => {
      const server = legacyAccount();
      server.submitCredentialUpgrade.mockRejectedValue(new Error('network'));
      const { store, signIn } = storeFor(server);
      const done = signIn();
      await jest.advanceTimersByTimeAsync(13_000);
      await done;
      expect(server.submitCredentialUpgrade).toHaveBeenCalledTimes(4);
      expectStopped(store, /could not confirm/);
    });

    it('does not say that nothing changed after an earlier lost answer', async () => {
      const server = legacyAccount();
      server.submitCredentialUpgrade
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValue({ status: 400, ok: false, data: null });
      const { store, signIn } = storeFor(server);
      const done = signIn();
      await jest.advanceTimersByTimeAsync(1_000);
      await done;
      expectStopped(store, /could not confirm/);
    });

    it('stops the retries when the user goes back', async () => {
      const server = legacyAccount();
      server.submitCredentialUpgrade.mockRejectedValue(new Error('network'));
      const { store, signIn } = storeFor(server);
      const done = signIn();
      await jest.advanceTimersByTimeAsync(500);
      await store.getState().signOut();
      await jest.advanceTimersByTimeAsync(13_000);
      await done;
      expect(server.submitCredentialUpgrade).toHaveBeenCalledTimes(1);
      expect(store.getState().error).toBeNull();
      expect(live.size).toBe(0);
    });
  });

  const answer = (status: number, code: string) => async () => ({
    status,
    ok: false,
    data: { code },
  });

  it.each([
    [401, 'upgrade_refused'],
    [409, 'credential_changed'],
  ])('starts a fresh sign-in after %s %s', async (status, code) => {
    const server = legacyAccount();
    server.submitCredentialUpgrade.mockImplementationOnce(answer(status, code));
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    expect(server.submitCredentialUpgrade).toHaveBeenCalledTimes(2);
  });

  it('signs in when another device finished the upgrade first', async () => {
    const server = legacyAccount();
    server.submitCredentialUpgrade.mockImplementationOnce(async () => {
      server.moveTo(server.offered);
      return answer(409, 'credential_changed')();
    });
    const { store, signIn } = storeFor(server);
    await signIn();
    expectSignedIn(server, store);
    expect(server.submitCredentialUpgrade).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'upgrade_refused', 2, /did not accept the update/],
    [409, 'key_enrollment_pending', 1, /another device/],
    [429, 'rate_limited', 1, /Wait 15 minutes/],
    [400, 'invalid_credential', 1, /did not accept the update/],
  ])('ends after %s %s', async (status, code, tries, message) => {
    const server = legacyAccount();
    server.submitCredentialUpgrade.mockImplementation(answer(status, code));
    const { store, signIn } = storeFor(server);
    await signIn();
    expectStopped(store, message);
    expect(server.submitCredentialUpgrade).toHaveBeenCalledTimes(tries);
    expect((await recallAccount(ORIGIN, [NAME])).split).toBe(false);
  });

  const otherKey = 'a key that the server chose';
  const MESSAGES: Record<string, RegExp> = {
    'another public key': /not the one that this device knows/,
    'a key that the password does not open': /does not open the encryption key/,
  };
  it.each<[string, (server: SplitServer) => object]>([
    ['another realm', () => ({ credential_realm: 'other' })],
    ['a later generation', () => ({ next_generation: 2 })],
    ['another key derivation', () => ({ key_derivation_alg: 'md5' })],
    [
      'the salt of the sign-in proof',
      server => ({ key_derivation_salt: server.loginSalt }),
    ],
    ['another public key', () => ({ public_key: spkiOf(otherKey) })],
    [
      'a key that the password does not open',
      () => ({ wrapped_private_key: sealed.seal('other', otherKey) }),
    ],
    ['a challenge for another key', () => ({ challenge: 'AAAA' })],
    ['a missing document', () => ({ preferences: undefined })],
    [
      'data in a document that was never stored',
      () => ({ preferences: { version: '0', encrypted_data: 'AAAA' } }),
    ],
    [
      'a version that is not a number',
      () => ({ preferences: { version: '1e3', encrypted_data: '' } }),
    ],
  ])('submits nothing for an offer with %s', async (what, change) => {
    const server = legacyAccount();
    const { store, signIn } = storeFor(server, {
      login: jest.fn(async (body: Record<string, unknown>) => {
        await server.login(body);
        return {
          kind: 'upgrade',
          offer: { ...server.offer(), ...change(server) },
        };
      }),
    });
    await signIn();
    expectStopped(store, MESSAGES[what] ?? UNUSABLE);
    expect(server.submitCredentialUpgrade).not.toHaveBeenCalled();
  });

  it('refuses an offer for an account that this device knows as split', async () => {
    const server = legacyAccount();
    await claimRealm(ORIGIN, REALM, null);
    // Known by the id only, so the typed name does not show it before the offer.
    await rememberAccount(
      ORIGIN,
      [server.userId],
      spkiOf(server.accountKey),
      true,
    );
    const { store, signIn } = storeFor(server);
    await signIn();
    expectStopped(store, /cannot use/);
    expect(server.submitCredentialUpgrade).not.toHaveBeenCalled();
  });

  it('refuses an offer that answers a random proof', async () => {
    const server = legacyAccount();
    await claimRealm(ORIGIN, REALM, null);
    await rememberAccount(ORIGIN, [NAME], spkiOf(server.accountKey), true);
    const { store, signIn } = storeFor(server, {
      login: jest.fn(async () => ({ kind: 'upgrade', offer: server.offer() })),
    });
    await signIn();
    expectStopped(store, /cannot use/);
    expect(native.unlockIdentityWithPreferences).not.toHaveBeenCalled();
  });

  it('stops when the key is not the one this device knows', async () => {
    const server = legacyAccount();
    await claimRealm(ORIGIN, REALM, null);
    await rememberAccount(ORIGIN, [NAME], spkiOf('the real key'), false);
    const { store, signIn } = storeFor(server);
    await signIn();
    expectStopped(store, /not the one that this device knows/);
    expect(server.submitCredentialUpgrade).not.toHaveBeenCalled();
  });

  it('stops when the settings after the upgrade name another credential', async () => {
    const server = legacyAccount();
    const submit = server.submitCredentialUpgrade.getMockImplementation()!;
    server.submitCredentialUpgrade.mockImplementationOnce(async body => {
      const result = await submit(body);
      server.moveTo(server.offered);
      return result;
    });
    const { store, signIn } = storeFor(server);
    await signIn();
    expectStopped(store, /cannot use/);
    expect(server.login).toHaveBeenCalledTimes(1);
  });
});

describe('a restored session', () => {
  const alert = jest.spyOn(Alert, 'alert');
  const answerWith = (index: 0 | 1) =>
    alert.mockImplementation((_title, _message, buttons) =>
      buttons?.[index].onPress?.(),
    );
  const SAVED_KEY = 'saved key';

  async function restore(server: SplitServer, overrides = {}) {
    const { api, store } = storeFor(server, overrides);
    native.loadSession.mockResolvedValue(
      JSON.stringify({
        server: ORIGIN,
        machineId: 'machine-1',
        refreshToken: 'rt-0',
        sessionId: 'sess-0',
        userId: server.userId,
      }),
    );
    await store.getState().restore();
    await new Promise<void>(resolve => setTimeout(resolve, 20));
    native.loadSession.mockResolvedValue(null);
    return { api, store };
  }

  it('learns the server identity and the account key, without a password', async () => {
    const { store } = await restore(legacyAccount());
    expect(store.getState().stage.kind).toBe('signed_in');
    expect(await recallAccount(ORIGIN, [NAME])).toMatchObject({
      split: false,
      publicKeys: [spkiOf(SAVED_KEY)],
    });
    expect(native.deriveSplitCredential).not.toHaveBeenCalled();
    expect(native.computeLegacyLoginProof).not.toHaveBeenCalled();
  });

  it('asks at another address after its server refused the session', async () => {
    const server = legacyAccount();
    const refused = await restore(server, {
      resume: jest.fn(async () => {
        throw new Error('401');
      }),
    });
    await refused.store.getState().signOut();
    answerWith(0);
    const { store } = storeFor(server, { apiOrigin: 'https://b.test' });
    await store.getState().signIn('https://b.test', NAME, PASSWORD);
    expect(alert.mock.calls[0][0]).toBe('Continue to https://b.test?');
    expect(alert.mock.calls[0][1]).toContain(ORIGIN);
    expectStopped(store, /stopped/);
    expect(native.deriveSplitCredential).not.toHaveBeenCalled();
  });

  it.each<[string, object]>([
    [
      'refuses the session',
      {
        resume: jest.fn(async () => {
          throw new Error('401');
        }),
      },
    ],
    [
      'hides the names of the account',
      {
        getMe: jest.fn(async () => {
          throw new Error('500');
        }),
      },
    ],
    [
      'gives other names for the account',
      {
        getMe: jest.fn(async () => ({
          id: 'user-9',
          email: 'z@x.test',
          username: 'z',
        })),
      },
    ],
  ])('protects the key from a server that %s', async (_what, overrides) => {
    // The offered key is `accountKey`, which is not the key of the saved session.
    const server = legacyAccount();
    const restored = await restore(server, overrides);
    await restored.store.getState().signOut();
    // The server can lie about the id in the offer too.
    const offer = server.offer;
    server.offer = () => ({ ...offer(), account_id: 'user-8' });

    answerWith(0);
    const { store, signIn } = storeFor(server);
    await signIn();
    expect(alert.mock.calls[0][0]).toMatch(/a different account/);
    expectStopped(store, /before it changed anything/);
    expect(server.submitCredentialUpgrade).not.toHaveBeenCalled();

    // With the true id the app knows the answer itself.
    server.offer = offer;
    alert.mockClear();
    const again = storeFor(server);
    await again.signIn();
    expect(alert).not.toHaveBeenCalled();
    expectStopped(again.store, /not the one that this device knows/);
  });

  it('lets a second account of the same server upgrade when the user confirms it', async () => {
    await claimRealm(ORIGIN, REALM, null);
    await rememberAccount(ORIGIN, ['other'], spkiOf('other key'), true);
    answerWith(1);
    const server = legacyAccount();
    const { store, signIn } = storeFor(server);
    await signIn();
    expect(alert).toHaveBeenCalledTimes(1);
    expectSignedIn(server, store);
  });
});
