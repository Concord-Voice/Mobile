import type { ConcordApi } from '../core/ConcordApi';
import { createSessionStore } from '../state/session';
import { authOf, device, identityOf, live, native } from './support/splitCrypto';
import { SplitServer, splitAccount } from './support/splitServer';

jest.mock(
  '../ConcordCrypto',
  () => jest.requireActual('./support/splitCrypto').native,
);

const NEW_PASSWORD = 'New-password-123'; // pragma: allowlist secret
const RECOVERY_KEY = 'ABCDE-FGHIJ';

beforeEach(() => {
  jest.clearAllMocks();
  live.clear();
  device.memory = null;
});

/** A store at the last step of a recovery. The recovery key opens `openedKey`. */
function recovery(
  server: SplitServer,
  { openedKey = server.accountKey, account = server.recovered as object } = {},
) {
  native.unwrapKeysWithRecoveryKey.mockImplementation(async () => {
    return {
      ...identityOf(openedKey),
      preferencesKeyHandle: identityOf('old preferences key').privateKeyHandle,
    };
  });
  const api = server.api({
    recoveryResetPassword: jest.fn(
      async (_token: string, _fields: Record<string, unknown>) => {},
    ),
    recoveryBegin: jest.fn(async () => ({ format: 'token' })),
    recoveryVerify: jest.fn(async () => ({
      kind: 'mfa',
      challengeToken: 'mfa-chal-1',
      methods: ['totp'],
    })),
    verifyRecoveryMfa: jest.fn(async () => ({
      kind: 'verified',
      recoveryToken: 'rec-tok',
      hasRecoveryKey: true,
      hasTrustedDevices: true,
      recoveryWrappedPrivateKey: 'WRAP_PK', // pragma: allowlist secret
      recoveryKeySalt: 'SALT_PK',
      recoveryWrappedPrefsKey: 'WRAP_PREFS', // pragma: allowlist secret
      recoveryPrefsKeySalt: 'SALT_PREFS',
      ...server.recovered,
    })),
  });
  const useSession = createSessionStore(() => api as unknown as ConcordApi);
  useSession.setState({
    api: api as unknown as ConcordApi,
    stage: {
      kind: 'recovery_reset',
      recoveryToken: 'rec-tok',
      hasRecoveryKey: true,
      recoveryData: {
        wrappedPrivateKey: 'WRAP_PK', // pragma: allowlist secret
        keySalt: 'SALT_PK',
      },
      account,
    },
  });
  return { api, useSession };
}

