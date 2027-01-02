/**
 * Live WebSocket -> Store / Service bridge for DMs, Friends, Presence & E2EE.
 *
 * Returns a single detach function that removes every registered listener.
 */
import { type ConcordApi, parseDmConversation } from '../core/ConcordApi';
import type {
  ConnectionState,
  MobileWebSocketClient,
} from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import type { WebSocketEvent } from '../protocol/wsEvents';
import { useChatStore } from '../stores/chatStore';
import { useDMStore } from '../stores/dmStore';
import { type Friend, useFriendStore } from '../stores/friendStore';
import { useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { sanitizeProfileImageUrl } from '../stores/profileStore';
import { type ShellConnectionState, useUIStore } from '../stores/uiStore';
import type { PresenceStatus } from '../types/auth';
import type { ServerTag } from '../types/server';
import { unwrapGifEnvelope } from '../utils/gifEnvelope';
import { dmPreviewCache } from './dmPreviewCache';
import {
  handleKeyRevocationRotation,
  hydrateConversations,
  markConversationRemoved,
  scheduleConversationHydration,
  refreshConversation,
} from './dmService';
import { hydrateFriends } from './friendService';

type EventOf<T extends WebSocketEvent['type']> = Extract<
  WebSocketEvent,
  { type: T }
>;

function mapConnectionState(state: ConnectionState): ShellConnectionState {
  if (state === 'connected') {
    return 'connected';
  }
  if (state === 'connecting' || state === 'reconnecting') {
    return 'reconnecting';
  }
  return 'offline';
}

function safeSelfUserId(api: ConcordApi): string | null {
  try {
    return api.userId;
  } catch {
    return null;
  }
}

function toFriendFromFlat(
  data: {
    id?: string;
    friendship_id?: string;
    user_id?: string;
    username?: string;
    display_name?: string | null;
    avatar_url?: string | null;
    color_scheme?: string | null;
    server_tag?: ServerTag | null;
    created_at?: string;
  },
  origin: string,
): Friend | null {
  if (!data.user_id || !data.username) {
    return null;
  }
  return {
    id: data.id ?? data.friendship_id,
    userId: data.user_id,
    username: data.username,
    displayName: data.display_name ?? undefined,
    avatarUrl: sanitizeProfileImageUrl(data.avatar_url, origin),
    colorScheme: data.color_scheme ?? undefined,
    serverTag: data.server_tag ?? undefined,
    createdAt: data.created_at,
    status: 'offline',
  };
}

function removeMatchingOutgoingRequest(
  userId?: string,
  username?: string,
): void {
  const store = useFriendStore.getState();
  for (const req of store.outgoingRequests) {
    const matchesId = userId !== undefined && req.toUserId === userId;
    const matchesName =
      username !== undefined &&
      req.toUsername !== undefined &&
      req.toUsername.toLowerCase() === username.toLowerCase();
    if (matchesId || matchesName) {
      store.removeOutgoingRequest(req.id);
    }
  }
}

function handleFriendRequestAccepted(
  event: EventOf<'friend_request_accepted'>,
  origin: string,
): void {
  const d = event.data;
  const store = useFriendStore.getState();
  if (d.request_id) {
    store.removeOutgoingRequest(d.request_id);
  }
  if (d.friend) {
    removeMatchingOutgoingRequest(d.friend.user_id, d.friend.username);
    store.upsertFriend({
      id: d.friend.id,
      userId: d.friend.user_id,
      username: d.friend.username,
      displayName: d.friend.display_name ?? undefined,
      avatarUrl: sanitizeProfileImageUrl(d.friend.avatar_url, origin),
      colorScheme: d.friend.color_scheme ?? undefined,
      serverTag: d.friend.server_tag ?? undefined,
      status: d.friend.status ?? 'offline',
    });
    return;
  }
  const flat = toFriendFromFlat(d, origin);
  if (flat) {
    if (!d.request_id) {
      removeMatchingOutgoingRequest(flat.userId, flat.username);
    }
    store.upsertFriend(flat);
  }
}

function handleFriendCodeClaimed(
  event: EventOf<'friend_code_claimed'>,
  origin: string,
): void {
  const d = event.data;
  const store = useFriendStore.getState();
  if (d.friend) {
    store.upsertFriend({
      id: d.friend.id,
      userId: d.friend.user_id,
      username: d.friend.username,
      displayName: d.friend.display_name ?? undefined,
      avatarUrl: sanitizeProfileImageUrl(d.friend.avatar_url, origin),
      colorScheme: d.friend.color_scheme ?? undefined,
      serverTag: d.friend.server_tag ?? undefined,
      status: d.friend.status ?? 'offline',
    });
    return;
  }
  if (d.request) {
    store.addIncomingRequest({
      id: d.request.id,
      fromUserId: d.request.from_user_id,
      fromUsername: d.request.from_username,
      fromDisplayName: d.request.from_display_name ?? undefined,
      fromAvatarUrl: sanitizeProfileImageUrl(d.request.from_avatar_url, origin),
      fromServerTag: d.request.from_server_tag ?? undefined,
      toUserId: d.request.to_user_id,
      toUsername: d.request.to_username,
      toDisplayName: d.request.to_display_name ?? undefined,
      toAvatarUrl: sanitizeProfileImageUrl(d.request.to_avatar_url, origin),
      createdAt: d.request.created_at,
    });
    return;
  }
  if (d.status === 'accepted') {
    const flat = toFriendFromFlat(d, origin);
    if (flat) {
      store.upsertFriend(flat);
    }
  }
}

function handlePresenceSnapshot(event: EventOf<'presence_snapshot'>): void {
  const store = useFriendStore.getState();
  const memberStore = useMemberStore.getState();
  const statuses = new Map<string, PresenceStatus>();
  if (event.data.users) {
    for (const user of event.data.users) {
      statuses.set(user.user_id, user.status);
    }
    memberStore.applyPresenceSnapshot(statuses, true);
    store.applyPresenceSnapshot(statuses, true);
    return;
  }
  if (event.data.online_user_ids) {
    for (const id of event.data.online_user_ids) {
      statuses.set(id, 'online');
    }
    memberStore.applyPresenceSnapshot(statuses, true);
    store.applyPresenceSnapshot(statuses, true);
  }
}

async function handleChannelMessage(
  event: EventOf<'message'>,
  isActive: () => boolean,
): Promise<void> {
  const d = event.data;
  const version = d.key_version && d.key_version >= 1 ? d.key_version : 1;
  let content = 'Unable to decrypt message';
  let gifSlug = d.gif_slug;
  let decryptFailed = true;
  try {
    const plaintext = await e2eeService.decryptForChannelWithVersion(
      d.channel_id,
      d.content,
      version,
    );
    const unwrapped = unwrapGifEnvelope(plaintext);
    // An attachment sent without text carries a blank body.
    content = unwrapped.text.trim() ? unwrapped.text : '';
    gifSlug = unwrapped.gifSlug ?? gifSlug;
    decryptFailed = false;
  } catch {
    // Keep safe decryptFailed placeholder.
  }
  if (!isActive()) return;
  useChatStore.getState().addMessage(d.channel_id, {
    id: d.id,
    channel_id: d.channel_id,
    user_id: d.user_id,
    username: d.display_name ?? d.username,
    content,
    key_version: version,
    created_at: d.created_at,
    updated_at: d.updated_at,
    ...(d.reply_to_id ? { reply_to_id: d.reply_to_id } : {}),
    ...(gifSlug ? { gif_slug: gifSlug } : {}),
    ...(d.attachments?.length ? { attachments: d.attachments } : {}),
    ...(d.embeds_suppressed ? { embeds_suppressed: true } : {}),
    ...(decryptFailed ? { decryptFailed: true } : {}),
  });
}

async function handleChannelMessageUpdate(
  event: EventOf<'message_update'>,
  isActive: () => boolean,
): Promise<void> {
  const d = event.data;
  const updates: Parameters<
    ReturnType<typeof useChatStore.getState>['updateMessage']
  >[2] = {
    ...(d.edited_at ? { edited_at: d.edited_at } : {}),
    ...(d.updated_at ? { updated_at: d.updated_at } : {}),
    ...(d.embeds_suppressed ? { embeds_suppressed: true } : {}),
  };
  if (d.content !== undefined) {
    const version = d.key_version && d.key_version >= 1 ? d.key_version : 1;
    try {
      const plaintext = await e2eeService.decryptForChannelWithVersion(
        d.channel_id,
        d.content,
        version,
      );
      const unwrapped = unwrapGifEnvelope(plaintext);
      updates.content = unwrapped.text;
      updates.key_version = version;
      updates.decryptFailed = false;
      if (unwrapped.gifSlug) {
        updates.gif_slug = unwrapped.gifSlug;
      }
    } catch {
      updates.content = 'Unable to decrypt message';
      updates.decryptFailed = true;
    }
  }
  if (!isActive()) return;
  useChatStore.getState().updateMessage(d.channel_id, d.id, updates);
}

function handleProfileUpdated(
  event: EventOf<'profile_updated'>,
  origin: string,
): void {
  const d = event.data;
  const updates = {
    username: d.username,
    displayName: d.display_name ?? undefined,
    avatarUrl: sanitizeProfileImageUrl(d.avatar_url, origin),
    colorScheme: d.color_scheme ?? undefined,
    serverTag: d.server_tag ?? undefined,
  };
  useFriendStore.getState().updateFriendProfile(d.user_id, updates);
  useDMStore.getState().updateParticipantProfile(d.user_id, updates);
}

function handleParticipantAdded(
  event: EventOf<'dm_participant_added'>,
  api: ConcordApi,
  isActive: () => boolean,
): void {
  const d = event.data;
  if (!d.username) {
    if (!isActive()) {
      return;
    }
    // Serialize refresh ahead of immediately following key_revocation rotation.
    refreshConversation(api, d.conversation_id).catch(() => {});
    return;
  }
  const conv = useDMStore
    .getState()
    .conversations.find(c => c.id === d.conversation_id);
  if (!conv) {
    return;
  }
  const exists = conv.participants.some(p => p.userId === d.user_id);
  if (exists) {
    return;
  }
  useDMStore.getState().updateConversation(d.conversation_id, {
    participants: [
      ...conv.participants,
      {
        userId: d.user_id,
        username: d.username,
        displayName: d.display_name ?? undefined,
        avatarUrl: sanitizeProfileImageUrl(d.avatar_url, api.apiOrigin),
        colorScheme: d.color_scheme ?? undefined,
        role: 'member',
      },
    ],
  });
}

function handleParticipantRemoved(
  event: EventOf<'dm_participant_removed'>,
  api: ConcordApi,
): void {
  const d = event.data;
  const selfId = safeSelfUserId(api);
  if (selfId && d.user_id === selfId) {
    markConversationRemoved(d.conversation_id);
    e2eeService.revokeChannelAccess(d.conversation_id);
    dmPreviewCache.forget(d.conversation_id);
    useDMStore.getState().purgeConversation(d.conversation_id);
    return;
  }
  const conv = useDMStore
    .getState()
    .conversations.find(c => c.id === d.conversation_id);
  if (!conv) {
    return;
  }
  useDMStore.getState().updateConversation(d.conversation_id, {
    participants: conv.participants.filter(p => p.userId !== d.user_id),
  });
}

function clearConversationHistory(conversationId: string): void {
  useChatStore.getState().clearMessages(conversationId);
  useDMStore.getState().updateConversation(conversationId, {
    lastMessage: null,
    lastMessageDeferred: false,
  });
}

function handleDmMessage(event: EventOf<'dm_message'>, api: ConcordApi): void {
  const d = event.data;
  const store = useDMStore.getState();
  if (d.content !== undefined && d.created_at) {
    const firstAttachment = d.attachments?.[0];
    store.updateLastMessage(d.conversation_id, {
      id: d.id,
      content: d.content,
      userId: d.user_id,
      username: d.username,
      createdAt: d.created_at,
      keyVersion:
        d.key_version && d.key_version >= 1 ? d.key_version : undefined,
      gifSlug: d.gif_slug,
      attachmentType: firstAttachment?.file_type,
      attachmentMime: firstAttachment?.mime_type,
    });
  }
  const selfId = safeSelfUserId(api);
  if (
    d.user_id !== selfId &&
    store.activeConversationId !== d.conversation_id
  ) {
    store.incrementUnread(d.conversation_id);
  }
  if (store.preserveServerOrder) {
    scheduleConversationHydration(api).catch(() => {});
  }
}

function handleDmUnreadNotify(
  event: EventOf<'dm_unread_notify'>,
  api: ConcordApi,
): void {
  const d = event.data;
  const store = useDMStore.getState();
  const lm = d.last_message;
  if (lm?.content !== undefined && lm.created_at) {
    store.updateLastMessage(d.conversation_id, {
      content: lm.content,
      userId: lm.user_id ?? '',
      username: lm.username,
      createdAt: lm.created_at,
      keyVersion: lm.key_version,
      attachmentType: lm.attachment_type,
      attachmentMime: lm.attachment_mime,
    });
  }
  if (store.activeConversationId !== d.conversation_id) {
    store.incrementUnread(d.conversation_id);
  }
  if (store.preserveServerOrder) {
    scheduleConversationHydration(api).catch(() => {});
  }
}

function handleKeyRevocation(
  event: EventOf<'key_revocation'>,
  api: ConcordApi,
): void {
  const channelId = event.data.channel_id;
  if (!channelId) {
    return;
  }
  e2eeService.invalidateChannelKey(channelId);
  dmPreviewCache.forget(channelId);
  const isKnownDm = useDMStore
    .getState()
    .conversations.some(c => c.id === channelId);
  if (!isKnownDm) {
    return;
  }
  handleKeyRevocationRotation(
    api,
    channelId,
    event.data.revoked_epoch,
    event.data.new_epoch,
  ).catch(() => {});
}

export function attachRealtimeBridge(
  ws: MobileWebSocketClient,
  api: ConcordApi,
): () => void {
  const origin = api.apiOrigin;
  const authGen = api.authGeneration;
  let detached = false;
  let sawDisconnect = false;
  const isActive = (): boolean => !detached && api.authGeneration === authGen;
  const serverPermSeq = new Map<string, number>();
  const channelPermSeq = new Map<string, number>();

  const refreshChannelPermissions = (serverId: string, channelId: string): void => {
    // Fail closed immediately so a channel-level denial never falls back to server bits.
    usePermissionStore.getState().setChannelPermissions(channelId, 0n, serverId);
    const seq = (channelPermSeq.get(channelId) ?? 0) + 1;
    channelPermSeq.set(channelId, seq);
    if (typeof api.getChannelPermissions !== 'function') {
      return;
    }
    api
      .getChannelPermissions(channelId)
      .then(bits => {
        if (!isActive() || channelPermSeq.get(channelId) !== seq) {
          return;
        }
        usePermissionStore
          .getState()
          .setChannelPermissions(channelId, bits, serverId);
      })
      .catch(() => {
        if (!isActive() || channelPermSeq.get(channelId) !== seq) {
          return;
        }
        // Drop the fail-closed 0n so UI lazy-refetch (.has() guard) can recover.
        usePermissionStore.getState().clearChannel(channelId);
      });
  };

  const refreshServerPermissions = (serverId: string): void => {
    const affectedChannels: string[] = [];
    for (const [channelId, mappedServerId] of usePermissionStore.getState()
      .channelServer) {
      if (mappedServerId === serverId) {
        affectedChannels.push(channelId);
      }
    }
    usePermissionStore.getState().clearServer(serverId);
    const seq = (serverPermSeq.get(serverId) ?? 0) + 1;
    serverPermSeq.set(serverId, seq);
    if (typeof api.getServerPermissions === 'function') {
      api
        .getServerPermissions(serverId)
        .then(bits => {
          if (!isActive() || serverPermSeq.get(serverId) !== seq) {
            return;
          }
          usePermissionStore.getState().setServerPermissions(serverId, bits);
        })
        .catch(() => {});
    }
    for (const channelId of affectedChannels) {
      refreshChannelPermissions(serverId, channelId);
    }
  };

  const unsubs: Array<() => void> = [
    ws.onConnectionState(state => {
      useUIStore.getState().setConnectionState(mapConnectionState(state));
      if (
        state === 'reconnecting' ||
        state === 'disconnected' ||
        state === 'error'
      ) {
        sawDisconnect = true;
      }
    }),
    ws.on('connection_ready', () => {
      if (!sawDisconnect) {
        return;
      }
      sawDisconnect = false;
      if (typeof api.invalidateCollectionCapabilities === 'function') {
        api.invalidateCollectionCapabilities();
      }
      if (!isActive()) {
        return;
      }
      if (typeof api.listDmConversations === 'function') {
        hydrateConversations(api).catch(() => {});
      }
      if (typeof api.listFriends === 'function') {
        hydrateFriends(api).catch(() => {});
      }
    }),
    ws.on('friend_request_received', event => {
      const r = event.data;
      useFriendStore.getState().addIncomingRequest({
        id: r.id,
        fromUserId: r.from_user_id,
        fromUsername: r.from_username,
        fromDisplayName: r.from_display_name ?? undefined,
        fromAvatarUrl: sanitizeProfileImageUrl(r.from_avatar_url, origin),
        fromServerTag: r.from_server_tag ?? undefined,
        toUserId: r.to_user_id,
        toUsername: r.to_username,
        toDisplayName: r.to_display_name ?? undefined,
        toAvatarUrl: sanitizeProfileImageUrl(r.to_avatar_url, origin),
        createdAt: r.created_at,
      });
    }),
    ws.on('friend_request_accepted', event =>
      handleFriendRequestAccepted(event, origin),
    ),
    ws.on('friend_removed', event => {
      useFriendStore.getState().removeFriend(event.data.user_id);
    }),
    ws.on('friend_code_claimed', event =>
      handleFriendCodeClaimed(event, origin),
    ),
    ws.on('presence_snapshot', handlePresenceSnapshot),
    ws.on('presence', event => {
      if (event.data.user_id === safeSelfUserId(api)) {
        return;
      }
      useFriendStore
        .getState()
        .setFriendPresence(event.data.user_id, event.data.status);
      useMemberStore
        .getState()
        .setMemberPresence(event.data.user_id, event.data.status);
    }),
    ws.on('message', event => {
      handleChannelMessage(event, isActive).catch(() => {});
    }),
    ws.on('message_update', event => {
      handleChannelMessageUpdate(event, isActive).catch(() => {});
    }),
    ws.on('message_delete', event => {
      useChatStore.getState().deleteMessage(event.data.channel_id, event.data.id);
    }),
    ws.on('profile_updated', event => handleProfileUpdated(event, origin)),
    ws.on('dm_conversation_created', event => {
      const store = useDMStore.getState();
      const parsed = parseDmConversation(event.data.conversation, origin);
      store.upsertConversation(parsed);
      if (store.preserveServerOrder) {
        scheduleConversationHydration(api).catch(() => {});
      }
    }),
    ws.on('dm_participant_added', event =>
      handleParticipantAdded(event, api, isActive),
    ),
    ws.on('dm_participant_removed', event =>
      handleParticipantRemoved(event, api),
    ),
    ws.on('dm_role_changed', event => {
      const d = event.data;
      const conv = useDMStore
        .getState()
        .conversations.find(c => c.id === d.conversation_id);
      if (!conv) {
        return;
      }
      useDMStore.getState().updateConversation(d.conversation_id, {
        participants: conv.participants.map(p =>
          p.userId === d.user_id ? { ...p, role: d.role } : p,
        ),
      });
    }),
    ws.on('dm_group_deleted', event => {
      const convId = event.data.conversation_id;
      markConversationRemoved(convId);
      e2eeService.revokeChannelAccess(convId);
      dmPreviewCache.forget(convId);
      useDMStore.getState().purgeConversation(convId);
    }),
    ws.on('dm_conversation_hidden', event => {
      const convId = event.data.conversation_id;
      if (event.data.hidden_at !== null) {
        e2eeService.invalidateChannelKey(convId);
        dmPreviewCache.forget(convId);
        useDMStore.getState().hideConversation(convId);
        return;
      }
      if (isActive()) {
        hydrateConversations(api).catch(() => {});
      }
    }),
    ws.on('dm_conversation_cleared', event => {
      const convId = event.data.conversation_id;
      dmPreviewCache.forget(convId);
      clearConversationHistory(convId);
    }),
    ws.on('dm_purged', event => {
      const d = event.data;
      const convId = d.conversation_id;
      dmPreviewCache.forget(convId);
      if ('range' in d && d.range === 'all') {
        clearConversationHistory(convId);
        return;
      }
      if ('reason' in d && d.reason === 'expiry') {
        const cutoff = Date.parse(d.expires_before);
        if (Number.isFinite(cutoff)) {
          const existing = useChatStore.getState().messagesByScope.get(convId);
          if (existing) {
            useChatStore.getState().setMessages(
              convId,
              existing.filter(m => Date.parse(m.created_at) >= cutoff),
            );
          }
        }
      } else {
        // Bounded manual purge: drop cached history so deleted rows cannot linger.
        useChatStore.getState().clearMessages(convId);
      }
      if (isActive()) {
        refreshConversation(api, convId).catch(() => {});
      }
    }),
    ws.on('dm_message', event => handleDmMessage(event, api)),
    ws.on('dm_message_update', event => {
      const convId = event.data.conversation_id;
      dmPreviewCache.forget(convId);
      if (isActive()) {
        refreshConversation(api, convId).catch(() => {});
      }
    }),
    ws.on('dm_message_delete', event => {
      const convId = event.data.conversation_id;
      dmPreviewCache.forget(convId);
      if (isActive()) {
        refreshConversation(api, convId).catch(() => {});
      }
    }),
    ws.on('dm_unread_notify', event => handleDmUnreadNotify(event, api)),
    ws.on('role_updated', event => {
      refreshServerPermissions(event.data.server_id);
    }),
    ws.on('role_deleted', event => {
      refreshServerPermissions(event.data.server_id);
    }),
    ws.on('role_assigned', event => {
      if (event.data.user_id === safeSelfUserId(api)) {
        refreshServerPermissions(event.data.server_id);
      }
    }),
    ws.on('role_unassigned', event => {
      if (event.data.user_id === safeSelfUserId(api)) {
        refreshServerPermissions(event.data.server_id);
      }
    }),
    ws.on('channel_permissions_updated', event => {
      for (const channelId of event.data.channel_ids) {
        refreshChannelPermissions(event.data.server_id, channelId);
      }
    }),
    ws.on('ownership_transferred', event => {
      refreshServerPermissions(event.data.server_id);
    }),
    ws.on('ownership_transfer_reversed', event => {
      refreshServerPermissions(event.data.server_id);
    }),
    ws.on('key_needed', () => {
      // Fail closed until a RecipientKeyGate authenticates pending recipients.
      if (!e2eeService.hasRecipientKeyGate()) {
        return;
      }
      e2eeService.processPendingKeyRequests().catch(() => {});
    }),
    ws.on('key_revocation', event => handleKeyRevocation(event, api)),
    ws.on('key_delivered', event => {
      e2eeService.invalidateChannelKey(event.data.channel_id);
      dmPreviewCache.forget(event.data.channel_id);
    }),
    ws.on('error', event => {
      if (event.data.code !== 'epoch_revoked') {
        return;
      }
      const scopeId = event.data.conversation_id ?? event.data.channel_id;
      if (!scopeId) {
        return;
      }
      e2eeService.invalidateChannelKey(scopeId);
      dmPreviewCache.forget(scopeId);
    }),
  ];

  return () => {
    detached = true;
    for (const unsub of unsubs) {
      unsub();
    }
  };
}
