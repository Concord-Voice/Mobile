import { ApiError } from '../core/ConcordApi';
import { SignInStoppedError } from '../e2ee/accountMemory';
import {
  type BlobDomain,
  fetchBlobRowForRotation,
  type RotationFetchResult,
} from '../e2ee/blobTransport';
import type { E2EEService } from '../e2ee/e2eeService';
import {
  type PasswordChangeApiLike,
  performForgotPasswordReset,
  performPasswordChange,
} from '../e2ee/passwordChange';
import {
  descriptorOf,
  identityOf,
  live,
  native,
  spkiOf,
} from './support/splitCrypto';

jest.mock('../ConcordCrypto', () => ({
  ...jest.requireActual('./support/splitCrypto').native,
  encryptBlob: jest.fn(async (plaintext: string, keyHandle: string) =>
    `enc:${keyHandle}:${plaintext}`,
  ),
}));

jest.mock('../e2ee/blobTransport', () => ({
  fetchBlobRowForRotation: jest.fn(),
}));

const mockedFetchBlob = jest.mocked(fetchBlobRowForRotation);

const ORIGIN = 'https://c.test';
const REALM = '11111111-1111-4111-8111-111111111111';
const CURRENT_PW = 'Current-password-123!'; // pragma: allowlist secret
const NEW_PW = 'New-password-456!'; // pragma: allowlist secret
const WEAK_PW = 'short'; // pragma: allowlist secret

function makeSavedServer(origin: string = ORIGIN) {
  return origin;
}

function makeMockApi(
  overrides: Partial<PasswordChangeApiLike> = {},
): PasswordChangeApiLike & {
  credentialSettings: jest.Mock;
  changePassword: jest.Mock;
} {
  const descriptor = descriptorOf(REALM, 1);
  return {
    apiOrigin: ORIGIN,
    credentialSettings: jest.fn(async () => ({
      credential_descriptor: descriptor,
      legacy_salt: 'AQEBAQEBAQEBAQEBAQEBAQ==',
      legacy_kdf: {
        alg: 'argon2id',
        memory_kib: 65536,
        iterations: 3,
        parallelism: 4,
      },
      nonce: 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=',
    })),
    changePassword: jest.fn(async () => ({
      access_token: 'next-acc',
      refresh_token: 'next-ref',
    })),
    ...overrides,
  } as PasswordChangeApiLike & {
    credentialSettings: jest.Mock;
    changePassword: jest.Mock;
  };
}

