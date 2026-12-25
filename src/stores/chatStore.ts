/**
 * Real-time message and typing state store.
 * Mobile-portable Zustand store aligned with Desktop chatStore.ts.
 */
import { create } from 'zustand';
import type { MessageWithStatus } from '../types/chat';
import { applyEmbedSuppressionRatchet } from '../utils/messageSanitizer';

export interface TypingUser {
  userId: string;
  username: string;
  expiresAt: number;
}

export interface ChatState {
  messagesByScope: Map<string, MessageWithStatus[]>;
  typingByScope: Map<string, Map<string, TypingUser>>;
  isConnected: boolean;
  connectionClientId: string | null;
  setMessages(scopeId: string, messages: MessageWithStatus[]): void;
  prependMessages(scopeId: string, older: MessageWithStatus[]): void;
  addMessage(scopeId: string, message: MessageWithStatus): void;
  updateMessage(
    scopeId: string,
    messageId: string,
    updates: Partial<MessageWithStatus>,
  ): void;
  deleteMessage(scopeId: string, messageId: string): void;
  clearMessages(scopeId: string): void;
  setTyping(
    scopeId: string,
    userId: string,
    username: string,
    isTyping: boolean,
    ttlMs?: number,
  ): void;
  pruneExpiredTyping(now?: number): void;
  setConnectionStatus(connected: boolean, clientId?: string | null): void;
  reset(): void;
}

function initialState() {
  return {
    messagesByScope: new Map<string, MessageWithStatus[]>(),
    typingByScope: new Map<string, Map<string, TypingUser>>(),
    isConnected: false,
    connectionClientId: null as string | null,
  };
}

export const useChatStore = create<ChatState>((set, get) => ({
  ...initialState(),

  setMessages(scopeId, messages) {
    const next = new Map(get().messagesByScope);
    const existing = next.get(scopeId) ?? [];
    const byId = new Map(existing.map(m => [m.id, m]));
    const seen = new Set<string>();
    const deduped: MessageWithStatus[] = [];
    for (const msg of messages) {
      if (seen.has(msg.id)) {
        continue;
      }
      seen.add(msg.id);
      deduped.push(applyEmbedSuppressionRatchet(msg, byId.get(msg.id)));
    }
    next.set(scopeId, deduped);
    set({ messagesByScope: next });
  },

  prependMessages(scopeId, older) {
    const current = get().messagesByScope.get(scopeId) ?? [];
    const seen = new Set(current.map(m => m.id));
    const uniqueOlder: MessageWithStatus[] = [];
    for (const msg of older) {
      if (seen.has(msg.id)) {
        continue;
      }
      seen.add(msg.id);
      uniqueOlder.push(msg);
    }
    if (uniqueOlder.length === 0) {
      return;
    }
    const next = new Map(get().messagesByScope);
    next.set(scopeId, [...uniqueOlder, ...current]);
    set({ messagesByScope: next });
  },

  addMessage(scopeId, message) {
    const next = new Map(get().messagesByScope);
    const current = next.get(scopeId) ?? [];
    const idx = current.findIndex(m => m.id === message.id);
    if (idx !== -1) {
      const updated = current.slice();
      updated[idx] = applyEmbedSuppressionRatchet(message, current[idx]);
      next.set(scopeId, updated);
    } else {
      next.set(scopeId, [...current, message]);
    }
    set({ messagesByScope: next });
  },

  updateMessage(scopeId, messageId, updates) {
    const current = get().messagesByScope.get(scopeId);
    if (!current) {
      return;
    }
    const idx = current.findIndex(m => m.id === messageId);
    if (idx === -1) {
      return;
    }
    const next = new Map(get().messagesByScope);
    const updated = current.slice();
    const merged: MessageWithStatus = { ...current[idx], ...updates };
    updated[idx] = applyEmbedSuppressionRatchet(merged, current[idx]);
    next.set(scopeId, updated);
    set({ messagesByScope: next });
  },

  deleteMessage(scopeId, messageId) {
    const current = get().messagesByScope.get(scopeId);
    if (!current) {
      return;
    }
    const next = new Map(get().messagesByScope);
    next.set(
      scopeId,
      current.filter(m => m.id !== messageId),
    );
    set({ messagesByScope: next });
  },

  clearMessages(scopeId) {
    const next = new Map(get().messagesByScope);
    next.delete(scopeId);
    const typing = new Map(get().typingByScope);
    typing.delete(scopeId);
    set({ messagesByScope: next, typingByScope: typing });
  },

  setTyping(scopeId, userId, username, isTyping, ttlMs = 5_000) {
    const next = new Map(get().typingByScope);
    const scopeMap = new Map(next.get(scopeId) ?? []);
    if (isTyping) {
      scopeMap.set(userId, { userId, username, expiresAt: Date.now() + ttlMs });
    } else {
      scopeMap.delete(userId);
    }
    if (scopeMap.size === 0) {
      next.delete(scopeId);
    } else {
      next.set(scopeId, scopeMap);
    }
    set({ typingByScope: next });
  },

  pruneExpiredTyping(now = Date.now()) {
    const current = get().typingByScope;
    let changed = false;
    const next = new Map<string, Map<string, TypingUser>>();
    for (const [scopeId, users] of current) {
      const active = new Map<string, TypingUser>();
      for (const [userId, entry] of users) {
        if (entry.expiresAt > now) {
          active.set(userId, entry);
        } else {
          changed = true;
        }
      }
      if (active.size > 0) {
        next.set(scopeId, active);
      }
    }
    if (changed) {
      set({ typingByScope: next });
    }
  },

  setConnectionStatus(connected, clientId = null) {
    set({ isConnected: connected, connectionClientId: clientId });
  },

  reset() {
    set(initialState());
  },
}));
