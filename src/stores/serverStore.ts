/**
 * Servers and server folders store.
 * Mobile-portable Zustand store aligned with Desktop serverStore.ts.
 */
import { create } from 'zustand';
import type { ServerWithRole } from '../types/server';

export interface ServerFolder {
  id: string;
  name: string;
  serverIds: string[];
}

export interface ServerState {
  servers: ServerWithRole[];
  folders: ServerFolder[];
  activeServerId: string | null;
  setServers(servers: ServerWithRole[]): void;
  upsertServer(server: ServerWithRole): void;
  updateServer(
    serverId: string,
    updates: Partial<Omit<ServerWithRole, 'id'>>,
  ): void;
  removeServer(serverId: string): void;
  setFolders(folders: ServerFolder[]): void;
  setActiveServer(serverId: string | null): void;
  reset(): void;
}

function initialState() {
  return {
    servers: [] as ServerWithRole[],
    folders: [] as ServerFolder[],
    activeServerId: null as string | null,
  };
}

export const useServerStore = create<ServerState>((set, get) => ({
  ...initialState(),

  setServers(servers) {
    set({ servers });
  },

  upsertServer(server) {
    const rest = get().servers.filter(s => s.id !== server.id);
    set({ servers: [...rest, server] });
  },

  updateServer(serverId, updates) {
    set({
      servers: get().servers.map(s =>
        s.id === serverId ? { ...s, ...updates } : s,
      ),
    });
  },

  removeServer(serverId) {
    set({
      servers: get().servers.filter(s => s.id !== serverId),
      folders: get().folders.map(f =>
        f.serverIds.includes(serverId)
          ? { ...f, serverIds: f.serverIds.filter(id => id !== serverId) }
          : f,
      ),
      activeServerId:
        get().activeServerId === serverId ? null : get().activeServerId,
    });
  },

  setFolders(folders) {
    set({ folders });
  },

  setActiveServer(serverId) {
    set({ activeServerId: serverId });
  },

  reset() {
    set(initialState());
  },
}));
