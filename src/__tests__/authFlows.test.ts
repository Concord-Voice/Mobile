import * as cryptoMock from '../ConcordCrypto';
import { ApiError, ConcordApi } from '../core/ConcordApi';
import { createSessionStore, describeError } from '../state/session';
import { resetAllStores } from '../stores/resetAll';
import type { ServerWithRole } from '../types/server';

// clientVersionCheck.test.ts covers the check that comes before a password.
beforeEach(() => {
  jest
    .spyOn(
      ConcordApi.prototype as unknown as {
        requireSupportedVersion(): Promise<void>;
      },
      'requireSupportedVersion',
    )
    .mockResolvedValue();
});

const REG_HANDLE =
  '00000000-0000-4000-8000-0000000000AA' as cryptoMock.KeyHandle;
const LOGIN_HANDLE =
  '00000000-0000-4000-8000-0000000000BB' as cryptoMock.KeyHandle;

jest.mock('../ConcordCrypto', () => {
  const createIdentity = jest.fn(async () => ({
    privateKeyHandle: '00000000-0000-4000-8000-0000000000AA',
    publicKeySpkiBase64: 'PUBKEY==',
    wrappedPrivateKeyBase64: 'WRAP==', // pragma: allowlist secret
    keyDerivationSalt: 'SALT==',
    keyDerivationAlg: 'argon2id',
  }));
  const unlockIdentity = jest.fn(
    async () => '00000000-0000-4000-8000-0000000000BB',
  );
  const persistIdentity = jest.fn(async () => {});
  const loadIdentity = jest.fn(
    async () => '00000000-0000-4000-8000-0000000000BB',
  );
  return {
    createIdentity,
    createIdentityWithPreferences: jest.fn(async (pw: string) => ({
      ...(await (createIdentity as jest.Mock)(pw)),
      preferencesKeyHandle: '00000000-0000-4000-8000-0000000000CC',
    })),
    unlockIdentity,
    unlockIdentityWithPreferences: jest.fn(
      async (pw: string, s: string, w: string, a: string) => ({
        privateKeyHandle: await (unlockIdentity as jest.Mock)(pw, s, w, a),
        preferencesKeyHandle: '00000000-0000-4000-8000-0000000000CC',
        publicKeySpkiBase64: 'PUBKEY==',
      }),
    ),
    rewrapIdentityWithPassword: jest.fn(async () => ({
      publicKeySpkiBase64: 'PUBKEY==',
      wrappedPrivateKeyBase64: 'WRAP==', // pragma: allowlist secret
      keyDerivationSalt: 'SALT==',
      keyDerivationAlg: 'argon2id',
      preferencesKeyHandle: '00000000-0000-4000-8000-0000000000DD',
    })),
    releaseAll: jest.fn(async () => {}),
    releaseKey: jest.fn(async () => {}),
    persistIdentity,
    persistIdentityWithPreferences: jest.fn(
      async (pk: string, _prefs: string | null, acct: string) =>
        (persistIdentity as jest.Mock)(pk, acct),
    ),
    loadIdentity,
    loadIdentityWithPreferences: jest.fn(async (acct: string, reason: string) => ({
      privateKeyHandle: await (loadIdentity as jest.Mock)(acct, reason),
      preferencesKeyHandle: '00000000-0000-4000-8000-0000000000CC',
      publicKeySpkiBase64: 'PUBKEY==',
    })),
    deleteIdentity: jest.fn(async () => {}),
    saveSession: jest.fn(async () => {}),
    loadSession: jest.fn(async () => null),
    deleteSession: jest.fn(async () => {}),
    deleteAllSessionBindingKeys: jest.fn(async () => {}),
    randomId: jest.fn(async () => '00000000-0000-4000-8000-000000000001'),
    clearAttachments: jest.fn(async () => {}),
    nativeErrorCode: (e: unknown) =>
      (e as { code?: string } | null)?.code ?? null,
  };
});

function mockResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function makeFakeApi(overrides: Partial<ConcordApi> = {}) {
  const api = {
    userId: 'user-1',
    wsReconnect: {
      active: true,
      assertCanOpen: jest.fn(),
      recordOverload: jest.fn(),
      retire: jest.fn(),
    },
    onExpired: null as (() => void) | null,
    onRotated: null as (() => void) | null,
    saved: jest.fn(() => ({
      refreshToken: 'rt-1',
      sessionId: 'sess-1',
      userId: 'user-1',
    })),
    login: jest.fn(async () => ({
      kind: 'mfa' as const,
      challengeToken: 'mfa-ch-1',
      methods: ['totp'],
    })),
    verifyMfa: jest.fn(async () => ({
      wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
      keyDerivationSalt: 'SALT==',
      keyDerivationAlg: 'argon2id',
    })),
    register: jest.fn(async () => 'pend-1'),
    confirm: jest.fn(async () => {}),
    resendRegistrationCode: jest.fn(async () => {}),
    abandonRegistration: jest.fn(async () => {}),
    recoveryBegin: jest.fn(async () => ({ format: 'token' as const })),
    recoveryVerify: jest.fn(async () => ({
      kind: 'verified' as const,
      recoveryToken: 'rec-tok-1',
      hasRecoveryKey: false,
    })),
    verifyRecoveryMfa: jest.fn(async () => 'rec-tok-mfa'),
    recoveryResetAccount: jest.fn(async () => {}),
    logout: jest.fn(async () => {}),
    ...overrides,
  };
  return api;
}

beforeEach(() => {
  jest.clearAllMocks();
  resetAllStores();
});

