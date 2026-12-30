/**
 * Friends management view: Online, All, Pending requests, and Add Friend.
 */
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { UserSearchHit } from '../core/ConcordApi';
import { recordUserActivity } from '../security/appLockController';
import { openDm } from '../services/dmService';
import {
  acceptFriendRequest,
  blockUser,
  declineFriendRequest,
  hydrateFriends,
  removeFriend,
  searchUsers,
  sendFriendRequest,
} from '../services/friendService';
import { describeError, useSession } from '../state/session';
import type { DMConversation } from '../stores/dmStore';
import {
  type Friend,
  type FriendRequest,
  useFriendStore,
} from '../stores/friendStore';
import { useSecurityStore } from '../stores/securityStore';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { Icon } from './components/Icon';
import { bodyFontStyle, radii, spacing, useTheme } from './theme';

const FRIEND_TABS = ['All', 'Online', 'Pending', 'Add Friend'] as const;
type FriendTab = (typeof FRIEND_TABS)[number];
const SEARCH_DEBOUNCE_MS = 200;

export interface FriendsViewProps {
  onOpenConversation: (conversation: DMConversation) => void;
}

function FriendsListPane({
  friends,
  onlineOnly,
  busy,
  serverBase,
  onMessage,
  onOpenOptions,
}: Readonly<{
  friends: Friend[];
  onlineOnly: boolean;
  busy: boolean;
  serverBase?: string;
  onMessage: (userId: string) => void;
  onOpenOptions: (friend: Friend) => void;
}>) {
  const theme = useTheme();
  if (friends.length === 0) {
    const title = onlineOnly ? 'No friends online' : 'No friends yet';
    const body = onlineOnly
      ? 'Friends who are online will appear here.'
      : 'Use Add Friend to send a request by username.';
    return <EmptyState title={title} body={body} />;
  }
  return (
    <FlatList
      data={friends}
      keyExtractor={f => f.userId}
      renderItem={({ item }) => (
        <View style={[styles.row, { borderBottomColor: theme.border }]}>
          <Avatar
            name={item.displayName ?? item.username}
            imageUrl={item.avatarUrl}
            colorScheme={item.colorScheme}
            serverBase={serverBase}
            status={item.status}
            size={40}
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
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Message ${item.username}`}
              disabled={busy}
              onPress={() => onMessage(item.userId)}
              style={[styles.pillBtn, { backgroundColor: theme.accent }]}
            >
              <Text style={[bodyFontStyle(12, true), { color: theme.onBrand }]}>
                Message
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`More options for ${item.username}`}
              disabled={busy}
              onPress={() => onOpenOptions(item)}
              style={[styles.moreBtn, { backgroundColor: theme.bgTertiary }]}
            >
              <Icon
                name="more-horizontal"
                size={16}
                color={theme.textSecondary}
              />
            </Pressable>
          </View>
        </View>
      )}
    />
  );
}

function PendingRequestsPane({
  incoming,
  outgoing,
  busy,
  serverBase,
  onAccept,
  onDecline,
}: Readonly<{
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
  busy: boolean;
  serverBase?: string;
  onAccept: (requestId: string) => void;
  onDecline: (requestId: string) => void;
}>) {
  const theme = useTheme();
  if (incoming.length === 0 && outgoing.length === 0) {
    return (
      <EmptyState
        title="No pending requests"
        body="Incoming and outgoing friend requests appear here."
      />
    );
  }
  return (
    <ScrollView>
      {incoming.map(req => (
        <View
          key={req.id}
          style={[styles.row, { borderBottomColor: theme.border }]}
        >
          <Avatar
            name={req.fromDisplayName ?? req.fromUsername}
            imageUrl={req.fromAvatarUrl}
            serverBase={serverBase}
            size={38}
          />
          <View style={styles.rowText}>
            <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
              {req.fromDisplayName ?? req.fromUsername}
            </Text>
            <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
              Incoming request
            </Text>
          </View>
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Accept ${req.fromUsername}`}
              disabled={busy}
              onPress={() => onAccept(req.id)}
              style={[styles.pillBtn, { backgroundColor: theme.accent }]}
            >
              <Text style={[bodyFontStyle(12, true), { color: theme.onBrand }]}>
                Accept
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Decline ${req.fromUsername}`}
              disabled={busy}
              onPress={() => onDecline(req.id)}
              style={[styles.pillBtn, { backgroundColor: theme.bgTertiary }]}
            >
              <Text style={[bodyFontStyle(12), { color: theme.textSecondary }]}>
                Decline
              </Text>
            </Pressable>
          </View>
        </View>
      ))}
      {outgoing.map(req => (
        <View
          key={req.id}
          style={[styles.row, { borderBottomColor: theme.border }]}
        >
          <Avatar
            name={req.toDisplayName ?? req.toUsername ?? 'User'}
            imageUrl={req.toAvatarUrl}
            serverBase={serverBase}
            size={38}
          />
          <View style={styles.rowText}>
            <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
              {req.toDisplayName ?? req.toUsername ?? 'Sent request'}
            </Text>
            <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
              Outgoing request
            </Text>
          </View>
          <View style={[styles.pillBtn, { backgroundColor: theme.bgTertiary }]}>
            <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
              Pending
            </Text>
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

function AddFriendPane({
  query,
  hits,
  blockedCount,
  busy,
  serverBase,
  onChangeQuery,
  onSendByUsername,
  onAddUser,
}: Readonly<{
  query: string;
  hits: UserSearchHit[];
  blockedCount: number;
  busy: boolean;
  serverBase?: string;
  onChangeQuery: (text: string) => void;
  onSendByUsername: () => void;
  onAddUser: (hit: UserSearchHit) => void;
}>) {
  const theme = useTheme();
  return (
    <View style={styles.addPane}>
      <View style={styles.addRow}>
        <TextInput
          accessibilityLabel="Friend username"
          placeholder="Enter a username"
          placeholderTextColor={theme.textMuted}
          value={query}
          onChangeText={onChangeQuery}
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
        <Pressable
          accessibilityRole="button"
          disabled={busy || !query.trim()}
          onPress={onSendByUsername}
          style={[styles.sendBtn, { backgroundColor: theme.accent }]}
        >
          <Text style={[bodyFontStyle(13, true), { color: theme.onBrand }]}>
            Send Request
          </Text>
        </Pressable>
      </View>
      <FlatList
        data={hits}
        keyExtractor={hit => hit.id}
        renderItem={({ item: hit }) => (
          <View style={[styles.row, { borderBottomColor: theme.border }]}>
            <Avatar
              name={hit.displayName ?? hit.username}
              imageUrl={hit.avatarUrl}
              serverBase={serverBase}
              size={38}
            />
            <View style={styles.rowText}>
              <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
                {hit.displayName ?? hit.username}
              </Text>
              <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
                @{hit.username}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Add ${hit.username}`}
              disabled={busy}
              onPress={() => onAddUser(hit)}
              style={[styles.pillBtn, { backgroundColor: theme.accent }]}
            >
              <Text style={[bodyFontStyle(12, true), { color: theme.onBrand }]}>
                Add
              </Text>
            </Pressable>
          </View>
        )}
        ListFooterComponent={
          blockedCount > 0 ? (
            <Text
              style={[bodyFontStyle(12), styles.note, { color: theme.textMuted }]}
            >
              {blockedCount} blocked in this session.
            </Text>
          ) : undefined
        }
      />
    </View>
  );
}

