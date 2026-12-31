import {
  decryptAttachment,
  decryptMessage,
  downloadAttachment,
  encryptMessage,
  type KeyHandle,
  releaseKey,
  unwrapChannelKey,
} from '../ConcordCrypto';
import {
  ApiError,
  type Attachment,
  type ConcordApi,
  type DmEncrypted,
  type DmHistoryPage,
  type ReactionPage,
} from '../core/ConcordApi';
import {
  DmSocket,
  type DmMessage,
  type DmReactionEvent,
  type DmSocketOpenOptions,
  type DmTypingEvent,
} from '../core/DmSocket';
import { createSocket } from '../core/socket';
import type { ReactionSummary } from '../types/chat';
import {
  type DeleteRefusalView,
  toDeleteRefusalView,
} from '../utils/deleteRefusal';
import { wrapGifEnvelope } from '../utils/gifEnvelope';

const TYPING_TTL_MS = 6_000;

/** One decrypted line of a conversation. */
export type ChatLine = {
  id: string;
  userId: string;
  sender: string;
  /** Empty when the message is only a GIF or attachments (desktop sends those with a space). */
  text: string;
  /** ISO timestamp from server when available. */
  createdAt?: string;
  /** ISO timestamp when message was last edited. */
  editedAt?: string;
  /** Referenced message id for replies. */
  replyToId?: string;
  /** ISO timestamp when pinned. */
  pinnedAt?: string;
  /** Layer 1/2 embed suppression ratchet flag. */
  embedsSuppressed?: boolean;
  /** True when the message could not be decrypted; text then says so. */
  unreadable?: boolean;
  /** The KLIPY GIF sent with the message. */
  gifSlug?: string;
  /** Details of the attached files, which stay encrypted on the server. */
  attachments?: Attachment[];
  /** Negotiated count-only reaction summaries; absent on legacy servers. */
  reactions?: ReactionSummary[];
  reactionsNextCursor?: string | null;
};

const HISTORY_PAGE_SIZE = 50;

type ReactionRead = {
  work: Promise<void>;
  line: ChatLine;
  targets: Set<string>;
  changed: Set<string>;
  offPageCounts: Map<string, number>;
  followUp?: boolean;
};

const UNREADABLE = 'This message could not be decrypted.';
const NO_KEY =
  'The key for this message could not be loaded. Reopen the conversation to retry.';
/** How long a refused epoch is not asked for again: labels are the sender's choice. */
const REFUSED_MS = 30_000;

/** The key could not be fetched or unwrapped, as opposed to a message that will not decrypt. */
class KeyUnavailable extends Error {}

/** Desktop wraps a message with a GIF as {"text", "gif_slug"}; a GIF alone has the text " ". */
function unwrap(plaintext: string): { text: string; gifSlug?: string } {
  if (plaintext.startsWith('{')) {
    try {
      const v = JSON.parse(plaintext) as { text?: unknown; gif_slug?: unknown };
      if (typeof v.gif_slug === 'string') {
        const text = typeof v.text === 'string' ? v.text : '';
        return { text: text.trim() ? text : '', gifSlug: v.gif_slug };
      }
    } catch {
      // Not an envelope: plain text that starts with a brace.
    }
  }
  return { text: plaintext.trim() ? plaintext : '' };
}

/** desktop parseKeyVersionHeader: absent is null (current key); anything malformed fails. */
export function parseKeyVersion(
  raw: string | number | null | undefined,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 1) {
      throw new Error('Unreadable attachment key epoch');
    }
    return raw;
  }
  const n = /^[1-9]\d*$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < 1)
    throw new Error('Unreadable attachment key epoch');
  return n;
}

function keyVersion(raw: string | null): number | null {
  return parseKeyVersion(raw);
}

const EXTENSIONS = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
  ['image/heic', 'heic'],
  ['image/heif', 'heif'],
  ['video/mp4', 'mp4'],
  ['video/quicktime', 'mov'],
  ['video/webm', 'webm'],
  ['video/x-m4v', 'm4v'],
  ['video/3gpp', '3gp'],
  ['video/x-matroska', 'mkv'],
  ['audio/mpeg', 'mp3'],
  ['audio/mp4', 'm4a'],
  ['audio/ogg', 'ogg'],
  ['audio/wav', 'wav'],
  ['application/pdf', 'pdf'],
  ['application/zip', 'zip'],
  // The previewer picks its viewer by extension, so documents keep theirs.
  ['application/msword', 'doc'],
  [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'docx',
  ],
  ['application/vnd.ms-excel', 'xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'xlsx'],
  ['application/vnd.ms-powerpoint', 'ppt'],
  [
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'pptx',
  ],
  ['application/rtf', 'rtf'],
  ['text/csv', 'csv'],
  ['text/plain', 'txt'],
  ['text/markdown', 'md'],
]);

