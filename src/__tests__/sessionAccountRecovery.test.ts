import { ApiError, ConcordApi } from '../core/ConcordApi';
import { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import { createSessionStore } from '../state/session';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import { useChatStore } from '../stores/chatStore';
import { useSecurityStore } from '../stores/securityStore';
import * as resetAllModule from '../stores/resetAll';
import { device, live, native } from './support/splitCrypto';

jest.mock(
  '../ConcordCrypto',
  () => jest.requireActual('./support/splitCrypto').native,
);

const API_ORIGIN = 'https://api.example.test';
const API_BASE = `${API_ORIGIN}/api/v1`;

function makeJsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  const raw = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        headers[name] ?? headers[name.toLowerCase()] ?? null,
    },
    json: async () => body,
    text: async () => raw,
  } as unknown as Response;
}

function makeStreamResponse(
  status: number,
  chunks: Uint8Array[],
  headers: Record<string, string> = {},
): { response: Response; cancel: jest.Mock } {
  let index = 0;
  const cancel = jest.fn(async () => {});
  const response = {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        headers[name] ?? headers[name.toLowerCase()] ?? null,
    },
    body: {
      getReader: () => ({
        read: async () => {
          if (index >= chunks.length) {
            return { done: true, value: undefined };
          }
          return { done: false, value: chunks[index++] };
        },
        cancel,
      }),
    },
  } as unknown as Response;
  return { response, cancel };
}

function encodeUtf8(value: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    bytes.push(value.charCodeAt(i) % 256);
  }
  return new Uint8Array(bytes);
}

function signedInApi(fetchImpl: jest.Mock): ConcordApi {
  const api = new ConcordApi(API_ORIGIN, 'machine-1', fetchImpl);
  (
    api as unknown as {
      session: {
        accessToken: string;
        refreshToken: string;
        sessionId: string;
        userId: string;
      };
    }
  ).session = {
    accessToken: 'acc-initial',
    refreshToken: 'ref-initial',
    sessionId: 'sess-1',
    userId: 'user-1',
  };
  return api;
}

