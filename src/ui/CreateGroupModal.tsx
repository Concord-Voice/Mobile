/**
 * Modal for creating an end-to-end encrypted group DM (1-9 other members).
 */
import { useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { UserSearchHit } from '../core/ConcordApi';
import { recordUserActivity } from '../security/appLockController';
import { createGroupDm } from '../services/dmService';
import { searchUsers } from '../services/friendService';
import { describeError, useSession } from '../state/session';
import type { DMConversation } from '../stores/dmStore';
import { useFriendStore } from '../stores/friendStore';
import { useSecurityStore } from '../stores/securityStore';
import { Avatar } from './components/Avatar';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from './theme';

const MAX_GROUP_PEERS = 9;
const SEARCH_DEBOUNCE_MS = 200;

export interface CreateGroupModalProps {
  visible: boolean;
  onClose: () => void;
  onCreated: (conversation: DMConversation) => void;
}

interface SelectableUser {
  id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
}

export function CreateGroupModal({
  visible,
  onClose,
  onCreated,
}: Readonly<CreateGroupModalProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const locked = useSecurityStore(s => s.locked);
  const friends = useFriendStore(s => s.friends);
  const blockedUserIds = useFriendStore(s => s.blockedUserIds);
  const [groupName, setGroupName] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSearchHit[]>([]);
  const [selected, setSelected] = useState<Map<string, SelectableUser>>(
    () => new Map(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const selfId = stage.kind === 'signed_in' ? stage.userId : null;

  useEffect(() => {
    if (!visible) {
      setGroupName('');
      setQuery('');
      setResults([]);
      setSelected(new Map());
      setBusy(false);
      setError(null);
    }
  }, [visible]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!visible || !api || !trimmed) {
      setResults([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      searchUsers(api, trimmed)
        .then(hits => {
          if (live) {
            setResults(hits);
          }
        })
        .catch(err => {
          if (live) {
            setError(describeError(err));
          }
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, query, visible]);

  const candidates: SelectableUser[] = query.trim()
    ? results
        .filter(u => u.id !== selfId && !blockedUserIds.has(u.id))
        .map(u => ({
          id: u.id,
          username: u.username,
          displayName: u.displayName,
          avatarUrl: u.avatarUrl,
        }))
    : friends
        .filter(f => f.userId !== selfId && !blockedUserIds.has(f.userId))
        .map(f => ({
          id: f.userId,
          username: f.username,
          displayName: f.displayName,
          avatarUrl: f.avatarUrl,
        }));

  const toggleUser = (user: SelectableUser) => {
    const next = new Map(selected);
    if (next.has(user.id)) {
      next.delete(user.id);
      setSelected(next);
      setError(null);
      return;
    }
    if (next.size >= MAX_GROUP_PEERS) {
      setError(`Groups support up to ${MAX_GROUP_PEERS} other members.`);
      return;
    }
    next.set(user.id, user);
    setSelected(next);
    setError(null);
  };

  const canCreate = selected.size >= 1 && selected.size <= MAX_GROUP_PEERS && !busy;

  const handleCreate = async () => {
    if (!api || !canCreate) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const conversation = await createGroupDm(
        api,
        Array.from(selected.keys()),
        groupName.trim() || undefined,
      );
      if (!visibleRef.current) {
        return;
      }
      onClose();
      onCreated(conversation);
    } catch (err) {
      if (visibleRef.current) {
        setError(describeError(err));
      }
    } finally {
      if (visibleRef.current) {
        setBusy(false);
      }
    }
  };

  return (
    <Modal
      visible={visible && !locked}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!busy) {
          onClose();
        }
      }}
    >
      <View style={styles.backdrop}>
        <View
          accessibilityLabel="Create group DM"
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={styles.header}>
            <Text style={[displayFontStyle(20), { color: theme.text }]}>
              Create Group
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close create group modal"
              disabled={busy}
              onPress={onClose}
              hitSlop={10}
            >
              <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
                Close
              </Text>
            </Pressable>
          </View>
          <TextInput
            accessibilityLabel="Group name"
            placeholder="Group name (optional)"
            placeholderTextColor={theme.textMuted}
            value={groupName}
            maxLength={100}
            onChangeText={text => {
              recordUserActivity();
              setGroupName(text);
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
          <TextInput
            accessibilityLabel="Search members"
            placeholder="Search people to add"
            placeholderTextColor={theme.textMuted}
            value={query}
            onChangeText={text => {
              recordUserActivity();
              setQuery(text);
              setError(null);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          />
          {selected.size > 0 ? (
            <View style={styles.chips}>
              {Array.from(selected.values()).map(user => (
                <Pressable
                  key={user.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${user.username}`}
                  onPress={() => toggleUser(user)}
                  style={[styles.chip, { backgroundColor: theme.bgActive }]}
                >
                  <Text style={[bodyFontStyle(12), { color: theme.text }]}>
                    {user.displayName ?? user.username} ×
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
            {selected.size}/{MAX_GROUP_PEERS} selected
          </Text>
          {error ? (
            <Text style={[bodyFontStyle(13), { color: theme.danger }]}>
              {error}
            </Text>
          ) : null}
          <FlatList
            data={candidates}
            keyExtractor={item => item.id}
            style={styles.list}
            renderItem={({ item }) => {
              const isPicked = selected.has(item.id);
              const prefix = isPicked ? 'Deselect' : 'Select';
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${prefix} ${item.displayName ?? item.username}`}
                  onPress={() => toggleUser(item)}
                  style={[styles.row, { borderBottomColor: theme.border }]}
                >
                  <Avatar
                    name={item.displayName ?? item.username}
                    imageUrl={item.avatarUrl}
                    serverBase={api?.apiOrigin}
                    size={36}
                  />
                  <View style={styles.rowText}>
                    <Text
                      style={[bodyFontStyle(15, true), { color: theme.text }]}
                      numberOfLines={1}
                    >
                      {item.displayName ?? item.username}
                    </Text>
                    <Text
                      style={[bodyFontStyle(12), { color: theme.textMuted }]}
                      numberOfLines={1}
                    >
                      @{item.username}
                    </Text>
                  </View>
                  <Text
                    style={[
                      bodyFontStyle(13, true),
                      { color: isPicked ? theme.accent : theme.textMuted },
                    ]}
                  >
                    {isPicked ? 'Selected' : 'Add'}
                  </Text>
                </Pressable>
              );
            }}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!canCreate}
            onPress={handleCreate}
            style={[
              styles.createBtn,
              {
                backgroundColor: canCreate ? theme.accent : theme.bgActive,
              },
            ]}
          >
            <Text
              style={[
                bodyFontStyle(15, true),
                { color: canCreate ? theme.onBrand : theme.textMuted },
              ]}
            >
              {busy ? 'Creating…' : 'Create Group'}
            </Text>
          </Pressable>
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
    maxHeight: '85%',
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
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    fontSize: 15,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs + 2,
  },
  chip: {
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs,
  },
  list: {
    maxHeight: 260,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: {
    flex: 1,
  },
  createBtn: {
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    alignItems: 'center',
    marginTop: spacing.xs,
  },
});
