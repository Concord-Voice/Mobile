import { ApiError, ConcordApi } from '../core/ConcordApi';
import type { SocketLike } from '../core/DmSocket';
import { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import {
  MessageStorageCapacityError,
  WsRateLimitedError,
  WsReconnectGate,
} from '../core/wsEventBudget';
import { signInFields } from './support/signInFields';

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

const UUID_CLIENT = '11111111-1111-4111-8111-111111111111';
const UUID_USER = '22222222-2222-4222-8222-222222222222';
const UUID_CH1 = '33333333-3333-4333-8333-333333333333';
const UUID_SRV1 = '44444444-4444-4444-8444-444444444444';
const UUID_DM1 = '55555555-5555-4555-8555-555555555555';
const UUID_MSG2 = '66666666-6666-4666-8666-666666666666';
const UUID_MSG4 = '77777777-7777-4777-8777-777777777777';

type MockSocket = SocketLike & {
  url: string;
  sent: Array<{ type: string; data: Record<string, unknown> }>;
  close: jest.Mock<void, []>;
  handlersNullAtClose: boolean | null;
};

function createMockSocket(url: string): MockSocket {
  const socket: MockSocket = {
    url,
    sent: [],
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    handlersNullAtClose: null,
    send(raw: string) {
      socket.sent.push(
        JSON.parse(raw) as { type: string; data: Record<string, unknown> },
      );
    },
    close: jest.fn(() => {
      socket.handlersNullAtClose =
        socket.onopen === null &&
        socket.onmessage === null &&
        socket.onerror === null &&
        socket.onclose === null;
    }),
  };
  return socket;
}

type MockApi = {
  accessToken: string | null;
  sessionId: string | null;
  authGeneration: number;
  wsReconnect: WsReconnectGate;
  wsTicket: jest.Mock<Promise<string>, []>;
  wsUrl: jest.Mock<string, [string, { voiceRosterV2?: boolean }?]>;
};

function createMockApi(): MockApi {
  const gate = new WsReconnectGate(() => Date.now());
  return {
    accessToken: 'access-token-1',
    sessionId: 'session-1',
    authGeneration: 1,
    wsReconnect: gate,
    wsTicket: jest.fn(async () => 'ticket_valid-1.0'),
    wsUrl: jest.fn(
      (ticket: string, options?: { voiceRosterV2?: boolean }) =>
        `wss://chat.example.test/api/v1/ws?ticket=${encodeURIComponent(ticket)}${
          options?.voiceRosterV2 ? '&voice_roster_v2=1' : ''
        }`,
    ),
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('ConcordApi additive WS & auth lineage helpers', () => {
  it('tracks accessToken, authGeneration, onTokenRefreshed, wsUrl, and wsTicket validation', async () => {
    const fetchMock = jest.fn<
      Promise<Response>,
      [RequestInfo | URL, RequestInit?]
    >();
    const api = new ConcordApi('https://chat.example.test', 'machine-1', fetchMock);
    const refreshed: Array<[string, number]> = [];
    api.onTokenRefreshed = (token, generation) => {
      refreshed.push([token, generation]);
    };

    expect(api.accessToken).toBeNull();
    expect(api.authGeneration).toBe(0);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        access_token: 'tok-1',
        refresh_token: 'rt-1',
        session_id: 'sess-1',
        expires_in: 300,
        user: { id: UUID_USER },
        e2ee_keys: {
          wrapped_private_key: 'wrap', // pragma: allowlist secret
          key_derivation_salt: 'salt',
          key_derivation_alg: 'argon2id',
        },
      }),
    );
    await api.login(signInFields('user@example.test'));
    expect(api.accessToken).toBe('tok-1');
    expect(api.authGeneration).toBe(1);
    expect(refreshed).toEqual([['tok-1', 1]]);

    // Same-login refresh rotates token without advancing authGeneration.
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        access_token: 'tok-2',
        refresh_token: 'rt-2',
        session_id: 'sess-2',
        expires_in: 300,
      }),
    );
    await api.refresh();
    expect(api.accessToken).toBe('tok-2');
    expect(api.authGeneration).toBe(1);
    expect(refreshed).toEqual([
      ['tok-1', 1],
      ['tok-2', 1],
    ]);

    expect(api.wsUrl('abc.123-XYZ', { voiceRosterV2: true })).toBe(
      'wss://chat.example.test/api/v1/ws?ticket=abc.123-XYZ&voice_roster_v2=1',
    );
    expect(api.wsUrl('abc.123-XYZ')).toBe(
      'wss://chat.example.test/api/v1/ws?ticket=abc.123-XYZ',
    );

    fetchMock.mockResolvedValueOnce(jsonResponse({ ticket: 'valid_ticket.1-a' }));
    await expect(api.wsTicket()).resolves.toBe('valid_ticket.1-a');

    fetchMock.mockResolvedValueOnce(jsonResponse({ ticket: 'bad ticket with spaces' }));
    await expect(api.wsTicket()).rejects.toThrow('Invalid WebSocket ticket');

    fetchMock.mockResolvedValueOnce(jsonResponse({ ticket: 'a'.repeat(4097) }));
    await expect(api.wsTicket()).rejects.toThrow('Invalid WebSocket ticket');

    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await api.logout();
    expect(api.accessToken).toBeNull();
    expect(api.authGeneration).toBe(2);
  });
});

