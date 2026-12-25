/**
 * Effective RBAC permission bitfield cache per server and channel.
 * Fails closed to 0n on missing or unparseable bitfields.
 */
import { create } from 'zustand';
import {
  ADMINISTRATOR,
  hasPermission,
  parsePermissions,
} from '../utils/permissions';

export interface PermissionState {
  serverPermissions: Map<string, bigint>;
  channelPermissions: Map<string, bigint>;
  channelServer: Map<string, string>;
  setServerPermissions(serverId: string, bitfield: string | bigint): void;
  setChannelPermissions(
    channelId: string,
    bitfield: string | bigint,
    serverId?: string,
  ): void;
  hasServerPermission(serverId: string, perm: bigint): boolean;
  hasChannelPermission(
    serverId: string,
    channelId: string,
    perm: bigint,
  ): boolean;
  clearChannel(channelId: string): void;
  clearServer(serverId: string): void;
  reset(): void;
}

function toBigInt(value: string | bigint): bigint {
  return typeof value === 'bigint' ? value : parsePermissions(value);
}

function initialState() {
  return {
    serverPermissions: new Map<string, bigint>(),
    channelPermissions: new Map<string, bigint>(),
    channelServer: new Map<string, string>(),
  };
}

export const usePermissionStore = create<PermissionState>((set, get) => ({
  ...initialState(),

  setServerPermissions(serverId, bitfield) {
    const next = new Map(get().serverPermissions);
    next.set(serverId, toBigInt(bitfield));
    set({ serverPermissions: next });
  },

  setChannelPermissions(channelId, bitfield, serverId) {
    const next = new Map(get().channelPermissions);
    next.set(channelId, toBigInt(bitfield));
    if (serverId !== undefined) {
      const nextChannelServer = new Map(get().channelServer);
      nextChannelServer.set(channelId, serverId);
      set({ channelPermissions: next, channelServer: nextChannelServer });
      return;
    }
    set({ channelPermissions: next });
  },

  hasServerPermission(serverId, perm) {
    const bits = get().serverPermissions.get(serverId) ?? 0n;
    return hasPermission(bits, perm);
  },

  hasChannelPermission(serverId, channelId, perm) {
    const serverBits = get().serverPermissions.get(serverId) ?? 0n;
    if ((serverBits & ADMINISTRATOR) === ADMINISTRATOR) {
      return true;
    }
    const channelBits = get().channelPermissions.get(channelId);
    if (channelBits !== undefined) {
      return hasPermission(channelBits, perm);
    }
    return hasPermission(serverBits, perm);
  },

  clearChannel(channelId) {
    const next = new Map(get().channelPermissions);
    const nextChannelServer = new Map(get().channelServer);
    next.delete(channelId);
    nextChannelServer.delete(channelId);
    set({ channelPermissions: next, channelServer: nextChannelServer });
  },

  clearServer(serverId) {
    const next = new Map(get().serverPermissions);
    next.delete(serverId);
    const nextChannels = new Map(get().channelPermissions);
    const nextChannelServer = new Map(get().channelServer);
    for (const [channelId, mappedServerId] of nextChannelServer) {
      if (mappedServerId === serverId) {
        nextChannels.delete(channelId);
        nextChannelServer.delete(channelId);
      }
    }
    set({
      serverPermissions: next,
      channelPermissions: nextChannels,
      channelServer: nextChannelServer,
    });
  },

  reset() {
    set(initialState());
  },
}));
