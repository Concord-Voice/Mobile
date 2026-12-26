/**
 * In-memory tri-state preview decryption cache for DM conversation rows.
 *
 * Keyed by `${conversationId}:${keyVersion ?? 0}:${ciphertext}` so rotated
 * epochs never reuse stale plaintext. Never latches `'failed'` on pending keys.
 */
import type { MessageV1Context } from '../ConcordCrypto';
import { e2eeService } from '../e2ee/e2eeService';
import { isPendingKeyError } from '../protocol/e2eeErrors';
import type { DMLastMessage } from '../stores/dmStore';

export type PreviewEntry =
  | { state: 'pending' }
  | { state: 'ready'; plaintext: string }
  | { state: 'failed' };

type Listener = () => void;

const MAX_CACHE_ENTRIES = 250;

function cacheKey(conversationId: string, lastMessage: DMLastMessage): string {
  const version = lastMessage.keyVersion ?? 0;
  return `${conversationId}:${version}:${lastMessage.content}`;
}

export class DmPreviewCache {
  private readonly entries = new Map<string, PreviewEntry>();
  private readonly convKeys = new Map<string, Set<string>>();
  private readonly entryOwners = new Map<string, string>();
  private readonly pendingKeyConversations = new Set<string>();
  private readonly listeners = new Set<Listener>();
  private generation = 0;
  private invalidationVersion = 0;

  getInvalidationVersion(): number {
    return this.invalidationVersion;
  }

  get(
    conversationId: string,
    lastMessage: DMLastMessage | null,
  ): PreviewEntry | undefined {
    if (!lastMessage?.content) {
      return undefined;
    }
    return this.entries.get(cacheKey(conversationId, lastMessage));
  }

  request(
    conversationId: string,
    lastMessage: DMLastMessage | null,
    v1Context?: MessageV1Context,
  ): void {
    if (!lastMessage?.content) {
      return;
    }
    if (lastMessage.plaintextPreview !== undefined) {
      return;
    }
    // Do not send m1: envelopes to the legacy decryptor or latch permanent failure without context.
    if (lastMessage.content.startsWith('m1:') && !v1Context) {
      return;
    }
    const key = cacheKey(conversationId, lastMessage);
    if (this.entries.has(key)) {
      return;
    }
    const pendingEntry: PreviewEntry = { state: 'pending' };
    this.setEntry(conversationId, key, pendingEntry);
    this.decryptAndStore(
      conversationId,
      key,
      pendingEntry,
      lastMessage,
      v1Context,
    ).catch(() => {});
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  forget(conversationId: string): void {
    const keys = this.convKeys.get(conversationId);
    const hadPending = this.pendingKeyConversations.delete(conversationId);
    if (!keys && !hadPending) {
      return;
    }
    if (keys) {
      for (const key of keys) {
        this.entries.delete(key);
        this.entryOwners.delete(key);
      }
      this.convKeys.delete(conversationId);
    }
    this.invalidationVersion += 1;
    this.emit();
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
    this.convKeys.clear();
    this.entryOwners.clear();
    this.pendingKeyConversations.clear();
    this.invalidationVersion += 1;
    this.emit();
  }

  private evictOldestIfNeeded(): void {
    while (this.entries.size > MAX_CACHE_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) {
        return;
      }
      this.entries.delete(oldest);
      const owner = this.entryOwners.get(oldest);
      this.entryOwners.delete(oldest);
      if (owner) {
        const keys = this.convKeys.get(owner);
        if (keys) {
          keys.delete(oldest);
          if (keys.size === 0) {
            this.convKeys.delete(owner);
          }
        }
      }
    }
  }

  private setEntry(
    conversationId: string,
    key: string,
    entry: PreviewEntry,
  ): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.entryOwners.set(key, conversationId);
    let keys = this.convKeys.get(conversationId);
    if (!keys) {
      keys = new Set();
      this.convKeys.set(conversationId, keys);
    }
    keys.add(key);
    this.evictOldestIfNeeded();
    this.emit();
  }

  private deleteEntryIfMatches(
    conversationId: string,
    key: string,
    pendingEntry: PreviewEntry,
  ): void {
    if (this.entries.get(key) !== pendingEntry) {
      return;
    }
    this.entries.delete(key);
    this.entryOwners.delete(key);
    const keys = this.convKeys.get(conversationId);
    if (keys) {
      keys.delete(key);
      if (keys.size === 0) {
        this.convKeys.delete(conversationId);
      }
    }
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private async decryptAndStore(
    conversationId: string,
    key: string,
    pendingEntry: PreviewEntry,
    lastMessage: DMLastMessage,
    v1Context?: MessageV1Context,
  ): Promise<void> {
    const startGen = this.generation;
    const guard = e2eeService.createChannelOperationGuard(conversationId);
    const version = lastMessage.keyVersion ?? 0;
    try {
      const plaintext = await e2eeService.decryptForChannelWithVersion(
        conversationId,
        lastMessage.content,
        version,
        v1Context,
      );
      if (this.generation !== startGen) {
        return;
      }
      guard.assertCurrent();
      if (this.entries.get(key) !== pendingEntry) {
        return;
      }
      this.pendingKeyConversations.delete(conversationId);
      this.setEntry(conversationId, key, { state: 'ready', plaintext });
    } catch (err) {
      if (this.generation !== startGen) {
        return;
      }
      try {
        guard.assertCurrent();
      } catch {
        this.deleteEntryIfMatches(conversationId, key, pendingEntry);
        return;
      }
      if (this.entries.get(key) !== pendingEntry) {
        return;
      }
      if (isPendingKeyError(err)) {
        // Track so forget() on key_delivered notifies subscribers to retry.
        this.pendingKeyConversations.add(conversationId);
        this.deleteEntryIfMatches(conversationId, key, pendingEntry);
        return;
      }
      this.setEntry(conversationId, key, { state: 'failed' });
    }
  }
}

export const dmPreviewCache = new DmPreviewCache();
