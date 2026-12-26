/**
 * Modal for starting a new 1:1 end-to-end encrypted direct message.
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
import { openDm } from '../services/dmService';
import { searchUsers } from '../services/friendService';
import { describeError, useSession } from '../state/session';
import type { DMConversation } from '../stores/dmStore';
import { useFriendStore } from '../stores/friendStore';
import { useSecurityStore } from '../stores/securityStore';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from './theme';

const SEARCH_DEBOUNCE_MS = 200;

export interface NewDmModalProps {
  visible: boolean;
  onClose: () => void;
  onOpened: (conversation: DMConversation) => void;
}

interface CandidateRow {
  id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  status?: 'online' | 'offline' | 'dnd' | 'invisible';
}

export function NewDmModal({
  visible,
  onClose,
  onOpened,
}: Readonly<NewDmModalProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const locked = useSecurityStore(s => s.locked);
  const friends = useFriendStore(s => s.friends);
  const blockedUserIds = useFriendStore(s => s.blockedUserIds);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSearchHit[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const selfId = stage.kind === 'signed_in' ? stage.userId : null;

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setResults([]);
      setError(null);
      setBusyId(null);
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

  const hasQuery = query.trim().length > 0;
  const rows: CandidateRow[] = hasQuery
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
          status: f.status,
        }));

  const handleSelect = async (userId: string) => {
    if (!api || busyId) {
      return;
    }
    setBusyId(userId);
    setError(null);
    try {
      const conversation = await openDm(api, userId);
      if (!visibleRef.current) {
        return;
      }
      onClose();
      onOpened(conversation);
    } catch (err) {
      if (visibleRef.current) {
        setError(describeError(err));
      }
    } finally {
      if (visibleRef.current) {
        setBusyId(null);
      }
    }
  };

  const emptyTitle = hasQuery ? 'No users found' : 'No friends yet';
  const emptyBody = hasQuery
    ? 'Try another username.'
    : 'Search by username to start an encrypted conversation.';

  return (
    <Modal
      visible={visible && !locked}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!busyId) {
          onClose();
        }
      }}
    >
      <View style={styles.backdrop}>
        <View
          accessibilityLabel="New direct message"
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={styles.header}>
            <Text style={[displayFontStyle(20), { color: theme.text }]}>
              New Message
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close new message modal"
              disabled={busyId !== null}
              onPress={onClose}
              hitSlop={10}
            >
              <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
                Close
              </Text>
            </Pressable>
          </View>
          <TextInput
            accessibilityLabel="Search users"
            placeholder="Search by username"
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
          {error ? (
            <Text style={[bodyFontStyle(13), { color: theme.danger }]}>
              {error}
            </Text>
          ) : null}
          {rows.length === 0 ? (
            <EmptyState title={emptyTitle} body={emptyBody} />
          ) : (
            <FlatList
              data={rows}
              keyExtractor={item => item.id}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Message ${item.displayName ?? item.username}`}
                  disabled={busyId !== null}
                  onPress={() => handleSelect(item.id)}
                  style={[styles.row, { borderBottomColor: theme.border }]}
                >
                  <Avatar
                    name={item.displayName ?? item.username}
                    imageUrl={item.avatarUrl}
                    serverBase={api?.apiOrigin}
                    status={item.status}
                    size={38}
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
                </Pressable>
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
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  sheet: {
    maxHeight: '80%',
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.md,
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
});
