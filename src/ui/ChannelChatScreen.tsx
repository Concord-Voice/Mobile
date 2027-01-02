/**
 * Server text channel view with E2EE hydration/sending, live WebSocket
 * subscription, cursor pagination, RBAC SEND_MESSAGES gating, and reusable
 * PR 2 messaging sheets (all auto-closing on App Lock).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListViewToken,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { copyToClipboard } from '../ConcordCrypto';
import type { Attachment, ConcordApi } from '../core/ConcordApi';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import {
  deleteChannelTextMessage,
  editChannelTextMessage,
  hydrateChannelMessages,
  loadChannelPins,
  openChannelAttachment,
  sendOwnChannelMessage,
} from '../services/channelService';
import { e2eeService } from '../e2ee/e2eeService';
import type { ChatLine } from '../state/conversation';
import { describeError, useSession } from '../state/session';
import { useChatStore } from '../stores/chatStore';
import { type ServerMember, useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useProfileStore } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import type {
  AttachmentSummary,
  Channel,
  MessageWithStatus,
} from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { useContentReportStore } from '../stores/contentReportStore';
import { describeDeleteRefusal } from '../utils/deleteRefusal';
import type { MentionResolveContext } from '../utils/mentions';
import { SEND_MESSAGES } from '../utils/permissions';
import {
  AttachmentView,
  GifView,
  openCached,
  type OpenFile,
  useReduceMotion,
} from './Chat';
import { Avatar } from './components/Avatar';
import { EmojiPickerSheet } from './components/EmojiPickerSheet';
import { EmptyState } from './components/EmptyState';
import { GifPickerSheet } from './components/GifPickerSheet';
import { Icon } from './components/Icon';
import { LinkPreviewList } from './components/LinkPreviewList';
import { MessageActionSheet } from './components/MessageActionSheet';
import { MessageMarkdown } from './components/MessageMarkdown';
import { PinnedMessagesModal } from './components/PinnedMessagesModal';
import { SkeletonList } from './components/SkeletonList';
import {
  UploadProgressBar,
  useAttachmentUpload,
} from './components/useAttachmentUpload';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from './theme';

const EMPTY_MESSAGES: MessageWithStatus[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

export interface ChannelChatScreenProps {
  server: ServerWithRole;
  channel: Channel;
  api: ConcordApi | null;
  ws: MobileWebSocketClient | null;
  onBack: () => void;
  onOpenDrawer?: () => void;
}

// One object per stored attachment: a new one would make an open photo or video load again.
const lineAttachments = new WeakMap<AttachmentSummary, Attachment>();
function toLineAttachment(a: AttachmentSummary): Attachment {
  let line = lineAttachments.get(a);
  if (!line) {
    line = {
      id: a.id,
      fileType: a.file_type,
      mimeType: a.mime_type,
      fileSize: a.file_size,
    };
    lineAttachments.set(a, line);
  }
  return line;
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
    attachments: msg.attachments?.map(toLineAttachment),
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
  onOpenDrawer,
  onOpenPins,
}: Readonly<{
  channelName: string;
  serverName: string;
  topInset: number;
  theme: ReturnType<typeof useTheme>;
  onBack: () => void;
  onOpenDrawer?: () => void;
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
        <Icon name="chevron-left" size={22} color={theme.accent} />
      </Pressable>
      {onOpenDrawer ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open server drawer"
          style={styles.pinHeaderBtn}
          onPress={onOpenDrawer}
        >
          <Icon name="menu" size={20} color={theme.textSecondary} />
        </Pressable>
      ) : null}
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
        <Icon name="pin" size={18} color={theme.accent} />
      </Pressable>
    </View>
  );
}

function ChannelMessageBubble({
  item,
  repliedLine,
  isMine,
  theme,
  mentionContext,
  senderMember,
  api,
  visible,
  autoGifs,
  still,
  attachmentCacheGen,
  openFile,
  onLongPress,
}: Readonly<{
  item: ChatLine;
  repliedLine?: ChatLine;
  isMine: boolean;
  theme: ReturnType<typeof useTheme>;
  mentionContext: MentionResolveContext;
  senderMember?: ServerMember;
  api: ConcordApi | null;
  visible: boolean;
  autoGifs: boolean | null;
  still: boolean;
  attachmentCacheGen: number;
  openFile: OpenFile;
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
          <View style={styles.pinnedBadgeRow}>
            <Icon name="pin" size={12} color={theme.accent} />
            <Text style={[styles.pinnedBadge, { color: theme.accent }]}>
              Pinned
            </Text>
          </View>
        ) : null}
        {repliedLine ? (
          <View style={[styles.replyPreview, { borderLeftColor: theme.accent }]}>
            <Icon name="reply" size={12} color={theme.textMuted} />
            <Text
              numberOfLines={1}
              style={[bodyFontStyle(12), styles.flex, { color: theme.textMuted }]}
            >
              {repliedLine.sender || 'Member'}: {repliedLine.text || 'Attachment'}
            </Text>
          </View>
        ) : null}
        <View style={styles.metaRow}>
          <Avatar
            name={senderMember?.displayName ?? item.sender ?? 'Member'}
            imageUrl={senderMember?.avatarUrl}
            colorScheme={senderMember?.colorScheme}
            serverBase={api?.apiOrigin}
            size={22}
          />
          <Text style={[bodyFontStyle(13, true), { color: theme.accent }]}>
            {item.sender || 'Member'}
          </Text>
        </View>
        {item.unreadable ? (
          <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
            {item.text}
          </Text>
        ) : null}
        {!item.unreadable && item.text ? (
          <MessageMarkdown
            text={item.text}
            embedsSuppressed={item.embedsSuppressed}
            mentionContext={mentionContext}
          />
        ) : null}
        {item.editedAt ? (
          <Text style={[styles.editedTag, { color: theme.textTertiary }]}>
            (edited)
          </Text>
        ) : null}
      </Pressable>
      {!item.unreadable && item.text ? (
        <LinkPreviewList
          messageId={item.id}
          text={item.text}
          embedsSuppressed={item.embedsSuppressed}
          decryptFailed={item.unreadable}
        />
      ) : null}
      {item.gifSlug && api ? (
        <GifView
          api={api}
          slug={item.gifSlug}
          visible={visible}
          auto={autoGifs}
          still={still}
        />
      ) : null}
      {item.attachments?.map(a => (
        <AttachmentView
          key={`${a.id}:${attachmentCacheGen}`}
          attachment={a}
          openFile={openFile}
          visible={visible}
          auto={autoGifs}
          still={still}
        />
      ))}
    </View>
  );
}

function ChannelModeBar({
  modeLabel,
  theme,
  onCancel,
}: Readonly<{
  modeLabel: string;
  theme: ReturnType<typeof useTheme>;
  onCancel: () => void;
}>) {
  if (!modeLabel) return null;
  return (
    <View
      style={[
        styles.modeBar,
        { backgroundColor: theme.bgTertiary, borderTopColor: theme.border },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[bodyFontStyle(13, true), styles.flex, { color: theme.text }]}
      >
        {modeLabel}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel reply or edit"
        onPress={onCancel}
      >
        <Text style={[bodyFontStyle(13, true), { color: theme.linkColor }]}>
          Cancel
        </Text>
      </Pressable>
    </View>
  );
}

function ChannelComposer({
  canSend,
  channelName,
  draft,
  sending,
  uploading,
  isEditing,
  bottomPad,
  theme,
  onAttach,
  onOpenEmoji,
  onOpenGif,
  onChangeText,
  onSubmit,
}: Readonly<{
  canSend: boolean;
  channelName: string;
  draft: string;
  sending: boolean;
  uploading: boolean;
  isEditing: boolean;
  bottomPad: number;
  theme: ReturnType<typeof useTheme>;
  onAttach: () => void;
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
        accessibilityLabel="Attach file"
        disabled={sending || uploading}
        onPress={onAttach}
        style={styles.toolBtn}
      >
        <Icon name="paperclip" size={19} color={theme.textSecondary} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open emoji picker"
        onPress={onOpenEmoji}
        style={styles.toolBtn}
      >
        <Icon name="smile" size={19} color={theme.textSecondary} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open GIF picker"
        disabled={sending}
        onPress={onOpenGif}
        style={styles.toolBtn}
      >
        <Icon name="image-play" size={19} color={theme.accent} />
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
  onOpenDrawer,
}: Readonly<ChannelChatScreenProps>) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const stage = useSession(s => s.stage);
  const contentReportingSupported = useContentReportStore(
    s => s.contentReportingSupported,
  );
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
  // Apart from `error`, so a reload after an unlock clears only its own.
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTarget, setReplyTarget] = useState<ChatLine | null>(null);
  const [editTarget, setEditTarget] = useState<ChatLine | null>(null);
  const [actionTarget, setActionTarget] = useState<ChatLine | null>(null);
  const [pinsOpen, setPinsOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiTarget, setEmojiTarget] = useState<ChatLine | null>(null);
  const [gifOpen, setGifOpen] = useState(false);

  const oldestCursorRef = useRef<string | undefined>(undefined);
  const loadGenRef = useRef(0);
  const historyGenRef = useRef(0);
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
      setEmojiTarget(null);
      setGifOpen(false);
      setDraft('');
      setEditTarget(null);
      setReplyTarget(null);
    }
  }, [locked]);

  useEffect(() => {
    ws?.subscribeChannel(channel.id);
    return () => {
      ws?.unsubscribeChannel(channel.id);
    };
  }, [ws, channel.id]);

  // Not on a lock: a send that fails meanwhile still gives its draft back.
  useEffect(() => {
    loadGenRef.current += 1;
    setDraft('');
    setReplyTarget(null);
    setEditTarget(null);
    setActionTarget(null);
    setPinsOpen(false);
    setEmojiOpen(false);
    setEmojiTarget(null);
    setGifOpen(false);
    setSending(false);
    setError(null);
  }, [api, ws, channel.id]);

  // Loads again after an unlock: nothing received while locked could be decrypted.
  useEffect(() => {
    const gen = ++historyGenRef.current;
    setHistoryError(null);
    setLoadingOlder(false);
    setHasOlder(false);
    oldestCursorRef.current = undefined;
    if (!locked && api && typeof api.listChannelMessagesPage === 'function') {
      setLoading(true);
      hydrateChannelMessages(api, channel.id)
        .then(res => {
          if (mountedRef.current && historyGenRef.current === gen) {
            setHasOlder(res.hasOlder);
            oldestCursorRef.current = res.oldestRawId;
          }
        })
        .catch(err => {
          if (mountedRef.current && historyGenRef.current === gen) {
            setHistoryError(describeError(err));
          }
        })
        .finally(() => {
          if (mountedRef.current && historyGenRef.current === gen) {
            setLoading(false);
          }
        });
    } else {
      setLoading(false);
    }
  }, [api, ws, channel.id, locked]);

  const me = members.find(m => m.userId === myUserId);
  const profile = useProfileStore(s => s.profile);
  const myName =
    me?.displayName ||
    me?.username ||
    profile?.displayName ||
    profile?.username ||
    '';
  const embedsSuppressed = !server.allow_embedded_content;
  const author = useMemo(
    () => ({ userId: myUserId, name: myName }),
    [myUserId, myName],
  );
  const lines = useMemo(
    () =>
      messages.map(m => {
        const line = toChatLine(m);
        // Sent before the member list arrived.
        if (!line.sender && line.userId === myUserId) line.sender = myName || 'You';
        return line;
      }),
    [messages, myUserId, myName],
  );
  const linesById = useMemo(
    () => new Map(lines.map(l => [l.id, l])),
    [lines],
  );
  const reversedLines = useMemo(() => [...lines].reverse(), [lines]);
  const mentionContext = useMemo(
    () => buildMemberMentionContext(members),
    [members],
  );

  // null until the privacy setting arrives; a failed read counts as off, as in DMs.
  const [autoGifs, setAutoGifs] = useState<boolean | null>(null);
  // Messages that have been on screen; their attachments may load.
  const [seen, markSeen] = useReducer(
    (prev: ReadonlySet<string>, ids: string[]) =>
      ids.every(id => prev.has(id)) ? prev : new Set([...prev, ...ids]),
    new Set<string>(),
  );
  const onViewable = useRef((info: { viewableItems: ListViewToken[] }) =>
    markSeen(info.viewableItems.map(v => v.key)),
  ).current;
  const still = useReduceMotion();
  const attachmentCacheGen = useSecurityStore(s => s.attachmentCacheGen);
  const membersById = useMemo(
    () => new Map(members.map(m => [m.userId, m])),
    [members],
  );
  const listState = useMemo(
    () => ({ seen, autoGifs, still, attachmentCacheGen, locked, membersById }),
    [seen, autoGifs, still, attachmentCacheGen, locked, membersById],
  );
  const openFile = useCallback<OpenFile>(
    async (a, limit) => {
      if (!api) throw new Error('Not signed in');
      const epoch = e2eeService.captureTeardownEpoch();
      return openCached(
        api,
        channel.id,
        {
          // Opens still queued when the screen closes or the app locks never download.
          openAttachment: async (file, maxBytes) => {
            if (!mountedRef.current || e2eeService.wasTornDownSince(epoch))
              throw new Error('Channel closed');
            return openChannelAttachment(api, channel.id, file, maxBytes);
          },
        },
        a,
        limit,
      );
    },
    [api, channel.id],
  );
  const hasAnimated = lines.some(
    l => l.gifSlug || l.attachments?.some(a => a.fileType === 'animated'),
  );
  useEffect(() => {
    if (!hasAnimated || typeof api?.loadGifsAutomatically !== 'function') return;
    let live = true;
    api.loadGifsAutomatically().then(
      on => {
        if (live) setAutoGifs(on);
      },
      () => {
        if (live) setAutoGifs(false);
      },
    );
    return () => {
      live = false;
    };
  }, [api, hasAnimated]);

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

  const handleReact = useCallback(
    (msg: ChatLine, emoji: string) => {
      if (!api || typeof api.toggleMessageReaction !== 'function') return;
      const gen = loadGenRef.current;
      api.toggleMessageReaction(msg.id, emoji).catch(err => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setError(describeError(err));
        }
      });
    },
    [api],
  );

  const handleBlockUser = useCallback(
    (msg: ChatLine) => {
      if (!api || typeof api.blockUser !== 'function' || !msg.userId) return;
      const gen = loadGenRef.current;
      Alert.alert(
        `Block ${msg.sender || 'user'}?`,
        'They will no longer be able to send you direct messages.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Block',
            style: 'destructive',
            onPress: () => {
              api.blockUser(msg.userId).catch(err => {
                if (mountedRef.current && loadGenRef.current === gen) {
                  setError(describeError(err));
                }
              });
            },
          },
        ],
      );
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
    const gen = historyGenRef.current;
    setLoadingOlder(true);
    setHistoryError(null);
    hydrateChannelMessages(api, channel.id, { before: oldestCursorRef.current })
      .then(res => {
        if (mountedRef.current && historyGenRef.current === gen) {
          setHasOlder(res.hasOlder);
          oldestCursorRef.current = res.oldestRawId ?? oldestCursorRef.current;
        }
      })
      .catch(err => {
        if (mountedRef.current && historyGenRef.current === gen) {
          setHistoryError(describeError(err));
        }
      })
      .finally(() => {
        if (mountedRef.current && historyGenRef.current === gen) {
          setLoadingOlder(false);
        }
      });
  };

  const handleSubmit = async () => {
    if (!canSend) return;
    const text = draft.trim();
    if (!text || sending) return;
    const gen = loadGenRef.current;
    setSending(true);
    setError(null);
    setHistoryError(null);
    const activeEdit = editTarget;
    const activeReply = replyTarget;
    setDraft('');
    setEditTarget(null);
    setReplyTarget(null);
    try {
      if (activeEdit) {
        if (!api) {
          throw new Error('Not connected to server.');
        }
        await editChannelTextMessage(api, channel.id, activeEdit.id, text);
      } else if (ws) {
        await sendOwnChannelMessage(ws, channel.id, author, text, {
          replyToId: activeReply?.id,
          embedsSuppressed,
        });
      } else {
        throw new Error('Not connected to server.');
      }
    } catch (err) {
      if (mountedRef.current && loadGenRef.current === gen) {
        setDraft(text);
        setEditTarget(activeEdit);
        setReplyTarget(activeReply);
        setError(describeError(err));
      }
    } finally {
      if (mountedRef.current && loadGenRef.current === gen) {
        setSending(false);
      }
    }
  };

  const handleSendGif = (slug: string) => {
    if (!canSend || !ws || sending) return;
    const gen = loadGenRef.current;
    setSending(true);
    setError(null);
    setHistoryError(null);
    sendOwnChannelMessage(ws, channel.id, author, '', {
      gifSlug: slug,
      embedsSuppressed,
      replyToId: replyTarget?.id,
    })
      .then(() => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setReplyTarget(null);
        }
      })
      .catch(err => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setError(describeError(err));
        }
      })
      .finally(() => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setSending(false);
        }
      });
  };

  const handleDelete = (line: ChatLine) => {
    if (!api) return;
    const gen = loadGenRef.current;
    Alert.alert('Delete message?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteChannelTextMessage(api, channel.id, line.id)
            .then(res => {
              if (
                !res.ok &&
                mountedRef.current &&
                loadGenRef.current === gen
              ) {
                setError(describeDeleteRefusal(res.refusal));
              }
            })
            .catch(err => {
              if (mountedRef.current && loadGenRef.current === gen) {
                setError(describeError(err));
              }
            });
        },
      },
    ]);
  };

  const handleTogglePin = (line: ChatLine) => {
    if (!api) return;
    const gen = loadGenRef.current;
    if (line.pinnedAt) {
      handleUnpin(line.id).catch(err => {
        if (mountedRef.current && loadGenRef.current === gen) {
          setError(describeError(err));
        }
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
        if (mountedRef.current && loadGenRef.current === gen) {
          setError(describeError(err));
        }
      });
  };

  const handleCopyMessage = useCallback((msg: ChatLine) => {
    copyToClipboard(msg.text, { sensitive: true }).catch(() => {
      if (mountedRef.current) {
        setError("Couldn't copy message to clipboard.");
      }
    });
  }, []);

  const uploadScope = useMemo(
    () => ({ kind: 'channel' as const, id: channel.id }),
    [channel.id],
  );
  const handleAttachmentUploaded = useCallback(
    async (attachment: Attachment) => {
      if (!canSend || !ws) {
        throw new Error('Not connected to server.');
      }
      await sendOwnChannelMessage(ws, channel.id, author, '', {
        attachment,
        replyToId: replyTarget?.id,
        embedsSuppressed,
      });
      if (mountedRef.current) {
        setReplyTarget(null);
      }
    },
    [canSend, ws, channel.id, author, replyTarget, embedsSuppressed],
  );
  const attachmentUpload = useAttachmentUpload({
    api,
    scope: uploadScope,
    locked,
    onUploaded: handleAttachmentUploaded,
    onError: msg => {
      if (mountedRef.current) setError(msg);
    },
  });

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
        extraData={listState}
        contentContainerStyle={styles.list}
        onViewableItemsChanged={onViewable}
        onEndReached={handleLoadOlder}
        onEndReachedThreshold={0.2}
        ListFooterComponent={renderFooter}
        renderItem={({ item }) => (
          <ChannelMessageBubble
            item={item}
            repliedLine={
              item.replyToId ? linesById.get(item.replyToId) : undefined
            }
            isMine={item.userId === myUserId}
            theme={theme}
            mentionContext={mentionContext}
            senderMember={membersById.get(item.userId)}
            api={api}
            visible={!locked && seen.has(item.id)}
            autoGifs={autoGifs}
            still={still}
            attachmentCacheGen={attachmentCacheGen}
            openFile={openFile}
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
        onOpenDrawer={onOpenDrawer}
        onOpenPins={() => setPinsOpen(true)}
      />

      {error || historyError ? (
        <Text
          accessibilityRole="alert"
          style={[bodyFontStyle(13), styles.errorText, { color: theme.danger }]}
        >
          {error ?? historyError}
        </Text>
      ) : null}

      <View style={styles.flex}>{renderBody()}</View>

      <ChannelModeBar
        modeLabel={modeLabel}
        theme={theme}
        onCancel={() => {
          setEditTarget(null);
          setReplyTarget(null);
          setDraft('');
        }}
      />

      <UploadProgressBar
        progress={attachmentUpload.progress}
        onCancel={attachmentUpload.cancel}
      />

      <ChannelComposer
        canSend={canSend}
        channelName={channel.name}
        draft={draft}
        sending={sending}
        uploading={attachmentUpload.uploading}
        isEditing={editTarget !== null}
        bottomPad={insets.bottom + 8}
        theme={theme}
        onAttach={attachmentUpload.openPicker}
        onOpenEmoji={() => {
          setEmojiTarget(null);
          setEmojiOpen(true);
        }}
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
          if (!canSend) return;
          setEditTarget(null);
          setReplyTarget(msg);
        }}
        onReact={handleReact}
        onOpenEmojiPicker={msg => {
          setEmojiTarget(msg);
          setEmojiOpen(true);
        }}
        onTogglePin={handleTogglePin}
        onEdit={msg => {
          if (!canSend) return;
          setReplyTarget(null);
          setEditTarget(msg);
          setDraft(msg.text);
        }}
        onDelete={handleDelete}
        onBlockUser={handleBlockUser}
        onReport={
          contentReportingSupported
            ? msg => {
                useContentReportStore.getState().openReport(api, {
                  contextType: 'channel',
                  contextId: channel.id,
                  targetUserId: msg.userId,
                  initialMessageId: msg.id,
                  label: `#${channel.name}`,
                });
              }
            : undefined
        }
        onCopy={handleCopyMessage}
      />
      <PinnedMessagesModal
        visible={pinsOpen && !locked}
        loadPins={loadPins}
        onUnpin={handleUnpin}
        onClose={() => setPinsOpen(false)}
      />
      <EmojiPickerSheet
        visible={emojiOpen && !locked}
        onSelect={emoji => {
          if (emojiTarget) {
            handleReact(emojiTarget, emoji);
            setEmojiTarget(null);
            return;
          }
          setDraft(prev => `${prev}${emoji}`);
        }}
        onClose={() => {
          setEmojiTarget(null);
          setEmojiOpen(false);
        }}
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
  replyPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderLeftWidth: 2,
    paddingLeft: 6,
    marginBottom: 4,
  },
  pinnedBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 2,
  },
  pinnedBadge: { fontSize: 11, fontWeight: '600' },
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