/** The file extension for a MIME type, so a shared file opens in the right app. */
export function extension(mimeType: string): string {
  return EXTENSIONS.get(mimeType.split(';')[0].trim().toLowerCase()) ?? 'bin';
}

// ponytail: Math.random is enough here; the nonce only pairs a send with its ack and is no secret.
function randomNonce(): string {
  return Array.from({ length: 4 }, () =>
    Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, '0'),
  ).join('');
}

/**
 * One open DM conversation: decrypted history, live messages and sending. Keys stay
 * native; this holds only handles, released on close.
 */
export class Conversation {
  lines: ChatLine[] = [];
  /** The socket dropped: nothing new arrives until the conversation is reopened. */
  dropped = false;
  /** True when the server may have older pages before `lines[0]`. */
  hasOlder = false;
  /** True while fetching an older page. */
  loadingOlder = false;
  /** Called after every change to lines. */
  onChange: (() => void) | null = null;
  private oldestCursor: string | null = null;
  private readonly keys = new Map<number, Promise<KeyHandle>>();
  /** Epochs whose fetch failed, by when: not asked for again until REFUSED_MS passes. */
  private readonly refused = new Map<number, number>();
  /** Highest epoch whose key unwrapped; live labels far beyond it are not fetched. */
  private confirmed = 0;
  /** The epoch to send under: the server's current one, or newer once a peer proves it. */
  private current: number | null = null;
  private lookup: Promise<number> | null = null;
  /** A shown peer message has not been acknowledged yet. */
  private owesReceipt = false;
  /** When the server was last asked for the current epoch. */
  private lookedUpAt = 0;
  private socket: DmSocket | null = null;
  private closed = false;
  private readonly opening = new AbortController();
  /** Live messages decrypt one at a time, so a slow key lookup cannot reorder them. */
  private live: Promise<void> = Promise.resolve();
  private reactionsEnabled = false;
  /** A peer may update the count after our selection but before history arrives. */
  private readonly pendingReactions = new Map<
    string,
    DmReactionEvent & { selected?: boolean }
  >();
  /** A deletion received before history must win over that later history response. */
  private readonly deletedMessageIds = new Set<string>();
  private readonly reactionMutations = new Map<string, Promise<void>>();
  private readonly reactionReconciliations = new Map<string, ReactionRead>();
  private readonly typingUsers = new Map<
    string,
    { label: string; expiresAt: number }
  >();
  private typingTimer: ReturnType<typeof setTimeout> | null = null;

  /** Display names of peers currently typing in this conversation. */
  get activeTypers(): string[] {
    const now = Date.now();
    const active: string[] = [];
    for (const [id, entry] of this.typingUsers) {
      if (entry.expiresAt > now) {
        active.push(entry.label);
      } else {
        this.typingUsers.delete(id);
      }
    }
    return active;
  }

  private scheduleTypingExpiry(): void {
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    if (this.typingUsers.size === 0 || this.closed) return;
    let soonest = Infinity;
    for (const entry of this.typingUsers.values()) {
      soonest = Math.min(soonest, entry.expiresAt);
    }
    const delay = Math.max(50, soonest - Date.now());
    this.typingTimer = setTimeout(() => {
      this.typingTimer = null;
      if (!this.isCurrent()) return;
      const before = this.typingUsers.size;
      const remaining = this.activeTypers.length;
      if (remaining !== before) {
        this.onChange?.();
      }
      this.scheduleTypingExpiry();
    }, delay);
  }

  private receiveTyping(event: DmTypingEvent): void {
    if (
      !this.isCurrent() ||
      event.conversationId !== this.id ||
      event.userId === this.me
    ) {
      return;
    }
    if (event.isTyping) {
      this.typingUsers.set(event.userId, {
        label: event.username ?? 'Someone',
        expiresAt: Date.now() + TYPING_TTL_MS,
      });
    } else {
      this.typingUsers.delete(event.userId);
    }
    this.scheduleTypingExpiry();
    this.onChange?.();
  }

  sendTyping(isTyping: boolean): void {
    this.socket?.sendTyping(this.id, isTyping);
  }

  private reactionKey(messageId: string, emoji: string): string {
    return `${messageId}\u0000${emoji}`;
  }

