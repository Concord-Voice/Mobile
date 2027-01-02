/**
 * Session-scoped multiplexed WebSocket client for Concord Voice Mobile.
 *
 * Replaces the single-conversation DmSocket for multi-surface Beta features
 * while leaving DmSocket intact until UI screens migrate in #195-#199.
 *
 * Security & reliability invariants:
 * - Opens via createSocket (Origin: app://concord-mobile).
 * - Validates ticket syntax (^[A-Za-z0-9._-]+$, <=4096 chars) with a <=5 s cache.
 * - Validates every inbound frame with WebSocketEventSchema.safeParse (Zod 4 jitless)
 *   before dispatch; malformed frames are dropped and counted in wireViolationCount.
 * - Reuses ConcordApi's WsReconnectGate so 1013 retry_after_ms cooldown survives
 *   same-login token refresh across both automatic and manual reconnects.
 * - In-band auth_renew (5 s ack timeout, 11 s retry > 10 s server throttle);
 *   authGeneration change retires the old socket and reconnects fresh.
 * - 403 CLIENT_VERSION_TOO_OLD halts reconnects terminally.
 * - ws_rate_limited and message_storage_capacity reject ONLY their correlated
 *   send waiter and never auto-replay.
 * - Superseded sockets detach all event handlers before close().
 */
import {
  scrubZodIssues,
  WebSocketEventSchema,
  type WebSocketEvent,
  type WSEventType,
} from '../protocol/wsEvents';
import { errorMessage, errorName } from '../utils/redactError';
import { ApiError, type ConcordApi } from './ConcordApi';
import type { SocketLike } from './DmSocket';
import { createSocket } from './socket';
import {
  MessageStorageCapacityError,
  parseBudgetError,
  parseWsRetryAfterMs,
  WsRateLimitedError,
} from './wsEventBudget';

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type EventHandler<T extends WSEventType = WSEventType> = (
  event: Extract<WebSocketEvent, { type: T }>,
) => void;

type AnyEventHandler = (event: WebSocketEvent) => void;
type StateListener = (state: ConnectionState) => void;

export interface ConnectionInfo {
  clientId: string;
  userId: string;
}

export interface MobileWebSocketOptions {
  createSocket?: (url: string) => SocketLike;
  onClientVersionTooOld?: (error: ApiError) => void;
  onAccountInRecovery?: (apiBase: string, portalUrl: string | null) => void;
  heartbeatIntervalMs?: number;
  readyTimeoutMs?: number;
  sendTimeoutMs?: number;
  maxReconnectAttempts?: number;
  baseReconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  ticketCacheTtlMs?: number;
  renewAckTimeoutMs?: number;
  renewRetryDelayMs?: number;
  random?: () => number;
  now?: () => number;
}

interface PendingWaiter {
  kind: 'dm_send' | 'channel_send';
  scopeId: string;
  nonce: string;
  timer: ReturnType<typeof setTimeout>;
  resolve: (id: string) => void;
  reject: (err: Error) => void;
}

interface TicketCache {
  ticket: string;
  issuedAt: number;
  sessionId: string | null;
  accessToken: string;
}

interface RenewalState {
  token: string;
  pendingToken: string | null;
  socket: SocketLike;
  attempt: number;
  awaitingAck: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const TICKET_RE = /^[A-Za-z0-9._-]+$/;
const MAX_TICKET_LEN = 4096;

function isValidTicket(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TICKET_LEN &&
    TICKET_RE.test(value)
  );
}

function detachHandlers(socket: SocketLike): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onerror = null;
  socket.onclose = null;
}

export class MobileWebSocketClient {
  private readonly makeSocket: (url: string) => SocketLike;
  private readonly onClientVersionTooOld?: (error: ApiError) => void;
  private readonly onAccountInRecovery?: (
    apiBase: string,
    portalUrl: string | null,
  ) => void;
  private readonly heartbeatIntervalMs: number;
  private readonly readyTimeoutMs: number;
  private readonly sendTimeoutMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly ticketCacheTtlMs: number;
  private readonly renewAckTimeoutMs: number;
  private readonly renewRetryDelayMs: number;
  private readonly random: () => number;
  private readonly now: () => number;