describe('MobileWebSocketClient', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(1_000_000);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function setup(
    options: {
      api?: MockApi;
      onClientVersionTooOld?: jest.Mock;
    } = {},
  ) {
    const api = options.api ?? createMockApi();
    const sockets: MockSocket[] = [];
    const client = new MobileWebSocketClient(api as unknown as ConcordApi, {
      createSocket: url => {
        const sock = createMockSocket(url);
        sockets.push(sock);
        return sock;
      },
      onClientVersionTooOld: options.onClientVersionTooOld,
      random: () => 0.5,
      now: () => Date.now(),
    });
    return { api, sockets, client };
  }

  it('connects with voice_roster_v2=1, captures info, resubscribes on ready, and heartbeats every 30s', async () => {
    const { api, sockets, client } = setup();
    client.subscribeChannel(UUID_CH1);
    client.subscribeServer(UUID_SRV1);
    client.subscribeDM(UUID_DM1);

    client.connect();
    await flushMicrotasks();

    expect(api.wsUrl).toHaveBeenCalledWith('ticket_valid-1.0', {
      voiceRosterV2: true,
    });
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toContain('voice_roster_v2=1');

    sockets[0].onopen?.();
    expect(client.connectionState).toBe('connected');

    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'connected',
        data: { client_id: UUID_CLIENT, user_id: UUID_USER },
      }),
    });
    expect(client.info).toEqual({ clientId: UUID_CLIENT, userId: UUID_USER });
    expect(sockets[0].sent).toEqual([
      { type: 'subscribe', data: { channel_id: UUID_CH1 } },
      { type: 'subscribe_server', data: { server_id: UUID_SRV1 } },
      { type: 'subscribe_dm', data: { conversation_id: UUID_DM1 } },
      { type: 'connection_ready_probe', data: {} },
    ]);

    sockets[0].onmessage?.({
      data: JSON.stringify({ type: 'connection_ready', data: {} }),
    });
    expect(client.isReady).toBe(true);

    jest.advanceTimersByTime(30_000);
    expect(sockets[0].sent.at(-1)).toEqual({ type: 'heartbeat', data: {} });
    jest.advanceTimersByTime(30_000);
    expect(sockets[0].sent.filter(f => f.type === 'heartbeat')).toHaveLength(2);

    client.disconnect();
  });

  it('subscribes immediately after connected and marks ready on 5s fallback timer', async () => {
    const { sockets, client } = setup();
    client.connect();
    await flushMicrotasks();
    sockets[0].onopen?.();
    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'connected',
        data: { client_id: UUID_CLIENT, user_id: UUID_USER },
      }),
    });
    // Channel opened before connection_ready arrives must still subscribe.
    client.subscribeChannel(UUID_CH1);
    expect(sockets[0].sent).toContainEqual({
      type: 'subscribe',
      data: { channel_id: UUID_CH1 },
    });

    // If connection_ready never arrives, 5s timer flips client.isReady to true.
    expect(client.isReady).toBe(false);
    jest.advanceTimersByTime(5_000);
    expect(client.isReady).toBe(true);

    client.disconnect();
  });

  it('enforces 1013 retry_after_ms=2500 cooldown across auto-reconnect and same-login token refresh', async () => {
    const { api, sockets, client } = setup();
    client.connect();
    await flushMicrotasks();
    sockets[0].onopen?.();

    sockets[0].onclose?.({ code: 1013, reason: 'retry_after_ms=2500' });
    expect(client.connectionState).toBe('reconnecting');

    jest.advanceTimersByTime(1_000);
    await flushMicrotasks();
    expect(sockets).toHaveLength(1);

    // Same-login token refresh and manual connect() must not bypass cooldown.
    api.accessToken = 'access-token-2';
    client.renewToken('access-token-2', 1);
    client.connect('access-token-2');
    await flushMicrotasks();
    expect(sockets).toHaveLength(1);

    jest.advanceTimersByTime(1_499);
    await flushMicrotasks();
    expect(sockets).toHaveLength(1);

    jest.advanceTimersByTime(1);
    await flushMicrotasks();
    expect(sockets).toHaveLength(2);

    client.disconnect();
  });

  it('handles auth_renew 5s ack timeout, 11s retry, ignores late ack, and replaces socket on authGeneration change', async () => {
    const { api, sockets, client } = setup();
    client.connect();
    await flushMicrotasks();
    sockets[0].onopen?.();

    // Same token is a no-op.
    client.renewToken('access-token-1', 1);
    expect(sockets[0].sent).toHaveLength(0);

    // New token within same authGeneration sends auth_renew.
    client.renewToken('access-token-2', 1);
    expect(sockets[0].sent).toEqual([
      { type: 'auth_renew', data: { token: 'access-token-2' } },
    ]);

    // Ack timeout at 5s closes awaitingAck window; late ack afterwards is ignored.
    jest.advanceTimersByTime(5_000);
    sockets[0].onmessage?.({
      data: JSON.stringify({ type: 'auth_renew_result', data: { ok: true } }),
    });

    // Retry fires 11s after the 5s ack timeout.
    jest.advanceTimersByTime(10_999);
    expect(
      sockets[0].sent.filter(f => f.type === 'auth_renew'),
    ).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(
      sockets[0].sent.filter(f => f.type === 'auth_renew'),
    ).toHaveLength(2);

    // Timely ack accepts the new token so subsequent identical renewToken is a no-op.
    sockets[0].onmessage?.({
      data: JSON.stringify({ type: 'auth_renew_result', data: { ok: true } }),
    });
    client.renewToken('access-token-2', 1);
    expect(
      sockets[0].sent.filter(f => f.type === 'auth_renew'),
    ).toHaveLength(2);

    // Changing authGeneration detaches and closes the old socket and opens a new one.
    api.authGeneration = 2;
    api.accessToken = 'access-token-3';
    client.renewToken('access-token-3', 2);
    expect(sockets[0].close).toHaveBeenCalledTimes(1);
    expect(sockets[0].handlersNullAtClose).toBe(true);
    await flushMicrotasks();
    expect(sockets).toHaveLength(2);

    client.disconnect();
  });

  it('halts reconnects terminally on 403 CLIENT_VERSION_TOO_OLD', async () => {
    const onClientVersionTooOld = jest.fn();
    const api = createMockApi();
    const err = new ApiError(403, 'CLIENT_VERSION_TOO_OLD');
    api.wsTicket.mockRejectedValueOnce(err);
    const { sockets, client } = setup({ api, onClientVersionTooOld });

    client.connect();
    await flushMicrotasks();

    expect(client.connectionState).toBe('error');
    expect(onClientVersionTooOld).toHaveBeenCalledWith(err);
    expect(sockets).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(0);

    client.connect();
    client.renewToken('access-token-2', 1);
    await flushMicrotasks();
    expect(api.wsTicket).toHaveBeenCalledTimes(1);
    expect(sockets).toHaveLength(0);
  });

  it('rejects only the correlated send waiter on ws_rate_limited and message_storage_capacity without auto-replay', async () => {
    const { sockets, client } = setup();
    client.connect();
    await flushMicrotasks();
    sockets[0].onopen?.();
    sockets[0].onmessage?.({
      data: JSON.stringify({ type: 'connection_ready', data: {} }),
    });

    const p1 = client.sendMessage(UUID_CH1, 'cipher-1', 1, 'nonce-ch-1');
    const p2 = client.sendMessage(UUID_CH1, 'cipher-2', 1, 'nonce-ch-2');
    const p3 = client.sendDmMessage(UUID_DM1, 'cipher-3', 1, 'nonce-dm-1');
    const p4 = client.sendDmMessage(UUID_DM1, 'cipher-4', 1, 'nonce-dm-2');
    const sentBeforeErrors = sockets[0].sent.length;

    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'error',
        data: {
          code: 'ws_rate_limited',
          event_class: 'content',
          retry_after_ms: 1500,
          nonce: 'nonce-ch-1',
          channel_id: UUID_CH1,
        },
      }),
    });

    await expect(p1).rejects.toMatchObject({
      name: 'WsRateLimitedError',
      eventClass: 'content',
      retryAfterMs: 1500,
    });
    await expect(p1).rejects.toBeInstanceOf(WsRateLimitedError);

    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'error',
        data: {
          code: 'message_storage_capacity',
          nonce: 'nonce-dm-1',
          conversation_id: UUID_DM1,
        },
      }),
    });
    await expect(p3).rejects.toBeInstanceOf(MessageStorageCapacityError);

    // Other waiters remain unaffected and resolve normally.
    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'message_ack',
        data: { id: UUID_MSG2, channel_id: UUID_CH1, nonce: 'nonce-ch-2' },
      }),
    });
    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'dm_message_ack',
        data: {
          id: UUID_MSG4,
          conversation_id: UUID_DM1,
          nonce: 'nonce-dm-2',
        },
      }),
    });

    await expect(p2).resolves.toBe(UUID_MSG2);
    await expect(p4).resolves.toBe(UUID_MSG4);
    expect(sockets[0].sent).toHaveLength(sentBeforeErrors);

    client.disconnect();
  });

  it('drops non-string, malformed JSON, and schema-invalid frames silently and counts wire violations', async () => {
    const { sockets, client } = setup();
    const subscriber = jest.fn();
    client.on('dm_message', subscriber);

    client.connect();
    await flushMicrotasks();
    sockets[0].onopen?.();

    sockets[0].onmessage?.({ data: 12345 });
    sockets[0].onmessage?.({ data: '{broken-json' });
    sockets[0].onmessage?.({
      data: JSON.stringify({ type: 'totally_unknown', data: {} }),
    });
    sockets[0].onmessage?.({
      data: JSON.stringify({
        type: 'dm_message',
        data: {
          conversation_id: 'SECRET_BAD_VALUE',
          user_id: 'SECRET_USER',
        },
      }),
    });

    expect(subscriber).not.toHaveBeenCalled();
    expect(client.wireViolationCount).toBe(4);
    expect(client.lastInvalidIssues.length).toBeGreaterThan(0);
    expect(JSON.stringify(client.lastInvalidIssues)).not.toContain(
      'SECRET_BAD_VALUE',
    );

    client.disconnect();
  });

  it('detaches all handlers before close() on disconnect and ignores late callbacks', async () => {
    const { sockets, client } = setup();
    const subscriber = jest.fn();
    client.on('presence', subscriber);

    client.connect();
    await flushMicrotasks();
    const sock = sockets[0];
    const staleOnMessage = sock.onmessage;
    sock.onopen?.();

    client.disconnect();
    expect(sock.close).toHaveBeenCalledTimes(1);
    expect(sock.handlersNullAtClose).toBe(true);
    expect(sock.onopen).toBeNull();
    expect(sock.onmessage).toBeNull();
    expect(sock.onerror).toBeNull();
    expect(sock.onclose).toBeNull();

    staleOnMessage?.({
      data: JSON.stringify({
        type: 'presence',
        data: { user_id: UUID_USER, status: 'online' },
      }),
    });
    expect(subscriber).not.toHaveBeenCalled();
  });

  it('reuses valid cached ticket within 5s and rejects invalid ticket characters', async () => {
    const api = createMockApi();
    // 1) Invalid ticket characters are rejected before opening a socket.
    api.wsTicket.mockResolvedValueOnce('invalid ticket!@#');
    const { sockets, client } = setup({ api });
    client.connect();
    await flushMicrotasks();
    expect(sockets).toHaveLength(0);
    expect(client.connectionState).toBe('reconnecting');
    client.disconnect();

    // 2) Valid ticket cached during an overload backoff is reused within 5s.
    let resolveTicket!: (value: string) => void;
    api.wsTicket.mockReset();
    api.wsTicket.mockImplementationOnce(
      () =>
        new Promise<string>(resolve => {
          resolveTicket = resolve;
        }),
    );

    client.connect('access-token-1');
    api.wsReconnect.recordOverload(2_500);
    resolveTicket('cached_ticket-1');
    await flushMicrotasks();

    // Cooldown deferred socket creation without consuming the cached ticket.
    expect(sockets).toHaveLength(0);
    expect(api.wsTicket).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2_500);
    await flushMicrotasks();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toContain('ticket=cached_ticket-1');
    expect(api.wsTicket).toHaveBeenCalledTimes(1);

    client.disconnect();
  });

  it('drops inbound frames with lone UTF-16 surrogates and increments wireViolationCount without throwing', async () => {
    const { sockets, client } = setup();
    const subscriber = jest.fn();
    client.on('error', subscriber);

    client.connect();
    await flushMicrotasks();
    sockets[0].onopen?.();

    expect(() => {
      sockets[0].onmessage?.({
        data: JSON.stringify({
          type: 'error',
          data: {
            code: 'message_storage_capacity',
            nonce: 'bad-\uD800-nonce',
            conversation_id: UUID_DM1,
          },
        }),
      });
    }).not.toThrow();

    expect(subscriber).not.toHaveBeenCalled();
    expect(client.wireViolationCount).toBe(1);

    client.disconnect();
  });

  it('unsubscribes channels, servers, DMs, and state listeners cleanly', async () => {
    const { sockets, client } = setup();
    const states: string[] = [];
    const offState = client.onConnectionState(s => states.push(s));

    client.connect();
    await flushMicrotasks();
    const sock = sockets[0];
    sock.onopen?.();
    sock.onmessage?.({ data: JSON.stringify({ type: 'connection_ready', data: {} }) });

    client.subscribeChannel(UUID_CH1);
    client.subscribeServer(UUID_SRV1);
    client.subscribeDM(UUID_DM1);
    client.unsubscribeChannel(UUID_CH1);
    client.unsubscribeServer(UUID_SRV1);
    client.unsubscribeDM(UUID_DM1);

    const types = sock.sent.map(f => f.type);
    expect(types).toEqual([
      'subscribe',
      'subscribe_server',
      'subscribe_dm',
      'unsubscribe',
      'unsubscribe_server',
      'unsubscribe_dm',
    ]);

    offState();
    const countBefore = states.length;
    client.disconnect();
    expect(states).toHaveLength(countBefore);
  });

  it('retires active socket, clears isReady, and fails waiters immediately on authGeneration change', async () => {
    const api = createMockApi();
    const { sockets, client } = setup({ api });

    client.connect('token-gen-1');
    await flushMicrotasks();
    const s1 = sockets[0];
    s1.onopen?.();
    s1.onmessage?.({ data: JSON.stringify({ type: 'connection_ready', data: {} }) });
    expect(client.isReady).toBe(true);

    const sendPromise = client.sendMessage(UUID_CH1, 'ct', 1, 'nonce-retire');
    api.authGeneration = 2;
    api.wsReconnect.retire();
    client.renewToken('token-gen-2', 2);

    await expect(sendPromise).rejects.toThrow('Socket retired');
    expect(client.isReady).toBe(false);
    expect(s1.handlersNullAtClose).toBe(true);
    client.disconnect();
  });

  it('renews token on onopen if refreshed while connecting and queues overlapping renewals', async () => {
    const api = createMockApi();
    let resolveTicket!: (value: string) => void;
    api.wsTicket.mockImplementationOnce(
      () => new Promise<string>(resolve => { resolveTicket = resolve; }),
    );
    const { sockets, client } = setup({ api });

    client.connect('token-1');
    client.renewToken('token-2', 1);
    resolveTicket('ticket-1');
    await flushMicrotasks();

    const sock = sockets[0];
    sock.onopen?.();
    expect(sock.sent[0]).toEqual({ type: 'auth_renew', data: { token: 'token-2' } });

    // Queue overlapping renewal while awaiting ack
    client.renewToken('token-3', 1);
    sock.onmessage?.({ data: JSON.stringify({ type: 'auth_renew_result', data: { ok: true } }) });
    expect(sock.sent[1]).toEqual({ type: 'auth_renew', data: { token: 'token-3' } });

    client.disconnect();
  });

  it('triggers readyTimeoutMs fallback resubscribe and rejects sends when disconnected or timed out', async () => {
    const api = createMockApi();
    const sockets: MockSocket[] = [];
    const client = new MobileWebSocketClient(api as unknown as ConcordApi, {
      createSocket: url => {
        const sock = createMockSocket(url);
        sockets.push(sock);
        return sock;
      },
      readyTimeoutMs: 500,
      sendTimeoutMs: 1_000,
    });
    await expect(client.sendMessage(UUID_CH1, 'ct', 1, 'n0')).rejects.toThrow(
      'WebSocket is not connected',
    );

    client.connect();
    await flushMicrotasks();
    const sock = sockets[0];
    client.subscribeChannel(UUID_CH1);
    sock.onopen?.();

    jest.advanceTimersByTime(500);
    expect(sock.sent.map(f => f.type)).toContain('subscribe');

    const sendPromise = client.sendMessage(UUID_CH1, 'ct', 1, 'n-timeout');
    // Mismatched scopeId ack is ignored
    sock.onmessage?.({
      data: JSON.stringify({
        type: 'message_ack',
        data: { id: UUID_MSG2, channel_id: UUID_SRV1, nonce: 'n-timeout', created_at: '2026-12-25T09:00:00Z' },
      }),
    });
    jest.advanceTimersByTime(1_000);
    await expect(sendPromise).rejects.toThrow('Timed out waiting for message_ack');

    client.disconnect();
  });

  it('resets reconnectAttempts on manual connect() after reaching error state', async () => {
    const api = createMockApi();
    api.wsTicket.mockRejectedValue(new Error('offline'));
    const client = new MobileWebSocketClient(api as unknown as ConcordApi, {
      createSocket: createMockSocket,
      maxReconnectAttempts: 1,
      baseReconnectDelayMs: 100,
      random: () => 0.5,
    });

    client.connect('token-1');
    await flushMicrotasks();
    jest.advanceTimersByTime(500);
    await flushMicrotasks();
    expect(client.connectionState).toBe('error');

    api.wsTicket.mockResolvedValueOnce('recovered-ticket');
    client.connect('token-1');
    await flushMicrotasks();
    expect(client.connectionState).toBe('connecting');
    client.disconnect();
  });

  it('remembers a connect() made without a token after an earlier disconnect()', async () => {
    const api = createMockApi();
    const client = new MobileWebSocketClient(api as unknown as ConcordApi, {
      createSocket: createMockSocket,
    });
    client.disconnect();
    api.accessToken = null;
    client.connect();
    expect(api.wsTicket).not.toHaveBeenCalled();

    const renewed = createMockApi().accessToken as string;
    api.accessToken = renewed;
    client.renewToken(renewed, api.authGeneration);
    await flushMicrotasks();
    expect(api.wsTicket).toHaveBeenCalledTimes(1);
    client.disconnect();
  });

  it('does not connect on renewToken when nobody asked for a connection', async () => {
    const api = createMockApi();
    const client = new MobileWebSocketClient(api as unknown as ConcordApi, {
      createSocket: createMockSocket,
    });
    client.renewToken('fresh-token', api.authGeneration);
    await flushMicrotasks();
    expect(api.wsTicket).not.toHaveBeenCalled();
  });

  it('connects on renewToken after deferred connect() with no access token, unless disconnected', async () => {
    const api = createMockApi();
    api.accessToken = null;
    const client = new MobileWebSocketClient(api as unknown as ConcordApi, {
      createSocket: createMockSocket,
    });

    client.connect();
    await flushMicrotasks();
    expect(api.wsTicket).not.toHaveBeenCalled();
    expect(client.connectionState).toBe('disconnected');

    api.accessToken = 'late-token';
    client.renewToken('late-token', api.authGeneration);
    await flushMicrotasks();
    expect(api.wsTicket).toHaveBeenCalledTimes(1);
    expect(client.connectionState).toBe('connecting');

    client.disconnect();
    api.wsTicket.mockClear();
    client.renewToken('after-disconnect-token', api.authGeneration);
    await flushMicrotasks();
    expect(api.wsTicket).not.toHaveBeenCalled();
  });
});