  private applyReactionToLine(
    line: ChatLine,
    event: DmReactionEvent,
    selected: boolean | undefined,
  ): ChatLine {
    if (event.reaction === undefined) return line;
    const reactions = line.reactions ?? [];
    const existing = reactions.find(reaction => reaction.emoji === event.emoji);
    if (event.reaction === null || event.reaction.count === 0) {
      const next = reactions.filter(reaction => reaction.emoji !== event.emoji);
      return next.length === reactions.length
        ? line
        : { ...line, reactions: next };
    }
    // An absent chip on a partial page may already be selected by us.
    // Keep it behind the cursor until we know the viewer's selection.
    if (!existing && line.reactionsNextCursor && selected === undefined)
      return line;
    // The shared socket aggregate has no viewer identity. Only the actor may
    // alter the local selected state; everybody else preserves what we know.
    const next: ReactionSummary = {
      emoji: event.reaction.emoji,
      count: event.reaction.count,
      me: selected ?? existing?.me ?? false,
      custom_emoji: event.reaction.customEmoji,
    };
    const index = reactions.findIndex(
      reaction => reaction.emoji === event.emoji,
    );
    const updated =
      index < 0
        ? [...reactions, next]
        : reactions.map((reaction, i) => (i === index ? next : reaction));
    return { ...line, reactions: updated };
  }

  private applyPendingReactions(line: ChatLine): ChatLine {
    let next = line;
    for (const event of this.pendingReactions.values()) {
      if (event.messageId === line.id)
        next = this.applyReactionToLine(next, event, event.selected);
    }
    return next;
  }

  private receiveReaction(event: DmReactionEvent): void {
    if (!this.isCurrent() || event.conversationId !== this.id) return;
    if (this.deletedMessageIds.has(event.messageId)) return;
    const key = this.reactionKey(event.messageId, event.emoji);
    const selected =
      event.userId === this.me ? event.action === 'added' : undefined;
    const pending = {
      ...event,
      // An empty aggregate also clears our selection if a peer adds it again.
      selected:
        event.reaction === null || event.reaction?.count === 0
          ? false
          : (selected ?? this.pendingReactions.get(key)?.selected),
    };
    this.pendingReactions.set(key, pending);
    if (event.reaction === undefined) {
      this.refreshMissingSummary(event.messageId, [event.emoji]);
      return;
    }
    let changed = false;
    this.lines = this.lines.map(line => {
      if (line.id !== event.messageId) return line;
      const read = this.reactionReconciliations.get(line.id);
      // A peer can settle a pending count without changing our selection.
      // Once the read settles, prefer the viewer state on the refreshed line.
      const viewer = read?.targets.has(event.emoji)
        ? pending.selected
        : selected;
      const next = this.applyReactionToLine(line, event, viewer);
      if (read?.line === line) {
        // Keep the newer count, but wait for the page to supply viewer state.
        if (next === line && event.reaction?.count) {
          read.offPageCounts.set(event.emoji, event.reaction.count);
          return line;
        }
        // This absolute update supersedes only its own symbol. Track removals
        // even when the symbol was absent locally and the line did not change.
        read.line = next;
        read.targets.delete(event.emoji);
        read.changed.add(event.emoji);
      }
      changed ||= next !== line;
      return next;
    });
    if (changed) this.onChange?.();
  }

  private receiveDeletion(event: {
    conversationId: string;
    messageId: string;
  }): void {
    if (!this.isCurrent() || event.conversationId !== this.id) return;
    this.deletedMessageIds.add(event.messageId);
    for (const [key, reaction] of this.pendingReactions) {
      if (reaction.messageId === event.messageId)
        this.pendingReactions.delete(key);
    }
    const remaining = this.lines.filter(line => line.id !== event.messageId);
    if (remaining.length !== this.lines.length) {
      this.lines = remaining;
      this.onChange?.();
    }
  }

  private refreshPendingSummaries(messageId?: string): void {
    const messages = new Map<string, string[]>();
    for (const event of this.pendingReactions.values()) {
      if (
        event.reaction !== undefined ||
        (messageId && messageId !== event.messageId)
      )
        continue;
      const symbols = messages.get(event.messageId) ?? [];
      symbols.push(event.emoji);
      messages.set(event.messageId, symbols);
    }
    for (const [id, symbols] of messages)
      this.refreshMissingSummary(id, symbols);
  }

  private refreshMissingSummary(messageId: string, symbols: string[]): void {
    // An event may precede the initial history page or a live decryption.
    // Only issue a read for a visible message, coalescing concurrent misses.
    this.reconcileReactions(messageId, symbols).catch(() => {});
  }

