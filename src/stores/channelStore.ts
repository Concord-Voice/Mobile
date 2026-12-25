/**
 * Channels and channel groups store.
 * Mobile-portable Zustand store aligned with Desktop channelStore.ts.
 */
import { create } from 'zustand';
import type { Channel, ChannelGroup } from '../types/chat';

export interface ChannelState {
  channelsByServer: Map<string, Channel[]>;
  groupsByServer: Map<string, ChannelGroup[]>;
  activeChannelByServer: Map<string, string>;
  setChannels(serverId: string, channels: Channel[]): void;
  upsertChannel(channel: Channel): void;
  removeChannel(serverId: string, channelId: string): void;
  setGroups(serverId: string, groups: ChannelGroup[]): void;
  setActiveChannel(serverId: string, channelId: string): void;
  clearServer(serverId: string): void;
  reset(): void;
}

function initialState() {
  return {
    channelsByServer: new Map<string, Channel[]>(),
    groupsByServer: new Map<string, ChannelGroup[]>(),
    activeChannelByServer: new Map<string, string>(),
  };
}

function byPosition<T extends { position: number }>(items: T[]): T[] {
  return items.slice().sort((a, b) => a.position - b.position);
}

export const useChannelStore = create<ChannelState>((set, get) => ({
  ...initialState(),

  setChannels(serverId, channels) {
    const next = new Map(get().channelsByServer);
    next.set(serverId, byPosition(channels));
    set({ channelsByServer: next });
  },

  upsertChannel(channel) {
    const next = new Map(get().channelsByServer);
    const current = next.get(channel.server_id) ?? [];
    const rest = current.filter(c => c.id !== channel.id);
    next.set(channel.server_id, byPosition([...rest, channel]));
    set({ channelsByServer: next });
  },

  removeChannel(serverId, channelId) {
    const next = new Map(get().channelsByServer);
    const current = next.get(serverId) ?? [];
    next.set(
      serverId,
      current.filter(c => c.id !== channelId),
    );
    const active = new Map(get().activeChannelByServer);
    if (active.get(serverId) === channelId) {
      active.delete(serverId);
    }
    set({ channelsByServer: next, activeChannelByServer: active });
  },

  setGroups(serverId, groups) {
    const next = new Map(get().groupsByServer);
    next.set(serverId, byPosition(groups));
    set({ groupsByServer: next });
  },

  setActiveChannel(serverId, channelId) {
    const next = new Map(get().activeChannelByServer);
    next.set(serverId, channelId);
    set({ activeChannelByServer: next });
  },

  clearServer(serverId) {
    const channels = new Map(get().channelsByServer);
    const groups = new Map(get().groupsByServer);
    const active = new Map(get().activeChannelByServer);
    channels.delete(serverId);
    groups.delete(serverId);
    active.delete(serverId);
    set({
      channelsByServer: channels,
      groupsByServer: groups,
      activeChannelByServer: active,
    });
  },

  reset() {
    set(initialState());
  },
}));