describe('ConcordApi auth, recovery, profile, and server endpoints', () => {
  const BASE = 'https://chat.example.test';

  it('calls resendRegistrationCode and propagates ApiError', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(200, {}))
      .mockResolvedValueOnce(mockResponse(429, { code: 'resends_exhausted' }));

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);
    await api.resendRegistrationCode('pend-42');

    expect(fetchMock).toHaveBeenCalledWith(
      `${BASE}/api/v1/auth/register/resend`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ pending_id: 'pend-42' }),
      }),
    );

    await expect(api.resendRegistrationCode('pend-42')).rejects.toEqual(
      expect.objectContaining({ status: 429, code: 'resends_exhausted' }),
    );
  });

  it('calls recoveryBegin with default token format and explicit code format', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(200, { format: 'token' }))
      .mockResolvedValueOnce(mockResponse(200, { format: 'code' }));

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);
    await expect(api.recoveryBegin('alice@example.test')).resolves.toEqual({
      format: 'token',
    });
    expect(
      JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body),
    ).toEqual({
      email: 'alice@example.test',
      format: 'token',
    });

    await expect(
      api.recoveryBegin('alice@example.test', 'code'),
    ).resolves.toEqual({
      format: 'code',
    });
    expect(
      JSON.parse((fetchMock.mock.calls[1][1] as { body: string }).body),
    ).toEqual({
      email: 'alice@example.test',
      format: 'code',
    });
  });

  it('handles recoveryVerify union results and sends strictly token OR email+code', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(200, {
          mfa_required: false,
          recovery_token: 'rec-1',
          has_recovery_key: true,
        }),
      )
      .mockResolvedValueOnce(
        mockResponse(200, {
          mfa_required: true,
          mfa_challenge_token: 'ch-1',
          methods: ['totp', 123, 'email'],
        }),
      );

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);

    await expect(api.recoveryVerify({ token: 'tok-abc' })).resolves.toEqual({
      kind: 'verified',
      recoveryToken: 'rec-1',
      hasRecoveryKey: true,
    });
    expect(
      JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body),
    ).toEqual({ token: 'tok-abc' });

    await expect(
      api.recoveryVerify({ email: 'alice@example.test', code: '123456' }),
    ).resolves.toEqual({
      kind: 'mfa',
      challengeToken: 'ch-1',
      methods: ['totp', 'email'],
    });
    expect(
      JSON.parse((fetchMock.mock.calls[1][1] as { body: string }).body),
    ).toEqual({ email: 'alice@example.test', code: '123456' });
  });

  it('calls verifyRecoveryMfa and recoveryResetAccount with required argon2id and data-loss ack', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(200, { recovery_token: 'rec-mfa-2' }))
      .mockResolvedValueOnce(mockResponse(200, {}));

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);

    await expect(
      api.verifyRecoveryMfa('ch-1', 'totp', '654321'),
    ).resolves.toBe('rec-mfa-2');
    expect(
      JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body),
    ).toEqual({
      mfa_challenge_token: 'ch-1',
      method: 'totp',
      code: '654321',
    });

    await api.recoveryResetAccount({
      recoveryToken: 'rec-mfa-2',
      newPassword: 'new-password-123', // pragma: allowlist secret
      publicKey: 'PUBKEY==',
      wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
      keyDerivationSalt: 'SALT==',
    });
    expect(fetchMock.mock.calls[1][0]).toBe(
      `${BASE}/api/v1/auth/recovery/reset-account`,
    );
    expect(
      JSON.parse((fetchMock.mock.calls[1][1] as { body: string }).body),
    ).toEqual({
      recovery_token: 'rec-mfa-2',
      new_password: 'new-password-123', // pragma: allowlist secret
      public_key: 'PUBKEY==',
      wrapped_private_key: 'WRAP==', // pragma: allowlist secret
      key_derivation_salt: 'SALT==',
      key_derivation_alg: 'argon2id',
      acknowledge_data_loss: true,
    });
  });

  it('refuses token refresh on /auth/recovery/* 401 via CREDENTIAL_ROUTE', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(200, {
          access_token: 'at-1',
          refresh_token: 'rt-1',
          session_id: 'sess-1',
          expires_in: 900,
          user: { id: 'u-1' },
          e2ee_keys: {
            wrapped_private_key: 'W',
            key_derivation_salt: 'S',
            key_derivation_alg: 'argon2id',
          },
        }),
      )
      .mockResolvedValueOnce(mockResponse(401, { code: 'invalid_code' }));

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);
    await api.login('alice@example.test', 'pw');

    await expect(
      api.recoveryVerify({ email: 'alice@example.test', code: '000000' }),
    ).rejects.toEqual(
      expect.objectContaining({ status: 401, code: 'invalid_code' }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      fetchMock.mock.calls.some(c => String(c[0]).includes('/auth/refresh')),
    ).toBe(false);
  });

  it('getMe maps header_image_url (not banner_url) and sanitizes image URLs', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        mockResponse(200, {
          user: {
            id: 'u-1',
            email: 'alice@example.test',
            username: 'alice',
            display_name: 'Alice',
            bio: 'Hello',
            avatar_url: '/media/avatar.png',
            banner_url: 'https://cdn.example.test/legacy-banner.png',
            header_image_url: 'https://cdn.example.test/header.png',
            color_scheme: 'leviathan',
            email_verified: true,
          },
        }),
      )
      .mockResolvedValueOnce(
        mockResponse(200, {
          user: {
            id: 'u-2',
            username: 'bob',
            avatar_url: 'java' + 'script:alert(1)',
            banner_url: 'https://cdn.example.test/banner-only.png',
            header_image_url: 'https://user:pass@cdn.example.test/bad.png', // pragma: allowlist secret trufflehog:ignore
          },
        }),
      );

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);

    await expect(api.getMe()).resolves.toEqual({
      id: 'u-1',
      email: 'alice@example.test',
      username: 'alice',
      displayName: 'Alice',
      bio: 'Hello',
      avatarUrl: `${BASE}/media/avatar.png`,
      headerImageUrl: 'https://cdn.example.test/header.png',
      colorScheme: 'leviathan',
      emailVerified: true,
    });

    await expect(api.getMe()).resolves.toEqual({
      id: 'u-2',
      email: '',
      username: 'bob',
      displayName: undefined,
      bio: undefined,
      avatarUrl: undefined,
      headerImageUrl: undefined,
      colorScheme: undefined,
      emailVerified: false,
    });
  });

  it('listServers returns parsed server list or empty array fallback', async () => {
    const servers: ServerWithRole[] = [
      {
        id: 'srv-1',
        name: 'Alpha',
        owner_id: 'u-1',
        allow_embedded_content: true,
        created_at: '2026-12-25T00:00:00Z',
        updated_at: '2026-12-25T00:00:00Z',
        role: 'owner',
        member_count: 5,
        online_count: 2,
      },
    ];
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(mockResponse(200, { servers }))
      .mockResolvedValueOnce(mockResponse(200, {}));

    const api = new ConcordApi(BASE, 'machine-1', fetchMock);
    await expect(api.listServers()).resolves.toEqual(servers);
    await expect(api.listServers()).resolves.toEqual([]);
  });
});