  private publishReactionPage(read: ReactionRead, page: ReactionPage): void {
    const { line, changed } = read;
    if (
      read.followUp ||
      !read.targets.size ||
      !this.isCurrent() ||
      !this.lines.includes(line)
    )
      return;
    // Preserve newer absolute counts, viewer selections and removals while
    // reconciling the rest of the page from the viewer-specific snapshot.
    const reactions = page.reactions
      .filter(r => !changed.has(r.emoji))
      .map(row => {
        const count = read.offPageCounts.get(row.emoji);
        return count === undefined ? row : { ...row, count };
      });
    for (const reaction of line.reactions ?? []) {
      if (changed.has(reaction.emoji)) reactions.push(reaction);
    }
    this.lines = this.lines.map(item =>
      item === line
        ? { ...line, reactions, reactionsNextCursor: page.nextCursor }
        : item,
    );
    this.onChange?.();
  }

  private reconcileReactions(
    messageId: string,
    symbols: Iterable<string>,
  ): Promise<void> {
    const expected = this.lines.find(line => line.id === messageId);
    if (!this.isCurrent() || !expected) return Promise.resolve();
    const current = this.reactionReconciliations.get(messageId);
    if (current) {
      // The active snapshot may predate this event. Queue one fresh read for
      // the latest visible line, regardless of how many more events arrive.
      current.followUp = true;
      current.line = expected;
      for (const symbol of symbols) current.targets.add(symbol);
      return current.work;
    }
    const read: ReactionRead = {
      line: expected,
      targets: new Set(symbols),
      changed: new Set(),
      offPageCounts: new Map(),
      work: this.api
        .getMessageReactionPage(messageId, undefined, this.opening.signal)
        .then(page => this.publishReactionPage(read, page))
        .finally(() => {
          this.reactionReconciliations.delete(messageId);
          if (
            read.followUp &&
            read.targets.size &&
            this.lines.includes(read.line)
          )
            return this.reconcileReactions(messageId, read.targets);
        }),
    };
    this.reactionReconciliations.set(messageId, read);
    return read.work;
  }

  /** Toggles one existing symbol once; ambiguous writes reconcile with a read. */
  async toggleReaction(messageId: string, emoji: string): Promise<void> {
    if (
      !this.isCurrent() ||
      !this.reactionsEnabled ||
      this.deletedMessageIds.has(messageId)
    )
      throw new Error('Conversation closed');
    const key = this.reactionKey(messageId, emoji);
    const pending = this.reactionMutations.get(key);
    if (pending) return pending;
    const before = this.pendingReactions.get(key);
    const work = this.api
      .toggleMessageReaction(messageId, emoji)
      .then(
        result => {
          if (!this.isCurrent() || this.deletedMessageIds.has(messageId))
            return;
          if (
            result.reaction?.emoji !== emoji ||
            this.pendingReactions.get(key) !== before
          )
            return this.reconcileReactions(messageId, [emoji]);
          this.receiveReaction({
            conversationId: this.id,
            messageId,
            emoji,
            userId: this.me,
            action: result.action,
            reaction: {
              emoji,
              count: result.reaction.count,
              me: result.reaction.me,
              customEmoji: result.reaction.custom_emoji,
            },
          });
        },
        async error => {
          // Only ambiguous writes require a read. A failed read must not itself
          // enter this error handler or cause a second attempt.
          if (!(
            error instanceof ApiError &&
            error.status >= 400 &&
            error.status < 500
          ))
            await this.reconcileReactions(messageId, [emoji]).catch(() => {});
          throw error;
        },
      )
      .finally(() => this.reactionMutations.delete(key));
    this.reactionMutations.set(key, work);
    return work;
  }

  constructor(
    private readonly api: ConcordApi,
    private readonly identity: KeyHandle,
    readonly id: string,
    private readonly me: string,
    private readonly openSocket: (
      url: string,
      options: DmSocketOpenOptions,
    ) => Promise<DmSocket> = (url, options) =>
      DmSocket.open(url, createSocket, 15000, options),
  ) {}

  private isCurrent(): boolean {
    return !this.closed && this.api.wsReconnect.active;
  }

  private assertCanOpen(): void {
    if (this.closed) throw new Error('Conversation closed');
    this.api.wsReconnect.assertCanOpen();
  }

