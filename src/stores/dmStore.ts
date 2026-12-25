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
  unreadCount: number;
  createdAt: string;
  expirationPolicy?: ExpirationPolicy;
}

function sortByActivity(list: DMConversation[]): DMConversation[] {
  return list.slice().sort((a, b) => {
    const aParsed = Date.parse(a.lastMessage?.createdAt || a.createdAt);
    const bParsed = Date.parse(b.lastMessage?.createdAt || b.createdAt);
    const aTime = Number.isFinite(aParsed) ? aParsed : 0;
    const bTime = Number.isFinite(bParsed) ? bParsed : 0;
    return bTime - aTime;
  });
}

export interface DMState {
  conversations: DMConversation[];
  activeConversationId: string | null;
  setConversations(conversations: DMConversation[]): void;
  upsertConversation(conversation: DMConversation): void;
  updateConversation(
    conversationId: string,
    updates: Partial<Omit<DMConversation, 'id'>>,
  ): void;
  setActiveConversation(conversationId: string | null): void;
  /** Non-terminal hide: clears cached view messages but retains membership. */
  hideConversation(conversationId: string): void;
  /** Terminal leave/kick/delete: removes conversation and clears cached messages. */
  purgeConversation(conversationId: string): void;
  reset(): void;
}

function initialState() {
  return {
    conversations: [] as DMConversation[],
    activeConversationId: null as string | null,
  };
}

export const useDMStore = create<DMState>((set, get) => ({
  ...initialState(),

  setConversations(conversations) {
    set({ conversations: sortByActivity(conversations) });
  },

  upsertConversation(conversation) {
    const current = get().conversations;
    const filtered = current.filter(c => c.id !== conversation.id);
    set({ conversations: sortByActivity([...filtered, conversation]) });
  },

  updateConversation(conversationId, updates) {
    const next = get().conversations.map(c =>
      c.id === conversationId ? { ...c, ...updates } : c,
    );
    set({ conversations: sortByActivity(next) });
  },

  setActiveConversation(conversationId) {
    set({ activeConversationId: conversationId });
  },

  hideConversation(conversationId) {
    get().purgeConversation(conversationId);
  },

  purgeConversation(conversationId) {
    useChatStore.getState().clearMessages(conversationId);
    set({
      conversations: get().conversations.filter(c => c.id !== conversationId),
      activeConversationId:
        get().activeConversationId === conversationId
          ? null
          : get().activeConversationId,
    });
  },

  reset() {
    set(initialState());
  },
}));
