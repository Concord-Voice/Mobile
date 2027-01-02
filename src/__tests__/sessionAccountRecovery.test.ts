import { ApiError, ConcordApi } from '../core/ConcordApi';
import { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import { createSessionStore } from '../state/session';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import { useChatStore } from '../stores/chatStore';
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
      onAccountInRecovery: undefined as
        | ((apiBase: string, portalUrl: string | null) => void)
        | undefined,
      onExpired: undefined as (() => void) | undefined,
      onRotated: undefined as (() => void) | undefined,
      resume: jest.fn(async () => {}),
      me: jest.fn(async () => ({
        userId: 'user-42',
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

    clearKeysSpy.mockRestore();
    resetAllSpy.mockRestore();
    enterRecoverySpy.mockRestore();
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
});