describe('session store registration and recovery flows', () => {
  it('completes beginRegister -> resendRegistrationCode -> verifyRegistration without leaking handle in state', async () => {
    const fakeApi = makeFakeApi();
    const useSession = createSessionStore(
      () => fakeApi as unknown as ConcordApi,
    );
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession
      .getState()
      .beginRegister(
        'https://chat.example.test/',
        ' alice@example.test ',
        ' alice ',
        'Super-secret-pw1',
        { ageConfirmed: true, termsAccepted: true, privacyAccepted: true },
      );

    expect(cryptoMock.createIdentity).toHaveBeenCalledWith('Super-secret-pw1');
    expect(fakeApi.register).toHaveBeenCalledWith({
      email: 'alice@example.test',
      username: 'alice',
      password: 'Super-secret-pw1', // pragma: allowlist secret
      publicKey: 'PUBKEY==',
      wrappedPrivateKey: 'WRAP==', // pragma: allowlist secret
      keyDerivationSalt: 'SALT==',
      ageConfirmed: true,
      termsAccepted: true,
      privacyAccepted: true,
    });

    const serializedDuringVerify = JSON.stringify(useSession.getState());
    expect(serializedDuringVerify).not.toContain(REG_HANDLE);
    expect(serializedDuringVerify).not.toContain('Super-secret-pw1');
    expect(useSession.getState().stage).toEqual({
      kind: 'register_verify',
      pendingId: 'pend-1',
      email: 'alice@example.test',
    });

    await useSession.getState().resendRegistrationCode();
    expect(fakeApi.resendRegistrationCode).toHaveBeenCalledWith('pend-1');

    await useSession.getState().verifyRegistration(' 123456 ');
    expect(fakeApi.confirm).toHaveBeenCalledWith('pend-1', '123456');
    expect(useSession.getState().stage).toEqual({
      kind: 'signed_in',
      userId: 'user-1',
    });
    expect(useSession.getState().identity).toBe(REG_HANDLE);
    expect(cryptoMock.persistIdentity).toHaveBeenCalledWith(
      REG_HANDLE,
      'user-1@https://chat.example.test',
    );
    expect(cryptoMock.saveSession).toHaveBeenCalled();
  });

  // The real store and API client against a server that enforces one-time invites
  // the way Self-Hosted does: 403 with `error_code`, never `code`.
  const INVITE = 'cvsi1.m.11111111-1111-4111-8111-111111111111.AbCdEf';
  const inviteServer = () => {
    const bodies: Record<string, unknown>[] = [];
    const urls: string[] = [];
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      if (init?.method === 'DELETE') return mockResponse(204, {});
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (url.endsWith('/confirm'))
        return mockResponse(403, { error_code: 'service_invite_invalid' });
      const invite = body.service_invite_code;
      if (invite === INVITE) return mockResponse(201, { pending_id: 'pend-9' });
      return mockResponse(403, {
        error: 'A valid service invite code is required',
        error_code: invite ? 'service_invite_invalid' : 'service_invite_required',
      });
    });
    const store = createSessionStore(
      (base, machineId) =>
        new ConcordApi(base, machineId, fetchMock as unknown as typeof fetch),
    );
    store.setState({ stage: { kind: 'signed_out' } });
    const register = (invite?: string) =>
      store
        .getState()
        .beginRegister(
          'https://chat.example.test',
          'alice@example.test',
          'alice',
          'Super-secret-pw1',
          { ageConfirmed: true, termsAccepted: true, privacyAccepted: true },
          invite,
        );
    return { store, bodies, urls, register };
  };

  it('registers on an invite-required server with the code in the body only', async () => {
    const { store, bodies, urls, register } = inviteServer();
    await register(` ${INVITE.slice(0, 20)}\n${INVITE.slice(20)}\n`);

    expect(store.getState().error).toBeNull();
    expect(store.getState().stage).toMatchObject({
      kind: 'register_verify',
      pendingId: 'pend-9',
    });
    expect(bodies[0].service_invite_code).toBe(INVITE);
    expect(urls.join()).not.toContain('cvsi1');
    expect(JSON.stringify(store.getState())).not.toContain('cvsi1');
  });

  it.each([
    [undefined, 'This server requires a valid invite code. Ask its operator for one.'],
    [
      'cvsi1.used',
      'That invite code is not valid for this server. It may have expired or already been used.',
    ],
  ])('explains an invite refusal for code %s', async (invite, message) => {
    const { store, bodies, register } = inviteServer();
    await register(invite);

    expect(store.getState().error).toBe(message);
    expect(store.getState().stage).toEqual({ kind: 'signed_out' });
    expect('service_invite_code' in bodies[0]).toBe(invite !== undefined);
  });

  it('frees the invite when the user goes back from email verification', async () => {
    const { store, urls, register } = inviteServer();
    await register(INVITE);
    await store.getState().cancelRegistration();

    expect(urls.at(-1)).toMatch(/\/auth\/register\/pend-9$/);
    expect(store.getState().stage).toEqual({ kind: 'signed_out' });
  });

  it('starts over when the invite is refused at the email code step', async () => {
    const { store, urls, register } = inviteServer();
    await register(INVITE);
    await store.getState().verifyRegistration('123456');

    expect(urls.at(-1)).toMatch(/\/auth\/register\/pend-9$/);
    expect(store.getState().stage).toEqual({ kind: 'signed_out' });
    expect(store.getState().error).toMatch(/^That invite code is not valid/);
  });

  it('ignores a late refusal once the user has moved on', async () => {
    const { store, register } = inviteServer();
    await register(INVITE);
    const late = store.getState().verifyRegistration('123456');
    await store.getState().cancelRegistration();
    await register(INVITE);
    await late;

    expect(store.getState().stage.kind).toBe('register_verify');
  });

  it('prefers `code` over `error_code` in a refusal', async () => {
    const api = new ConcordApi('https://chat.example.test', 'm', (async () =>
      mockResponse(403, {
        code: 'registration_disabled',
        error_code: 'service_invite_invalid',
      })) as unknown as typeof fetch);
    await expect(api.resendRegistrationCode('p')).rejects.toMatchObject({
      code: 'registration_disabled',
    });
  });

  it('refuses missing legal consent before generating native key material', async () => {
    const fakeApi = makeFakeApi();
    const useSession = createSessionStore(
      () => fakeApi as unknown as ConcordApi,
    );
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession.getState().beginRegister(
      'https://chat.example.test',
      'a@b.c',
      'alice',
      'Ab1!abcdefgh',
      { ageConfirmed: true, termsAccepted: false, privacyAccepted: false },
    );

    expect(cryptoMock.createIdentityWithPreferences).not.toHaveBeenCalled();
    expect(fakeApi.register).not.toHaveBeenCalled();
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
  });

  it('releases pendingRegistrationHandle on register failure, cancel, pending_expired, signOut, and onExpired', async () => {
    const failRegApi = makeFakeApi({
      register: jest.fn(async () => {
        throw new ApiError(409, 'email_already_registered');
      }),
    });
    const useSession = createSessionStore(
      () => failRegApi as unknown as ConcordApi,
    );
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession
      .getState()
      .beginRegister('https://chat.example.test', 'a@b.c', 'alice', 'Ab1!abcdefgh', {
        ageConfirmed: true,
        termsAccepted: true,
        privacyAccepted: true,
      });
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(useSession.getState().error).toBe(
      'An account with this email already exists.',
    );

    // Cancel registration releases handle.
    jest.clearAllMocks();
    const regApi = makeFakeApi();
    const store2 = createSessionStore(() => regApi as unknown as ConcordApi);
    store2.setState({ stage: { kind: 'signed_out' } });
    await store2
      .getState()
      .beginRegister('https://chat.example.test', 'a@b.c', 'alice', 'Ab1!abcdefgh', {
        ageConfirmed: true,
        termsAccepted: true,
        privacyAccepted: true,
      });
    await store2.getState().cancelRegistration();
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(store2.getState().stage).toEqual({ kind: 'signed_out' });

    // pending_expired during verifyRegistration releases handle and resets stage.
    jest.clearAllMocks();
    const expiredApi = makeFakeApi({
      confirm: jest.fn(async () => {
        throw new ApiError(400, 'pending_expired');
      }),
    });
    const store3 = createSessionStore(() => expiredApi as unknown as ConcordApi);
    store3.setState({ stage: { kind: 'signed_out' } });
    await store3
      .getState()
      .beginRegister('https://chat.example.test', 'a@b.c', 'alice', 'Ab1!abcdefgh', {
        ageConfirmed: true,
        termsAccepted: true,
        privacyAccepted: true,
      });
    await store3.getState().verifyRegistration('123456');
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(store3.getState().stage).toEqual({ kind: 'signed_out' });
    expect(store3.getState().api).toBeNull();

    // signOut during register_verify releases handle.
    jest.clearAllMocks();
    const store4 = createSessionStore(() => makeFakeApi() as unknown as ConcordApi);
    store4.setState({ stage: { kind: 'signed_out' } });
    await store4
      .getState()
      .beginRegister('https://chat.example.test', 'a@b.c', 'alice', 'Ab1!abcdefgh', {
        ageConfirmed: true,
        termsAccepted: true,
        privacyAccepted: true,
      });
    await store4.getState().signOut();
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(store4.getState().stage).toEqual({ kind: 'signed_out' });

    // onExpired during register_verify releases handle.
    jest.clearAllMocks();
    const api5 = makeFakeApi();
    const store5 = createSessionStore(() => api5 as unknown as ConcordApi);
    store5.setState({ stage: { kind: 'signed_out' } });
    await store5
      .getState()
      .beginRegister('https://chat.example.test', 'a@b.c', 'alice', 'Ab1!abcdefgh', {
        ageConfirmed: true,
        termsAccepted: true,
        privacyAccepted: true,
      });
    api5.onExpired?.();
    await Promise.resolve();
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(store5.getState().stage).toEqual({ kind: 'signed_out' });
  });

  it('runs recovery flow (token whitespace strip, code mode, MFA, reset) and releases key in finally', async () => {
    const fakeApi = makeFakeApi();
    const useSession = createSessionStore(
      () => fakeApi as unknown as ConcordApi,
    );
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession
      .getState()
      .beginRecovery('https://chat.example.test/', ' alice@example.test ');
    expect(fakeApi.recoveryBegin).toHaveBeenCalledWith(
      'alice@example.test',
      'token',
    );
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_verify',
      email: 'alice@example.test',
      format: 'token',
    });

    // Token mode strips all whitespace; MFA challenge transitions to recovery_mfa.
    (fakeApi.recoveryVerify as jest.Mock).mockResolvedValueOnce({
      kind: 'mfa',
      challengeToken: 'mfa-rec-1',
      methods: ['totp'],
    } as never);
    await useSession
      .getState()
      .verifyRecovery({ token: '  tok  abc \n 123  ' });
    expect(fakeApi.recoveryVerify).toHaveBeenCalledWith({
      token: 'tokabc123',
    });
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_mfa',
      challengeToken: 'mfa-rec-1',
      methods: ['totp'],
    });

    await useSession.getState().verifyRecoveryMfa('totp', ' 654321 ');
    expect(fakeApi.verifyRecoveryMfa).toHaveBeenCalledWith(
      'mfa-rec-1',
      'totp',
      '654321',
    );
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_reset',
      recoveryToken: 'rec-tok-mfa',
      hasRecoveryKey: false,
    });

    // Failure during reset still releases newly created native handle in finally.
    (fakeApi.recoveryResetAccount as jest.Mock).mockRejectedValueOnce(
      new ApiError(500, 'server_error'),
    );
    await useSession
      .getState()
      .completeRecoveryResetAccount('new-reset-password');
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_reset',
      recoveryToken: 'rec-tok-mfa',
      hasRecoveryKey: false,
    });

    // Success during reset releases handle, clears api/identity, and returns signed_out with notice.
    jest.clearAllMocks();
    await useSession
      .getState()
      .completeRecoveryResetAccount('new-reset-password');
    expect(cryptoMock.releaseKey).toHaveBeenCalledWith(REG_HANDLE);
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
    expect(useSession.getState().api).toBeNull();
    expect(useSession.getState().identity).toBeNull();
    expect(useSession.getState().notice).toBe(
      'Account password reset. Log in with your new password.',
    );
    expect(JSON.stringify(useSession.getState())).not.toContain(
      'new-reset-password',
    );

    // Code mode in recoveryVerify + cancelRecovery.
    (fakeApi.recoveryBegin as jest.Mock).mockResolvedValueOnce({ format: 'code' } as never);
    await useSession
      .getState()
      .beginRecovery('https://chat.example.test', 'alice@example.test');
    await useSession.getState().verifyRecovery({ code: ' 998877 ' });
    expect(fakeApi.recoveryVerify).toHaveBeenLastCalledWith({
      email: 'alice@example.test',
      code: '998877',
    });
    expect(useSession.getState().stage).toEqual({
      kind: 'recovery_reset',
      recoveryToken: 'rec-tok-1',
      hasRecoveryKey: false,
    });
    useSession.getState().cancelRecovery();
    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
  });

  it('never leaks pendingPassword into Zustand state during MFA login', async () => {
    const fakeApi = makeFakeApi();
    const useSession = createSessionStore(
      () => fakeApi as unknown as ConcordApi,
    );
    useSession.setState({ stage: { kind: 'signed_out' } });

    await useSession
      .getState()
      .signIn('https://chat.example.test', 'a@b.c', 'secret-mfa-pw');
    expect(useSession.getState().stage.kind).toBe('mfa');
    expect(JSON.stringify(useSession.getState())).not.toContain(
      'secret-mfa-pw',
    );

    await useSession.getState().verifyMfa('totp', '123456');
    expect(useSession.getState().identity).toBe(LOGIN_HANDLE);
    expect(JSON.stringify(useSession.getState())).not.toContain(
      'secret-mfa-pw',
    );
  });
});

