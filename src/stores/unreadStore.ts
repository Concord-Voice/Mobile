/**
 * Unread counts and mention badges per channel / DM conversation.
 * Mobile-portable Zustand store aligned with Desktop unreadStore.ts.
 */
import { create } from 'zustand';

export interface UnreadEntry {
  count: number;
  mentions: number;
}

export interface UnreadState {
  byScope: Map<string, UnreadEntry>;
  setUnread(scopeId: string, count: number, mentions?: number): void;
  incrementUnread(scopeId: string, mention?: boolean): void;
  markRead(scopeId: string): void;
  getTotalUnread(): number;
  getTotalMentions(): number;
  reset(): void;
}

function initialState() {
  return {
    byScope: new Map<string, UnreadEntry>(),
  };
}

export const useUnreadStore = create<UnreadState>((set, get) => ({
  ...initialState(),

  setUnread(scopeId, count, mentions = 0) {
    const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
    const safeMentions = Number.isFinite(mentions) ? Math.floor(mentions) : 0;
    const next = new Map(get().byScope);
    if (safeCount <= 0 && safeMentions <= 0) {
      next.delete(scopeId);
    } else {
      next.set(scopeId, {
        count: Math.max(0, safeCount),
        mentions: Math.max(0, safeMentions),
      });
    }
    set({ byScope: next });
  },

  incrementUnread(scopeId, mention = false) {
    const next = new Map(get().byScope);
    const current = next.get(scopeId) ?? { count: 0, mentions: 0 };
    next.set(scopeId, {
      count: current.count + 1,
      mentions: current.mentions + (mention ? 1 : 0),
    });
    set({ byScope: next });
  },

  markRead(scopeId) {
    if (!get().byScope.has(scopeId)) {
      return;
    }
    const next = new Map(get().byScope);
    next.delete(scopeId);
    set({ byScope: next });
  },

  getTotalUnread() {
    let total = 0;
    for (const entry of get().byScope.values()) {
      total += entry.count;
    }
    return total;
  },

  getTotalMentions() {
    let total = 0;
    for (const entry of get().byScope.values()) {
      total += entry.mentions;
    }
    return total;
  },

  reset() {
    set(initialState());
  },
}));