describe('ConcordApi account recovery & account auth methods', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    live.clear();
    device.memory = null;
    useAccountRecoveryStore.getState().reset();
  });

  it('triggers recovery for a multipart reporting response', async () => {
    const fetchMock = jest.fn(async () =>
      makeJsonResponse(403, {
        code: 'account_in_recovery',
        portal_url: 'https://portal.example.test/api',
      }),
    );
    const api = signedInApi(fetchMock);
    const onRecovery = jest.fn();
    api.onAccountInRecovery = onRecovery;

    const response = await api.e2eeRawMultipartRequest(
      '/reports/screenshots',
      new FormData(),
    );

    expect(response.ok).toBe(false);
    expect(response.status).toBe(403);
    expect(onRecovery).toHaveBeenCalledWith(
      API_BASE,
      'https://portal.example.test/api',
    );
  });

  it('allowlists ApiError.details and triggers onAccountInRecovery in request()', async () => {
    const fetchMock = jest.fn(async () =>
      makeJsonResponse(403, {
        code: 'account_in_recovery',
        error: 'raw secret text must not leak',
        extra_key: 'dropped',
        portal_url: 'https://portal.example.test/api',
      }),
    );
    const api = signedInApi(fetchMock);
    const onRecovery = jest.fn();
    api.onAccountInRecovery = onRecovery;

    let caught: unknown;
    try {
      await api.getMe();
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiError);
    const apiErr = caught as ApiError;
    expect(apiErr.status).toBe(403);
    expect(apiErr.code).toBe('account_in_recovery');
    expect(apiErr.details).toEqual({
      portal_url: 'https://portal.example.test/api',
    });
    expect(apiErr.details).not.toHaveProperty('error');
    expect(apiErr.details).not.toHaveProperty('extra_key');
    expect(onRecovery).toHaveBeenCalledWith(
      API_BASE,
      'https://portal.example.test/api',
    );
  });

  it('triggers onAccountInRecovery in e2eeRawRequest() without throwing', async () => {
    const fetchMock = jest.fn(async () =>
      makeJsonResponse(403, {
        error_code: 'account_in_recovery',
        portal_url: 'https://api.example.test/recovery/',
      }),
    );
    const api = signedInApi(fetchMock);
    const onRecovery = jest.fn();
    api.onAccountInRecovery = onRecovery;

    const res = await api.e2eeRawRequest('POST', '/e2ee/test', { a: 1 });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(onRecovery).toHaveBeenCalledWith(
      API_BASE,
      'https://api.example.test/recovery/',
    );
  });

  it('reads /auth/ws-ticket 403 via bounded stream getReader() and cancels oversized bodies without masking 403', async () => {
    const validStream = makeStreamResponse(403, [
      encodeUtf8(
        JSON.stringify({
          code: 'account_in_recovery',
          portal_url: 'https://api.example.test/recovery/',
        }),
      ),
    ]);
    const oversizedStream = makeStreamResponse(403, [
      new Uint8Array(70_000).fill(65),
    ]);

    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(validStream.response)
      .mockResolvedValueOnce(oversizedStream.response);
    const api = signedInApi(fetchMock);
    const onRecovery = jest.fn();
    api.onAccountInRecovery = onRecovery;

    await expect(api.wsTicket()).rejects.toMatchObject({
      status: 403,
      code: 'account_in_recovery',
    });
    expect(onRecovery).toHaveBeenCalledWith(
      API_BASE,
      'https://api.example.test/recovery/',
    );

    await expect(api.wsTicket()).rejects.toMatchObject({
      status: 403,
      code: undefined,
    });
    expect(oversizedStream.cancel).toHaveBeenCalledTimes(1);
  });

  it('reads /auth/ws-ticket 403 via text() 64 KiB UTF-8 cap and json() fallback', async () => {
    const oversizedText = 'x'.repeat(66_000);
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: { get: () => null },
        text: async () =>
          JSON.stringify({
            code: 'account_in_recovery',
            portal_url: 'https://api.example.test/recovery/',
          }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: { get: () => null },
        text: async () => oversizedText,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        headers: { get: () => null },
        json: async () => ({
          code: 'account_in_recovery',
          portal_url: 'https://api.example.test/recovery/',
        }),
      });
    const api = signedInApi(fetchMock);
    const onRecovery = jest.fn();
    api.onAccountInRecovery = onRecovery;

    await expect(api.wsTicket()).rejects.toMatchObject({
      status: 403,
      code: 'account_in_recovery',
    });
    await expect(api.wsTicket()).rejects.toMatchObject({
      status: 403,
      code: undefined,
    });
    await expect(api.wsTicket()).rejects.toMatchObject({
      status: 403,
      code: 'account_in_recovery',
    });
    expect(onRecovery).toHaveBeenCalledTimes(2);
  });

  it('adoptContinuationTokens swaps tokens and notifies listeners; throws when signed out', () => {
    const api = signedInApi(jest.fn());
    const onRotated = jest.fn();
    const onTokenRefreshed = jest.fn();
    api.onRotated = onRotated;
    api.onTokenRefreshed = onTokenRefreshed;

    api.adoptContinuationTokens({
      access_token: 'acc-new',
      refresh_token: 'ref-new',
      expires_in: 900,
    });
    expect(api.saved()).toMatchObject({
      refreshToken: 'ref-new',
      sessionId: 'sess-1',
      userId: 'user-1',
    });
    expect(onRotated).toHaveBeenCalledTimes(1);
    expect(onTokenRefreshed).toHaveBeenCalledWith('acc-new', expect.any(Number));

    api.adoptContinuationTokens({
      access_token: 'acc-new-2',
      refresh_token: 'ref-new-2',
    });
    expect(api.saved()).toMatchObject({
      refreshToken: 'ref-new-2',
    });

    const signedOutApi = new ConcordApi(API_ORIGIN, 'machine-1', jest.fn());
    expect(() =>
      signedOutApi.adoptContinuationTokens({
        access_token: 'a',
        refresh_token: 'b',
      }),
    ).toThrow('Not signed in');
  });

  it('supports account auth methods and extended getMe()', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          sent: true,
          method: 'phone',
          expires_at: '2027-01-02T05:00:00Z',
          retry_after: '60',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          challenge_id: 'fc-1',
          masked_email: 'a***@example.test',
          expires_at: '2027-01-02T05:00:00Z',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          change_id: 'ec-1',
          new_email: 'new@example.test',
        }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          email: 'new@example.test',
          email_verified: true,
          access_token: 'acc-2',
          refresh_token: 'ref-2',
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, { ok: true }))
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          user: {
            id: 'user-1',
            email: 'new@example.test',
            username: 'alice',
            email_verified: true,
            auth_provider: 'password',
            has_password: true,
            pending_email: null,
            account_in_recovery: false,
            post_recovery_cooldown_until: '2027-01-05T00:00:00Z',
          },
        }),
      );

    const api = signedInApi(fetchMock);
    expect(
      await api.sendSecondaryMfaCode({
        secondary_challenge_id: 'sc-1',
        method: 'phone',
        route: 'text',
      }),
    ).toMatchObject({ sent: true, method: 'phone' });
    expect(await api.sendForgotPasswordEmailCode()).toMatchObject({
      challenge_id: 'fc-1',
    });
    expect(
      await api.beginPrimaryEmailChange({
        new_email: 'new@example.test',
        password: 'pw',
      }),
    ).toMatchObject({ change_id: 'ec-1' });
    expect(
      await api.confirmPrimaryEmailChange({
        change_id: 'ec-1',
        code: '123456',
      }),
    ).toMatchObject({ email: 'new@example.test', email_verified: true });
    expect(
      await api.changePassword({
        current_password: 'old' as never,
        new_password: 'new' as never,
        wrapped_private_key: 'w',
        key_derivation_salt: 's',
        key_derivation_alg: 'concord-split-v1' as never,
        credential_descriptor: 'd',
      }),
    ).toEqual({ ok: true });
    expect(await api.getMe()).toMatchObject({
      id: 'user-1',
      email: 'new@example.test',
      emailVerified: true,
      authProvider: 'password',
      hasPassword: true,
      pendingEmail: null,
      accountInRecovery: false,
      postRecoveryCooldownUntil: '2027-01-05T00:00:00Z',
    });
  });
});