  /** The current epoch, asked of the server once (shared) until a send failure resets it. */
  private currentEpoch(): Promise<number> {
    if (!this.isCurrent())
      return Promise.reject(new Error('Conversation closed'));
    if (this.current !== null) return Promise.resolve(this.current);
    // ponytail: one extra key request; keyFor then fetches the wrap by version.
    this.lookedUpAt = Date.now();
    this.lookup ??= this.api
      .dmKey(this.id)
      .then(k => (this.current = Math.max(this.current ?? 0, k.keyVersion)))
      .finally(() => {
        this.lookup = null;
      });
    return this.lookup;
  }

  /** The key for an epoch (0: the current one), fetched and unwrapped once. */
  private keyFor(version: number): Promise<KeyHandle> {
    if (!this.isCurrent())
      return Promise.reject(new Error('Conversation closed'));
    // A historical key proves nothing about the current epoch: ask (or follow a proven rotation).
    if (version === 0)
      return this.currentEpoch().then(
        v => this.keyFor(v),
        () => {
          throw new KeyUnavailable();
        },
      );
    let key = this.keys.get(version);
    if (key) return key;
    const failedAt = this.refused.get(version);
    if (failedAt !== undefined && Date.now() - failedAt < REFUSED_MS)
      return Promise.reject(new KeyUnavailable());
    key = this.api.dmKey(this.id, version).then(
      async k => {
        if (!this.isCurrent()) throw new Error('Conversation closed');
        // The server is authoritative: a key served for another epoch must not be used under this label.
        if (k.keyVersion !== version) throw new KeyUnavailable();
        const handle = await unwrapChannelKey(k.wrappedKey, this.identity);
        // Closed while unwrapping: close() could not see this handle, so release it here.
        if (!this.isCurrent()) {
          await releaseKey(handle).catch(() => {});
          throw new Error('Conversation closed');
        }
        this.confirmed = Math.max(this.confirmed, k.keyVersion);
        return handle;
      },
      () => {
        throw new KeyUnavailable();
      },
    );
    // A failed fetch is not cached, but is not retried for a while either.
    key.catch(() => {
      this.keys.delete(version);
      this.refused.set(version, Date.now());
    });
    this.keys.set(version, key);
    return key;
  }

  private async decrypt(
    m: Pick<DmEncrypted, 'id' | 'userId' | 'content' | 'keyVersion'> & {
      sender?: string;
      createdAt?: string;
      editedAt?: string;
      replyToId?: string;
      pinnedAt?: string;
      embedsSuppressed?: boolean;
      attachments?: Attachment[];
      reactions?: ReactionSummary[];
      reactionsNextCursor?: string | null;
    },
  ): Promise<ChatLine> {
    const base: ChatLine = {
      id: m.id,
      userId: m.userId,
      sender: m.sender ?? '',
      text: '',
    };
    if (m.createdAt) base.createdAt = m.createdAt;
    if (m.editedAt) base.editedAt = m.editedAt;
    if (m.replyToId) base.replyToId = m.replyToId;
    if (m.pinnedAt) base.pinnedAt = m.pinnedAt;
    if (m.embedsSuppressed) base.embedsSuppressed = true;
    if (m.attachments?.length) base.attachments = m.attachments;
    if (this.reactionsEnabled) {
      base.reactions = m.reactions;
      base.reactionsNextCursor = m.reactionsNextCursor;
    }
    const open = async (version: number) =>
      unwrap(await decryptMessage(m.content, await this.keyFor(version)));
    try {
      return { ...base, ...(await open(m.keyVersion)) };
    } catch (error) {
      // Older clients labelled every write 1 whatever key they used: try the current key too.
      if (m.keyVersion === 1) {
        try {
          return { ...base, ...(await this.decryptLegacy(m.content)) };
        } catch {
          // Report the labelled epoch's failure below.
        }
      }
      const text = error instanceof KeyUnavailable ? NO_KEY : UNREADABLE;
      return { ...base, text, unreadable: true };
    }
  }

  private async decryptLegacy(
    content: string,
  ): Promise<ReturnType<typeof unwrap>> {
    const open = async () =>
      unwrap(await decryptMessage(content, await this.keyFor(0)));
    try {
      return await open();
    } catch (error) {
      // The current epoch may have rotated since it was looked up: ask again, at most
      // once per REFUSED_MS, since the label (and so this retry) is the sender's choice.
      if (Date.now() - this.lookedUpAt >= REFUSED_MS) {
        this.current = null;
        return open();
      }
      throw error;
    }
  }

