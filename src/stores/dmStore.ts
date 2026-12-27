/**
 * 1:1 & Group DM conversation store.
 * Mobile-portable Zustand store aligned with Desktop dmStore.ts.
 */
import { create } from 'zustand';
import type { CallEventPayload, ExpirationPolicy } from '../types/chat';
import type { ServerTag } from '../types/server';
import { useChatStore } from './chatStore';

export interface DMParticipant {
  userId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  colorScheme?: string;
  serverTag?: ServerTag | null;
  status?: string;
  role?: 'admin' | 'member';
}

export interface DMLastMessage {
  id?: string;
  content: string;
  userId: string;
  username?: string;
  createdAt: string;
  keyVersion?: number;
  type?: string;
  callEventPayload?: CallEventPayload;
  plaintextPreview?: string;
  gifSlug?: string;
  attachmentType?: string;
  attachmentMime?: string;
}

export interface DMConversation {
  id: string;
  isGroup: boolean;
  isPersonal: boolean;
  name: string | null;
  iconUrl?: string;
  createdBy?: string;
  participants: DMParticipant[];
  lastMessage: DMLastMessage | null;
  /** Authoritative activity timestamp, even when a preview cannot be represented. */
  lastActivity?: string;
  /** The server omitted a large latest preview but retained this row's order. */
  lastMessageDeferred?: boolean;
  unreadCount: number;
  createdAt: string;
  expirationPolicy?: ExpirationPolicy;
}

function sortByActivity(list: DMConversation[]): DMConversation[] {
  return list.slice().sort((a, b) => {
    const aParsed = Date.parse(
      a.lastActivity || a.lastMessage?.createdAt || a.createdAt,
    );
    const bParsed = Date.parse(
      b.lastActivity || b.lastMessage?.createdAt || b.createdAt,
    );
    const aTime = Number.isFinite(aParsed) ? aParsed : 0;
    const bTime = Number.isFinite(bParsed) ? bParsed : 0;
    return bTime - aTime;
  });
}

export interface DMState {
  conversations: DMConversation[];
  activeConversationId: string | null;
  mutationVersion: number;
  /** True only for a negotiated full server snapshot. */
  preserveServerOrder: boolean;
  setConversations(
    conversations: DMConversation[],
    options?: { preserveServerOrder?: boolean },
  ): void;
  upsertConversation(conversation: DMConversation): void;
  updateConversation(
    conversationId: string,
    updates: Partial<Omit<DMConversation, 'id'>>,
  ): void;
  updateParticipantProfile(
    userId: string,
    updates: Partial<Omit<DMParticipant, 'userId'>>,
  ): void;
  updateLastMessage(conversationId: string, lastMessage: DMLastMessage): void;
  incrementUnread(conversationId: string): void;
  clearUnread(conversationId: string): void;
  setActiveConversation(conversationId: string | null): void;
  /**
   * Non-terminal hide: clears cached view messages and removes from list
   * while callers must call `invalidateChannelKey` (never `revokeChannelAccess`).
   */
  hideConversation(conversationId: string): void;
  /**
   * Terminal leave/kick/delete: removes conversation and clears cached messages.
   * Callers must pair with `revokeChannelAccess`.
   */
  purgeConversation(conversationId: string): void;
  reset(): void;
}

function initialState() {
  return {
    conversations: [] as DMConversation[],
    activeConversationId: null as string | null,
    mutationVersion: 0,
    preserveServerOrder: false,
  };
}

function removeFromView(
  get: () => DMState,
  set: (partial: Partial<DMState>) => void,
  conversationId: string,
): void {
  useChatStore.getState().clearMessages(conversationId);
  set({
    conversations: get().conversations.filter(c => c.id !== conversationId),
    activeConversationId:
      get().activeConversationId === conversationId
        ? null
        : get().activeConversationId,
    mutationVersion: get().mutationVersion + 1,
  });
}

export const useDMStore = create<DMState>((set, get) => ({
  ...initialState(),

  setConversations(conversations, options) {
    const preserveServerOrder = options?.preserveServerOrder === true;
    set({
      conversations: preserveServerOrder
        ? conversations.slice()
        : sortByActivity(conversations),
      preserveServerOrder,
    });
  },

  upsertConversation(conversation) {
    const { conversations, preserveServerOrder, mutationVersion } = get();
    let next: DMConversation[];
    if (preserveServerOrder) {
      // A single-row refresh carries no ordering information. Only insert new IDs.
      const index = conversations.findIndex(c => c.id === conversation.id);
      next = conversations.slice();
      if (index === -1) {
        next.unshift(conversation);
      } else {
        next[index] = conversation;
      }
    } else {
      const others = conversations.filter(c => c.id !== conversation.id);
      next = sortByActivity([...others, conversation]);
    }
    set({ conversations: next, mutationVersion: mutationVersion + 1 });
  },

  updateConversation(conversationId, updates) {
    const next = get().conversations.map(c =>
      c.id === conversationId ? { ...c, ...updates } : c,
    );
    set({
      conversations: get().preserveServerOrder ? next : sortByActivity(next),
      mutationVersion: get().mutationVersion + 1,
    });
  },

  updateParticipantProfile(userId, updates) {
    const current = get().conversations;
    let changed = false;
    const next = current.map(conv => {
      let convChanged = false;
      const participants = conv.participants.map(p => {
        if (p.userId !== userId) return p;
        convChanged = true;
        return { ...p, ...updates };
      });
      if (!convChanged) return conv;
      changed = true;
      return { ...conv, participants };
    });
    if (changed) {
      set({ conversations: next });
    }
  },

  updateLastMessage(conversationId, lastMessage) {
    const current = get().conversations;
    let changed = false;
    const next = current.map(conv => {
      if (conv.id !== conversationId) return conv;
      changed = true;
      const existing = conv.lastMessage;
      const preservedKeyVersion =
        lastMessage.keyVersion === undefined &&
        existing !== null &&
        existing.content === lastMessage.content &&
        existing.keyVersion !== undefined
          ? existing.keyVersion
          : lastMessage.keyVersion;
      const merged: DMLastMessage =
        preservedKeyVersion !== undefined
          ? { ...lastMessage, keyVersion: preservedKeyVersion }
          : { ...lastMessage };
      return {
        ...conv,
        lastMessage: merged,
        lastActivity: merged.createdAt,
        lastMessageDeferred: false,
      };
    });
    if (changed) {
      set({
        conversations: get().preserveServerOrder ? next : sortByActivity(next),
        mutationVersion: get().mutationVersion + 1,
      });
    }
  },

  incrementUnread(conversationId) {
    const current = get().conversations;
    let changed = false;
    const next = current.map(conv => {
      if (conv.id !== conversationId) return conv;
      changed = true;
      return { ...conv, unreadCount: conv.unreadCount + 1 };
    });
    if (changed) {
      set({
        conversations: next,
        mutationVersion: get().mutationVersion + 1,
      });
    }
  },

  clearUnread(conversationId) {
    const current = get().conversations;
    let changed = false;
    const next = current.map(conv => {
      if (conv.id !== conversationId || conv.unreadCount === 0) return conv;
      changed = true;
      return { ...conv, unreadCount: 0 };
    });
    if (changed) {
      set({
        conversations: next,
        mutationVersion: get().mutationVersion + 1,
      });
    }
  },

  setActiveConversation(conversationId) {
    set({ activeConversationId: conversationId });
  },

  hideConversation(conversationId) {
    removeFromView(get, set, conversationId);
  },

  purgeConversation(conversationId) {
    removeFromView(get, set, conversationId);
  },

  reset() {
    set(initialState());
  },
}));
