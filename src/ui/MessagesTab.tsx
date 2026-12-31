/**
 * Messages tab combining 1:1/Group/Notes-to-Self conversations with Friends.
 */
import { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  type DmPagePrompt,
  DmRefreshCancelled,
  DmScopeChanged,
} from '../core/ConcordApi';
import { recordUserActivity } from '../security/appLockController';
import { dmPreviewCache } from '../services/dmPreviewCache';
import {
  hideConversation,
  hydrateConversations,
  openPersonalThread,
} from '../services/dmService';
import { hydrateFriends } from '../services/friendService';
import { describeError, useSession } from '../state/session';
import { type DMConversation, useDMStore } from '../stores/dmStore';
import { type Friend, useFriendStore } from '../stores/friendStore';
import {
  type CurrentUserProfile,
  useProfileStore,
} from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import type { PresenceStatus } from '../types/auth';
import {
  describeMessagePreview,
  truncateSenderName,
} from '../utils/messagePreview';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { SkeletonList } from './components/SkeletonList';
import { CreateGroupModal } from './CreateGroupModal';
import { FriendsView } from './FriendsView';
import { NewDmModal } from './NewDmModal';
import { bodyFontStyle, radii, spacing, useTheme } from './theme';

export interface MessagesTabProps {
  onOpenConversation: (conversation: DMConversation) => void;
}

type Segment = 'Messages' | 'Friends';

export function resolveConversationTitle(
  conv: DMConversation,
  selfId: string | null,
): string {
  if (conv.isPersonal) {
    return 'Notes to self';
  }
  if (conv.name) {
    return conv.name;
  }
  const peers = conv.participants.filter(p => p.userId !== selfId);
  if (peers.length === 0) {
    return 'Notes to self';
  }
  return peers.map(p => p.displayName ?? p.username).join(', ');
}

export function resolveConversationAvatar(
  conv: DMConversation,
  selfId: string | null,
  selfProfile: CurrentUserProfile | null,
  friends: readonly Friend[],
): { imageUrl?: string; colorScheme?: string } {
  if (conv.isGroup) {
    return { imageUrl: conv.iconUrl };
  }
  if (conv.isPersonal) {
    return {
      imageUrl: selfProfile?.avatarUrl,
      colorScheme: selfProfile?.colorScheme,
    };
  }
  const peer = conv.participants.find(p => p.userId !== selfId);
  if (!peer) {
    return {
      imageUrl: selfProfile?.avatarUrl,
      colorScheme: selfProfile?.colorScheme,
    };
  }
  const friend = friends.find(f => f.userId === peer.userId);
  return {
    imageUrl: peer.avatarUrl ?? friend?.avatarUrl,
    colorScheme: peer.colorScheme ?? friend?.colorScheme,
  };
}

function formatReadyPreview(
  conv: DMConversation,
  selfId: string | null,
  plaintext: string,
): string {
  const lm = conv.lastMessage;
  if (!lm) {
    return '';
  }
  const described = describeMessagePreview({
    content: plaintext,
    gifSlug: lm.gifSlug,
    attachmentType: lm.attachmentType,
    attachmentMime: lm.attachmentMime,
    callEventPayload: lm.callEventPayload,
    currentUserId: selfId ?? undefined,
  });
  if (described.kind === 'call') {
    return described.text ?? 'Voice call';
  }
  if (described.kind === 'text') {
    const body = described.text ?? '';
    return described.suffix ? `${body} · ${described.suffix}` : body;
  }
  if (described.kind === 'gif' || described.kind === 'attachment') {
    const phrase = described.phrase ?? 'an attachment';
    if (selfId && lm.userId === selfId) {
      return `You sent ${phrase}`;
    }
    if (conv.isGroup && lm.username) {
      return `${truncateSenderName(lm.username)} sent ${phrase}`;
    }
    return `Sent ${phrase}`;
  }
  return 'Encrypted message';
}