describe('passwordChange', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    live.clear();
  });

  describe('performPasswordChange', () => {
    it('transfers new handles and returns continuation on accepted response', async () => {
      const api = makeMockApi();
      const id = identityOf('account-key-1');
      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-1'),
        mfaCode: '123456',
        secondaryChallengeId: 'sec-1',
        secondaryMfa: { method: 'totp', code: '654321' },
      });

      expect(result.kind).toBe('accepted');
      if (result.kind !== 'accepted') return;
      expect(result.continuation).toEqual({
        access_token: 'next-acc',
        refresh_token: 'next-ref',
      });
      expect(result.descriptor.generation).toBe(2);
      // Returned handles remain live; current-proof temporary handles were released.
      expect(live.has(result.wrapKeyHandle)).toBe(true);
      expect(live.has(result.preferencesKeyHandle)).toBe(true);
      expect(live.size).toBe(3); // original identity + transferred wrap + prefs
      expect(api.changePassword).toHaveBeenCalledWith(
        expect.objectContaining({
          mfa_code: '123456',
          secondary_challenge_id: 'sec-1',
          secondary_mfa: { method: 'totp', code: '654321' },
        }),
      );
      // Plaintext passwords never leave device.
      const sentBody = api.changePassword.mock.calls[0][0];
      expect(sentBody.current_password).not.toBe(CURRENT_PW);
      expect(sentBody.new_password).not.toBe(NEW_PW);
    });

    it('rejects weak password before any network call', async () => {
      const api = makeMockApi();
      const id = identityOf('account-key-weak');
      await expect(
        performPasswordChange({
          api,
          savedServer: makeSavedServer(),
          assertCurrent: () => {},
          signInName: 'alice@example.test',
          currentPassword: CURRENT_PW,
          newPassword: WEAK_PW,
          privateKeyHandle: id.privateKeyHandle,
          publicKeySpki: spkiOf('account-key-weak'),
        }),
      ).rejects.toThrow(SignInStoppedError);
      expect(api.credentialSettings).not.toHaveBeenCalled();
      expect(api.changePassword).not.toHaveBeenCalled();
    });

    it('returns continuation null when accepted response omits token pair', async () => {
      const api = makeMockApi({
        changePassword: jest.fn(async () => ({ ok: true })),
      });
      const id = identityOf('account-key-nocont');
      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-nocont'),
      });
      expect(result.kind).toBe('accepted');
      if (result.kind === 'accepted') {
        expect(result.continuation).toBeNull();
      }
    });

    it('classifies secondary_mfa_required and releases wrapped handles', async () => {
      const api = makeMockApi({
        changePassword: jest.fn(async () => {
          throw new ApiError(403, 'secondary_mfa_required', undefined, null, {
            challenge_id: 'chal-9',
            methods: ['totp', 'phone', 'unknown_method'],
            masked_destination: '+******1234',
            expires_at: '2027-01-02T05:00:00Z',
          } as never);
        }),
      });
      const id = identityOf('account-key-mfa');
      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-mfa'),
      });
      expect(result).toEqual({
        kind: 'secondary_mfa_required',
        details: expect.objectContaining({
          challenge_id: 'chal-9',
          methods: ['totp', 'phone'],
          masked_destination: '+******1234',
          expires_at: '2027-01-02T05:00:00Z',
        }),
      });
      expect(live.size).toBe(1); // only caller's privateKeyHandle remains
    });

    it('classifies post_recovery_cooldown with cooldown_until and retry_after fallbacks', async () => {
      const api = makeMockApi({
        changePassword: jest
          .fn()
          .mockRejectedValueOnce(
            new ApiError(429, 'post_recovery_cooldown', undefined, null, {
              cooldown_until: '2027-01-05T00:00:00Z',
            }),
          )
          .mockRejectedValueOnce({
            status: 429,
            code: 'post_recovery_cooldown',
            details: { retry_after: '120' },
          }),
      });
      const id = identityOf('account-key-cd');
      const input = {
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-cd'),
      };

      expect(await performPasswordChange(input)).toEqual({
        kind: 'cooldown',
        cooldownUntil: '2027-01-05T00:00:00Z',
      });
      expect(await performPasswordChange(input)).toEqual({
        kind: 'cooldown',
        cooldownUntil: '120',
      });
      expect(live.size).toBe(1);
    });

    it.each(['account_in_recovery', 'account_recovery_in_progress'])(
      'classifies %s as in_recovery and releases handles',
      async code => {
        const api = makeMockApi({
          changePassword: jest.fn(async () => {
            throw new ApiError(403, code);
          }),
        });
        const id = identityOf(`account-key-${code}`);
        const result = await performPasswordChange({
          api,
          savedServer: makeSavedServer(),
          assertCurrent: () => {},
          signInName: 'alice@example.test',
          currentPassword: CURRENT_PW,
          newPassword: NEW_PW,
          privateKeyHandle: id.privateKeyHandle,
          publicKeySpki: spkiOf(`account-key-${code}`),
        });
        expect(result).toEqual({ kind: 'in_recovery' });
        expect(live.size).toBe(1);
      },
    );

    it.each(['sso_reauth_required', 'sso_reauth_not_allowed'])(
      'classifies %s as sso_reauth_required',
      async code => {
        const api = makeMockApi({
          changePassword: jest.fn(async () => {
            throw new ApiError(403, code);
          }),
        });
        const id = identityOf(`account-key-${code}`);
        const result = await performPasswordChange({
          api,
          savedServer: makeSavedServer(),
          assertCurrent: () => {},
          signInName: 'alice@example.test',
          currentPassword: CURRENT_PW,
          newPassword: NEW_PW,
          privateKeyHandle: id.privateKeyHandle,
          publicKeySpki: spkiOf(`account-key-${code}`),
        });
        expect(result.kind).toBe('sso_reauth_required');
        expect(live.size).toBe(1);
      },
    );

    it.each([400, 401])('classifies HTTP %d as refused and releases handles', async status => {
      const api = makeMockApi({
        changePassword: jest.fn(async () => {
          throw new ApiError(status, 'invalid_password');
        }),
      });
      const id = identityOf(`account-key-${status}`);
      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf(`account-key-${status}`),
      });
      expect(result).toEqual({
        kind: 'refused',
        code: 'invalid_password',
        message: expect.any(String),
        status,
      });
      expect(live.size).toBe(1);
    });

    it('classifies transport errors and 5xx as ambiguous_failure and releases wrapped handles', async () => {
      const api = makeMockApi({
        changePassword: jest
          .fn()
          .mockRejectedValueOnce(new Error('network down'))
          .mockRejectedValueOnce(new ApiError(500, 'internal_error')),
      });
      const id = identityOf('account-key-ambig');
      const input = {
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-ambig'),
      };

      const res1 = await performPasswordChange(input);
      const res2 = await performPasswordChange(input);
      expect(res1.kind).toBe('ambiguous_failure');
      expect(res2.kind).toBe('ambiguous_failure');
      expect(live.size).toBe(1);
    });

    it('rotates all 5 sync domains when e2ee is initialized and omits absent presence_override', async () => {
      const api = makeMockApi();
      const id = identityOf('account-key-sync');
      const e2ee = {
        isInitialized: true,
        hasPreferencesKey: true,
      } as unknown as E2EEService;
      const byDomain: Record<BlobDomain, RotationFetchResult> = {
        user_preferences: { kind: 'present', version: 2, plaintext: { theme: 'dark' } },
        saved_gifs: { kind: 'absent' },
        friend_organization: { kind: 'undecryptable', version: 4 },
        presence_override_preferences: { kind: 'absent' },
        link_preview_policy: { kind: 'present', version: 1, plaintext: { enabled: false } },
      };
      mockedFetchBlob.mockImplementation(async (_api, _e2ee, domain) => byDomain[domain]);

      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-sync'),
        e2ee,
      });

      expect(result.kind).toBe('accepted');
      if (result.kind !== 'accepted') return;
      expect(mockedFetchBlob).toHaveBeenCalledTimes(5);
      const sentBody = api.changePassword.mock.calls[0][0];
      expect(sentBody.sync_domains).toEqual({
        preferences: {
          expected_version: 2,
          encrypted_data: `enc:${result.preferencesKeyHandle}:{"theme":"dark"}`,
        },
        saved_gifs: { expected_version: 0 },
        friend_organization: { expected_version: 4 },
        link_preview_policy: {
          expected_version: 1,
          encrypted_data: `enc:${result.preferencesKeyHandle}:{"enabled":false}`,
        },
      });
      expect(sentBody).not.toHaveProperty('presence_override');
    });

    it('includes presence_override when non-absent during sync domain rotation', async () => {
      const api = makeMockApi();
      const id = identityOf('account-key-presence');
      const e2ee = {
        isInitialized: true,
        hasPreferencesKey: true,
      } as unknown as E2EEService;
      mockedFetchBlob.mockImplementation(async (_api, _e2ee, domain) =>
        domain === 'presence_override_preferences'
          ? { kind: 'present', version: 3, plaintext: { text: 'BRB' } }
          : { kind: 'absent' },
      );

      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-presence'),
        e2ee,
      });

      expect(result.kind).toBe('accepted');
      if (result.kind !== 'accepted') return;
      const sentBody = api.changePassword.mock.calls[0][0];
      expect(sentBody.presence_override).toEqual({
        expected_version: 3,
        encrypted_data: `enc:${result.preferencesKeyHandle}:{"text":"BRB"}`,
      });
    });

    it('aborts and releases handles when any sync domain fetch returns error', async () => {
      const api = makeMockApi();
      const id = identityOf('account-key-sync-err');
      const e2ee = {
        isInitialized: true,
        hasPreferencesKey: true,
      } as unknown as E2EEService;
      mockedFetchBlob.mockImplementation(async (_api, _e2ee, domain) =>
        domain === 'saved_gifs' ? { kind: 'error' } : { kind: 'absent' },
      );

      const result = await performPasswordChange({
        api,
        savedServer: makeSavedServer(),
        assertCurrent: () => {},
        signInName: 'alice@example.test',
        currentPassword: CURRENT_PW,
        newPassword: NEW_PW,
        privateKeyHandle: id.privateKeyHandle,
        publicKeySpki: spkiOf('account-key-sync-err'),
        e2ee,
      });

      expect(result).toEqual({
        kind: 'refused',
        status: 0,
        code: 'sync_domain_fetch_failed',
        message:
          'Could not fetch encrypted settings for rotation. Check your connection and retry.',
      });
      expect(api.changePassword).not.toHaveBeenCalled();
      expect(live.size).toBe(1);
    });

    it('releases wrapped handles and rethrows when assertCurrent aborts after wrap', async () => {
      const api = makeMockApi();
      const id = identityOf('account-key-abort');
      let calls = 0;
      const assertCurrent = () => {
        calls += 1;
        if (calls >= 4) {
          throw new SignInStoppedError('aborted');
        }
      };

      await expect(
        performPasswordChange({
          api,
          savedServer: makeSavedServer(),
          assertCurrent,
          signInName: 'alice@example.test',
          currentPassword: CURRENT_PW,
          newPassword: NEW_PW,
          privateKeyHandle: id.privateKeyHandle,
          publicKeySpki: spkiOf('account-key-abort'),
        }),
      ).rejects.toThrow('aborted');
      expect(api.changePassword).not.toHaveBeenCalled();
      expect(live.size).toBe(1);
    });
  });

  describe('performForgotPasswordReset', () => {
    it('transfers all 3 new handles and returns continuation on accepted response', async () => {
      const api = makeMockApi();
      const result = await performForgotPasswordReset({
        api,
        newPassword: NEW_PW,
        realm: REALM,
        accountKeyGeneration: 3,
        acknowledgeDataLoss: true,
        supplementalMfa: {
          method: 'email_code',
          challenge_id: 'fc-1',
          code: '112233',
        },
        secondaryChallengeId: 'sc-1',
        secondaryMfa: { method: 'backup_email', code: '445566' },
      });

      expect(result.kind).toBe('accepted');
      if (result.kind !== 'accepted') return;
      expect(result.continuation).toEqual({
        access_token: 'next-acc',
        refresh_token: 'next-ref',
      });
      expect(live.has(result.privateKeyHandle)).toBe(true);
      expect(live.has(result.wrapKeyHandle)).toBe(true);
      expect(live.has(result.preferencesKeyHandle)).toBe(true);
      expect(live.size).toBe(3);
      expect(api.changePassword).toHaveBeenCalledWith(
        expect.objectContaining({
          forgot_password: true,
          e2ee_reset: true,
          acknowledge_data_loss: true,
          account_key_generation: 3,
          supplemental_mfa: {
            method: 'email_code',
            challenge_id: 'fc-1',
            code: '112233',
          },
        }),
      );
    });

    it('rejects missing acknowledgeDataLoss and weak password before crypto/network', async () => {
      const api = makeMockApi();
      await expect(
        performForgotPasswordReset({
          api,
          newPassword: NEW_PW,
          realm: REALM,
          accountKeyGeneration: 2,
          acknowledgeDataLoss: false,
          supplementalMfa: { method: 'totp', code: '123456' },
        }),
      ).rejects.toThrow(SignInStoppedError);

      await expect(
        performForgotPasswordReset({
          api,
          newPassword: WEAK_PW,
          realm: REALM,
          accountKeyGeneration: 2,
          acknowledgeDataLoss: true,
          supplementalMfa: { method: 'totp', code: '123456' },
        }),
      ).rejects.toThrow(SignInStoppedError);

      expect(api.changePassword).not.toHaveBeenCalled();
      expect(live.size).toBe(0);
    });

    it('releases all 3 handles when assertCurrent throws before request', async () => {
      const api = makeMockApi();
      await expect(
        performForgotPasswordReset({
          api,
          assertCurrent: () => {
            throw new SignInStoppedError('cancelled');
          },
          newPassword: NEW_PW,
          realm: REALM,
          accountKeyGeneration: 2,
          acknowledgeDataLoss: true,
          supplementalMfa: { method: 'totp', code: '123456' },
        }),
      ).rejects.toThrow('cancelled');
      expect(live.size).toBe(0);
      expect(native.releaseKey.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it('releases all 3 handles on secondary_mfa_required, post_recovery_cooldown, and ambiguous_failure', async () => {
      const api = makeMockApi({
        changePassword: jest
          .fn()
          .mockRejectedValueOnce(
            new ApiError(403, 'secondary_mfa_required', undefined, null, {
              challenge_id: 'sc-fp',
              methods: ['webauthn'],
            } as never),
          )
          .mockRejectedValueOnce(
            new ApiError(429, 'post_recovery_cooldown', undefined, null, {
              cooldown_until: '2027-01-06T00:00:00Z',
            }),
          )
          .mockRejectedValueOnce(new Error('socket reset')),
      });
      const input = {
        api,
        newPassword: NEW_PW,
        realm: REALM,
        accountKeyGeneration: 2,
        acknowledgeDataLoss: true,
        supplementalMfa: { method: 'totp' as const, code: '123456' },
      };

      expect((await performForgotPasswordReset(input)).kind).toBe(
        'secondary_mfa_required',
      );
      expect(live.size).toBe(0);

      expect(await performForgotPasswordReset(input)).toEqual({
        kind: 'cooldown',
        cooldownUntil: '2027-01-06T00:00:00Z',
      });
      expect(live.size).toBe(0);

      expect((await performForgotPasswordReset(input)).kind).toBe(
        'ambiguous_failure',
      );
      expect(live.size).toBe(0);
    });
  });
});
