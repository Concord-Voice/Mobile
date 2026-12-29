import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import type { SocketLike } from './DmSocket';

/**
 * The mobile app's fixed WebSocket origin. The control and media planes accept a socket
 * only from an origin on ALLOWED_ORIGINS, and this one is listed there for the app.
 * Without it, React Native would send the server's own host as the origin and be refused.
 */
export const MOBILE_ORIGIN = 'app://concord-mobile';

interface NativeConcordWebSocketModule {
  connect(socketId: string, url: string, origin: string): void;
  send(socketId: string, text: string): void;
  close(socketId: string, code: number, reason: string): void;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

interface NativeEventPayload {
  id?: unknown;
  data?: unknown;
  code?: unknown;
  reason?: unknown;
}

interface EventSubscription {
  remove(): void;
}

// React Native's WebSocket takes a third options argument that browsers do not have.
type NativeWebSocket = new (
  url: string,
  protocols: string | string[] | undefined,
  options: { headers: Record<string, string> },
) => SocketLike;

const EVENT_OPEN = 'concordWebSocketOpen';
const EVENT_MESSAGE = 'concordWebSocketMessage';
const EVENT_ERROR = 'concordWebSocketError';
const EVENT_CLOSE = 'concordWebSocketClose';

let nextSocketId = 1;
let boundModule: NativeConcordWebSocketModule | null = null;
let subscriptions: EventSubscription[] = [];
const activeSockets = new Map<string, NativeIosWebSocket>();

function getNativeIosWebSocketModule(): NativeConcordWebSocketModule | null {
  if (Platform.OS !== 'ios') {
    return null;
  }
  const mod = (
    NativeModules as {
      ConcordWebSocketModule?: Partial<NativeConcordWebSocketModule>;
    }
  ).ConcordWebSocketModule;
  if (
    !mod ||
    typeof mod.connect !== 'function' ||
    typeof mod.send !== 'function' ||
    typeof mod.close !== 'function'
  ) {
    return null;
  }
  return mod as NativeConcordWebSocketModule;
}

function teardownSubscriptions(): void {
  for (const sub of subscriptions) {
    sub.remove();
  }
  subscriptions = [];
  boundModule = null;
}

function ensureSubscriptions(mod: NativeConcordWebSocketModule): void {
  if (boundModule === mod && subscriptions.length > 0) {
    return;
  }
  teardownSubscriptions();
  boundModule = mod;
  const emitter = new NativeEventEmitter(mod as never);
  subscriptions = [
    emitter.addListener(EVENT_OPEN, (ev: NativeEventPayload) => {
      if (typeof ev?.id !== 'string') return;
      activeSockets.get(ev.id)?.handleOpen();
    }),
    emitter.addListener(EVENT_MESSAGE, (ev: NativeEventPayload) => {
      if (typeof ev?.id !== 'string') return;
      activeSockets.get(ev.id)?.handleMessage(ev.data);
    }),
    emitter.addListener(EVENT_ERROR, (ev: NativeEventPayload) => {
      if (typeof ev?.id !== 'string') return;
      activeSockets.get(ev.id)?.handleError();
    }),
    emitter.addListener(EVENT_CLOSE, (ev: NativeEventPayload) => {
      if (typeof ev?.id !== 'string') return;
      activeSockets.get(ev.id)?.handleClose(ev.code, ev.reason);
    }),
  ];
}

function unregisterSocket(id: string): void {
  activeSockets.delete(id);
  if (activeSockets.size === 0) {
    teardownSubscriptions();
  }
}

class NativeIosWebSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event?: { code?: unknown; reason?: unknown }) => void) | null =
    null;

  private readonly id: string;
  private opened = false;
  private closed = false;

  constructor(
    private readonly mod: NativeConcordWebSocketModule,
    url: string,
  ) {
    this.id = `concord-ws-${nextSocketId++}`;
    ensureSubscriptions(mod);
    activeSockets.set(this.id, this);
    mod.connect(this.id, url, MOBILE_ORIGIN);
  }

  send(data: string): void {
    if (!this.opened || this.closed) {
      throw new Error('WebSocket is not open');
    }
    this.mod.send(this.id, data);
  }

  close(code = 1000, reason = ''): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    unregisterSocket(this.id);
    this.mod.close(this.id, code, reason);
  }

  handleOpen(): void {
    if (this.closed) return;
    this.opened = true;
    this.onopen?.();
  }

  handleMessage(data: unknown): void {
    if (this.closed) return;
    this.onmessage?.({ data });
  }

  handleError(): void {
    if (this.closed) return;
    this.onerror?.();
  }

  handleClose(code: unknown, reason: unknown): void {
    if (this.closed) return;
    this.closed = true;
    unregisterSocket(this.id);
    this.onclose?.({ code, reason });
  }
}

export function createSocket(url: string): SocketLike {
  const iosModule = getNativeIosWebSocketModule();
  if (iosModule) {
    return new NativeIosWebSocket(iosModule, url);
  }
  const Socket = WebSocket as unknown as NativeWebSocket;
  return new Socket(url, undefined, { headers: { Origin: MOBILE_ORIGIN } });
}
