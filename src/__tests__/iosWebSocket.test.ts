import {
  NativeEventEmitter,
  NativeModules,
  Platform,
} from 'react-native';
import { createSocket, MOBILE_ORIGIN } from '../core/socket';

type Listener = (payload: Record<string, unknown>) => void;

const mockListeners = new Map<string, Set<Listener>>();
const mockRemovedSubscriptions: string[] = [];

function emit(event: string, payload: Record<string, unknown>): void {
  const set = mockListeners.get(event);
  if (!set) return;
  for (const cb of [...set]) {
    cb(payload);
  }
}

describe('createSocket native iOS WebSocket bridge', () => {
  const originalOS = Platform.OS;
  const nativeModules = NativeModules as {
    ConcordWebSocketModule?: {
      connect: jest.Mock;
      send: jest.Mock;
      close: jest.Mock;
      addListener?: jest.Mock;
      removeListeners?: jest.Mock;
    };
  };
  const originalNative = nativeModules.ConcordWebSocketModule;
  const originalWebSocket = globalThis.WebSocket;

  let connectMock: jest.Mock;
  let sendMock: jest.Mock;
  let closeMock: jest.Mock;
  let addListenerSpy: jest.SpyInstance;

  beforeEach(() => {
    mockListeners.clear();
    mockRemovedSubscriptions.length = 0;
    connectMock = jest.fn();
    sendMock = jest.fn();
    closeMock = jest.fn();
    nativeModules.ConcordWebSocketModule = {
      connect: connectMock,
      send: sendMock,
      close: closeMock,
      addListener: jest.fn(),
      removeListeners: jest.fn(),
    };
    (Platform as { OS: string }).OS = 'ios';
    addListenerSpy = jest
      .spyOn(NativeEventEmitter.prototype, 'addListener')
      .mockImplementation(
        (event: string | number | symbol, cb: (...args: unknown[]) => void) => {
          const eventName = String(event);
          let set = mockListeners.get(eventName);
          if (!set) {
            set = new Set();
            mockListeners.set(eventName, set);
          }
          const listener = cb as unknown as Listener;
          set.add(listener);
          return {
            remove: jest.fn(() => {
              mockRemovedSubscriptions.push(eventName);
              set?.delete(listener);
            }),
          } as never;
        },
      );
  });

  afterEach(() => {
    addListenerSpy.mockRestore();
    (Platform as { OS: string }).OS = originalOS;
    nativeModules.ConcordWebSocketModule = originalNative;
    globalThis.WebSocket = originalWebSocket;
  });

  it('uses ConcordWebSocketModule on iOS, preserves close codes, and tears down listeners', () => {
    const socket = createSocket(
      'wss://api.concordvoice.chat/api/v1/ws?ticket=t1',
    );
    expect(connectMock).toHaveBeenCalledTimes(1);
    const [socketId, url, origin] = connectMock.mock.calls[0];
    expect(url).toBe('wss://api.concordvoice.chat/api/v1/ws?ticket=t1');
    expect(origin).toBe(MOBILE_ORIGIN);

    const onopen = jest.fn();
    const onmessage = jest.fn();
    const onerror = jest.fn();
    const onclose = jest.fn();
    socket.onopen = onopen;
    socket.onmessage = onmessage;
    socket.onerror = onerror;
    socket.onclose = onclose;

    expect(() => socket.send('{"type":"heartbeat"}')).toThrow(
      'WebSocket is not open',
    );

    emit('concordWebSocketOpen', { id: socketId });
    expect(onopen).toHaveBeenCalledTimes(1);

    socket.send('{"type":"heartbeat"}');
    expect(sendMock).toHaveBeenCalledWith(socketId, '{"type":"heartbeat"}');

    emit('concordWebSocketMessage', {
      id: socketId,
      data: '{"type":"heartbeat_ack","data":{}}',
    });
    expect(onmessage).toHaveBeenCalledWith({
      data: '{"type":"heartbeat_ack","data":{}}',
    });

    emit('concordWebSocketError', { id: socketId });
    expect(onerror).toHaveBeenCalledTimes(1);

    emit('concordWebSocketClose', {
      id: socketId,
      code: 1013,
      reason: 'retry_after_ms=5000',
    });
    expect(onclose).toHaveBeenCalledWith({
      code: 1013,
      reason: 'retry_after_ms=5000',
    });
    expect(mockRemovedSubscriptions).toHaveLength(4);

    // Events after close are ignored and send throws.
    emit('concordWebSocketMessage', { id: socketId, data: 'late' });
    expect(onmessage).toHaveBeenCalledTimes(1);
    expect(() => socket.send('late')).toThrow('WebSocket is not open');
  });

  it('routes concurrent sockets by id and tears down only after the last closes', () => {
    const first = createSocket('wss://api.concordvoice.chat/api/v1/ws?t=1');
    const second = createSocket('wss://api.concordvoice.chat/api/v1/ws?t=2');
    const firstId = connectMock.mock.calls[0][0];
    const secondId = connectMock.mock.calls[1][0];
    expect(firstId).not.toBe(secondId);

    const firstMsg = jest.fn();
    const secondMsg = jest.fn();
    first.onmessage = firstMsg;
    second.onmessage = secondMsg;

    emit('concordWebSocketMessage', { id: secondId, data: 'for-second' });
    expect(firstMsg).not.toHaveBeenCalled();
    expect(secondMsg).toHaveBeenCalledWith({ data: 'for-second' });

    first.close();
    expect(closeMock).toHaveBeenCalledWith(firstId, 1000, '');
    expect(mockRemovedSubscriptions).toHaveLength(0);

    // Closing twice is a no-op.
    first.close();
    expect(closeMock).toHaveBeenCalledTimes(1);

    second.close();
    expect(closeMock).toHaveBeenCalledWith(secondId, 1000, '');
    expect(mockRemovedSubscriptions).toHaveLength(4);
  });

  it('keeps globalThis.WebSocket on Android even if ConcordWebSocketModule is present', () => {
    (Platform as { OS: string }).OS = 'android';
    const created: unknown[][] = [];
    globalThis.WebSocket = jest.fn(function (
      this: unknown,
      ...args: unknown[]
    ) {
      created.push(args);
    }) as unknown as typeof WebSocket;

    createSocket('wss://api.concordvoice.chat/api/v1/ws?ticket=t-android');
    expect(connectMock).not.toHaveBeenCalled();
    expect(created).toEqual([
      [
        'wss://api.concordvoice.chat/api/v1/ws?ticket=t-android',
        undefined,
        { headers: { Origin: MOBILE_ORIGIN } },
      ],
    ]);
  });
});
