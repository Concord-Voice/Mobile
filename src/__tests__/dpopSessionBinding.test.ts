import {
  type KeyHandle,
  loadSession,
  saveSession,
} from '../ConcordCrypto';
import {
  ConcordApi,
  type Fetch,
  type SessionBinder,
} from '../core/ConcordApi';
import { createSessionStore } from '../state/session';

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

jest.mock('../ConcordCrypto', () => {
  const unlockIdentity = jest.fn(async () => 'HANDLE');
  const createIdentity = jest.fn(async () => ({
    privateKeyHandle: 'HANDLE', // pragma: allowlist secret
    publicKeySpkiBase64: 'AAAA',
    wrappedPrivateKeyBase64: 'AAE=', // pragma: allowlist secret
    keyDerivationSalt: 'AA==',
    keyDerivationAlg: 'argon2id',
  }));
  const persistIdentity = jest.fn(async () => {});
  const loadIdentity = jest.fn(async () => 'SAVED_HANDLE');
  return {
    unlockIdentity,
    unlockIdentityWithPreferences: jest.fn(
      async (pw: string, s: string, w: string, a: string) => ({
        privateKeyHandle: await (unlockIdentity as jest.Mock)(pw, s, w, a),
        preferencesKeyHandle: 'PREFS_HANDLE',
        publicKeySpkiBase64: 'AAAA',
      }),
    ),
    createIdentity,
    createIdentityWithPreferences: jest.fn(async (pw: string) => ({
      ...(await (createIdentity as jest.Mock)(pw)),
      preferencesKeyHandle: 'PREFS_HANDLE',
    })),
    rewrapIdentityWithPassword: jest.fn(async () => ({
      publicKeySpkiBase64: 'AAAA',
      wrappedPrivateKeyBase64: 'AAE=', // pragma: allowlist secret
      keyDerivationSalt: 'AA==',
      keyDerivationAlg: 'argon2id',
      preferencesKeyHandle: 'PREFS_HANDLE',
    })),
    createSessionBindingKey: jest.fn(),
    signSessionRefreshProof: jest.fn(),
    deleteSessionBindingKey: jest.fn(async () => {}),
    deleteAllSessionBindingKeys: jest.fn(async () => {}),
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
      preferencesKeyHandle: 'PREFS_HANDLE',
      publicKeySpkiBase64: 'AAAA',
    })),
    deleteIdentity: jest.fn(async () => {}),
    saveSession: jest.fn(async () => {}),
    loadSession: jest.fn(async () => null),
    deleteSession: jest.fn(async () => {}),
    randomId: jest.fn(async () => '00000000-0000-4000-8000-000000000001'),
    clearAttachments: jest.fn(async () => {}),
    nativeErrorCode: (err: unknown) => {
      const code = (err as { code?: unknown } | null)?.code;
      return typeof code === 'string' && code.startsWith('E_CONCORD_CRYPTO')
        ? code
        : null;
    },
  };
});

const BASE_ORIGIN = 'https://api.example.test';
const BASE_API = `${BASE_ORIGIN}/api/v1`;
const MACHINE_ID = '00000000-0000-4000-8000-000000000002';
const KEY_ID = '0F8FAD5B-D9CB-469F-A165-70867728950E' as KeyHandle;
const KEY_ID_2 = '1F8FAD5B-D9CB-469F-A165-70867728950E' as KeyHandle;
const THUMBPRINT = 'A'.repeat(43);

const E2EE_KEYS = {
  wrapped_private_key: 'V1JBUA==', // pragma: allowlist secret
  key_derivation_salt: 'U0FMVA==',
  key_derivation_alg: 'argon2id',
};

const STORE_KEYS = {
  wrappedPrivateKey: 'V1JBUA==', // pragma: allowlist secret
  keyDerivationSalt: 'U0FMVA==',
  keyDerivationAlg: 'argon2id',
};

type QueuedResponse = {
  status: number;
  body: Record<string, unknown>;
};

type RecordedCall = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

