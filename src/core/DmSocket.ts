/**
 * One-conversation DM socket, carried over from the #663 probe.
 * Frames are validated here, at the dispatch boundary, before anything uses them.
 */

import { attachments, type Attachment } from './ConcordApi';
import type { CustomEmojiReaction } from '../types/chat';
import {
  DMMessageDeleteSchema,
  MessageReactionAddedSchema,
  MessageReactionRemovedSchema,
} from '../protocol/wsEvents';
import {
  parseBudgetError,
  parseWsRetryAfterMs,
  MessageStorageCapacityError,
  WsRateLimitedError,
} from './wsEventBudget';

export type DmMessage = {
  id: string;
  conversationId: string;
  userId: string;
  content: string;
  keyVersion: number;
  /** Display name, else username; absent on frames that omit both. */
  sender?: string;
  createdAt?: string;
  replyToId?: string;
  attachments?: Attachment[];
};

export type DmTypingEvent = {
  conversationId: string;
  userId: string;
  username?: string;
  isTyping: boolean;
};

/** Count-only reaction state carried by negotiated DM events. */
export type DmReactionSummary = {
  emoji: string;
  count: number;
  me: boolean;
  customEmoji?: CustomEmojiReaction;
};

/** A reaction event accepted at the subscribed-DM socket boundary. */
export type DmReactionEvent = {
  conversationId: string;
  messageId: string;
  emoji: string;
  userId: string;
  action: 'added' | 'removed';
  reaction?: DmReactionSummary | null;
};

const optionalText = (v: unknown) =>
  typeof v === 'string' && v ? v : undefined;

function isCapacityNonce(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    return false;
  }
  try {
    // Each URI escape represents one UTF-8 byte.
    return (
      encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, 'x').length <= 128
    );
  } catch {
    return false;
  }
}

type SendCorrelation = { conversationId: string; nonce: string };

type Waiter<T> = {
  send?: SendCorrelation;
  accept: (frame: Frame) => T | undefined;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
};
type Frame = { type: string; data: Record<string, unknown> };

export type SocketLike = {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event?: { code?: unknown; reason?: unknown }) => void) | null;
};

export type DmSocketOpenOptions = {
  isCurrent?: () => boolean;
  onOverload?: (retryAfterMs: number) => void;
  signal?: AbortSignal;
};

function detach(socket: SocketLike): void {
  socket.onopen = null;
  socket.onerror = null;
  socket.onclose = null;
  socket.onmessage = null;
}

function isCurrent(options: DmSocketOpenOptions): boolean {
  return !options.signal?.aborted && (options.isCurrent?.() ?? true);
}

function parseFrame(raw: unknown): Frame | null {
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      return null;
    const { type, data } = value as Record<string, unknown>;
    if (
      typeof type !== 'string' ||
      typeof data !== 'object' ||
      data === null ||
      Array.isArray(data)
    )
      return null;
    return { type, data: data as Record<string, unknown> };
  } catch {
    return null;
  }
}

function dmMessage(frame: Frame): DmMessage | undefined {
  if (frame.type !== 'dm_message') return undefined;
  const d = frame.data;
  if (
    typeof d.id !== 'string' ||
    typeof d.conversation_id !== 'string' ||
    typeof d.user_id !== 'string' ||
    typeof d.content !== 'string' ||
    !Number.isSafeInteger(d.key_version) ||
    (d.key_version as number) < 1
  ) {
    return undefined;
  }
  return {
    id: d.id,
    conversationId: d.conversation_id,
    userId: d.user_id,
    content: d.content,
    keyVersion: d.key_version as number,
    sender: optionalText(d.display_name) ?? optionalText(d.username),
    createdAt: optionalText(d.created_at),
    replyToId: optionalText(d.reply_to_id),
    attachments: attachments(d.attachments),
  };
}

function dmTyping(frame: Frame): DmTypingEvent | undefined {
  if (frame.type !== 'dm_typing') return undefined;
  const d = frame.data;
  if (
    typeof d.conversation_id !== 'string' ||
    !d.conversation_id ||
    typeof d.user_id !== 'string' ||
    !d.user_id ||
    typeof d.is_typing !== 'boolean'
  ) {
    return undefined;
  }
  return {
    conversationId: d.conversation_id,
    userId: d.user_id,
    username: optionalText(d.display_name) ?? optionalText(d.username),
    isTyping: d.is_typing,
  };
}

function dmReaction(frame: Frame): DmReactionEvent | undefined {
  if (
    frame.type !== 'message_reaction_added' &&
    frame.type !== 'message_reaction_removed'
  )
    return undefined;
  const schema =
    frame.type === 'message_reaction_added'
      ? MessageReactionAddedSchema
      : MessageReactionRemovedSchema;
  const parsed = schema.safeParse(frame);
  if (!parsed.success) return undefined;
  const { data } = parsed.data;
  const conversationId = data.conversation_id ?? data.channel_id;
  if (!conversationId) return undefined;
  const summary = data.reaction_summary;
  return {
    conversationId,
    messageId: data.message_id,
    emoji: data.emoji,
    userId: data.user_id,
    action: parsed.data.type === 'message_reaction_added' ? 'added' : 'removed',
    // Omitted means unknown, null explicitly collapses the symbol.
    reaction: summary
      ? {
          emoji: summary.emoji,
          count: summary.count,
          me: summary.me,
          customEmoji: summary.custom_emoji,
        }
      : summary,
  };
}