describe('account recovery that keeps the account key', () => {
  it('carries the recovery data and the credential state from the MFA step', async () => {
    const server = splitAccount();
    const { api, useSession } = recovery(server);
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().beginRecovery('https://c.test', 'm@x.test');
    await useSession.getState().verifyRecovery({ token: 'tok-123' });
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_mfa',
      challengeToken: 'mfa-chal-1',
      methods: ['totp'],
    });

    await useSession.getState().verifyRecoveryMfa('totp', ' 123456 ');
    expect(api.verifyRecoveryMfa).toHaveBeenCalledWith(
      'mfa-chal-1',
      'totp',
      '123456',
    );
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_reset',
      recoveryToken: 'rec-tok',
      hasRecoveryKey: true,
      hasTrustedDevices: true,
      recoveryData: {
        wrappedPrivateKey: 'WRAP_PK', // pragma: allowlist secret
        keySalt: 'SALT_PK',
        wrappedPrefsKey: 'WRAP_PREFS', // pragma: allowlist secret
        prefsKeySalt: 'SALT_PREFS',
      },
      account: server.recovered,
    });
  });

  it.each(['split', 'legacy'])(
    'gives a %s account a new credential, and the new password signs in',
    async kind => {
      const server = new SplitServer('m@x.test', 'pw', kind === 'split');
      const generation = kind === 'split' ? 2 : 1;
      const { api, useSession } = recovery(server);
      await useSession
        .getState()
        .completeRecoveryWithKey(RECOVERY_KEY, NEW_PASSWORD);

      expect(useSession.getState()).toMatchObject({
        stage: { kind: 'signed_out' },
        error: null,
        notice: 'Account recovered. Log in with your new password.',
      });
      expect(native.deleteSession).toHaveBeenCalled();
      expect(live.size).toBe(0);
      const [token, fields] = api.recoveryResetPassword.mock.calls[0];
      const descriptor = String(fields.credential_descriptor);
      expect(token).toBe('rec-tok');
      expect(JSON.parse(descriptor)[3]).toBe(generation);
      expect(fields).toEqual({
        new_password: authOf(NEW_PASSWORD, descriptor),
        wrapped_private_key: expect.any(String),
        key_derivation_salt: JSON.parse(descriptor)[4],
        key_derivation_alg: 'split-auth-wrap-v1',
        credential_descriptor: descriptor,
        account_key_generation: 7,
      });

      server.adopt(fields);
      await useSession
        .getState()
        .signIn('https://c.test', 'm@x.test', NEW_PASSWORD);
      expect(useSession.getState().stage.kind).toBe('signed_in');
      expect(live.get(useSession.getState().identity as string)).toBe(
        server.accountKey,
      );
    },
  );

  it('takes the key of a trusted device, and releases it', async () => {
    const { api, useSession } = recovery(splitAccount());
    const { privateKeyHandle } = identityOf('the account key');
    await useSession
      .getState()
      .completeRecoveryWithDeviceHandle(privateKeyHandle, NEW_PASSWORD);
    expect(api.recoveryResetPassword).toHaveBeenCalledTimes(1);
    expect(live.size).toBe(0);
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
  });

  it('stops outside the reset step, and without recovery data', async () => {
    const { api, useSession } = recovery(splitAccount());
    useSession.setState({
      stage: {
        kind: 'recovery_reset',
        recoveryToken: 'rec-tok',
        hasRecoveryKey: false,
        account: {},
      },
    });
    await useSession
      .getState()
      .completeRecoveryWithKey(RECOVERY_KEY, NEW_PASSWORD);
    expect(useSession.getState().error).toBeTruthy();

    useSession.setState({ stage: { kind: 'signed_out' }, error: null });
    await useSession
      .getState()
      .completeRecoveryWithDeviceHandle(
        identityOf('x').privateKeyHandle,
        NEW_PASSWORD,
      );
    expect(useSession.getState().error).toBeTruthy();
    expect(live.size).toBe(0);
    expect(api.recoveryResetPassword).not.toHaveBeenCalled();
  });

  it('does not store a recovered key that is not the key of the account', async () => {
    const { api, useSession } = recovery(splitAccount(), {
      openedKey: 'an older account key',
    });
    await useSession
      .getState()
      .completeRecoveryWithKey(RECOVERY_KEY, NEW_PASSWORD);
    expect(useSession.getState().error).toMatch(/does not belong/);
    expect(useSession.getState().stage.kind).toBe('recovery_reset');
    expect(api.recoveryResetPassword).not.toHaveBeenCalled();
    expect(live.size).toBe(0);
  });

  it('refuses a weak password, which the server cannot see', async () => {
    const server = splitAccount();
    const { useSession } = recovery(server);
    await useSession.getState().completeRecoveryWithKey(RECOVERY_KEY, 'short');
    expect(useSession.getState().error).toMatch(/at least 12 characters/);
    expect(live.size).toBe(0);
  });

  it.each([
    ['no credential state', undefined],
    ['a generation that skips one', { next_generation: 3 }],
    ['a descriptor of another server', { realm: 'other' }],
    ['a split account without a descriptor', { descriptor: undefined }],
    ['an unknown protocol', { protocol: 'split-auth-wrap-v2' }],
    ['no key generation', { account_key_generation: undefined }],
  ])('stops at a recovery answer with %s', async (_what, change) => {
    const server = splitAccount();
    const { credential, publicKey } = server.recovered;
    const { api, useSession } = recovery(server, {
      account: {
        credential: change && { ...credential, ...change },
        publicKey,
      },
    });
    await useSession
      .getState()
      .completeRecoveryWithKey(RECOVERY_KEY, NEW_PASSWORD);
    expect(useSession.getState().error).toBeTruthy();
    expect(native.deriveSplitCredential).not.toHaveBeenCalled();
    expect(api.recoveryResetPassword).not.toHaveBeenCalled();
    expect(live.size).toBe(0);
  });
});