  /**
   * Shown while open, so peer messages are read; the list's unread badge follows. The
   * receipt has no message boundary, so it goes out only once nothing queued is pending
   * and the newest line could be shown.
   */
  private settle(item: Promise<void>): void {
    if (
      !this.owesReceipt ||
      !this.isCurrent() ||
      this.live !== item ||
      this.lines.at(-1)?.unreadable
    )
      return;
    this.owesReceipt = false;
    this.api.markDmRead(this.id).catch(() => {});
  }

  private unreadable(m: DmMessage): ChatLine {
    return {
      id: m.id,
      userId: m.userId,
      sender: m.sender ?? '',
      text: UNREADABLE,
      unreadable: true,
    };
  }

  private add(line: ChatLine): void {
    if (
      !this.isCurrent() ||
      this.deletedMessageIds.has(line.id) ||
      this.lines.some(l => l.id === line.id)
    )
      return;
    this.lines = [...this.lines, this.applyPendingReactions(line)];
    this.onChange?.();
    this.refreshPendingSummaries(line.id);
  }

  /**
   * Subscribes first, buffering live messages, then loads and decrypts the newest page,
   * so nothing sent in between is missed. History and live lines merge by id.
   */
  async start(): Promise<void> {
    this.assertCanOpen();
    const ticket = await this.api.wsTicket();
    this.assertCanOpen();
    const url = this.api.wsUrl(ticket);
    this.assertCanOpen();
    const socket = await this.openSocket(url, {
      isCurrent: () => this.isCurrent(),
      onOverload: retryAfterMs => {
        if (this.isCurrent()) this.api.wsReconnect.recordOverload(retryAfterMs);
      },
      signal: this.opening.signal,
    });
    if (!this.isCurrent()) return socket.close();
    this.socket = socket;
    socket.onDropped = () => {
      if (!this.isCurrent()) return;
      this.dropped = true;
      this.onChange?.();
    };
    // Discovery is shared with dmHistory. Legacy servers may include an
    // unnegotiated users array, which must never activate the chips or sheet.
    const caps = await this.api.getCollectionCapabilities(this.opening.signal);
    if (!this.isCurrent() || this.dropped) return;
    this.reactionsEnabled = caps.collectionPagesV1;
    if (this.reactionsEnabled)
      socket.onReaction = event => this.receiveReaction(event);
    socket.onMessageDeleted = event => this.receiveDeletion(event);
    socket.onTyping = event => this.receiveTyping(event);
    socket.onMessage = (m: DmMessage) => {
      if (!this.isCurrent() || m.conversationId !== this.id) return;
      const next: Promise<void> = this.live
        .then(() =>
          // A label far past any epoch seen is not worth a fetch (and a key handle).
          this.confirmed && m.keyVersion > this.confirmed + 1
            ? this.unreadable(m)
            : this.decrypt(m),
        )
        .then(line => {
          if (!this.isCurrent()) return;
          this.add(line);
          if (!line.unreadable) {
            // A peer proven on a newer epoch means the key rotated: send under it too.
            if (this.current !== null && m.keyVersion > this.current)
              this.current = m.keyVersion;
            if (m.userId !== this.me) this.owesReceipt = true;
          }
          this.settle(next);
        });
      this.live = next;
    };
    // ponytail: no reconnect; a dropped socket fails the next send and reopening the conversation reconnects.
    await socket.subscribe(this.id);
    if (!this.isCurrent() || this.dropped) return;

    const page = await this.fetchHistoryPage();
    if (!this.isCurrent()) return;
    this.hasOlder = page.rawCount >= HISTORY_PAGE_SIZE;
    this.oldestCursor = page.oldestRawId ?? page.messages[0]?.id ?? null;
    const lines = (await Promise.all(page.messages.map(m => this.decrypt(m))))
      .filter(line => !this.deletedMessageIds.has(line.id))
      .map(line => this.applyPendingReactions(line));
    if (!this.isCurrent()) return;
    // Live messages may have arrived meanwhile. Those that arrived before the last one the
    // page also holds are older than the page's end and go before it; the rest after it.
    const seen = new Set(lines.map(l => l.id));
    let split = this.lines.length;
    while (split > 0 && !seen.has(this.lines[split - 1].id)) split--;
    const older = this.lines.slice(0, split).filter(l => !seen.has(l.id));
    const newer = this.lines.slice(split);
    this.lines = [...older, ...lines, ...newer];
    this.onChange?.();
    this.refreshPendingSummaries();
    // Live messages still decrypting are newer than the page: decide after them.
    await this.live;
    if (!this.isCurrent()) return;
    // A read receipt only once the newest line could actually be shown.
    if (!this.lines.at(-1)?.unreadable)
      this.api.markDmRead(this.id).catch(() => {});
  }