function dmMessageDeleted(
  frame: Frame,
): { conversationId: string; messageId: string } | undefined {
  if (frame.type !== 'dm_message_delete') return undefined;
  const parsed = DMMessageDeleteSchema.safeParse(frame);
  if (!parsed.success) return undefined;
  const { conversation_id, channel_id, id } = parsed.data.data;
  if (channel_id && channel_id !== conversation_id) return undefined;
  return { conversationId: conversation_id, messageId: id };
}

export class DmSocket {
  private waiters: Array<Waiter<unknown>> = [];
  private closed = false;
  private dropped = false;
  private dropNotified = false;
  private dropListener: (() => void) | null = null;
  private readonly abort = () => this.close();
  /** Every valid incoming DM, for a live conversation view. */
  onMessage: ((message: DmMessage) => void) | null = null;
  /** Valid reaction state for the currently subscribed direct-message stream. */
  onReaction: ((event: DmReactionEvent) => void) | null = null;
  /** A direct-message deletion, for removing local state before history settles. */
  onMessageDeleted:
    ((event: { conversationId: string; messageId: string }) => void) | null =
    null;
  /** Valid typing indicator frame for the subscribed DM. */
  onTyping: ((event: DmTypingEvent) => void) | null = null;
  /** Called when the server or network drops the socket (not on close()). */
  get onDropped(): (() => void) | null {
    return this.dropListener;
  }

  set onDropped(listener: (() => void) | null) {
    this.dropListener = listener;
    this.notifyDrop();
  }

  private constructor(
    private readonly socket: SocketLike,
    private readonly timeoutMs: number,
    private readonly options: DmSocketOpenOptions,
  ) {
    socket.onmessage = event => {
      if (!this.usable()) return;
      const frame = parseFrame(event.data);
      if (!frame) return;
      if (frame.type === 'error') {
        const error = parseBudgetError(frame.data);
        if (!error) return;
        if (error.code === 'message_storage_capacity') {
          this.rejectCapacitySend(frame.data);
          return;
        }
        this.failAll(
          error.code === 'ws_rate_limited' &&
            error.event_class !== undefined &&
            error.retry_after_ms !== undefined
            ? new WsRateLimitedError(error.event_class, error.retry_after_ms)
            : new Error('Server error frame'),
        );
        return;
      }
      this.dispatch(frame);
      if (!this.usable()) return;
      for (const waiter of this.waiters) {
        const value = waiter.accept(frame);
        if (value !== undefined) {
          this.waiters = this.waiters.filter(w => w !== waiter);
          waiter.resolve(value);
        }
      }
    };
    socket.onclose = event => {
      if (!this.usable()) return;
      this.closed = true;
      this.dropped = true;
      this.cleanup();
      if (event?.code === 1013)
        options.onOverload?.(parseWsRetryAfterMs(event.reason));
      this.failAll(new Error('Socket closed'));
      this.notifyDrop();
    };
    options.signal?.addEventListener('abort', this.abort);
  }

  private dispatch(frame: Frame): void {
    const message = dmMessage(frame);
    if (message) this.onMessage?.(message);
    const reaction = dmReaction(frame);
    if (reaction) this.onReaction?.(reaction);
    const deleted = dmMessageDeleted(frame);
    if (deleted) this.onMessageDeleted?.(deleted);
    const typing = dmTyping(frame);
    if (typing) this.onTyping?.(typing);
  }

  private notifyDrop(): void {
    if (
      !this.dropped ||
      this.dropNotified ||
      !this.dropListener ||
      !isCurrent(this.options)
    )
      return;
    this.dropNotified = true;
    this.dropListener();
  }

  private cleanup(): void {
    detach(this.socket);
    this.options.signal?.removeEventListener('abort', this.abort);
  }

  private usable(): boolean {
    if (!isCurrent(this.options)) this.close();
    return !this.closed;
  }