describe('describeError', () => {
  it.each([
    [
      'email_already_registered',
      'An account with this email already exists.',
    ],
    ['username_taken', 'That username is already taken.'],
    [
      'registration_pending',
      'A verification code was already sent to this email. Check your inbox or try again shortly.',
    ],
    ['invalid_code', 'That code is not valid. Check it and try again.'],
    ['code_expired', 'That code expired. Request a new code to continue.'],
    ['too_many_attempts', 'Too many attempts. Try again later.'],
    [
      'pending_expired',
      'Your registration expired. Start again to create an account.',
    ],
    [
      'resends_exhausted',
      'You have reached the resend limit. Start registration again later.',
    ],
    ['cooldown_active', 'Please wait a moment before requesting another code.'],
  ])('maps %s to fixed user copy', (code, expected) => {
    expect(describeError(new ApiError(400, code))).toBe(expected);
  });

  it('maps generic HTTP, crypto, URL, and network errors safely', () => {
    expect(describeError(new ApiError(401, undefined))).toBe(
      'Wrong email, password or code.',
    );
    expect(describeError(new ApiError(429, undefined))).toBe(
      'Too many attempts. Try again later.',
    );
    expect(describeError(new ApiError(403, 'CLIENT_VERSION_TOO_OLD'))).toBe(
      'This version of the app is no longer supported. Update it to continue.',
    );
    expect(describeError(new ApiError(403, 'registration_disabled'))).toBe(
      'This server is not accepting new accounts.',
    );
    expect(describeError(new ApiError(403, 'OTHER'))).toBe(
      'This server does not accept this app yet.',
    );
    expect(describeError(new ApiError(500, undefined))).toBe(
      'The server could not complete that. Try again.',
    );
    expect(describeError({ code: 'E_CONCORD_CRYPTO_AUTH' })).toBe(
      'Encryption failed on this device. Try again.',
    );
    expect(describeError(new Error('Invalid API base URL'))).toBe(
      'Enter a server address like https://chat.example.com.',
    );
    expect(describeError(new Error('network down'))).toBe(
      'Could not reach the server. Check your connection.',
    );
  });
});