function previewText(conv: DMConversation, selfId: string | null): string {
  const lm = conv.lastMessage;
  if (conv.lastMessageDeferred) {
    return 'Open to view latest message';
  }
  if (!lm) {
    return conv.isPersonal ? 'Your private notes' : 'No messages yet';
  }
  if (lm.callEventPayload) {
    return formatReadyPreview(conv, selfId, '');
  }
  if (lm.plaintextPreview !== undefined) {
    return formatReadyPreview(conv, selfId, lm.plaintextPreview);
  }
  const entry = dmPreviewCache.get(conv.id, lm);
  if (entry?.state === 'ready') {
    return formatReadyPreview(conv, selfId, entry.plaintext);
  }
  if (entry?.state === 'pending') {
    return 'Decrypting…';
  }
  if (lm.content.startsWith('m1:')) {
    return 'Encrypted message';
  }
  return 'Encrypted message';
}

function ConversationListPane({
  conversations,
  loading,
  hasFilter,
  selfId,
  selfProfile,
  friends,
  serverBase,
  previewTick,
  getPeerStatus,
  onOpen,
  onHide,
}: Readonly<{
  conversations: DMConversation[];
  loading: boolean;
  hasFilter: boolean;
  selfId: string | null;
  selfProfile: CurrentUserProfile | null;
  friends: readonly Friend[];
  serverBase?: string;
  previewTick: number;
  getPeerStatus: (conv: DMConversation) => PresenceStatus | undefined;
  onOpen: (conv: DMConversation) => void;
  onHide: (convId: string) => void;
}>) {
  const theme = useTheme();
  if (loading && conversations.length === 0) {
    return <SkeletonList rows={6} />;
  }
  if (conversations.length === 0) {
    const title = hasFilter
      ? 'No matching conversations'
      : 'No conversations yet';
    const body = hasFilter
      ? 'Try a different filter term.'
      : 'Start a direct message, create a group, or open Notes to self.';
    return <EmptyState title={title} body={body} />;
  }
  return (
    <FlatList
      data={conversations}
      extraData={previewTick}
      keyExtractor={c => c.id}
      renderItem={({ item }) => {
        const title = resolveConversationTitle(item, selfId);
        const avatar = resolveConversationAvatar(
          item,
          selfId,
          selfProfile,
          friends,
        );
        return (
          <View style={[styles.row, { borderBottomColor: theme.border }]}>
            <Pressable
              accessibilityRole="button"
              onPress={() => onOpen(item)}
              style={styles.rowMain}
            >
              <Avatar
                name={title}
                imageUrl={avatar.imageUrl}
                colorScheme={avatar.colorScheme}
                serverBase={serverBase}
                status={getPeerStatus(item)}
                size={42}
              />
              <View style={styles.rowText}>
                <Text
                  style={[
                    bodyFontStyle(15, item.unreadCount > 0),
                    { color: theme.text },
                  ]}
                  numberOfLines={1}
                >
                  {title}
                </Text>
                <Text
                  style={[bodyFontStyle(12), { color: theme.textMuted }]}
                  numberOfLines={1}
                >
                  {previewText(item, selfId)}
                </Text>
              </View>
              {item.unreadCount > 0 ? (
                <Text
                  style={[
                    styles.badge,
                    {
                      color: theme.onBrand,
                      backgroundColor: theme.accent,
                    },
                  ]}
                >
                  {item.unreadCount}
                </Text>
              ) : null}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Hide ${title}`}
              onPress={() => onHide(item.id)}
              hitSlop={8}
              style={[styles.hideBtn, { backgroundColor: theme.bgTertiary }]}
            >
              <Text style={[bodyFontStyle(11), { color: theme.textMuted }]}>
                Hide
              </Text>
            </Pressable>
          </View>
        );
      }}
    />
  );
}

function ConversationRefreshPrompt({
  prompt,
}: Readonly<{ prompt: DmPagePrompt }>) {
  const theme = useTheme();
  return (
    <View>
      <Text
        accessibilityLiveRegion="polite"
        style={[bodyFontStyle(13), styles.note, { color: theme.text }]}
      >
        More conversations are available. Continue to finish loading your list.
      </Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={() => prompt.answer(true)}
          style={[styles.refreshBtn, { backgroundColor: theme.accent }]}
        >
          <Text style={[bodyFontStyle(14, true), { color: theme.onBrand }]}>
            Continue loading
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => prompt.answer(false)}
          style={[styles.refreshBtn, { backgroundColor: theme.bgTertiary }]}
        >
          <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
            Cancel
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function ConversationRefreshStatus({
  prompt,
  refreshError,
  onRetry,
}: Readonly<{
  prompt: DmPagePrompt | null;
  refreshError: string | null;
  onRetry: () => void;
}>) {
  const theme = useTheme();
  if (prompt) return <ConversationRefreshPrompt prompt={prompt} />;
  if (!refreshError) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onRetry}
      style={[styles.refreshBtn, styles.note]}
    >
      <Text style={[bodyFontStyle(13), { color: theme.text }]}>
        {refreshError}
      </Text>
      <Text style={[bodyFontStyle(14, true), { color: theme.accent }]}>
        Retry loading
      </Text>
    </Pressable>
  );
}

export function MessagesTab({
  onOpenConversation,
}: Readonly<MessagesTabProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const conversations = useDMStore(s => s.conversations);
  const friends = useFriendStore(s => s.friends);
  const presenceByUserId = useFriendStore(s => s.presenceByUserId);
  const incomingCount = useFriendStore(s => s.incomingRequests.length);
  const selfProfile = useProfileStore(s => s.profile);
  const locked = useSecurityStore(s => s.locked);
  const [segment, setSegment] = useState<Segment>('Messages');
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [prompt, setPrompt] = useState<DmPagePrompt | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [notesBusy, setNotesBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newDmOpen, setNewDmOpen] = useState(false);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [previewTick, setPreviewTick] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const lastInvalidationRef = useRef(dmPreviewCache.getInvalidationVersion());
  const mountedRef = useRef(true);

  const showList = conversations.length > 0 || (!prompt && !refreshError);
  const selfId = stage.kind === 'signed_in' ? stage.userId : null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    return dmPreviewCache.subscribe(() => {
      setPreviewTick(n => n + 1);
      const nextInv = dmPreviewCache.getInvalidationVersion();
      if (nextInv !== lastInvalidationRef.current) {
        lastInvalidationRef.current = nextInv;
        setRetryTick(n => n + 1);
      }
    });
  }, []);

  useEffect(() => {
    if (!api) {
      return;
    }
    if (typeof api.listFriends === 'function') {
      hydrateFriends(api).catch(() => {});
    }
  }, [api]);

  useEffect(() => {
    setPrompt(null);
    if (!api || typeof api.listDmConversations !== 'function') {
      return;
    }
    let live = true;
    const detach = api.setDmPagePrompt?.(setPrompt);
    setLoading(true);
    setRefreshError(null);
    setError(null);
    hydrateConversations(api)
      .catch(err => {
        if (live && !(err instanceof DmScopeChanged)) {
          setRefreshError(
            err instanceof DmRefreshCancelled
              ? 'Conversation refresh cancelled.'
              : describeError(err),
          );
        }
      })
      .finally(() => {
        if (live) {
          setLoading(false);
        }
      });
    return () => {
      live = false;
      detach?.();
    };
  }, [api, refreshTick]);

  useEffect(() => {
    if (locked) {
      return;
    }
    for (const conv of conversations) {
      if (conv.lastMessage) {
        dmPreviewCache.request(conv.id, conv.lastMessage);
      }
    }
  }, [conversations, retryTick, locked]);

  const peerStatus = (conv: DMConversation): PresenceStatus | undefined => {
    if (conv.isGroup || conv.isPersonal) {
      return undefined;
    }
    const peer = conv.participants.find(p => p.userId !== selfId);
    if (!peer) {
      return undefined;
    }
    return (
      presenceByUserId.get(peer.userId) ??
      friends.find(f => f.userId === peer.userId)?.status
    );
  };

  const openConv = (conv: DMConversation) => {
    useDMStore.getState().clearUnread(conv.id);
    useDMStore.getState().setActiveConversation(conv.id);
    onOpenConversation(conv);
  };

  const handleNotes = async () => {
    if (!api || notesBusy) {
      return;
    }
    setNotesBusy(true);
    setError(null);
    try {
      const conv = await openPersonalThread(api);
      if (mountedRef.current) {
        openConv(conv);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
    } finally {
      if (mountedRef.current) {
        setNotesBusy(false);
      }
    }
  };

  const handleHide = async (convId: string) => {
    if (!api) {
      return;
    }
    setError(null);
    try {
      await hideConversation(api, convId);
    } catch (err) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
    }
  };

  const q = filter.trim().toLowerCase();
  const visible = q
    ? conversations.filter(c =>
        resolveConversationTitle(c, selfId).toLowerCase().includes(q),
      )
    : conversations;

  const friendsLabel =
    incomingCount > 0 ? `Friends (${incomingCount})` : 'Friends';
  const msgSelected = segment === 'Messages';
  const friendsSelected = segment === 'Friends';

  return (
    <View style={styles.container}>
      <View style={styles.switcher}>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: msgSelected }}
          onPress={() => setSegment('Messages')}
          style={[
            styles.segBtn,
            { backgroundColor: msgSelected ? theme.accent : theme.bgTertiary },
          ]}
        >
          <Text
            style={[
              bodyFontStyle(13, msgSelected),
              { color: msgSelected ? theme.onBrand : theme.textSecondary },
            ]}
          >
            Messages
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: friendsSelected }}
          onPress={() => setSegment('Friends')}
          style={[
            styles.segBtn,
            {
              backgroundColor: friendsSelected
                ? theme.accent
                : theme.bgTertiary,
            },
          ]}
        >
          <Text
            style={[
              bodyFontStyle(13, friendsSelected),
              { color: friendsSelected ? theme.onBrand : theme.textSecondary },
            ]}
          >
            {friendsLabel}
          </Text>
        </Pressable>
      </View>

      {friendsSelected ? (
        <FriendsView onOpenConversation={openConv} />
      ) : (
        <View style={styles.container}>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              onPress={() => setNewDmOpen(true)}
              style={[styles.actionBtn, { backgroundColor: theme.accent }]}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.onBrand }]}>
                + DM
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setNewGroupOpen(true)}
              style={[styles.actionBtn, { backgroundColor: theme.bgTertiary }]}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.text }]}>
                + Group
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={notesBusy}
              onPress={handleNotes}
              style={[styles.actionBtn, { backgroundColor: theme.bgTertiary }]}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.text }]}>
                Notes
              </Text>
            </Pressable>
          </View>
          <TextInput
            accessibilityLabel="Filter conversations"
            placeholder="Filter conversations"
            placeholderTextColor={theme.textMuted}
            value={filter}
            onChangeText={text => {
              recordUserActivity();
              setFilter(text);
            }}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          />
          {error ? (
            <Text
              style={[bodyFontStyle(13), styles.note, { color: theme.danger }]}
            >
              {error}
            </Text>
          ) : null}
          <ConversationRefreshStatus
            prompt={prompt}
            refreshError={refreshError}
            onRetry={() => setRefreshTick(tick => tick + 1)}
          />
          {showList ? (
            <ConversationListPane
              previewTick={previewTick}
              conversations={visible}
              loading={loading}
              hasFilter={q.length > 0}
              selfId={selfId}
              selfProfile={selfProfile}
              friends={friends}
              serverBase={api?.apiOrigin}
              getPeerStatus={peerStatus}
              onOpen={openConv}
              onHide={handleHide}
            />
          ) : null}
        </View>
      )}

      <NewDmModal
        visible={newDmOpen}
        onClose={() => setNewDmOpen(false)}
        onOpened={openConv}
      />
      <CreateGroupModal
        visible={newGroupOpen}
        onClose={() => setNewGroupOpen(false)}
        onCreated={openConv}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  switcher: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  segBtn: {
    flex: 1,
    alignItems: 'center',
    borderRadius: radii.pill,
    paddingVertical: spacing.xs + 3,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  refreshBtn: {
    flexShrink: 1,
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  actionBtn: {
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
  },
  input: {
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 14,
  },
  note: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  rowText: { flex: 1 },
  badge: {
    borderRadius: 10,
    overflow: 'hidden',
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontSize: 12,
    fontWeight: '700',
  },
  hideBtn: {
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs + 1,
  },
});