describe('MobileWebSocketClient account_in_recovery handling', () => {
  it('halts reconnects and calls onAccountInRecovery on 403 account_in_recovery', async () => {
    jest.useFakeTimers();
    const api = signedInApi(
      jest.fn(async () =>
        makeJsonResponse(403, {
          code: 'account_in_recovery',
          portal_url: 'https://api.example.test/recovery/',
        }),
      ),
    );
    const onRecovery = jest.fn();
    const client = new MobileWebSocketClient(api, {
      onAccountInRecovery: onRecovery,
      createSocket: () => {
        throw new Error('socket should not open');
      },
    });

    client.connect();
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }

    expect(onRecovery).toHaveBeenCalledWith(
      API_BASE,
      'https://api.example.test/recovery/',
    );
    expect(client.connectionState).toBe('error');

    // No further reconnect attempts should happen after terminal halt.
    const callsAfterHalt = (api as unknown as { fetchImpl: jest.Mock }).fetchImpl
      .mock.calls.length;
    jest.advanceTimersByTime(60_000);
    await Promise.resolve();
    expect(
      (api as unknown as { fetchImpl: jest.Mock }).fetchImpl.mock.calls,
    ).toHaveLength(callsAfterHalt);

    client.disconnect();
    jest.useRealTimers();
  });
});