export function FriendsView({
  onOpenConversation,
}: Readonly<FriendsViewProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const friends = useFriendStore(s => s.friends);
  const incoming = useFriendStore(s => s.incomingRequests);
  const outgoing = useFriendStore(s => s.outgoingRequests);
  const blockedUserIds = useFriendStore(s => s.blockedUserIds);
  const locked = useSecurityStore(s => s.locked);
  const [subTab, setSubTab] = useState<FriendTab>('All');
  const [menuFriend, setMenuFriend] = useState<Friend | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<UserSearchHit[]>([]);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    if (locked) {
      setMenuFriend(null);
    }
  }, [locked]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (
      !api ||
      typeof api.listFriends !== 'function' ||
      typeof api.listFriendRequests !== 'function'
    ) {
      return;
    }
    let live = true;
    hydrateFriends(api).catch(err => {
      if (live) {
        setError(describeError(err));
      }
    });
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    const trimmed = query.trim();
    if (subTab !== 'Add Friend' || !api || !trimmed) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      searchUsers(api, trimmed)
        .then(list => {
          if (live) {
            setHits(list);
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
  }, [api, query, subTab]);

  const runAction = (work: () => Promise<void>): void => {
    if (busy) {
      return;
    }
    setBusy(true);
    setError(null);
    setStatusNote(null);
    work()
      .catch(err => {
        if (mountedRef.current) {
          setError(describeError(err));
        }
      })
      .finally(() => {
        if (mountedRef.current) {
          setBusy(false);
        }
      });
  };

  const unblockedFriends = friends.filter(f => !blockedUserIds.has(f.userId));
  const visibleFriends =
    subTab === 'Online'
      ? unblockedFriends.filter(
          f => f.status !== 'offline' && f.status !== 'invisible',
        )
      : unblockedFriends;
  const visibleIncoming = incoming.filter(
    req => !blockedUserIds.has(req.fromUserId),
  );
  const visibleHits = hits.filter(h => !blockedUserIds.has(h.id));

  const confirmRemove = (friend: Friend) => {
    setMenuFriend(null);
    const name = friend.displayName ?? friend.username;
    Alert.alert(
      'Remove friend?',
      `Remove ${name} from your friends list?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () => {
            if (api) {
              runAction(() => removeFriend(api, friend.userId));
            }
          },
        },
      ],
    );
  };

  const confirmBlock = (friend: Friend) => {
    setMenuFriend(null);
    const name = friend.displayName ?? friend.username;
    Alert.alert(
      'Block user?',
      `Block ${name}? They will be hidden from your friends list.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Block',
          style: 'destructive',
          onPress: () => {
            if (api) {
              runAction(() => blockUser(api, friend.userId));
            }
          },
        },
      ],
    );
  };

  let activePane = null;
  if (subTab === 'Online' || subTab === 'All') {
    activePane = (
      <FriendsListPane
        friends={visibleFriends}
        onlineOnly={subTab === 'Online'}
        busy={busy || !api}
        serverBase={api?.apiOrigin}
        onMessage={userId => {
          if (!api) {
            return;
          }
          runAction(async () => {
            const conv = await openDm(api, userId);
            if (mountedRef.current) {
              onOpenConversation(conv);
            }
          });
        }}
        onOpenOptions={friend => setMenuFriend(friend)}
      />
    );
  } else if (subTab === 'Pending') {
    activePane = (
      <PendingRequestsPane
        incoming={visibleIncoming}
        outgoing={outgoing}
        busy={busy || !api}
        serverBase={api?.apiOrigin}
        onAccept={reqId => {
          if (api) {
            runAction(() => acceptFriendRequest(api, reqId));
          }
        }}
        onDecline={reqId => {
          if (api) {
            runAction(() => declineFriendRequest(api, reqId));
          }
        }}
      />
    );
  } else {
    activePane = (
      <AddFriendPane
        query={query}
        hits={visibleHits}
        blockedCount={blockedUserIds.size}
        busy={busy || !api}
        serverBase={api?.apiOrigin}
        onChangeQuery={text => {
          recordUserActivity();
          setQuery(text);
          setError(null);
        }}
        onSendByUsername={() => {
          if (!api) {
            return;
          }
          runAction(async () => {
            const res = await sendFriendRequest(api, {
              username: query.trim(),
            });
            if (mountedRef.current) {
              setStatusNote(
                res.status === 'accepted'
                  ? 'Friend request accepted.'
                  : 'Friend request sent.',
              );
              setQuery('');
            }
          });
        }}
        onAddUser={hit => {
          if (!api) {
            return;
          }
          runAction(async () => {
            const res = await sendFriendRequest(api, { userId: hit.id });
            if (mountedRef.current) {
              setStatusNote(
                res.status === 'accepted'
                  ? `You are now friends with ${hit.username}.`
                  : `Request sent to ${hit.username}.`,
              );
            }
          });
        }}
      />
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={styles.chips}
      >
        {FRIEND_TABS.map(tab => {
          const active = tab === subTab;
          const label =
            tab === 'Pending' && visibleIncoming.length > 0
              ? `Pending (${visibleIncoming.length})`
              : tab;
          return (
            <Pressable
              key={tab}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => {
                setSubTab(tab);
                setError(null);
                setStatusNote(null);
              }}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? theme.accent : theme.bgTertiary,
                },
              ]}
            >
              <Text
                style={[
                  bodyFontStyle(13, active),
                  { color: active ? theme.onBrand : theme.textSecondary },
                ]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {error ? (
        <Text
          style={[bodyFontStyle(13), styles.note, { color: theme.danger }]}
        >
          {error}
        </Text>
      ) : null}
      {statusNote ? (
        <Text
          style={[bodyFontStyle(13), styles.note, { color: theme.success }]}
        >
          {statusNote}
        </Text>
      ) : null}

      {activePane}

      <Modal
        visible={Boolean(menuFriend) && !locked}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuFriend(null)}
      >
        <View style={styles.sheetBackdrop}>
          {/* Beside the sheet, not around it: a screen reader cannot reach buttons in a button. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close friend options"
            style={StyleSheet.absoluteFill}
            onPress={() => setMenuFriend(null)}
          />
          <View
            accessibilityViewIsModal
            style={[
              styles.sheet,
              {
                backgroundColor: theme.bgSecondary,
                borderColor: theme.border,
              },
            ]}
          >
            {menuFriend ? (
              <>
                <Text
                  style={[
                    bodyFontStyle(15, true),
                    styles.sheetTitle,
                    { color: theme.text },
                  ]}
                  numberOfLines={1}
                >
                  {menuFriend.displayName ?? menuFriend.username}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${menuFriend.username}`}
                  onPress={() => confirmRemove(menuFriend)}
                  style={styles.sheetRow}
                >
                  <Icon
                    name="user-minus"
                    size={18}
                    color={theme.textSecondary}
                  />
                  <Text
                    style={[
                      bodyFontStyle(15),
                      { color: theme.textSecondary },
                    ]}
                  >
                    Remove Friend
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Block ${menuFriend.username}`}
                  onPress={() => confirmBlock(menuFriend)}
                  style={styles.sheetRow}
                >
                  <Icon name="ban" size={18} color={theme.danger} />
                  <Text style={[bodyFontStyle(15), { color: theme.danger }]}>
                    Block User
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setMenuFriend(null)}
                  style={[
                    styles.sheetCancel,
                    { borderTopColor: theme.border },
                  ]}
                >
                  <Text
                    style={[bodyFontStyle(14, true), { color: theme.textMuted }]}
                  >
                    Cancel
                  </Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  chipsScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  chips: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
    alignItems: 'center',
  },
  chip: {
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
  },
  note: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm + 2,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowText: { flex: 1 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs + 2,
  },
  pillBtn: {
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs + 2,
  },
  moreBtn: {
    borderRadius: radii.sm,
    paddingHorizontal: spacing.xs + 2,
    paddingVertical: spacing.xs + 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  sheetTitle: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  sheetCancel: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: spacing.xs,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  addPane: {
    flex: 1,
  },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  input: {
    flex: 1,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 14,
  },
  sendBtn: {
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
  },
});