  private async fetchHistoryPage(options?: {
    before?: string;
    limit?: number;
  }): Promise<DmHistoryPage> {
    if (typeof this.api.dmHistoryPage === 'function') {
      return this.api.dmHistoryPage(this.id, options);
    }
    const messages = await this.api.dmHistory(this.id, options);
    return {
      messages,
      rawCount: messages.length,
      oldestRawId: messages[0]?.id,
    };
  }

  /**
   * Cursor-fetches the next older page before `oldestCursor` (falling back to `lines[0]`),
   * decrypts, deduplicates, and prepends it without touching the newest line or emitting a read receipt.
   */
  async loadOlder(): Promise<boolean> {
    const cursor = this.oldestCursor ?? this.lines[0]?.id;
    if (
      !this.isCurrent() ||
      this.dropped ||
      !this.hasOlder ||
      this.loadingOlder ||
      !cursor
    ) {
      return false;
    }
    this.loadingOlder = true;
    this.onChange?.();
    try {
      const page = await this.fetchHistoryPage({
        before: cursor,
        limit: HISTORY_PAGE_SIZE,
      });
      if (!this.isCurrent() || this.dropped) return false;
      const decrypted = await Promise.all(
        page.messages.map(m => this.decrypt(m)),
      );
      if (!this.isCurrent() || this.dropped) return false;
      const existingIds = new Set(this.lines.map(l => l.id));
      const fresh = decrypted
        .filter(
          line =>
            !this.deletedMessageIds.has(line.id) && !existingIds.has(line.id),
        )
        .map(line => this.applyPendingReactions(line));
      const nextCursor = page.oldestRawId;
      this.oldestCursor = nextCursor ?? this.oldestCursor;
      this.hasOlder =
        page.rawCount >= HISTORY_PAGE_SIZE &&
        Boolean(nextCursor) &&
        nextCursor !== cursor;
      if (fresh.length > 0) {
        this.lines = [...fresh, ...this.lines];
      }
      return fresh.length > 0;
    } finally {
      this.loadingOlder = false;
      if (this.isCurrent()) {
        this.onChange?.();
      }
    }
  }

  /**
   * Downloads and decrypts an attachment natively (at most `maxBytes` of ciphertext) and
   * returns the plaintext file's URI. The key is the epoch the server names for the file,
   * else the current one, as on desktop.
   */
  /** Downloads and decrypts one attachment; resolves to the plaintext file and its size. */
  async openAttachment(
    a: Attachment,
    maxBytes: number,
  ): Promise<{ uri: string; size: number }> {
    // Queued opens from a closed chat (or an expired session) never download.
    if (!this.isCurrent()) throw new Error('Conversation closed');
    const { url, headers } = await this.api.attachmentRequest(a.id);
    const file = await downloadAttachment(url, headers, maxBytes);
    // ponytail: a failure before the decrypt leaves the ciphertext until sign-out or the next
    // launch empties the folder; it is still encrypted.
    const key = await this.keyFor(keyVersion(file.keyVersion) ?? 0);
    return decryptAttachment(
      file.id,
      key,
      extension(a.mimeType || file.mimeType || ''),
    );
  }

  /** Encrypts under the current key and sends; resolves once the server stores it. */
  async send(
    text: string,
    options?: { replyToId?: string; gifSlug?: string; attachmentIds?: string[] },
  ): Promise<void> {
    const socket = this.socket;
    if (!socket) throw new Error('Not connected');
    const version = await this.currentEpoch();
    const hasAttachments = Boolean(options?.attachmentIds?.length);
    const bodyText = hasAttachments && !text.trim() ? ' ' : text;
    const plaintext = options?.gifSlug
      ? wrapGifEnvelope(bodyText, options.gifSlug)
      : bodyText;
    let ack: Awaited<ReturnType<DmSocket['send']>>;
    try {
      const ciphertext = await encryptMessage(
        plaintext,
        await this.keyFor(version),
      );
      const nonce = randomNonce();
      const sendOpts: { replyToId?: string; attachmentIds?: string[] } = {};
      if (options?.replyToId) sendOpts.replyToId = options.replyToId;
      if (hasAttachments) sendOpts.attachmentIds = options?.attachmentIds;
      ack =
        sendOpts.replyToId || sendOpts.attachmentIds
          ? await socket.send(this.id, ciphertext, version, nonce, sendOpts)
          : await socket.send(this.id, ciphertext, version, nonce);
    } catch (error) {
      // Perhaps a rotated key: look the current epoch up again next time.
      this.current = null;
      throw error;
    }
    // Queued behind live messages still decrypting, so an earlier arrival stays above it.
    const line: ChatLine = {
      id: ack.id,
      userId: this.me,
      sender: 'You',
      text: (options?.gifSlug || hasAttachments) && !text.trim() ? '' : text,
      ...(options?.replyToId ? { replyToId: options.replyToId } : {}),
      ...(options?.gifSlug ? { gifSlug: options.gifSlug } : {}),
      ...(ack.attachments.length ? { attachments: ack.attachments } : {}),
    };
    const next: Promise<void> = this.live.then(() => {
      this.add(line);
      this.settle(next);
    });
    this.live = next;
    await next;
  }

