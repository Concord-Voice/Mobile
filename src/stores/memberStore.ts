/**
 * Server member list and presence store.
 * Mobile-portable Zustand store aligned with Desktop memberStore.ts.
 */
import { create } from 'zustand';
import type { PresenceStatus } from '../types/auth';
import type { MemberRoleInfo, ServerTag } from '../types/server';

export interface ServerMember {
  userId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  colorScheme?: string;
  serverTag?: ServerTag | null;
  status: PresenceStatus;
  roles: MemberRoleInfo[];
}

export interface MemberState {
  membersByServer: Map<string, ServerMember[]>;
  presenceByUserId: Map<string, PresenceStatus>;
  setMembers(serverId: string, members: ServerMember[]): void;
  upsertMember(serverId: string, member: ServerMember): void;
  removeMember(serverId: string, userId: string): void;
  setMemberPresence(userId: string, status: PresenceStatus): void;
  applyPresenceSnapshot(
    statuses: ReadonlyMap<string, PresenceStatus>,
    resetMissing?: boolean,
  ): void;
  clearServer(serverId: string): void;
  reset(): void;
}

function initialState() {
  return {
    membersByServer: new Map<string, ServerMember[]>(),
    presenceByUserId: new Map<string, PresenceStatus>(),
  };
}

export const useMemberStore = create<MemberState>((set, get) => ({
  ...initialState(),

  setMembers(serverId, members) {
    const presence = get().presenceByUserId;
    const merged = members.map(m => {
      const live = presence.get(m.userId);
      if (live !== undefined && m.status !== live) {
        return { ...m, status: live };
      }
      return m;
    });
    const next = new Map(get().membersByServer);
    next.set(serverId, merged);
    set({ membersByServer: next });
  },

  upsertMember(serverId, member) {
    const next = new Map(get().membersByServer);
    const current = next.get(serverId) ?? [];
    const rest = current.filter(m => m.userId !== member.userId);
    next.set(serverId, [...rest, member]);
    set({ membersByServer: next });
  },

  removeMember(serverId, userId) {
    const current = get().membersByServer.get(serverId);
    if (!current) {
      return;
    }
    const next = new Map(get().membersByServer);
    next.set(
      serverId,
      current.filter(m => m.userId !== userId),
    );
    set({ membersByServer: next });
  },

  setMemberPresence(userId, status) {
    const prevPresence = get().presenceByUserId;
    const nextPresence =
      prevPresence.get(userId) === status
        ? prevPresence
        : new Map(prevPresence).set(userId, status);
    let changed = false;
    const next = new Map<string, ServerMember[]>();
    for (const [serverId, members] of get().membersByServer) {
      let serverChanged = false;
      const updated = members.map(m => {
        if (m.userId === userId && m.status !== status) {
          serverChanged = true;
          return { ...m, status };
        }
        return m;
      });
      if (serverChanged) {
        changed = true;
        next.set(serverId, updated);
      } else {
        next.set(serverId, members);
      }
    }
    if (changed || nextPresence !== prevPresence) {
      set({
        membersByServer: changed ? next : get().membersByServer,
        presenceByUserId: nextPresence,
      });
    }
  },

  applyPresenceSnapshot(statuses, resetMissing = false) {
    const nextPresence = resetMissing
      ? new Map<string, PresenceStatus>(statuses)
      : new Map<string, PresenceStatus>([
          ...get().presenceByUserId,
          ...statuses,
        ]);
    let changed = false;
    const next = new Map<string, ServerMember[]>();
    for (const [serverId, members] of get().membersByServer) {
      let serverChanged = false;
      const updated = members.map(m => {
        const mapped = statuses.get(m.userId);
        let target: PresenceStatus = m.status;
        if (mapped !== undefined) {
          target = mapped;
        } else if (resetMissing) {
          target = 'offline';
        }
        if (target !== m.status) {
          serverChanged = true;
          return { ...m, status: target };
        }
        return m;
      });
      if (serverChanged) {
        changed = true;
        next.set(serverId, updated);
      } else {
        next.set(serverId, members);
      }
    }
    set({
      membersByServer: changed ? next : get().membersByServer,
      presenceByUserId: nextPresence,
    });
  },

  clearServer(serverId) {
    const next = new Map(get().membersByServer);
    next.delete(serverId);
    set({ membersByServer: next });
  },

  reset() {
    set(initialState());
  },
}));
