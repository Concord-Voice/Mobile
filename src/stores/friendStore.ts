/**
 * Friends, requests, and blocks store.
 * Mobile-portable Zustand store aligned with Desktop friendStore.ts.
 */
import { create } from 'zustand';
import type { PresenceStatus } from '../types/auth';
import type { ServerTag } from '../types/server';

export interface Friend {
  id?: string;
  userId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  colorScheme?: string;
  serverTag?: ServerTag | null;
  createdAt?: string;
  status: PresenceStatus;
}

export interface FriendRequest {
  id: string;
  fromUserId: string;
  fromUsername: string;
  fromDisplayName?: string;
  fromAvatarUrl?: string;
  fromServerTag?: ServerTag | null;
  toUserId?: string;
  toUsername?: string;
  toDisplayName?: string;
  toAvatarUrl?: string;
  createdAt: string;
}

export interface FriendState {
  friends: Friend[];
  presenceByUserId: Map<string, PresenceStatus>;
  incomingRequests: FriendRequest[];
  outgoingRequests: FriendRequest[];
  blockedUserIds: Set<string>;
  mutationVersion: number;
  setFriends(friends: Friend[]): void;
  upsertFriend(friend: Friend): void;
  removeFriend(userId: string): void;
  updateFriendProfile(
    userId: string,
    updates: Partial<Omit<Friend, 'userId' | 'status'>>,
  ): void;
  setFriendPresence(userId: string, status: PresenceStatus): void;
  applyPresenceSnapshot(
    statuses: Map<string, PresenceStatus>,
    markOmittedOffline?: boolean,
  ): void;
  setIncomingRequests(requests: FriendRequest[]): void;
  addIncomingRequest(request: FriendRequest): void;
  removeIncomingRequest(requestId: string): void;
  setOutgoingRequests(requests: FriendRequest[]): void;
  addOutgoingRequest(request: FriendRequest): void;
  removeOutgoingRequest(requestId: string): void;
  setBlockedUserIds(ids: string[]): void;
  blockUser(userId: string): void;
  unblockUser(userId: string): void;
  reset(): void;
}

function initialState() {
  return {
    friends: [] as Friend[],
    presenceByUserId: new Map<string, PresenceStatus>(),
    incomingRequests: [] as FriendRequest[],
    outgoingRequests: [] as FriendRequest[],
    blockedUserIds: new Set<string>(),
    mutationVersion: 0,
  };
}

export const useFriendStore = create<FriendState>((set, get) => ({
  ...initialState(),

  setFriends(friends) {
    // GET /friends omits presence status; overlay retained live presence.
    const existingStatus = new Map<string, PresenceStatus>();
    for (const f of get().friends) {
      existingStatus.set(f.userId, f.status);
    }
    const livePresence = get().presenceByUserId;
    const merged = friends.map(f => {
      const retained = livePresence.get(f.userId) ?? existingStatus.get(f.userId);
      if (retained && f.status === 'offline' && retained !== 'offline') {
        return { ...f, status: retained };
      }
      return f;
    });
    set({ friends: merged });
  },

  upsertFriend(friend) {
    const rest = get().friends.filter(f => f.userId !== friend.userId);
    const retained = get().presenceByUserId.get(friend.userId);
    const resolved =
      retained && friend.status === 'offline' && retained !== 'offline'
        ? { ...friend, status: retained }
        : friend;
    set({
      friends: [...rest, resolved],
      mutationVersion: get().mutationVersion + 1,
    });
  },

  removeFriend(userId) {
    set({
      friends: get().friends.filter(f => f.userId !== userId),
      mutationVersion: get().mutationVersion + 1,
    });
  },

  updateFriendProfile(userId, updates) {
    const current = get().friends;
    let changed = false;
    const next = current.map(f => {
      if (f.userId !== userId) return f;
      changed = true;
      return { ...f, ...updates };
    });
    if (changed) {
      set({ friends: next });
    }
  },

  setFriendPresence(userId, status) {
    const nextPresence = new Map(get().presenceByUserId);
    const presenceChanged = nextPresence.get(userId) !== status;
    nextPresence.set(userId, status);

    const current = get().friends;
    const idx = current.findIndex(f => f.userId === userId);
    if (idx === -1 || current[idx].status === status) {
      if (presenceChanged) {
        set({ presenceByUserId: nextPresence });
      }
      return;
    }
    const next = current.slice();
    next[idx] = { ...current[idx], status };
    set({ friends: next, presenceByUserId: nextPresence });
  },

  applyPresenceSnapshot(statuses, markOmittedOffline = false) {
    const nextPresence = markOmittedOffline
      ? new Map(statuses)
      : new Map(get().presenceByUserId);
    if (!markOmittedOffline) {
      for (const [id, st] of statuses) {
        nextPresence.set(id, st);
      }
    }
    const current = get().friends;
    let changed = false;
    const next = current.map(f => {
      const incoming = statuses.get(f.userId);
      const fallback: PresenceStatus = markOmittedOffline ? 'offline' : f.status;
      const target = incoming ?? fallback;
      if (target === f.status) {
        return f;
      }
      changed = true;
      return { ...f, status: target };
    });
    if (changed) {
      set({ friends: next, presenceByUserId: nextPresence });
      return;
    }
    set({ presenceByUserId: nextPresence });
  },

  setIncomingRequests(requests) {
    set({ incomingRequests: requests });
  },

  addIncomingRequest(request) {
    const rest = get().incomingRequests.filter(r => r.id !== request.id);
    set({
      incomingRequests: [...rest, request],
      mutationVersion: get().mutationVersion + 1,
    });
  },

  removeIncomingRequest(requestId) {
    set({
      incomingRequests: get().incomingRequests.filter(r => r.id !== requestId),
      mutationVersion: get().mutationVersion + 1,
    });
  },

  setOutgoingRequests(requests) {
    set({ outgoingRequests: requests });
  },

  addOutgoingRequest(request) {
    const rest = get().outgoingRequests.filter(r => r.id !== request.id);
    set({
      outgoingRequests: [...rest, request],
      mutationVersion: get().mutationVersion + 1,
    });
  },

  removeOutgoingRequest(requestId) {
    set({
      outgoingRequests: get().outgoingRequests.filter(r => r.id !== requestId),
      mutationVersion: get().mutationVersion + 1,
    });
  },

  setBlockedUserIds(ids) {
    set({ blockedUserIds: new Set(ids) });
  },

  blockUser(userId) {
    const next = new Set(get().blockedUserIds);
    next.add(userId);
    set({
      blockedUserIds: next,
      friends: get().friends.filter(f => f.userId !== userId),
      incomingRequests: get().incomingRequests.filter(
        r => r.fromUserId !== userId,
      ),
      outgoingRequests: get().outgoingRequests.filter(
        r => r.toUserId !== userId,
      ),
      mutationVersion: get().mutationVersion + 1,
    });
  },

  unblockUser(userId) {
    const next = new Set(get().blockedUserIds);
    next.delete(userId);
    set({ blockedUserIds: next });
  },

  reset() {
    set(initialState());
  },
}));