function makeFetch(queue: QueuedResponse[]) {
  const calls: RecordedCall[] = [];
  let idx = 0;
  const spy = jest.fn(
    async (
      input: Parameters<Fetch>[0],
      init?: Parameters<Fetch>[1],
    ): Promise<Response> => {
      const url = typeof input === 'string' ? input : String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const rawBody = typeof init?.body === 'string' ? init.body : undefined;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers,
        body: rawBody ? JSON.parse(rawBody) : undefined,
      });
      const next = queue[idx];
      idx += 1;
      if (!next) {
        throw new Error(`Unexpected fetch call #${idx} to ${url}`);
      }
      return {
        ok: next.status >= 200 && next.status < 300,
        status: next.status,
        json: async () => next.body,
      } as unknown as Response;
    },
  );
  return {
    fetchImpl: spy as unknown as Fetch,
    spy,
    calls,
  };
}

function makeBinder(
  overrides: Partial<jest.Mocked<SessionBinder>> = {},
): jest.Mocked<SessionBinder> {
  return {
    createKey: jest.fn(async () => ({
      keyId: KEY_ID,
      jwkThumbprint: THUMBPRINT,
    })),
    signProof: jest.fn<
      Promise<string>,
      [KeyHandle, 'POST', string, string | null, number | null]
    >(async () => 'hdr.pay.sig'),
    deleteKey: jest.fn<Promise<void>, [KeyHandle]>(async () => {}),
    deleteAllKeys: jest.fn(async () => {}),
    ...overrides,
  };
}

