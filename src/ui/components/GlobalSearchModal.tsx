/**
 * Strictly in-memory global search modal across People, Servers, Channels, and
 * already-decrypted Messages. Resets query on close and hides when locked.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSession } from '../../state/session';
import { useChannelStore } from '../../stores/channelStore';
import { useChatStore } from '../../stores/chatStore';
import { useDMStore } from '../../stores/dmStore';
import { useFriendStore } from '../../stores/friendStore';
import { usePermissionStore } from '../../stores/permissionStore';
import { useServerStore } from '../../stores/serverStore';
import {
  type LocalSearchHit,
  searchLocalInMemory,
} from '../../utils/localSearch';
import { READ_MESSAGE_HISTORY, VIEW_TEXT_CHANNELS } from '../../utils/permissions';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from '../theme';
import { EmptyState } from './EmptyState';

export interface GlobalSearchModalProps {
  visible: boolean;
  onClose: () => void;
  onSelectHit: (hit: LocalSearchHit) => void;
}

type SearchRow =
  | { kind: 'header'; id: string; label: string }
  | { kind: 'hit'; id: string; hit: LocalSearchHit };

function buildSearchRows(
  results: ReturnType<typeof searchLocalInMemory>,
): SearchRow[] {
  const out: SearchRow[] = [];
  const sections: Array<[string, LocalSearchHit[]]> = [
    ['People', results.people],
    ['Servers', results.servers],
    ['Channels', results.channels],
    ['Messages', results.messages],
  ];
  for (const [label, items] of sections) {
    if (items.length === 0) continue;
    out.push({ kind: 'header', id: `hdr:${label}`, label });
    for (const hit of items) {
      out.push({ kind: 'hit', id: hit.id, hit });
    }
  }
  return out;
}

function SearchResultRow({
  item,
  theme,
  onPressHit,
}: Readonly<{
  item: SearchRow;
  theme: ReturnType<typeof useTheme>;
  onPressHit: (hit: LocalSearchHit) => void;
}>) {
  if (item.kind === 'header') {
    return (
      <Text
        style={[
          bodyFontStyle(12, true),
          styles.sectionHeader,
          { color: theme.textMuted },
        ]}
      >
        {item.label}
      </Text>
    );
  }
  const { hit } = item;
  const subtitle = 'subtitle' in hit ? hit.subtitle : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hit.title}
      style={[
        styles.row,
        { backgroundColor: theme.bgTertiary, borderColor: theme.border },
      ]}
      onPress={() => onPressHit(hit)}
    >
      <Text
        numberOfLines={1}
        style={[bodyFontStyle(14, true), { color: theme.text }]}
      >
        {hit.title}
      </Text>
      {subtitle ? (
        <Text
          numberOfLines={1}
          style={[bodyFontStyle(12), { color: theme.textMuted }]}
        >
          {subtitle}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function GlobalSearchModal({
  visible,
  onClose,
  onSelectHit,
}: Readonly<GlobalSearchModalProps>) {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const stage = useSession(s => s.stage);
  const friends = useFriendStore(s => s.friends);
  const conversations = useDMStore(s => s.conversations);
  const servers = useServerStore(s => s.servers);
  const channelsByServer = useChannelStore(s => s.channelsByServer);
  const messagesByScope = useChatStore(s => s.messagesByScope);

  useEffect(() => {
    if (!visible) {
      setQuery('');
    }
  }, [visible]);

  const rows = useMemo<SearchRow[]>(() => {
    if (!visible || !query.trim()) return [];
    const perms = usePermissionStore.getState();
    const canViewChannel = (serverId: string, channelId: string): boolean => {
      const hasKnown =
        perms.serverPermissions.has(serverId) ||
        perms.channelPermissions.has(channelId);
      if (!hasKnown) return false;
      return (
        perms.hasChannelPermission(serverId, channelId, VIEW_TEXT_CHANNELS) &&
        perms.hasChannelPermission(serverId, channelId, READ_MESSAGE_HISTORY)
      );
    };
    const results = searchLocalInMemory(query, {
      friends,
      conversations,
      servers,
      channelsByServer,
      messagesByScope,
      selfUserId: stage.kind === 'signed_in' ? stage.userId : null,
      canViewChannel,
    });
    return buildSearchRows(results);
  }, [
    visible,
    query,
    friends,
    conversations,
    servers,
    channelsByServer,
    messagesByScope,
    stage,
  ]);

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[displayFontStyle(18), { color: theme.text }]}>
              Search
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close search"
              onPress={onClose}
            >
              <Text style={[bodyFontStyle(15), { color: theme.linkColor }]}>
                Done
              </Text>
            </Pressable>
          </View>
          <View style={styles.searchWrap}>
            <TextInput
              accessibilityLabel="Global search"
              value={query}
              onChangeText={setQuery}
              placeholder="Search people, servers, channels, messages…"
              placeholderTextColor={theme.textMuted}
              autoFocus
              style={[
                styles.input,
                {
                  color: theme.text,
                  backgroundColor: theme.bgPrimary,
                  borderColor: theme.border,
                },
              ]}
            />
          </View>
          {query.trim() && rows.length === 0 ? (
            <EmptyState
              title="No matches"
              body="Only loaded people, servers, channels, and decrypted messages in memory are searched."
            />
          ) : (
            <FlatList
              data={rows}
              keyExtractor={r => r.id}
              contentContainerStyle={styles.list}
              renderItem={({ item }) => (
                <SearchResultRow
                  item={item}
                  theme={theme}
                  onPressHit={hit => {
                    onSelectHit(hit);
                    onClose();
                  }}
                />
              )}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-start',
    paddingTop: 64,
    paddingHorizontal: spacing.md,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    maxHeight: '75%',
    borderRadius: radii.lg,
    borderWidth: 1,
    paddingBottom: spacing.md,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  searchWrap: { padding: spacing.md },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  list: { paddingHorizontal: spacing.md, gap: 6 },
  sectionHeader: {
    marginTop: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  row: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 2,
  },
});