  private ws: SocketLike | null = null;
  private state: ConnectionState = 'disconnected';
  private connectionInfo: ConnectionInfo | null = null;
  private token: string | null = null;
  private socketToken: string | null = null;
  private socketGeneration: number | null = null;
  private ticketCache: TicketCache | null = null;

  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private overloadTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private renewal: RenewalState | null = null;

  private explicitDisconnect = false;
  private wantedConnection = false;
  private terminalHalted = false;
  private ready = false;
  private sentInitialSubs = false;
  private attemptId = 0;

  private readonly channels = new Set<string>();
  private readonly servers = new Set<string>();
  private readonly dms = new Set<string>();

  private readonly handlers = new Map<string, Set<AnyEventHandler>>();
  private readonly stateListeners = new Set<StateListener>();
  private waiters: PendingWaiter[] = [];

  private _wireViolationCount = 0;
  private _lastInvalidIssues: string[] = [];

  constructor(
    private readonly api: ConcordApi,
    options: MobileWebSocketOptions = {},
  ) {
    this.makeSocket = options.createSocket ?? createSocket;
    this.onClientVersionTooOld = options.onClientVersionTooOld;
    this.onAccountInRecovery = options.onAccountInRecovery;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 5_000;
    this.sendTimeoutMs = options.sendTimeoutMs ?? 15_000;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 10;
    this.baseReconnectDelayMs = options.baseReconnectDelayMs ?? 1_000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 30_000;
    this.ticketCacheTtlMs = options.ticketCacheTtlMs ?? 5_000;
    this.renewAckTimeoutMs = options.renewAckTimeoutMs ?? 5_000;
    this.renewRetryDelayMs = options.renewRetryDelayMs ?? 11_000;
    this.random = options.random ?? Math.random;
    this.now = options.now ?? Date.now;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  get info(): ConnectionInfo | null {
    return this.connectionInfo;
  }

  get wireViolationCount(): number {
    return this._wireViolationCount;
  }

  get lastInvalidIssues(): readonly string[] {
    return this._lastInvalidIssues;
  }

  get isReady(): boolean {
    return this.ready;
  }

  on<T extends WSEventType>(type: T, handler: EventHandler<T>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    const wrapped = handler as AnyEventHandler;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  onConnectionState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  connect(accessToken?: string): void {
    this.wantedConnection = true;
    this.explicitDisconnect = false;
    if (this.terminalHalted) {
      return;
    }
    const nextToken = accessToken ?? this.api.accessToken;
    if (!nextToken) {
      return;
    }
    this.token = nextToken;

    if (this.overloadTimer) {
      return;
    }
    if (!this.api.wsReconnect.active) {
      return;
    }
    const cooldown = this.remainingOverloadMs();
    if (cooldown > 0) {
      this.scheduleOverloadReconnect(cooldown);
      return;
    }
    if (this.state === 'connected' || this.state === 'connecting') {
      return;
    }

    this.reconnectAttempts = 0;
    this.clearReconnectTimer();
    this.retireSocket();
    this.openAttempt(nextToken, this.api.authGeneration).catch(() => {});
  }

  /**
   * In-band token renewal over the open socket. If authGeneration changed,
   * the existing socket belongs to a retired lineage and is replaced.
   */
  renewToken(accessToken: string, authGeneration: number): void {
    if (this.terminalHalted || this.explicitDisconnect) {
      return;
    }
    if (
      this.socketGeneration !== null &&
      authGeneration !== this.socketGeneration
    ) {
      this.ticketCache = null;
      this.token = accessToken;
      this.clearReconnectTimer();
      this.clearHeartbeat();
      this.clearReadyTimer();
      this.clearRenewal();
      this.retireSocket();
      this.ready = false;
      this.connectionInfo = null;
      this.failAllWaiters(new Error('Socket retired'));
      this.setState('disconnected');
      if (this.api.wsReconnect.active) {
        this.connect(accessToken);
      }
      return;
    }

    this.token = accessToken;
    if (
      this.wantedConnection &&
      this.state === 'disconnected' &&
      !this.overloadTimer &&
      this.api.wsReconnect.active
    ) {
      this.connect(accessToken);
      return;
    }
    if (this.overloadTimer || this.state !== 'connected' || !this.ws) {
      return;
    }
    if (accessToken === this.socketToken) {
      this.clearRenewal();
      return;
    }
    if (this.renewal && this.renewal.socket === this.ws && this.renewal.awaitingAck) {
      this.renewal.pendingToken = accessToken;
      return;
    }

    this.clearRenewal();
    this.renewal = {
      token: accessToken,
      pendingToken: null,
      socket: this.ws,
      attempt: 1,
      awaitingAck: false,
      timer: null,
    };
    this.sendRenewalFrame();
  }

  disconnect(): void {
    this.explicitDisconnect = true;
    this.wantedConnection = false;
    this.attemptId += 1;
    this.clearReconnectTimer();
    this.clearOverloadTimer();
    this.clearHeartbeat();
    this.clearReadyTimer();
    this.clearRenewal();
    this.retireSocket();
    this.failAllWaiters(new Error('Socket disconnected'));
    this.connectionInfo = null;
    this.ready = false;
    this.sentInitialSubs = false;
    this.ticketCache = null;
    this.socketToken = null;
    this.socketGeneration = null;
    this.token = null;
    this.reconnectAttempts = 0;
    this.setState('disconnected');
  }

  subscribeChannel(channelId: string): void {
    this.channels.add(channelId);
    if (
      this.ws &&
      this.state === 'connected' &&
      (this.ready || this.sentInitialSubs)
    ) {
      this.sendRaw('subscribe', { channel_id: channelId });
    }
  }

  unsubscribeChannel(channelId: string): void {
    this.channels.delete(channelId);
    if (this.ws && this.state === 'connected') {
      this.sendRaw('unsubscribe', { channel_id: channelId });
    }
  }

  subscribeServer(serverId: string): void {
    this.servers.add(serverId);
    if (
      this.ws &&
      this.state === 'connected' &&
      (this.ready || this.sentInitialSubs)
    ) {
      this.sendRaw('subscribe_server', { server_id: serverId });
    }
  }

  unsubscribeServer(serverId: string): void {
    this.servers.delete(serverId);
    if (this.ws && this.state === 'connected') {
      this.sendRaw('unsubscribe_server', { server_id: serverId });
    }
  }

  subscribeDM(conversationId: string): void {
    this.dms.add(conversationId);
    if (
      this.ws &&
      this.state === 'connected' &&
      (this.ready || this.sentInitialSubs)
    ) {
      this.sendRaw('subscribe_dm', { conversation_id: conversationId });
    }
  }

  unsubscribeDM(conversationId: string): void {
    this.dms.delete(conversationId);
    if (this.ws && this.state === 'connected') {
      this.sendRaw('unsubscribe_dm', { conversation_id: conversationId });
    }
  }

  sendChannelTyping(channelId: string, isTyping: boolean): void {
    if (this.ws && this.state === 'connected') {
      try {
        this.sendRaw('typing', { channel_id: channelId, is_typing: isTyping });
      } catch {
        // Typing indicators are best-effort.
      }
    }
  }

  sendMessage(
    channelId: string,
    ciphertext: string,
    keyVersion: number,
    nonce: string,
    extras?: Record<string, unknown>,
  ): Promise<string> {
    if (
      this.ws &&
      this.state === 'connected' &&
      !this.channels.has(channelId)
    ) {
      this.subscribeChannel(channelId);
    }
    return this.sendWithAck(
      'channel_send',
      'message',
      channelId,
      nonce,
      {
        ...extras,
        channel_id: channelId,
        content: ciphertext,
        key_version: keyVersion,
        nonce,
      },
    );
  }

  sendDmMessage(
    conversationId: string,
    ciphertext: string,
    keyVersion: number,
    nonce: string,
    extras?: Record<string, unknown>,
  ): Promise<string> {
    return this.sendWithAck(
      'dm_send',
      'dm_message',
      conversationId,
      nonce,
      {
        ...extras,
        conversation_id: conversationId,
        content: ciphertext,
        key_version: keyVersion,
        nonce,
      },
    );
  }

  private sendWithAck(
    kind: PendingWaiter['kind'],
    frameType: string,
    scopeId: string,
    nonce: string,
    data: Record<string, unknown>,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (!this.ws || this.state !== 'connected') {
        reject(new Error('WebSocket is not connected'));
        return;
      }
      try {
        this.sendRaw(frameType, data);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(errorMessage(err)));
        return;
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== waiter);
        reject(new Error(`Timed out waiting for ${frameType}_ack`));
      }, this.sendTimeoutMs);
      const waiter: PendingWaiter = {
        kind,
        scopeId,
        nonce,
        timer,
        resolve: id => {
          clearTimeout(timer);
          resolve(id);
        },
        reject: err => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.waiters.push(waiter);
    });
  }

  private sendRaw(type: string, data: Record<string, unknown>): void {
    if (!this.ws) {
      throw new Error('WebSocket is not connected');
    }
    this.ws.send(JSON.stringify({ type, data }));
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) {
      return;
    }
    this.state = next;
    for (const listener of this.stateListeners) {
      listener(next);
    }
  }

  private remainingOverloadMs(): number {
    try {
      this.api.wsReconnect.assertCanOpen();
      return 0;
    } catch (err) {
      const retryAfterMs = (err as { retryAfterMs?: unknown })?.retryAfterMs;
      return typeof retryAfterMs === 'number' && retryAfterMs > 0
        ? retryAfterMs
        : 1_000;
    }
  }

  private async resolveTicket(accessToken: string): Promise<string> {
    const cached = this.ticketCache;
    if (
      cached &&
      cached.accessToken === accessToken &&
      cached.sessionId === this.api.sessionId &&
      this.now() - cached.issuedAt < this.ticketCacheTtlMs
    ) {
      return cached.ticket;
    }
    const ticket = await this.api.wsTicket();
    if (!isValidTicket(ticket)) {
      throw new Error('Invalid WebSocket ticket');
    }
    this.ticketCache = {
      ticket,
      issuedAt: this.now(),
      sessionId: this.api.sessionId,
      accessToken,
    };
    return ticket;
  }

  private async openAttempt(
    accessToken: string,
    generation: number,
  ): Promise<void> {
    const myAttempt = ++this.attemptId;
    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    let ticket: string;
    try {
      ticket = await this.resolveTicket(accessToken);
    } catch (err) {
      if (myAttempt !== this.attemptId || this.explicitDisconnect) {
        return;
      }
      if (err instanceof ApiError && err.status === 403) {
        if (err.code === 'account_in_recovery') {
          this.terminalHalted = true;
          this.clearReconnectTimer();
          this.clearOverloadTimer();
          this.setState('error');
          const callback =
            this.onAccountInRecovery ?? this.api.onAccountInRecovery;
          callback?.(this.api.apiBase, err.details?.portal_url ?? null);
          return;
        }
        if (err.code === 'CLIENT_VERSION_TOO_OLD') {
          this.terminalHalted = true;
          this.clearReconnectTimer();
          this.clearOverloadTimer();
          this.setState('error');
          this.onClientVersionTooOld?.(err);
          return;
        }
      }
      this.scheduleReconnect();
      return;
    }

    if (
      myAttempt !== this.attemptId ||
      this.explicitDisconnect ||
      this.terminalHalted ||
      !this.api.wsReconnect.active
    ) {
      return;
    }

    const cooldown = this.remainingOverloadMs();
    if (cooldown > 0) {
      this.scheduleOverloadReconnect(cooldown);
      return;
    }

    // Consume ticket once used for a socket open attempt.
    this.ticketCache = null;

    const url = this.api.wsUrl(ticket, { voiceRosterV2: true });
    let socket: SocketLike;
    try {
      socket = this.makeSocket(url);
    } catch (err) {
      console.warn('WebSocket constructor failed:', errorName(err));
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;
    this.socketToken = accessToken;
    this.socketGeneration = generation;
    this.ready = false;
    this.sentInitialSubs = false;

    socket.onopen = () => {
      if (this.ws !== socket || myAttempt !== this.attemptId) {
        return;
      }
      this.reconnectAttempts = 0;
      this.setState('connected');
      this.startHeartbeat();
      this.startReadyTimer();
      if (
        this.token &&
        this.token !== this.socketToken &&
        this.socketGeneration === this.api.authGeneration
      ) {
        this.renewToken(this.token, this.socketGeneration);
      }
    };

    socket.onmessage = event => {
      if (this.ws !== socket || myAttempt !== this.attemptId) {
        return;
      }
      this.handleRawMessage(event.data, socket);
    };

    socket.onerror = () => {
      if (this.ws !== socket || myAttempt !== this.attemptId) {
        return;
      }
      // Close handler owns teardown and reconnect scheduling.
    };

    socket.onclose = event => {
      if (this.ws !== socket || myAttempt !== this.attemptId) {
        return;
      }
      detachHandlers(socket);
      this.ws = null;
      this.ready = false;
      this.clearHeartbeat();
      this.clearReadyTimer();
      this.clearRenewal();
      this.failAllWaiters(new Error('Socket closed'));

      if (this.explicitDisconnect || this.terminalHalted) {
        this.setState('disconnected');
        return;
      }

      if (event?.code === 1013) {
        const delayMs = parseWsRetryAfterMs(event.reason);
        this.api.wsReconnect.recordOverload(delayMs);
        this.scheduleOverloadReconnect(delayMs);
        return;
      }

      this.setState('reconnecting');
      this.scheduleReconnect();
    };
  }

  private handleRawMessage(raw: unknown, socket: SocketLike): void {
    if (typeof raw !== 'string') {
      this.recordViolation(['non_string_frame']);
      return;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      this.recordViolation(['invalid_json']);
      return;
    }

    let parsed: ReturnType<typeof WebSocketEventSchema.safeParse>;
    try {
      parsed = WebSocketEventSchema.safeParse(decoded);
    } catch {
      this.recordViolation(['schema_parse_error']);
      return;
    }
    if (!parsed.success) {
      this.recordViolation(scrubZodIssues(parsed.error.issues));
      return;
    }

    const event = parsed.data;
    switch (event.type) {
      case 'connected':
        this.connectionInfo = {
          clientId: event.data.client_id,
          userId: event.data.user_id,
        };
        if (!this.sentInitialSubs) {
          this.sentInitialSubs = true;
          this.resubscribeAll();
          try {
            this.sendRaw('connection_ready_probe', {});
          } catch {
            // Ready timer fallback will mark ready if the probe cannot be sent.
          }
        }
        break;
      case 'connection_ready':
        this.clearReadyTimer();
        this.ready = true;
        if (!this.sentInitialSubs) {
          this.sentInitialSubs = true;
          this.resubscribeAll();
        }
        break;
      case 'heartbeat_ack':
        break;
      case 'auth_renew_result':
        this.handleRenewalResult(event.data.ok, socket);
        break;
      case 'error':
        this.handleErrorFrame(event.data);
        break;
      case 'dm_message_ack':
        this.resolveWaiter(
          'dm_send',
          event.data.nonce,
          event.data.id,
          event.data.conversation_id,
        );
        break;
      case 'message_ack':
        this.resolveWaiter(
          'channel_send',
          event.data.nonce,
          event.data.id,
          event.data.channel_id,
        );
        break;
      default:
        break;
    }

    const listeners = this.handlers.get(event.type);
    if (listeners) {
      for (const listener of listeners) {
        listener(event);
      }
    }
  }

  private recordViolation(issues: string[]): void {
    this._wireViolationCount += 1;
    this._lastInvalidIssues = issues;
  }

  private handleErrorFrame(data: Record<string, unknown>): void {
    const budget = parseBudgetError(data);
    if (!budget) {
      const msg = typeof data.message === 'string' ? data.message : undefined;
      if (msg === 'Not subscribed to this channel' && typeof data.nonce !== 'string') {
        const idx = this.waiters.findIndex(w => w.kind === 'channel_send');
        if (idx !== -1) {
          const [waiter] = this.waiters.splice(idx, 1);
          waiter.reject(new Error(msg));
        }
      }
      return;
    }
    if (budget.code === 'message_storage_capacity') {
      this.rejectCorrelatedWaiter(
        data,
        new MessageStorageCapacityError(),
      );
      return;
    }
    if (
      budget.code === 'ws_rate_limited' &&
      budget.event_class !== undefined &&
      budget.retry_after_ms !== undefined
    ) {
      this.rejectCorrelatedWaiter(
        data,
        new WsRateLimitedError(budget.event_class, budget.retry_after_ms),
      );
    }
  }

  private resolveWaiter(
    kind: PendingWaiter['kind'],
    nonce: unknown,
    id: unknown,
    scopeId?: unknown,
  ): void {
    if (typeof nonce !== 'string' || typeof id !== 'string') {
      return;
    }
    const idx = this.waiters.findIndex(
      w =>
        w.kind === kind &&
        w.nonce === nonce &&
        (typeof scopeId !== 'string' || w.scopeId === scopeId),
    );
    if (idx === -1) {
      return;
    }
    const [waiter] = this.waiters.splice(idx, 1);
    waiter.resolve(id);
  }

  private rejectCorrelatedWaiter(
    data: Record<string, unknown>,
    error: Error,
  ): void {
    const nonce = typeof data.nonce === 'string' ? data.nonce : undefined;
    const channelId =
      typeof data.channel_id === 'string' ? data.channel_id : undefined;
    const conversationId =
      typeof data.conversation_id === 'string'
        ? data.conversation_id
        : undefined;
    if (!nonce) {
      return;
    }
    const idx = this.waiters.findIndex(w => {
      if (w.nonce !== nonce) {
        return false;
      }
      if (w.kind === 'dm_send' && conversationId) {
        return w.scopeId === conversationId;
      }
      if (w.kind === 'channel_send' && channelId) {
        return w.scopeId === channelId;
      }
      return !channelId && !conversationId;
    });
    if (idx === -1) {
      return;
    }
    const [waiter] = this.waiters.splice(idx, 1);
    waiter.reject(error);
  }

  private failAllWaiters(error: Error): void {
    const pending = this.waiters;
    this.waiters = [];
    for (const waiter of pending) {
      waiter.reject(error);
    }
  }

  private resubscribeAll(): void {
    try {
      for (const channelId of this.channels) {
        this.sendRaw('subscribe', { channel_id: channelId });
      }
      for (const serverId of this.servers) {
        this.sendRaw('subscribe_server', { server_id: serverId });
      }
      for (const conversationId of this.dms) {
        this.sendRaw('subscribe_dm', { conversation_id: conversationId });
      }
    } catch {
      // Close handler will manage reconnect if the socket closed mid-send.
    }
  }

  private sendRenewalFrame(): void {
    const r = this.renewal;
    if (!r || this.ws !== r.socket || this.state !== 'connected') {
      this.clearRenewal();
      return;
    }
    r.awaitingAck = true;
    try {
      this.sendRaw('auth_renew', { token: r.token });
    } catch {
      this.clearRenewal();
      return;
    }
    r.timer = setTimeout(() => {
      if (this.renewal !== r || !r.awaitingAck) {
        return;
      }
      r.awaitingAck = false;
      if (r.attempt >= 2) {
        this.clearRenewal();
        return;
      }
      r.attempt += 1;
      r.timer = setTimeout(() => {
        if (this.renewal === r) {
          this.sendRenewalFrame();
        }
      }, this.renewRetryDelayMs);
    }, this.renewAckTimeoutMs);
  }

  private handleRenewalResult(ok: boolean, socket: SocketLike): void {
    const r = this.renewal;
    if (!r || r.socket !== socket || !r.awaitingAck) {
      return;
    }
    if (r.timer) {
      clearTimeout(r.timer);
      r.timer = null;
    }
    r.awaitingAck = false;
    if (ok) {
      this.socketToken = r.token;
      const queued = r.pendingToken;
      this.clearRenewal();
      if (queued && queued !== this.socketToken && this.socketGeneration !== null) {
        this.renewToken(queued, this.socketGeneration);
      }
      return;
    }
    if (r.pendingToken) {
      r.token = r.pendingToken;
      r.pendingToken = null;
      r.attempt = 1;
    } else if (r.attempt >= 2) {
      this.clearRenewal();
      return;
    } else {
      r.attempt += 1;
    }
    r.timer = setTimeout(() => {
      if (this.renewal === r) {
        this.sendRenewalFrame();
      }
    }, this.renewRetryDelayMs);
  }

  private scheduleOverloadReconnect(delayMs: number): void {
    if (this.overloadTimer || this.explicitDisconnect || this.terminalHalted) {
      return;
    }
    this.clearReconnectTimer();
    this.setState('reconnecting');
    this.overloadTimer = setTimeout(() => {
      this.overloadTimer = null;
      if (
        this.explicitDisconnect ||
        this.terminalHalted ||
        !this.api.wsReconnect.active
      ) {
        return;
      }
      const nextToken = this.token ?? this.api.accessToken;
      if (nextToken) {
        this.openAttempt(nextToken, this.api.authGeneration).catch(() => {});
      } else {
        this.setState('disconnected');
      }
    }, delayMs);
  }

  private scheduleReconnect(): void {
    if (
      this.explicitDisconnect ||
      this.terminalHalted ||
      this.overloadTimer ||
      !this.api.wsReconnect.active
    ) {
      return;
    }
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.setState('error');
      return;
    }
    const exp = Math.min(
      this.maxReconnectDelayMs,
      this.baseReconnectDelayMs * Math.pow(2, this.reconnectAttempts),
    );
    const delay = Math.floor(this.random() * exp);
    this.reconnectAttempts += 1;
    this.clearReconnectTimer();
    this.setState('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (
        this.explicitDisconnect ||
        this.terminalHalted ||
        this.overloadTimer ||
        !this.api.wsReconnect.active
      ) {
        return;
      }
      const nextToken = this.token ?? this.api.accessToken;
      if (nextToken) {
        this.openAttempt(nextToken, this.api.authGeneration).catch(() => {});
      } else {
        this.setState('disconnected');
      }
    }, delay);
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.state === 'connected') {
        try {
          this.sendRaw('heartbeat', {});
        } catch {
          // Close handler will manage reconnect.
        }
      }
    }, this.heartbeatIntervalMs);
  }

  private startReadyTimer(): void {
    this.clearReadyTimer();
    this.readyTimer = setTimeout(() => {
      this.readyTimer = null;
      if (!this.ready && this.ws && this.state === 'connected') {
        this.ready = true;
        if (!this.sentInitialSubs) {
          this.sentInitialSubs = true;
          this.resubscribeAll();
        }
      }
    }, this.readyTimeoutMs);
  }

  private retireSocket(): void {
    const old = this.ws;
    this.ws = null;
    if (old) {
      detachHandlers(old);
      try {
        old.close();
      } catch {
        // Best-effort close on retired socket.
      }
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearOverloadTimer(): void {
    if (this.overloadTimer) {
      clearTimeout(this.overloadTimer);
      this.overloadTimer = null;
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  private clearRenewal(): void {
    if (this.renewal?.timer) {
      clearTimeout(this.renewal.timer);
    }
    this.renewal = null;
  }
}