function authPayload(
  refreshToken = 'rt-1', // pragma: allowlist secret
  sessionId = 'sess-1',
) {
  return {
    access_token: 'at-1', // pragma: allowlist secret
    refresh_token: refreshToken,
    session_id: sessionId,
    expires_in: 900,
    user: { id: 'user-1' },
    e2ee_keys: E2EE_KEYS,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('ConcordApi ADR-0050 DPoP session binding', () => {
  it('login sends DPoP header, persists bindingKeyId in saved(), and clears unused key on failure', async () => {
    const { fetchImpl, calls } = makeFetch([
      { status: 401, body: { code: 'invalid_credentials' } },
      { status: 200, body: authPayload() },
    ]);
    const binder = makeBinder({
      createKey: jest
        .fn()
        .mockResolvedValueOnce({ keyId: KEY_ID, jwkThumbprint: THUMBPRINT })
        .mockResolvedValueOnce({ keyId: KEY_ID_2, jwkThumbprint: THUMBPRINT }),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    await expect(api.login('u@example.test', 'wrong')).rejects.toMatchObject({
      status: 401,
      code: 'invalid_credentials',
    });
    expect(binder.signProof).toHaveBeenNthCalledWith(
      1,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/login`,
      null,
      null,
    );
    expect(calls[0].headers.DPoP).toBe('hdr.pay.sig');
    expect(binder.deleteKey).toHaveBeenCalledWith(KEY_ID);
    expect(api.saved()).toBeNull();

    const loginResult = await api.login('u@example.test', 'right');
    expect(loginResult.kind).toBe('signed_in');
    expect(binder.signProof).toHaveBeenNthCalledWith(
      2,
      KEY_ID_2,
      'POST',
      `${BASE_API}/auth/login`,
      null,
      null,
    );
    expect(calls[1].headers.DPoP).toBe('hdr.pay.sig');
    expect(api.saved()).toEqual({
      refreshToken: 'rt-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      bindingKeyId: KEY_ID_2,
    });
  });

  it('login continues unbound when createKey rejects with E_CONCORD_CRYPTO_NOSECUREHARDWARE', async () => {
    const { fetchImpl, calls } = makeFetch([
      { status: 200, body: authPayload() },
    ]);
    const binder = makeBinder({
      createKey: jest.fn(async () => {
        throw Object.assign(new Error('No secure hardware'), {
          code: 'E_CONCORD_CRYPTO_NOSECUREHARDWARE',
        });
      }),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    const result = await api.login('u@example.test', 'pw');
    expect(result.kind).toBe('signed_in');
    expect(binder.signProof).not.toHaveBeenCalled();
    expect(calls[0].headers.DPoP).toBeUndefined();
    expect(api.saved()).toEqual({
      refreshToken: 'rt-1',
      sessionId: 'sess-1',
      userId: 'user-1',
    });
    expect(api.saved()?.bindingKeyId).toBeUndefined();
  });

  it('verifyMfa binds the session with a DPoP header', async () => {
    const { fetchImpl, calls } = makeFetch([
      {
        status: 200,
        body: {
          mfa_required: true,
          mfa_challenge_token: 'chal-1',
          methods: ['totp'],
        },
      },
      { status: 200, body: authPayload() },
    ]);
    const binder = makeBinder({
      signProof: jest
        .fn()
        .mockResolvedValueOnce('hdr.pay.login')
        .mockResolvedValueOnce('hdr.pay.mfa'),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    const challenge = await api.login('u@example.test', 'pw');
    expect(challenge).toEqual({
      kind: 'mfa',
      challengeToken: 'chal-1',
      methods: ['totp'],
    });

    await api.verifyMfa('chal-1', 'totp', '123456');
    expect(binder.createKey).toHaveBeenCalledTimes(1);
    expect(binder.signProof).toHaveBeenNthCalledWith(
      2,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/mfa/verify`,
      null,
      null,
    );
    expect(calls[1].url).toBe(`${BASE_API}/auth/mfa/verify`);
    expect(calls[1].headers.DPoP).toBe('hdr.pay.mfa');
    expect(api.saved()).toEqual({
      refreshToken: 'rt-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      bindingKeyId: KEY_ID,
    });
  });

  it('refresh sends DPoP proof for a bound session and preserves bindingKeyId', async () => {
    const { fetchImpl, calls } = makeFetch([
      { status: 200, body: authPayload('rt-1', 'sess-1') },
      { status: 200, body: authPayload('rt-2', 'sess-2') },
    ]);
    const binder = makeBinder({
      signProof: jest
        .fn()
        .mockResolvedValueOnce('hdr.pay.login')
        .mockResolvedValueOnce('hdr.pay.refresh'),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    await api.login('u@example.test', 'pw');
    await api.refresh();

    expect(binder.signProof).toHaveBeenNthCalledWith(
      2,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/refresh`,
      'rt-1',
      null,
    );
    expect(calls[1].url).toBe(`${BASE_API}/auth/refresh`);
    expect(calls[1].headers['X-Refresh-Token']).toBe('rt-1');
    expect(calls[1].headers.DPoP).toBe('hdr.pay.refresh');
    expect(api.saved()).toEqual({
      refreshToken: 'rt-2',
      sessionId: 'sess-2',
      userId: 'user-1',
      bindingKeyId: KEY_ID,
    });
  });

  it('refresh fails closed and never strips DPoP when signProof throws', async () => {
    const { fetchImpl, calls } = makeFetch([
      { status: 200, body: authPayload('rt-1', 'sess-1') },
    ]);
    const binder = makeBinder({
      signProof: jest
        .fn()
        .mockResolvedValueOnce('hdr.pay.login')
        .mockRejectedValueOnce(new Error('keychain locked')),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;
    const onExpired = jest.fn();
    api.onExpired = onExpired;

    await api.login('u@example.test', 'pw');
    await expect(api.refresh()).rejects.toMatchObject({
      status: 401,
      code: 'refresh_pop_invalid',
    });

    expect(calls).toHaveLength(1);
    expect(api.saved()).toBeNull();
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(binder.deleteKey).toHaveBeenCalledWith(KEY_ID);
  });

  it('refresh fails closed and never strips DPoP when sessionBinder is null on a bound session', async () => {
    const { fetchImpl, calls } = makeFetch([]);
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = null;
    const onExpired = jest.fn();
    api.onExpired = onExpired;

    await expect(
      api.resume({
        refreshToken: 'rt-1',
        sessionId: 'sess-1',
        userId: 'user-1',
        bindingKeyId: KEY_ID,
      }),
    ).rejects.toMatchObject({
      status: 401,
      code: 'refresh_pop_required',
    });

    expect(calls).toHaveLength(0);
    expect(api.saved()).toBeNull();
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it('refresh retries at most once with iatSeconds: serverTime on 401 refresh_pop_stale_iat', async () => {
    const serverTime = 1700000123;
    const { fetchImpl, calls } = makeFetch([
      { status: 200, body: authPayload('rt-1', 'sess-1') },
      {
        status: 401,
        body: { code: 'refresh_pop_stale_iat', server_time: serverTime },
      },
      { status: 200, body: authPayload('rt-2', 'sess-2') },
    ]);
    const binder = makeBinder({
      signProof: jest
        .fn()
        .mockResolvedValueOnce('hdr.pay.login')
        .mockResolvedValueOnce('hdr.pay.stale')
        .mockResolvedValueOnce('hdr.pay.synced'),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    await api.login('u@example.test', 'pw');
    await api.refresh();

    expect(binder.signProof).toHaveBeenNthCalledWith(
      2,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/refresh`,
      'rt-1',
      null,
    );
    expect(binder.signProof).toHaveBeenNthCalledWith(
      3,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/refresh`,
      'rt-1',
      serverTime,
    );
    expect(calls[1].headers.DPoP).toBe('hdr.pay.stale');
    expect(calls[2].headers.DPoP).toBe('hdr.pay.synced');
    expect(api.saved()?.refreshToken).toBe('rt-2');

    // A second consecutive 401 refresh_pop_stale_iat must not retry again.
    const { fetchImpl: secondFetch, calls: secondCalls } = makeFetch([
      { status: 200, body: authPayload('rt-1', 'sess-1') },
      {
        status: 401,
        body: { code: 'refresh_pop_stale_iat', server_time: serverTime },
      },
      {
        status: 401,
        body: { code: 'refresh_pop_stale_iat', server_time: serverTime + 1 },
      },
    ]);
    const secondBinder = makeBinder();
    const secondApi = new ConcordApi(BASE_ORIGIN, MACHINE_ID, secondFetch);
    secondApi.sessionBinder = secondBinder;
    await secondApi.login('u@example.test', 'pw');
    await expect(secondApi.refresh()).rejects.toMatchObject({
      status: 401,
      code: 'refresh_pop_stale_iat',
    });
    expect(secondCalls).toHaveLength(3);
    expect(secondBinder.deleteKey).toHaveBeenCalledWith(KEY_ID);
  });

  it('refresh retries at most once with a fresh proof on 401 refresh_pop_replayed', async () => {
    const { fetchImpl, calls } = makeFetch([
      { status: 200, body: authPayload('rt-1', 'sess-1') },
      { status: 401, body: { code: 'refresh_pop_replayed' } },
      { status: 200, body: authPayload('rt-2', 'sess-2') },
    ]);
    const binder = makeBinder({
      signProof: jest
        .fn()
        .mockResolvedValueOnce('hdr.pay.login')
        .mockResolvedValueOnce('hdr.pay.first')
        .mockResolvedValueOnce('hdr.pay.fresh'),
    });
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    await api.login('u@example.test', 'pw');
    await api.refresh();

    expect(binder.signProof).toHaveBeenNthCalledWith(
      2,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/refresh`,
      'rt-1',
      null,
    );
    expect(binder.signProof).toHaveBeenNthCalledWith(
      3,
      KEY_ID,
      'POST',
      `${BASE_API}/auth/refresh`,
      'rt-1',
      null,
    );
    expect(calls[1].headers.DPoP).toBe('hdr.pay.first');
    expect(calls[2].headers.DPoP).toBe('hdr.pay.fresh');
    expect(api.saved()?.refreshToken).toBe('rt-2');

    // A second consecutive 401 refresh_pop_replayed must not retry again.
    const { fetchImpl: secondFetch, calls: secondCalls } = makeFetch([
      { status: 200, body: authPayload('rt-1', 'sess-1') },
      { status: 401, body: { code: 'refresh_pop_replayed' } },
      { status: 401, body: { code: 'refresh_pop_replayed' } },
    ]);
    const secondBinder = makeBinder();
    const secondApi = new ConcordApi(BASE_ORIGIN, MACHINE_ID, secondFetch);
    secondApi.sessionBinder = secondBinder;
    await secondApi.login('u@example.test', 'pw');
    await expect(secondApi.refresh()).rejects.toMatchObject({
      status: 401,
      code: 'refresh_pop_replayed',
    });
    expect(secondCalls).toHaveLength(3);
    expect(secondBinder.deleteKey).toHaveBeenCalledWith(KEY_ID);
  });

  it('logout deletes bindingKeyId', async () => {
    const { fetchImpl, calls } = makeFetch([
      { status: 200, body: authPayload() },
      { status: 200, body: {} },
    ]);
    const binder = makeBinder();
    const api = new ConcordApi(BASE_ORIGIN, MACHINE_ID, fetchImpl);
    api.sessionBinder = binder;

    await api.login('u@example.test', 'pw');
    await api.logout();

    expect(calls[1].url).toBe(`${BASE_API}/auth/logout`);
    expect(binder.deleteKey).toHaveBeenCalledTimes(1);
    expect(binder.deleteKey).toHaveBeenCalledWith(KEY_ID);
    expect(api.saved()).toBeNull();
  });
});

describe('createSessionStore bindingKeyId persistence', () => {
  function makeMockApi(bindingKeyId?: KeyHandle) {
    const wsReconnect = {
      active: true,
      assertCanOpen: jest.fn(),
      recordOverload: jest.fn(),
      retire: jest.fn(function (this: { active: boolean }) {
        this.active = false;
      }),
    };
    const tokens = bindingKeyId
      ? {
          refreshToken: 'rt-1',
          sessionId: 'sess-1',
          userId: 'user-1',
          bindingKeyId,
        }
      : { refreshToken: 'rt-1', sessionId: 'sess-1', userId: 'user-1' };
    return {
      userId: 'user-1',
      wsReconnect,
      onExpired: null as (() => void) | null,
      onRotated: null as (() => void) | null,
      saved: jest.fn(() => tokens),
      resume: jest.fn(async (_saved: Record<string, unknown>) => {}),
      login: jest.fn(async () => ({ kind: 'signed_in', keys: STORE_KEYS })),
      logout: jest.fn(async () => {}),
    };
  }

  it('persists and restores a valid uppercase UUID bindingKeyId', async () => {
    const api = makeMockApi(KEY_ID);
    const useStore = createSessionStore(() => api as unknown as ConcordApi);
    useStore.setState({ stage: { kind: 'signed_out' } });

    await useStore.getState().signIn(BASE_ORIGIN, 'u@example.test', 'pw');
    const saveMock = saveSession as jest.Mock;
    expect(saveMock).toHaveBeenCalled();
    const persisted = JSON.parse(saveMock.mock.calls.at(-1)[0]);
    expect(persisted.bindingKeyId).toBe(KEY_ID);

    const resumedApi = makeMockApi(KEY_ID);
    const restoreStore = createSessionStore(
      () => resumedApi as unknown as ConcordApi,
    );
    restoreStore.setState({ stage: { kind: 'starting' } });
    (loadSession as jest.Mock).mockResolvedValueOnce(JSON.stringify(persisted));

    await restoreStore.getState().restore();
    expect(resumedApi.resume).toHaveBeenCalledWith({
      server: BASE_ORIGIN,
      machineId: '00000000-0000-4000-8000-000000000001',
      refreshToken: 'rt-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      bindingKeyId: KEY_ID,
    });
  });

  it.each([
    '0f8fad5b-d9cb-469f-a165-70867728950e',
    'not-a-uuid',
    '',
    42,
    null,
  ])('ignores malformed bindingKeyId (%p) on restore', async badKeyId => {
    const api = makeMockApi();
    const useStore = createSessionStore(() => api as unknown as ConcordApi);
    useStore.setState({ stage: { kind: 'starting' } });
    (loadSession as jest.Mock).mockResolvedValueOnce(
      JSON.stringify({
        server: BASE_ORIGIN,
        machineId: MACHINE_ID,
        refreshToken: 'rt-1',
        sessionId: 'sess-1',
        userId: 'user-1',
        bindingKeyId: badKeyId,
      }),
    );

    await useStore.getState().restore();
    expect(api.resume).toHaveBeenCalledWith({
      server: BASE_ORIGIN,
      machineId: MACHINE_ID,
      refreshToken: 'rt-1',
      sessionId: 'sess-1',
      userId: 'user-1',
    });
    const passed = api.resume.mock.calls[0][0] as Record<string, unknown>;
    expect(passed.bindingKeyId).toBeUndefined();
  });
});
