/** Accessible on-demand inspector for the people behind a message reaction. */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type {
  ConcordApi,
  ReactionPage,
  ReactionUsersPage,
} from '../core/ConcordApi';
import type { ChatLine } from '../state/conversation';
import type { ReactionSummary, ReactionUser } from '../types/chat';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
  spacing,
  useTheme,
} from './theme';

export type ReactionSheetProps = {
  visible: boolean;
  api: ConcordApi | null;
  message: ChatLine | null;
  onClose: () => void;
};

type Retry = 'users' | 'symbols' | null;

function appendUnique<T>(
  existing: T[],
  incoming: T[],
  key: (item: T) => string,
): T[] {
  const seen = new Set(existing.map(key));
  const rows = [...existing];
  for (const item of incoming) {
    if (seen.has(key(item))) continue;
    seen.add(key(item));
    rows.push(item);
  }
  return rows;
}

function displayName(user: ReactionUser): string {
  return user.display_name || user.username;
}

/** Inspection is read-only: opening does not request any people. */
export function ReactionSheet({
  visible,
  api,
  message,
  onClose,
}: Readonly<ReactionSheetProps>) {
  const theme = useTheme();
  const [symbols, setSymbols] = useState<ReactionSummary[]>([]);
  const [symbolCursor, setSymbolCursor] = useState<string | null>(null);
  const [selectedEmoji, setSelectedEmoji] = useState<string | null>(null);
  const [users, setUsers] = useState<ReactionUser[]>([]);
  const [userCursor, setUserCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState<Retry>(null);
  const [retry, setRetry] = useState<Retry>(null);
  const [error, setError] = useState<string | null>(null);
  const requestGeneration = useRef(0);
  const activeRead = useRef<AbortController | null>(null);
  const userPages = useRef(new Set<string>());
  const symbolPages = useRef(new Set<string>());
  const messageId = message?.id ?? null;

  useEffect(() => {
    userPages.current.clear();
    symbolPages.current.clear();
    setSymbols(visible ? (message?.reactions ?? []) : []);
    setSymbolCursor(visible ? (message?.reactionsNextCursor ?? null) : null);
    setSelectedEmoji(null);
    setUsers([]);
    setUserCursor(null);
    setLoading(null);
    setRetry(null);
    setError(null);
    requestGeneration.current += 1;
    return () => {
      activeRead.current?.abort();
      requestGeneration.current += 1;
    };
  }, [api, visible, message, messageId]);

  // A live removal of the selected reaction leaves no stale people visible.
  useEffect(() => {
    if (!selectedEmoji || symbols.some(s => s.emoji === selectedEmoji)) return;
    requestGeneration.current += 1;
    setSelectedEmoji(null);
    setUsers([]);
    setUserCursor(null);
  }, [selectedEmoji, symbols]);

  const loadUsers = useCallback(
    async (emoji: string, cursor?: string): Promise<void> => {
      if (!api || !messageId || loading === 'symbols') return;
      if (cursor === undefined && emoji === selectedEmoji && !error) return;
      if (cursor !== undefined && loading) return;
      activeRead.current?.abort();
      const controller = new AbortController();
      activeRead.current = controller;
      const generation = ++requestGeneration.current;
      setLoading('users');
      setRetry(null);
      setError(null);
      if (cursor === undefined) {
        userPages.current.clear();
        setSelectedEmoji(emoji);
        setUsers([]);
        setUserCursor(null);
      }
      try {
        const page: ReactionUsersPage = await api.getMessageReactionUsers(
          messageId,
          emoji,
          cursor,
          controller.signal,
        );
        if (generation !== requestGeneration.current) return;
        if (page.nextCursor && userPages.current.has(page.nextCursor)) {
          throw new Error('Reaction list did not advance.');
        }
        if (page.nextCursor) userPages.current.add(page.nextCursor);
        setUsers(current =>
          cursor === undefined
            ? page.users
            : appendUnique(current, page.users, user => user.user_id),
        );
        setUserCursor(page.nextCursor);
      } catch (reason) {
        if (generation !== requestGeneration.current) return;
        setRetry('users');
        setError(
          reason instanceof Error ? reason.message : 'Could not load reactions',
        );
      } finally {
        if (generation === requestGeneration.current) setLoading(null);
      }
    },
    [api, error, loading, messageId, selectedEmoji],
  );

  const loadSymbols = useCallback(async (): Promise<void> => {
    if (!api || !messageId || !symbolCursor || loading) return;
    const generation = ++requestGeneration.current;
    const controller = new AbortController();
    activeRead.current = controller;
    setLoading('symbols');
    setRetry(null);
    setError(null);
    try {
      const page: ReactionPage = await api.getMessageReactionPage(
        messageId,
        symbolCursor,
        controller.signal,
      );
      if (generation !== requestGeneration.current) return;
      symbolPages.current.add(symbolCursor);
      if (page.nextCursor && symbolPages.current.has(page.nextCursor)) {
        throw new Error('Emoji list did not advance.');
      }
      setSymbols(current =>
        appendUnique(current, page.reactions, summary => summary.emoji),
      );
      setSymbolCursor(page.nextCursor);
    } catch (reason) {
      if (generation !== requestGeneration.current) return;
      setRetry('symbols');
      setError(
        reason instanceof Error ? reason.message : 'Could not load more emoji',
      );
    } finally {
      if (generation === requestGeneration.current) setLoading(null);
    }
  }, [api, loading, messageId, symbolCursor]);

  const dismiss = (): void => {
    requestGeneration.current += 1;
    activeRead.current?.abort();
    onClose();
  };

  const retryLoad = (): void => {
    if (retry === 'users' && selectedEmoji) {
      loadUsers(
        selectedEmoji,
        users.length ? (userCursor ?? undefined) : undefined,
      ).catch(() => {});
    } else if (retry === 'symbols') {
      loadSymbols().catch(() => {});
    }
  };

  if (!message) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={dismiss}
    >
      <View style={styles.backdrop}>
        <View
          accessibilityViewIsModal
          accessibilityLabel="Message reactions"
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={styles.header}>
            <Text style={[displayFontStyle(20), { color: theme.text }]}>
              Reactions
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close reactions"
              onPress={dismiss}
              hitSlop={10}
            >
              <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
                Close
              </Text>
            </Pressable>
          </View>
          <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
            Select an emoji to see who reacted
          </Text>
          <ScrollView contentContainerStyle={styles.body}>
            <View style={styles.symbols}>
              {symbols.map(summary => {
                const selected = summary.emoji === selectedEmoji;
                const label = summary.custom_emoji?.name
                  ? `:${summary.custom_emoji.name}:`
                  : summary.emoji;
                return (
                  <Pressable
                    key={summary.emoji}
                    accessibilityRole="button"
                    accessibilityState={{
                      selected,
                      busy: loading === 'users' && selected,
                    }}
                    accessibilityLabel={`${label}, ${summary.count} reactions${summary.me ? ', you reacted' : ''}`}
                    onPress={() => {
                      loadUsers(summary.emoji).catch(() => {});
                    }}
                    style={[
                      styles.symbol,
                      {
                        backgroundColor: selected
                          ? theme.bgActive
                          : theme.bgTertiary,
                        borderColor: selected ? theme.accent : theme.border,
                      },
                    ]}
                  >
                    <Text style={[bodyFontStyle(15), { color: theme.text }]}>
                      {label} {summary.count}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {symbolCursor ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="More emoji"
                disabled={loading !== null}
                onPress={() => {
                  loadSymbols().catch(() => {});
                }}
                style={[styles.action, { backgroundColor: theme.bgActive }]}
              >
                <Text
                  style={[bodyFontStyle(14, true), { color: theme.accent }]}
                >
                  More emoji
                </Text>
              </Pressable>
            ) : null}
            {selectedEmoji ? (
              <View style={styles.people}>
                {users.map(user => (
                  <Text
                    key={user.user_id}
                    style={[bodyFontStyle(15), { color: theme.text }]}
                  >
                    {displayName(user)}
                  </Text>
                ))}
                {loading === 'users' ? (
                  <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
                    Loading reactions…
                  </Text>
                ) : null}
                {!loading && users.length === 0 && !error ? (
                  <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
                    No eligible reactions to show.
                  </Text>
                ) : null}
                {userCursor ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Load more reactions"
                    disabled={loading !== null}
                    onPress={() => {
                      loadUsers(selectedEmoji, userCursor).catch(() => {});
                    }}
                    style={[styles.action, { backgroundColor: theme.bgActive }]}
                  >
                    <Text
                      style={[bodyFontStyle(14, true), { color: theme.accent }]}
                    >
                      Load more
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {error ? (
              <View style={styles.errorRow}>
                <Text style={[bodyFontStyle(14), { color: theme.danger }]}>
                  {error}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Retry reactions"
                  onPress={retryLoad}
                  style={[styles.action, { backgroundColor: theme.bgActive }]}
                >
                  <Text
                    style={[bodyFontStyle(14, true), { color: theme.accent }]}
                  >
                    Retry
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  sheet: {
    maxHeight: '88%',
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.sm + 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  body: { gap: spacing.md },
  symbols: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  symbol: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  action: {
    alignSelf: 'flex-start',
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  people: { gap: spacing.sm },
  errorRow: { gap: spacing.sm },
});
