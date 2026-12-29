/**
 * Strictly in-memory global search across People, Servers, Channels, and
 * already-decrypted Messages. Zero disk persistence or search index files.
 */
import type { DMConversation } from '../stores/dmStore';
import type { Friend } from '../stores/friendStore';
import type { Channel, MessageWithStatus } from '../types/chat';
import type { ServerWithRole } from '../types/server';

const MAX_RESULTS_PER_CATEGORY = 20;

export interface LocalSearchSnapshot {
  friends: readonly Friend[];
  conversations: readonly DMConversation[];
  servers: readonly ServerWithRole[];
  channelsByServer: ReadonlyMap<string, readonly Channel[]>;
  messagesByScope: ReadonlyMap<string, readonly MessageWithStatus[]>;
  selfUserId: string | null;
}

export type LocalSearchHit =
  | { kind: 'person'; id: string; title: string; subtitle: string; userId: string }
  | { kind: 'server'; id: string; title: string; server: ServerWithRole }
  | {
      kind: 'channel';
      id: string;
      title: string;
      subtitle: string;
      server: ServerWithRole;
      channel: Channel;
    }
  | {
      kind: 'message';
      id: string;
      title: string;
      subtitle: string;
      scopeId: string;
      messageId: string;
    };

export interface LocalSearchResults {
  people: LocalSearchHit[];
  servers: LocalSearchHit[];
  channels: LocalSearchHit[];
  messages: LocalSearchHit[];
}

export function searchLocalInMemory(
  rawQuery: string,
  snapshot: LocalSearchSnapshot,
): LocalSearchResults {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) {
    return { people: [], servers: [], channels: [], messages: [] };
  }

  const seenPeople = new Set<string>();
  const people: LocalSearchHit[] = [];
  for (const friend of snapshot.friends) {
    if (people.length >= MAX_RESULTS_PER_CATEGORY) break;
    const title = friend.displayName ?? friend.username;
    if (
      title.toLowerCase().includes(needle) ||
      friend.username.toLowerCase().includes(needle)
    ) {
      seenPeople.add(friend.userId);
      people.push({
        kind: 'person',
        id: `person:${friend.userId}`,
        title,
        subtitle: `@${friend.username}`,
        userId: friend.userId,
      });
    }
  }
  for (const conv of snapshot.conversations) {
    for (const p of conv.participants) {
      if (people.length >= MAX_RESULTS_PER_CATEGORY) break;
      if (p.userId === snapshot.selfUserId || seenPeople.has(p.userId)) continue;
      const title = p.displayName ?? p.username;
      if (
        title.toLowerCase().includes(needle) ||
        p.username.toLowerCase().includes(needle)
      ) {
        seenPeople.add(p.userId);
        people.push({
          kind: 'person',
          id: `person:${p.userId}`,
          title,
          subtitle: `@${p.username}`,
          userId: p.userId,
        });
      }
    }
  }

  const servers: LocalSearchHit[] = [];
  const serverById = new Map<string, ServerWithRole>();
  for (const srv of snapshot.servers) {
    serverById.set(srv.id, srv);
    if (
      servers.length < MAX_RESULTS_PER_CATEGORY &&
      srv.name.toLowerCase().includes(needle)
    ) {
      servers.push({
        kind: 'server',
        id: `server:${srv.id}`,
        title: srv.name,
        server: srv,
      });
    }
  }

  const channels: LocalSearchHit[] = [];
  const channelNameById = new Map<string, string>();
  for (const [serverId, list] of snapshot.channelsByServer) {
    const server = serverById.get(serverId);
    for (const ch of list) {
      channelNameById.set(ch.id, `#${ch.name}`);
      if (
        channels.length < MAX_RESULTS_PER_CATEGORY &&
        server &&
        ch.type !== 'voice' &&
        ch.name.toLowerCase().includes(needle)
      ) {
        channels.push({
          kind: 'channel',
          id: `channel:${ch.id}`,
          title: `#${ch.name}`,
          subtitle: server.name,
          server,
          channel: ch,
        });
      }
    }
  }

  const messages: LocalSearchHit[] = [];
  for (const [scopeId, list] of snapshot.messagesByScope) {
    const scopeLabel = channelNameById.get(scopeId) ?? 'Conversation';
    for (const msg of list) {
      if (messages.length >= MAX_RESULTS_PER_CATEGORY) break;
      if (msg.decryptFailed || !msg.content) continue;
      if (msg.content.toLowerCase().includes(needle)) {
        messages.push({
          kind: 'message',
          id: `msg:${scopeId}:${msg.id}`,
          title: `${msg.username} in ${scopeLabel}`,
          subtitle: msg.content,
          scopeId,
          messageId: msg.id,
        });
      }
    }
  }

  return { people, servers, channels, messages };
}
