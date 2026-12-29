/**
 * Server text channel view with E2EE hydration/sending, live WebSocket
 * subscription, cursor pagination, RBAC SEND_MESSAGES gating, and reusable
 * PR 2 messaging sheets (all auto-closing on App Lock).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ConcordApi } from '../core/ConcordApi';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import {
  deleteChannelTextMessage,
  editChannelTextMessage,
  hydrateChannelMessages,
  loadChannelPins,
  sendChannelTextMessage,
} from '../services/channelService';
import type { ChatLine } from '../state/conversation';
import { describeError, useSession } from '../state/session';
import { useChatStore } from '../stores/chatStore';
import { type ServerMember, useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useSecurityStore } from '../stores/securityStore';
import type { Channel, MessageWithStatus } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { describeDeleteRefusal } from '../utils/deleteRefusal';
import type { MentionResolveContext } from '../utils/mentions';
import { SEND_MESSAGES } from '../utils/permissions';
import { Avatar } from './components/Avatar';
import { EmojiPickerSheet } from './components/EmojiPickerSheet';
import { EmptyState } from './components/EmptyState';
import { GifPickerSheet } from './components/GifPickerSheet';
import { MessageActionSheet } from './components/MessageActionSheet';
import { MessageMarkdown } from './components/MessageMarkdown';
import { PinnedMessagesModal } from './components/PinnedMessagesModal';
import { SkeletonList } from './components/SkeletonList';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from './theme';

const EMPTY_MESSAGES: MessageWithStatus[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

export interface ChannelChatScreenProps {
  server: ServerWithRole;
  channel: Channel;
  api: ConcordApi | null;
  ws: MobileWebSocketClient | null;
  onBack: () => void;
}

function toChatLine(msg: MessageWithStatus): ChatLine {
  return {
    id: msg.id,
    userId: msg.user_id,
    sender: msg.username,
    text: msg.content,
    createdAt: msg.created_at,
    editedAt: msg.edited_at,
    replyToId: msg.reply_to_id,
    pinnedAt: msg.pinned_at,
    embedsSuppressed: msg.embeds_suppressed,
    gifSlug: msg.gif_slug,
    unreadable: msg.decryptFailed,
  };
}

function buildMemberMentionContext(
  members: readonly ServerMember[],
): MentionResolveContext {
  const memberMap = new Map<string, string>();
  const displayNames = new Map<string, string>();
  for (const m of members) {
    memberMap.set(m.username.toLowerCase(), m.userId);
    if (m.displayName) {
      displayNames.set(m.displayName.toLowerCase(), m.userId);
    }
  }
  return { members: memberMap, displayNames, roles: new Map() };
}

function formatChannelModeLabel(
  editTarget: ChatLine | null,
  replyTarget: ChatLine | null,
): string {
  if (editTarget) return 'Editing message';
  if (replyTarget) return `Replying to ${replyTarget.sender || 'message'}`;
  return '';
}

function ChannelHeader({
  channelName,
  serverName,
  topInset,
  theme,
  onBack,
  onOpenPins,
}: Readonly<{
  channelName: string;
  serverName: string;
  topInset: number;
  theme: ReturnType<typeof useTheme>;
  onBack: () => void;
  onOpenPins: () => void;
}>) {
  return (
    <View
      style={[
        styles.header,
        { borderBottomColor: theme.border, paddingTop: topInset + 10 },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to server"
        style={styles.backBtn}
        onPress={onBack}
      >
        <Text style={[bodyFontStyle(20), { color: theme.accent }]}>‹</Text>
      </Pressable>
      <View style={styles.headerMeta}>
        <Text numberOfLines={1} style={[displayFontStyle(18), { color: theme.text }]}>
          # {channelName}
        </Text>
        <Text numberOfLines={1} style={[bodyFontStyle(12), { color: theme.textMuted }]}>
          {serverName}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Pinned messages"
        onPress={onOpenPins}
        style={styles.pinHeaderBtn}
      >
        <Text style={bodyFontStyle(16)}>📌</Text>
      </Pressable>
    </View>
  );
}

function ChannelMessageBubble({
  item,
  isMine,
  theme,
  mentionContext,
  onLongPress,
}: Readonly<{
  item: ChatLine;
  isMine: boolean;
  theme: ReturnType<typeof useTheme>;
  mentionContext: MentionResolveContext;
  onLongPress: (line: ChatLine) => void;
}>) {
  return (
    <View
      style={[
        styles.bubble,
        { backgroundColor: isMine ? theme.bgActive : theme.bgSecondary },
      ]}
    >
      <Pressable onLongPress={() => onLongPress(item)}>
        {item.pinnedAt ? (
          <Text style={[styles.pinnedBadge, { color: theme.accent }]}>
            📌 Pinned
          </Text>
        ) : null}
        <View style={styles.metaRow}>
          <Avatar name={item.sender || 'Member'} size={22} />
          <Text style={[bodyFontStyle(13, true), { color: theme.accent }]}>
            {item.sender || 'Member'}
          </Text>
        </View>
        {item.unreadable ? (
          <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
            {item.text}
          </Text>
        ) : (
          <MessageMarkdown
            text={item.text}
            embedsSuppressed={item.embedsSuppressed}
            mentionContext={mentionContext}
          />
        )}
        {item.editedAt ? (
          <Text style={[styles.editedTag, { color: theme.textTertiary }]}>
            (edited)
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
}

function ChannelComposer({
  canSend,
  channelName,
  draft,
  sending,
  isEditing,
  bottomPad,
  theme,
  onOpenEmoji,
  onOpenGif,
  onChangeText,
  onSubmit,
}: Readonly<{
  canSend: boolean;
  channelName: string;
  draft: string;
  sending: boolean;
  isEditing: boolean;
  bottomPad: number;
  theme: ReturnType<typeof useTheme>;
  onOpenEmoji: () => void;
  onOpenGif: () => void;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
}>) {
  if (!canSend) {
    return (
      <View
        style={[
          styles.readOnlyBar,
          {
            backgroundColor: theme.bgSecondary,
            borderTopColor: theme.border,
            paddingBottom: bottomPad,
          },
        ]}
      >
        <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
          You don't have permission to send messages in #{channelName}.
        </Text>
      </View>
    );
  }
  return (
    <View
      style={[
        styles.composer,
        {
          backgroundColor: theme.bgSecondary,
          borderTopColor: theme.border,
          paddingBottom: bottomPad,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open emoji picker"
        onPress={onOpenEmoji}
        style={styles.toolBtn}
      >
        <Text style={styles.toolIcon}>😊</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open GIF picker"
        disabled={sending}
        onPress={onOpenGif}
        style={styles.toolBtn}
      >
        <Text style={[styles.gifBtnText, { color: theme.accent }]}>GIFs</Text>
      </Pressable>
      <TextInput
        accessibilityLabel="Channel message"
        value={draft}
        onChangeText={onChangeText}
        placeholder={isEditing ? 'Edit message' : `Message #${channelName}`}
        placeholderTextColor={theme.textMuted}
        multiline
        style={[
          styles.input,
          { color: theme.text, backgroundColor: theme.bgPrimary },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={isEditing ? 'Save edit' : 'Send message'}
        disabled={sending || !draft.trim()}
        onPress={onSubmit}
        style={styles.sendBtn}
      >
        <Text style={[bodyFontStyle(15, true), { color: theme.accent }]}>
          {isEditing ? 'Save' : 'Send'}
        </Text>
      </Pressable>
    </View>
  );
}

export function ChannelChatScreen({
  server,
  channel,
  api,
  ws,
  onBack,
}: Readonly<ChannelChatScreenProps>) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const stage = useSession(s => s.stage);
  const myUserId = stage.kind === 'signed_in' ? stage.userId : '';
  const locked = useSecurityStore(s => s.locked);
  const messages = useChatStore(
    s => s.messagesByScope.get(channel.id) ?? EMPTY_MESSAGES,
  );
  const members = useMemberStore(
    s => s.membersByServer.get(server.id) ?? EMPTY_MEMBERS,
  );
  const canSend = usePermissionStore(s =>
    s.hasChannelPermission(server.id, channel.id, SEND_MESSAGES),
  );

  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTarget, setReplyTarget] = useState<ChatLine | null>(null);
  const [editTarget, setEditTarget] = useState<ChatLine | null>(null);
  const [actionTarget, setActionTarget] = useState<ChatLine | null>(null);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);

  const oldestCursorRef = useRef<string | undefined>(undefined);
  const loadGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (locked) {
      setActionTarget(null);
      setPinsOpen(false);
      setEmojiOpen(false);
      setGifOpen(false);
    }
  }, [locked]);

  useEffect(() => {
    const gen = ++loadGenRef.current;
    setDraft('');
    setReplyTarget(null);
    setEditTarget(null);
    setActionTarget(null);
    setHasOlder(false);
    oldestCursorRef.current = undefined;
    ws?.subscribeChannel(channel.id);
    if (api && typeof api.listChannelMessagesPage === 'function') {
      setLoading(true);
      setError(null);
      hydrateChannelMessages(api, channel.id)
        .then(res => {
          if (mountedRef.current && loadGenRef.current === gen) {
            setHasOlder(res.hasOlder);
            oldestCursorRef.current = res.oldestRawId;
          }
        })
        .catch(err => {
          if (mountedRef.current && loadGenRef.current === gen) {
            setError(describeError(err));
          }
        })
        .finally(() => {
          if (mountedRef.current && loadGenRef.current === gen) {
            setLoading(false);
          }
        });
    } else {
      setLoading(false);
    }
    return () => {
      ws?.unsubscribeChannel(channel.id);
    };
  }, [api, ws, channel.id]);

  const lines = useMemo(() => messages.map(toChatLine), [messages]);
  const reversedLines = useMemo(() => [...lines].reverse(), [lines]);
  const mentionContext = useMemo(
    () => buildMemberMentionContext(members),
    [members],
  );

  const loadPins = useCallback(async (): Promise<ChatLine[]> => {
    if (!api) return [];
    const rows = await loadChannelPins(api, channel.id);
    return rows.map(toChatLine);
  }, [api, channel.id]);

  const handleUnpin = useCallback(
    async (messageId: string) => {
      if (!api || typeof api.unpinMessage !== 'function') return;
      await api.unpinMessage(messageId);
      useChatStore
        .getState()
        .updateMessage(channel.id, messageId, { pinned_at: undefined });
    },
    [api, channel.id],
  );

  const handleBlockUser = useCallback(
    (msg: ChatLine) => {
      if (!api || typeof api.blockUser !== 'function' || !msg.userId) return;
      api.blockUser(msg.userId).catch(err => {
        if (mountedRef.current) setError(describeError(err));
      });
    },
    [api],
  );

  const handleLoadOlder = () => {
    if (
      !api ||
      !hasOlder ||
      loadingOlder ||
      !oldestCursorRef.current
    ) {
      return;
    }
    const gen = loadGenRef.current;
    setLoadingOlder(true);
    hydrateChannelMessages(api, channel.id, { before: oldestCursorRef.current })
      .then(res => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setHasOlder(res.hasOlder);
          oldestCursorRef.current = res.oldestRawId ?? oldestCursorRef.current;
        }
      })
      .catch(err => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setError(describeError(err));
        }
      })
      .finally(() => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setLoadingOlder(false);
        }
      });
  };

  const handleSubmit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    const activeEdit = editTarget;
    const activeReply = replyTarget;
    setDraft('');
    setEditTarget(null);
    setReplyTarget(null);
    try {
      if (activeEdit && api) {
        await editChannelTextMessage(api, channel.id, activeEdit.id, text);
      } else if (ws) {
        await sendChannelTextMessage(ws, channel.id, text, {
          replyToId: activeReply?.id,
        });
      } else {
        throw new Error('Not connected to server.');
      }
    } catch (err) {
      if (mountedRef.current) {
        setDraft(text);
        setEditTarget(activeEdit);
        setReplyTarget(activeReply);
        setError(describeError(err));
      }
    } finally {
      if (mountedRef.current) {
        setSending(false);
      }
    }
  };

  const handleSendGif = (slug: string) => {
    if (!ws || sending) return;
    setSending(true);
    setError(null);
    sendChannelTextMessage(ws, channel.id, '', {
      gifSlug: slug,
      replyToId: replyTarget?.id,
    })
      .then(() => {
        if (mountedRef.current) setReplyTarget(null);
      })
      .catch(err => {
        if (mountedRef.current) setError(describeError(err));
      })
      .finally(() => {
        if (mountedRef.current) setSending(false);
      });
  };

  const handleDelete = (line: ChatLine) => {
    if (!api) return;
    Alert.alert('Delete message?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteChannelTextMessage(api, channel.id, line.id)
            .then(res => {
              if (!res.ok && mountedRef.current) {
                setError(describeDeleteRefusal(res.refusal));
              }
            })
            .catch(err => {
              if (mountedRef.current) setError(describeError(err));
            });
        },
      },
    ]);
  };

  const handleTogglePin = (line: ChatLine) => {
    if (!api) return;
    if (line.pinnedAt) {
      handleUnpin(line.id).catch(err => {
        if (mountedRef.current) setError(describeError(err));
      });
      return;
    }
    api
      .pinMessage(line.id)
      .then(res => {
        useChatStore
          .getState()
          .updateMessage(channel.id, line.id, { pinned_at: res.pinnedAt });
      })
      .catch(err => {
        if (mountedRef.current) setError(describeError(err));
      });
  };

  const modeLabel = formatChannelModeLabel(editTarget, replyTarget);

  const renderFooter = () => {
    if (loadingOlder) {
      return (
        <Text style={[styles.footerText, { color: theme.textMuted }]}>
          Loading older messages…
        </Text>
      );
    }
    if (hasOlder) {
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Load older channel messages"
          onPress={handleLoadOlder}
          style={styles.footerBtn}
        >
          <Text style={[styles.footerText, { color: theme.linkColor }]}>
            Load older messages
          </Text>
        </Pressable>
      );
    }
    return undefined;
  };

  const renderBody = () => {
    if (loading && reversedLines.length === 0) {
      return <SkeletonList rows={4} />;
    }
    if (reversedLines.length === 0) {
      return (
        <EmptyState
          title={`#${channel.name}`}
          body="No messages loaded for this channel yet."
        />
      );
    }
    return (
      <FlatList
        inverted
        data={reversedLines}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.list}
        onEndReached={handleLoadOlder}
        onEndReachedThreshold={0.2}
        ListFooterComponent={renderFooter}
        renderItem={({ item }) => (
          <ChannelMessageBubble
            item={item}
            isMine={item.userId === myUserId}
            theme={theme}
            mentionContext={mentionContext}
            onLongPress={setActionTarget}
          />
        )}
      />
    );
  };

  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={[styles.screen, { backgroundColor: theme.bgPrimary }]}
    >
      <ChannelHeader
        channelName={channel.name}
        serverName={server.name}
        topInset={insets.top}
        theme={theme}
        onBack={onBack}
        onOpenPins={() => setPinsOpen(true)}
      />

      {error ? (
        <Text
          accessibilityRole="alert"
          style={[bodyFontStyle(13), styles.errorText, { color: theme.danger }]}
        >
          {error}
        </Text>
      ) : null}

      <View style={styles.flex}>{renderBody()}</View>

      {modeLabel ? (
        <View
          style={[
            styles.modeBar,
            { backgroundColor: theme.bgTertiary, borderTopColor: theme.border },
          ]}
        >
          <Text numberOfLines={1} style={[bodyFontStyle(13, true), styles.flex, { color: theme.text }]}>
            {modeLabel}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel reply or edit"
            onPress={() => {
              setEditTarget(null);
              setReplyTarget(null);
              setDraft('');
            }}
          >
            <Text style={[bodyFontStyle(13, true), { color: theme.linkColor }]}>
              Cancel
            </Text>
          </Pressable>
        </View>
      ) : null}

      <ChannelComposer
        canSend={canSend}
        channelName={channel.name}
        draft={draft}
        sending={sending}
        isEditing={editTarget !== null}
        bottomPad={insets.bottom + 8}
        theme={theme}
        onOpenEmoji={() => setEmojiOpen(true)}
        onOpenGif={() => setGifOpen(true)}
        onChangeText={setDraft}
        onSubmit={() => {
          handleSubmit().catch(() => {});
        }}
      />

      <MessageActionSheet
        visible={actionTarget !== null && !locked}
        message={actionTarget}
        isMine={actionTarget?.userId === myUserId}
        onClose={() => setActionTarget(null)}
        onReply={msg => {
          setEditTarget(null);
          setReplyTarget(msg);
        }}
        onReact={() => {}}
        onOpenEmojiPicker={() => setEmojiOpen(true)}
        onTogglePin={handleTogglePin}
        onEdit={msg => {
          setReplyTarget(null);
          setEditTarget(msg);
          setDraft(msg.text);
        }}
        onDelete={handleDelete}
        onBlockUser={handleBlockUser}
      />
      <PinnedMessagesModal
        visible={pinsOpen && !locked}
        loadPins={loadPins}
        onUnpin={handleUnpin}
        onClose={() => setPinsOpen(false)}
      />
      <EmojiPickerSheet
        visible={emojiOpen && !locked}
        onSelect={emoji => setDraft(prev => `${prev}${emoji}`)}
        onClose={() => setEmojiOpen(false)}
      />
      <GifPickerSheet
        visible={gifOpen && !locked}
        api={api}
        onSelect={handleSendGif}
        onClose={() => setGifOpen(false)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: { paddingRight: 12, paddingVertical: 4 },
  headerMeta: { flex: 1 },
  pinHeaderBtn: { paddingLeft: 10, paddingVertical: 4 },
  errorText: { paddingHorizontal: spacing.md, paddingTop: 6 },
  list: { padding: spacing.md, gap: 8 },
  bubble: {
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 2,
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
  pinnedBadge: { fontSize: 11, fontWeight: '600', marginBottom: 2 },
  editedTag: { fontSize: 11, marginTop: 2 },
  footerBtn: { alignSelf: 'center', paddingVertical: 10 },
  footerText: { fontSize: 13, fontWeight: '600', textAlign: 'center', paddingVertical: 6 },
  modeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  readOnlyBar: {
    paddingHorizontal: spacing.md,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 8,
    paddingTop: 8,
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolBtn: { paddingHorizontal: 6, paddingVertical: 8 },
  toolIcon: { fontSize: 20 },
  gifBtnText: { fontSize: 12, fontWeight: '800' },
  input: {
    flex: 1,
    maxHeight: 120,
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 15,
  },
  sendBtn: { paddingHorizontal: 12, paddingVertical: 10 },
});
