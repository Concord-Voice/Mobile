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
  canViewChannel?: (serverId: string, channelId: string) => boolean;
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

function matchesPerson(
  needle: string,
  title: string,
  username: string,
): boolean {
  return (
    title.toLowerCase().includes(needle) ||
    username.toLowerCase().includes(needle)
  );
}

function addMatchingParticipant(
  out: LocalSearchHit[],
  seen: Set<string>,
  needle: string,
  selfUserId: string | null,
  participant: { userId: string; username: string; displayName?: string },
): void {
  if (out.length >= MAX_RESULTS_PER_CATEGORY) return;
  if (participant.userId === selfUserId || seen.has(participant.userId)) return;
  const title = participant.displayName ?? participant.username;
  if (!matchesPerson(needle, title, participant.username)) return;
  seen.add(participant.userId);
  out.push({
    kind: 'person',
    id: `person:${participant.userId}`,
    title,
    subtitle: `@${participant.username}`,
    userId: participant.userId,
  });
}

function searchPeople(
  needle: string,
  friends: readonly Friend[],
  conversations: readonly DMConversation[],
  selfUserId: string | null,
): LocalSearchHit[] {
  const seen = new Set<string>();
  const out: LocalSearchHit[] = [];

  for (const friend of friends) {
    if (out.length >= MAX_RESULTS_PER_CATEGORY) break;
    addMatchingParticipant(out, seen, needle, null, friend);
  }

  for (const conv of conversations) {
    if (out.length >= MAX_RESULTS_PER_CATEGORY) break;
    for (const p of conv.participants) {
      if (out.length >= MAX_RESULTS_PER_CATEGORY) break;
      addMatchingParticipant(out, seen, needle, selfUserId, p);
    }
  }

  return out;
}

function searchServers(
  needle: string,
  servers: readonly ServerWithRole[],
): { hits: LocalSearchHit[]; serverById: Map<string, ServerWithRole> } {
  const hits: LocalSearchHit[] = [];
  const serverById = new Map<string, ServerWithRole>();
  for (const srv of servers) {
    serverById.set(srv.id, srv);
    if (
      hits.length < MAX_RESULTS_PER_CATEGORY &&
      srv.name.toLowerCase().includes(needle)
    ) {
      hits.push({
        kind: 'server',
        id: `server:${srv.id}`,
        title: srv.name,
        server: srv,
      });
    }
  }
  return { hits, serverById };
}

function searchChannels(
  needle: string,
  channelsByServer: ReadonlyMap<string, readonly Channel[]>,
  serverById: ReadonlyMap<string, ServerWithRole>,
  canViewChannel?: (serverId: string, channelId: string) => boolean,
): {
  hits: LocalSearchHit[];
  channelNameById: Map<string, string>;
  blockedChannelIds: Set<string>;
} {
  const hits: LocalSearchHit[] = [];
  const channelNameById = new Map<string, string>();
  const blockedChannelIds = new Set<string>();

  for (const [serverId, list] of channelsByServer) {
    const server = serverById.get(serverId);
    for (const ch of list) {
      if (ch.linked_voice_channel_id) {
        continue;
      }
      const allowed = canViewChannel ? canViewChannel(serverId, ch.id) : true;
      if (!allowed) {
        blockedChannelIds.add(ch.id);
        continue;
      }
      channelNameById.set(ch.id, `#${ch.name}`);
      if (
        hits.length < MAX_RESULTS_PER_CATEGORY &&
        server &&
        ch.type !== 'voice' &&
        ch.name.toLowerCase().includes(needle)
      ) {
        hits.push({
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

  return { hits, channelNameById, blockedChannelIds };
}

function collectScopeMessages(
  hits: LocalSearchHit[],
  needle: string,
  scopeId: string,
  scopeLabel: string,
  list: readonly MessageWithStatus[],
): void {
  for (const msg of list) {
    if (hits.length >= MAX_RESULTS_PER_CATEGORY) break;
    if (msg.decryptFailed || !msg.content) continue;
    if (!msg.content.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: 'message',
      id: `msg:${scopeId}:${msg.id}`,
      title: `${msg.username} in ${scopeLabel}`,
      subtitle: msg.content,
      scopeId,
      messageId: msg.id,
    });
  }
}

function searchMessages(
  needle: string,
  messagesByScope: ReadonlyMap<string, readonly MessageWithStatus[]>,
  channelNameById: ReadonlyMap<string, string>,
  blockedChannelIds: ReadonlySet<string>,
): LocalSearchHit[] {
  const hits: LocalSearchHit[] = [];
  for (const [scopeId, list] of messagesByScope) {
    if (hits.length >= MAX_RESULTS_PER_CATEGORY) break;
    if (blockedChannelIds.has(scopeId)) continue;
    const scopeLabel = channelNameById.get(scopeId) ?? 'Conversation';
    collectScopeMessages(hits, needle, scopeId, scopeLabel, list);
  }
  return hits;
}

export function searchLocalInMemory(
  rawQuery: string,
  snapshot: LocalSearchSnapshot,
): LocalSearchResults {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) {
    return { people: [], servers: [], channels: [], messages: [] };
  }

  const people = searchPeople(
    needle,
    snapshot.friends,
    snapshot.conversations,
    snapshot.selfUserId,
  );
  const { hits: servers, serverById } = searchServers(needle, snapshot.servers);
  const { hits: channels, channelNameById, blockedChannelIds } = searchChannels(
    needle,
    snapshot.channelsByServer,
    serverById,
    snapshot.canViewChannel,
  );
  const messages = searchMessages(
    needle,
    snapshot.messagesByScope,
    channelNameById,
    blockedChannelIds,
  );

  return { people, servers, channels, messages };
}
