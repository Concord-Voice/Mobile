/**
 * Friends, requests, and blocks store.
 * Mobile-portable Zustand store aligned with Desktop friendStore.ts.
 */
import { create } from 'zustand';
import type { PresenceStatus } from '../types/auth';
import type { ServerTag } from '../types/server';

export interface Friend {
  userId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  colorScheme?: string;
  serverTag?: ServerTag | null;
  status: PresenceStatus;
}

export interface FriendRequest {
  id: string;
  fromUserId: string;
  fromUsername: string;
  fromDisplayName?: string;
  toUserId?: string;
  toUsername?: string;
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
  setFriendPresence(userId: string, status: PresenceStatus): void;
  setIncomingRequests(requests: FriendRequest[]): void;
  addIncomingRequest(request: FriendRequest): void;
  removeIncomingRequest(requestId: string): void;
  setOutgoingRequests(requests: FriendRequest[]): void;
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
    set({ friends });
  },

  upsertFriend(friend) {
    const rest = get().friends.filter(f => f.userId !== friend.userId);
    set({ friends: [...rest, friend] });
  },

  removeFriend(userId) {
    set({ friends: get().friends.filter(f => f.userId !== userId) });
  },

  setFriendPresence(userId, status) {
    set({
      friends: get().friends.map(f =>
        f.userId === userId ? { ...f, status } : f,
      ),
    });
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
