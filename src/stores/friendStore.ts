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
  incomingRequests: FriendRequest[];
  outgoingRequests: FriendRequest[];
  blockedUserIds: Set<string>;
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
    incomingRequests: [] as FriendRequest[],
    outgoingRequests: [] as FriendRequest[],
    blockedUserIds: new Set<string>(),
  };
}

export const useFriendStore = create<FriendState>((set, get) => ({
  ...initialState(),

  setFriends(friends) {
    // GET /friends omits presence status; preserve any live presence we already hold.
    const existingStatus = new Map<string, PresenceStatus>();
    for (const f of get().friends) {
      existingStatus.set(f.userId, f.status);
    }
    const merged = friends.map(f => {
      const prior = existingStatus.get(f.userId);
      if (prior && f.status === 'offline' && prior !== 'offline') {
        return { ...f, status: prior };
      }
      return f;
    });
    set({ friends: merged });
  },

  upsertFriend(friend) {
    const rest = get().friends.filter(f => f.userId !== friend.userId);
    set({ friends: [...rest, friend] });
  },

  removeFriend(userId) {
    set({ friends: get().friends.filter(f => f.userId !== userId) });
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
    const current = get().friends;
    const idx = current.findIndex(f => f.userId === userId);
    if (idx === -1 || current[idx].status === status) {
      return;
    }
    const next = current.slice();
    next[idx] = { ...current[idx], status };
    set({ friends: next });
  },

  applyPresenceSnapshot(statuses, markOmittedOffline = false) {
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
      set({ friends: next });
    }
  },

  setIncomingRequests(requests) {
    set({ incomingRequests: requests });
  },

  addIncomingRequest(request) {
    const rest = get().incomingRequests.filter(r => r.id !== request.id);
    set({ incomingRequests: [...rest, request] });
  },

  removeIncomingRequest(requestId) {
    set({
      incomingRequests: get().incomingRequests.filter(r => r.id !== requestId),
    });
  },

  setOutgoingRequests(requests) {
    set({ outgoingRequests: requests });
  },

  addOutgoingRequest(request) {
    const rest = get().outgoingRequests.filter(r => r.id !== request.id);
    set({ outgoingRequests: [...rest, request] });
  },

  removeOutgoingRequest(requestId) {
    set({
      outgoingRequests: get().outgoingRequests.filter(r => r.id !== requestId),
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