  /** Edits an existing message, preserving any GIF envelope and retrying once on epoch_revoked. */
  async editMessage(messageId: string, newText: string): Promise<void> {
    const existing = this.lines.find(l => l.id === messageId);
    const gifSlug = existing?.gifSlug;
    const plaintext = gifSlug ? wrapGifEnvelope(newText, gifSlug) : newText;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const version = await this.currentEpoch();
      const ciphertext = await encryptMessage(
        plaintext,
        await this.keyFor(version),
      );
      try {
        const res = await this.api.editDmMessage(
          this.id,
          messageId,
          ciphertext,
          version,
        );
        if (!this.isCurrent()) return;
        this.lines = this.lines.map(l =>
          l.id === messageId
            ? {
                ...l,
                text: newText,
                editedAt: res.editedAt ?? new Date().toISOString(),
                unreadable: undefined,
              }
            : l,
        );
        this.onChange?.();
        return;
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof ApiError &&
          error.status === 409 &&
          error.code === 'epoch_revoked'
        ) {
          this.current = null;
          continue;
        }
        throw error;
      }
    }
  }

  /** Deletes a message via REST, mapping server refusals onto DeleteRefusalView. */
  async deleteMessage(
    messageId: string,
    stepUp?: { mfaCode?: string; stepUpToken?: string },
  ): Promise<{ ok: true } | { ok: false; refusal: DeleteRefusalView }> {
    if (typeof this.api.deleteDmMessageResult === 'function') {
      const result = await this.api.deleteDmMessageResult(
        this.id,
        messageId,
        stepUp,
      );
      if (!result.ok) {
        return result;
      }
    } else {
      try {
        await this.api.deleteDmMessage(this.id, messageId, stepUp);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          // Already deleted elsewhere.
        } else if (error instanceof ApiError) {
          return {
            ok: false,
            refusal: toDeleteRefusalView(
              error.status,
              { code: error.code },
              error.retryAfter,
            ),
          };
        } else {
          throw error;
        }
      }
    }
    this.deletedMessageIds.add(messageId);
    if (this.isCurrent()) {
      this.lines = this.lines.filter(l => l.id !== messageId);
      this.onChange?.();
    }
    return { ok: true };
  }

  /** Explicitly unpins a message even if it is not in the currently loaded page. */
  async unpinMessage(messageId: string): Promise<void> {
    await this.api.unpinMessage(messageId);
    if (this.isCurrent()) {
      this.lines = this.lines.map(l =>
        l.id === messageId ? { ...l, pinnedAt: undefined } : l,
      );
      this.onChange?.();
    }
  }

  /** Pins or unpins a message and updates local state. */
  async togglePin(messageId: string): Promise<boolean> {
    const existing = this.lines.find(l => l.id === messageId);
    if (existing?.pinnedAt) {
      await this.unpinMessage(messageId);
      return false;
    }
    const res = await this.api.pinMessage(messageId);
    if (this.isCurrent()) {
      this.lines = this.lines.map(l =>
        l.id === messageId ? { ...l, pinnedAt: res.pinnedAt } : l,
      );
      this.onChange?.();
    }
    return true;
  }

  /** Loads and decrypts all pinned messages for this conversation. */
  async loadPins(): Promise<ChatLine[]> {
    const rows = await this.api.listPins(this.id);
    if (!this.isCurrent()) return [];
    const decrypted = await Promise.all(rows.map(m => this.decrypt(m)));
    return decrypted.filter(l => !this.deletedMessageIds.has(l.id));
  }

  close(): void {
    this.closed = true;
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    this.typingUsers.clear();
    this.opening.abort();
    this.socket?.close();
    this.socket = null;
    const keys = [...this.keys.values()];
    this.keys.clear();
    keys.forEach(k => k.then(releaseKey).catch(() => {}));
  }
}