describe('session lockdown, continuation adoption, and fail-closed reauth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    live.clear();
    device.memory = null;
    useAccountRecoveryStore.getState().reset();
    useChatStore.getState().reset();
  });

  it('enterAccountRecoveryLockdown executes teardown in order and preserves portalUrl after resetAllStores()', async () => {
    const order: string[] = [];
    const retireSpy = jest.fn(() => order.push('ws_retire'));
    const clearKeysSpy = jest
      .spyOn(e2eeService, 'clearKeys')
      .mockImplementation(() => {
        order.push('clear_keys');
      });
    const resetAllSpy = jest
      .spyOn(resetAllModule, 'resetAllStores')
      .mockImplementation(() => {
        order.push('reset_all_stores');
        useAccountRecoveryStore.getState().reset();
      });
    const enterRecoveryOrig = useAccountRecoveryStore.getState().enterRecovery;
    const enterRecoverySpy = jest
      .spyOn(useAccountRecoveryStore.getState(), 'enterRecovery')
      .mockImplementation(input => {
        order.push('enter_recovery');
        enterRecoveryOrig(input);
      });
    native.deleteIdentity.mockImplementation(async () => {
      order.push('delete_identity');
    });

    const mockApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: retireSpy, active: true },
      invalidateLocalSession: jest.fn(() => {
        order.push('invalidate_local');
        retireSpy();
      }),
      onAccountInRecovery: undefined as
        | ((apiBase: string, portalUrl: string | null) => void)
        | undefined,
      onExpired: undefined as (() => void) | undefined,
      onRotated: undefined as (() => void) | undefined,
      resume: jest.fn(async () => {}),
      getMe: jest.fn(async () => ({
        id: 'user-42',
        username: 'alice',
        displayName: 'Alice',
      })),
      saved: () => ({
        refreshToken: 'r',
        sessionId: 's',
        userId: 'user-42',
      }),
      adoptContinuationTokens: jest.fn(),
      logout: jest.fn(async () => {}),
    } as unknown as ConcordApi;

    native.loadSession.mockResolvedValueOnce(
      JSON.stringify({
        server: API_ORIGIN,
        machineId: 'machine-1',
        refreshToken: 'r',
        sessionId: 's',
        userId: 'user-42',
      }),
    );

    const useSession = createSessionStore(() => mockApi);
    try {
      await useSession.getState().restore();
      useSession.setState({
        api: mockApi,
        stage: {
          kind: 'signed_in',
          userId: 'user-42',
          username: 'alice',
        } as never,
      });

      await useSession
        .getState()
        .enterAccountRecoveryLockdown(
          API_BASE,
          'https://portal.example.test/api',
        );

      expect(order).toEqual([
        'invalidate_local',
        'ws_retire',
        'clear_keys',
        'reset_all_stores',
        'enter_recovery',
        'delete_identity',
      ]);
      expect(useAccountRecoveryStore.getState()).toMatchObject({
        inRecovery: true,
        hasActiveSession: true,
        recoveryPortalUrl: 'https://portal.example.test/recovery/',
      });
      expect(useSession.getState().stage).toEqual({
        kind: 'in_recovery',
        hasActiveSession: true,
        portalUrl: 'https://portal.example.test/recovery/',
      });
    } finally {
      clearKeysSpy.mockRestore();
      resetAllSpy.mockRestore();
      enterRecoverySpy.mockRestore();
      useAccountRecoveryStore.setState({ enterRecovery: enterRecoveryOrig });
      e2eeService.clearKeys();
    }
  });

  it('adoptContinuationSession returns false when origin or api is unavailable', async () => {
    const useSession = createSessionStore();
    expect(
      await useSession.getState().adoptContinuationSession({
        access_token: 'a',
        refresh_token: 'r',
      }),
    ).toBe(false);
  });

  it('failClosedToReauth signs out and records postRecoveryReloginNotice', async () => {
    const mockApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      logout: jest.fn(async () => {}),
    } as unknown as ConcordApi;

    const useSession = createSessionStore(() => mockApi);
    useSession.setState({
      api: mockApi,
      stage: {
        kind: 'signed_in',
        userId: 'user-1',
        username: 'alice',
        accessToken: 'a',
      } as never,
    });

    await useSession
      .getState()
      .failClosedToReauth('Please sign in again after password change.');

    expect(useSession.getState().stage).toEqual({ kind: 'signed_out' });
    expect(useAccountRecoveryStore.getState().postRecoveryReloginNotice).toBe(
      'Please sign in again after password change.',
    );
  });

  it('invalidateLocalSession clears tokens, retires wsReconnect, deletes binding key, and discards in-flight refresh', async () => {
    let resolveRefresh!: (res: Response) => void;
    const refreshPromise = new Promise<Response>(resolve => {
      resolveRefresh = resolve;
    });
    const fetchMock = jest.fn(() => refreshPromise);
    const api = new ConcordApi(API_ORIGIN, 'machine-1', fetchMock);
    const deleteKey = jest.fn(async () => {});
    api.sessionBinder = {
      createKey: jest.fn(),
      signProof: jest.fn(async () => 'proof'),
      deleteKey,
      deleteAllKeys: jest.fn(async () => {}),
    };
    (
      api as unknown as {
        session: {
          accessToken: string;
          refreshToken: string;
          sessionId: string;
          userId: string;
          bindingKeyId: string;
        };
      }
    ).session = {
      accessToken: 'acc-1',
      refreshToken: 'ref-1',
      sessionId: 'sess-1',
      userId: 'user-1',
      bindingKeyId: '00000000-0000-0000-0000-000000000001',
    };

    const prevGen = api.authGeneration;
    const inFlight = api.refresh();
    api.invalidateLocalSession();

    expect(api.authGeneration).toBe(prevGen + 1);
    expect(api.saved()).toBeNull();
    expect(api.accessToken).toBeNull();
    expect(api.wsReconnect.active).toBe(false);
    expect(deleteKey).toHaveBeenCalledWith(
      '00000000-0000-0000-0000-000000000001',
    );

    resolveRefresh(
      makeJsonResponse(200, {
        access_token: 'acc-late',
        refresh_token: 'ref-late',
        session_id: 'sess-1',
        user: { id: 'user-1' },
      }),
    );
    await inFlight;
    expect(api.saved()).toBeNull();
    expect(api.accessToken).toBeNull();
  });

  it('fences stale api.onAccountInRecovery and enterAccountRecoveryLockdown(initiatingApi)', async () => {
    const staleApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      invalidateLocalSession: jest.fn(),
      onAccountInRecovery: undefined as
        | ((apiBase: string, portalUrl: string | null) => void)
        | undefined,
      onExpired: undefined as (() => void) | undefined,
      resume: jest.fn(async () => {}),
      getMe: jest.fn(async () => ({ id: 'u1', username: 'u1' })),
    } as unknown as ConcordApi;
    const liveApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      invalidateLocalSession: jest.fn(),
      onAccountInRecovery: undefined as
        | ((apiBase: string, portalUrl: string | null) => void)
        | undefined,
      onExpired: undefined as (() => void) | undefined,
      resume: jest.fn(async () => {}),
      getMe: jest.fn(async () => ({ id: 'u2', username: 'u2' })),
    } as unknown as ConcordApi;

    let next = staleApi;
    const useSession = createSessionStore(() => next);
    native.loadSession
      .mockResolvedValueOnce(
        JSON.stringify({
          server: API_ORIGIN,
          machineId: 'machine-1',
          refreshToken: 'r1',
          sessionId: 's1',
          userId: 'u1',
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          server: API_ORIGIN,
          machineId: 'machine-1',
          refreshToken: 'r2',
          sessionId: 's2',
          userId: 'u2',
        }),
      );

    await useSession.getState().restore();
    next = liveApi;
    useSession.setState({ stage: { kind: 'signed_out' } });
    await useSession.getState().restore();

    staleApi.onAccountInRecovery?.(API_BASE, 'https://stale.example.test/api');
    await useSession
      .getState()
      .enterAccountRecoveryLockdown(
        API_BASE,
        'https://stale.example.test/api',
        staleApi,
      );

    expect(useSession.getState().api).toBe(liveApi);
    expect(useAccountRecoveryStore.getState().inRecovery).toBe(false);
    expect(liveApi.invalidateLocalSession).not.toHaveBeenCalled();
  });

  it('applyProfileRecoveryMetadata enforces API scoping, cooldown, and recovery lockdown', async () => {
    const mockApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      invalidateLocalSession: jest.fn(),
    } as unknown as ConcordApi;
    const staleApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      invalidateLocalSession: jest.fn(),
    } as unknown as ConcordApi;

    const useSession = createSessionStore(() => mockApi);
    useSession.setState({
      api: mockApi,
      stage: { kind: 'signed_in', userId: 'u1' },
    });

    useSession.getState().applyProfileRecoveryMetadata(staleApi, {
      id: 'u1',
      username: 'alice',
      accountInRecovery: true,
    });
    expect(useAccountRecoveryStore.getState().inRecovery).toBe(false);

    useSession.getState().applyProfileRecoveryMetadata(mockApi, {
      id: 'u1',
      username: 'alice',
      postRecoveryCooldownUntil: '2027-02-01T00:00:00Z',
    });
    expect(useAccountRecoveryStore.getState().cooldownUntil).toBe(
      '2027-02-01T00:00:00Z',
    );

    useSession.getState().applyProfileRecoveryMetadata(mockApi, {
      id: 'u1',
      username: 'alice',
      accountInRecovery: true,
    });
    await Promise.resolve();
    expect(useAccountRecoveryStore.getState().inRecovery).toBe(true);
    expect(useSession.getState().stage.kind).toBe('in_recovery');
  });

  it('failClosedToReauth is a no-op during in_recovery or for a stale initiatingApi', async () => {
    const staleApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      logout: jest.fn(async () => {}),
    } as unknown as ConcordApi;
    const liveApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      logout: jest.fn(async () => {}),
    } as unknown as ConcordApi;

    const useSession = createSessionStore(() => liveApi);
    useSession.setState({
      api: liveApi,
      stage: { kind: 'signed_in', userId: 'u2' },
    });

    await useSession.getState().failClosedToReauth('stale notice', staleApi);
    expect(useSession.getState().api).toBe(liveApi);
    expect(liveApi.logout).not.toHaveBeenCalled();

    useSession.setState({
      stage: {
        kind: 'in_recovery',
        hasActiveSession: true,
        portalUrl: null,
      },
    });
    await useSession.getState().failClosedToReauth('should ignore', liveApi);
    expect(useSession.getState().stage.kind).toBe('in_recovery');
    expect(liveApi.logout).not.toHaveBeenCalled();
  });

  it('completePasswordChange and completeForgotPasswordReset guard stale API, locked state, and post-await revalidation', async () => {
    const initSpy = jest
      .spyOn(e2eeService, 'initialize')
      .mockImplementation(() => {});
    const staleApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      adoptContinuationTokens: jest.fn(),
      saved: () => null,
      logout: jest.fn(async () => {}),
    } as unknown as ConcordApi;
    const liveApi = {
      apiOrigin: API_ORIGIN,
      apiBase: API_BASE,
      wsReconnect: { retire: jest.fn() },
      adoptContinuationTokens: jest.fn(),
      saved: () => ({ refreshToken: 'r2', sessionId: 's2', userId: 'u2' }),
      logout: jest.fn(async () => {}),
    } as unknown as ConcordApi;

    const useSession = createSessionStore(() => liveApi);
    useSession.setState({
      api: liveApi,
      identity: 'id-1' as never,
      stage: { kind: 'signed_in', userId: 'u2' },
    });
    useSecurityStore.getState().setLocked(false);

    // Stale initiatingApi: releases handles and leaves live session untouched.
    const okStale = await useSession.getState().completePasswordChange(
      {
        continuation: { access_token: 'a', refresh_token: 'r' },
        descriptor: { text: 'd', realm: 'r' } as never,
        wrapped: 'w',
        wrapKeyHandle: 'wrap-stale' as never,
        preferencesKeyHandle: 'prefs-stale' as never,
      },
      staleApi,
    );
    expect(okStale).toBe(false);
    expect(useSession.getState().api).toBe(liveApi);
    expect(initSpy).not.toHaveBeenCalled();

    // Locked state: rejects immediately without calling adoptContinuationTokens.
    useSecurityStore.getState().setLocked(true);
    const okLocked = await useSession.getState().completeForgotPasswordReset(
      {
        continuation: { access_token: 'a', refresh_token: 'r' },
        privateKeyHandle: 'priv-locked' as never,
        publicKey: 'pub',
        descriptor: { text: 'd', realm: 'r' } as never,
        wrapped: 'w',
        wrapKeyHandle: 'wrap-locked' as never,
        preferencesKeyHandle: 'prefs-locked' as never,
      },
      liveApi,
    );
    expect(okLocked).toBe(false);
    expect(liveApi.adoptContinuationTokens).not.toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();

    // Revalidation after await adoptContinuationSession: lock flips mid-await.
    useSecurityStore.getState().setLocked(false);
    const origAdopt = useSession.getState().adoptContinuationSession;
    useSession.setState({
      adoptContinuationSession: async (pair, initApi) => {
        const res = await origAdopt(pair, initApi);
        useSecurityStore.getState().setLocked(true);
        return res;
      },
    });
    const okPostAwait = await useSession.getState().completePasswordChange(
      {
        continuation: { access_token: 'a', refresh_token: 'r' },
        descriptor: { text: 'd', realm: 'r' } as never,
        wrapped: 'w',
        wrapKeyHandle: 'wrap-mid' as never,
        preferencesKeyHandle: 'prefs-mid' as never,
      },
      liveApi,
    );
    expect(okPostAwait).toBe(false);
    expect(initSpy).not.toHaveBeenCalled();

    useSecurityStore.getState().setLocked(false);
    initSpy.mockRestore();
  });

  it('wipes biometric identity when /auth/refresh returns account_in_recovery during restore', async () => {
    const deleteIdSpy = native.deleteIdentity.mockResolvedValueOnce(undefined);
    const api = new ConcordApi(
      API_ORIGIN,
      'machine-1',
      jest.fn(async () =>
        makeJsonResponse(403, {
          code: 'account_in_recovery',
          portal_url: 'https://api.example.test/recovery/',
        }),
      ),
    );
    native.loadSession.mockResolvedValueOnce(
      JSON.stringify({
        server: API_ORIGIN,
        machineId: 'machine-1',
        refreshToken: 'ref-1',
        sessionId: 'sess-1',
        userId: 'user-restore-99',
      }),
    );

    const useSession = createSessionStore(() => api);
    await useSession.getState().restore();
    await Promise.resolve();

    expect(useSession.getState().stage.kind).toBe('in_recovery');
    expect(deleteIdSpy).toHaveBeenCalledWith(`user-restore-99@${API_ORIGIN}`);
  });
});