  static open(
    url: string,
    create: (url: string) => SocketLike,
    timeoutMs = 15000,
    options: DmSocketOpenOptions = {},
  ): Promise<DmSocket> {
    return new Promise((resolve, reject) => {
      if (!isCurrent(options)) {
        reject(new Error('Socket owner closed'));
        return;
      }
      const socket = create(url);
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        detach(socket);
        options.signal?.removeEventListener('abort', abort);
      };
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.close();
        reject(new Error(message));
      };
      const abort = () => fail('Socket opening aborted');
      const timer = setTimeout(() => fail('Socket open timed out'), timeoutMs);
      socket.onerror = () => fail('Socket failed to open');
      socket.onclose = event => {
        if (settled) return;
        const owned = isCurrent(options);
        // Settle/clean up before external callbacks, but record before rejection.
        settled = true;
        cleanup();
        socket.close();
        if (owned && event?.code === 1013)
          options.onOverload?.(parseWsRetryAfterMs(event.reason));
        reject(new Error('Socket closed'));
      };
      socket.onopen = () => {
        if (settled) return;
        if (!isCurrent(options)) {
          fail('Socket owner closed');
          return;
        }
        settled = true;
        cleanup();
        resolve(new DmSocket(socket, timeoutMs, options));
      };
      options.signal?.addEventListener('abort', abort);
      if (!isCurrent(options)) fail('Socket owner closed');
    });
  }

  private rejectCapacitySend(data: Frame['data']): void {
    const capacityError = new MessageStorageCapacityError();
    if (!(
      'nonce' in data ||
      'conversation_id' in data ||
      'channel_id' in data
    )) {
      this.failAll(capacityError);
      return;
    }
    const { nonce, conversation_id: conversationId } = data;
    if (
      'channel_id' in data ||
      !isCapacityNonce(nonce) ||
      typeof conversationId !== 'string'
    ) {
      return;
    }
    const waiter = this.waiters.find(
      entry =>
        entry.send?.nonce === nonce &&
        entry.send.conversationId === conversationId,
    );
    if (waiter) {
      this.waiters = this.waiters.filter(entry => entry !== waiter);
      waiter.reject(capacityError);
    }
  }

  private failAll(error: Error): void {
    const pending = this.waiters;
    this.waiters = [];
    pending.forEach(w => w.reject(error));
  }

  private wait<T>(
    accept: (frame: Frame) => T | undefined,
    label: string,
    send?: SendCorrelation,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.usable()) {
        reject(new Error('Socket closed'));
        return;
      }
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter(w => w !== waiter);
        reject(new Error(`Timed out waiting for ${label}`));
      }, this.timeoutMs);
      const waiter: Waiter<T> = {
        accept,
        send,
        resolve: v => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: e => {
          clearTimeout(timer);
          reject(e);
        },
      };
      this.waiters.push(waiter as Waiter<unknown>);
    });
  }

  private sendFrame(type: string, data: Record<string, unknown>): void {
    if (!this.usable()) throw new Error('Socket is not open');
    this.socket.send(JSON.stringify({ type, data }));
  }

  async subscribe(conversationId: string): Promise<void> {
    // Send before registering the waiter: a throwing send leaves nothing orphaned,
    // and the reply cannot arrive before this synchronous block finishes.
    this.sendFrame('subscribe_dm', { conversation_id: conversationId });
    await this.wait(
      f =>
        f.type === 'dm_subscribed' && f.data.conversation_id === conversationId
          ? true
          : undefined,
      'dm_subscribed',
    );
  }

  /** Sends a typing indicator frame; silently no-ops if the socket is closed. */
  sendTyping(conversationId: string, isTyping: boolean): void {
    if (!this.usable()) return;
    try {
      this.sendFrame('dm_typing', {
        conversation_id: conversationId,
        is_typing: isTyping,
      });
    } catch {
      // Typing indicators are best-effort.
    }
  }

  /**
   * Sends ciphertext and resolves with the server-assigned message id and the attachments it
   * stored: the ack is all the sender gets, as the server does not normally echo a DM back.
   */
  async send(
    conversationId: string,
    ciphertext: string,
    keyVersion: number,
    nonce: string,
    options?: { replyToId?: string; attachmentIds?: string[] },
  ): Promise<{ id: string; attachments: Attachment[] }> {
    const data: Record<string, unknown> = {
      conversation_id: conversationId,
      content: ciphertext,
      key_version: keyVersion,
      nonce,
    };
    if (options?.replyToId) {
      data.reply_to_id = options.replyToId;
    }
    if (options?.attachmentIds?.length) {
      data.attachment_ids = options.attachmentIds;
    }
    this.sendFrame('dm_message', data);
    return this.wait(
      f =>
        f.type === 'dm_message_ack' &&
        f.data.nonce === nonce &&
        typeof f.data.id === 'string'
          ? { id: f.data.id, attachments: attachments(f.data.attachments) }
          : undefined,
      'dm_message_ack',
      { conversationId, nonce },
    );
  }

  nextMessage(conversationId: string, fromUserId: string): Promise<DmMessage> {
    return this.wait(f => {
      const message = dmMessage(f);
      return message?.conversationId === conversationId &&
        message.userId === fromUserId
        ? message
        : undefined;
    }, 'dm_message');
  }

  close(): void {
    this.dropped = false;
    if (this.closed) return;
    this.closed = true;
    this.onMessage = null;
    this.onReaction = null;
    this.onMessageDeleted = null;
    this.onTyping = null;
    this.cleanup();
    this.failAll(new Error('Socket closed'));
    this.socket.close();
  }
}
