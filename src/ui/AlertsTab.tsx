/**
 * Alerts / Notifications tab with filter chips, live pending friend requests
 * with quick Accept/Decline actions, unread DM summary, and distinct
 * loading, error, and genuinely-empty states.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  acceptFriendRequest,
  declineFriendRequest,
  hydrateFriends,
} from '../services/friendService';
import { describeError, useSession } from '../state/session';
import { useDMStore } from '../stores/dmStore';
import { type FriendRequest, useFriendStore } from '../stores/friendStore';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { SkeletonList } from './components/SkeletonList';
import { resolveConversationTitle } from './MessagesTab';
import { bodyFontStyle, radii, spacing, useTheme } from './theme';

const FILTERS = ['All', 'Mentions', 'Unread'] as const;
type AlertFilter = (typeof FILTERS)[number];

type AlertItem =
  | {
      kind: 'friend_request';
      id: string;
      request: FriendRequest;
    }
  | {
      kind: 'unread_dm';
      id: string;
      title: string;
      count: number;
    };

function FriendRequestRow({
  request,
  busy,
  onAccept,
  onDecline,
}: Readonly<{
  request: FriendRequest;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}>) {
  const theme = useTheme();
  const displayName = request.fromDisplayName ?? request.fromUsername;
  return (
    <View
      style={[
        styles.row,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Avatar name={displayName} size={36} imageUrl={request.fromAvatarUrl} />
      <View style={styles.rowBody}>
        <Text
          numberOfLines={1}
          style={[bodyFontStyle(14.5, true), { color: theme.text }]}
        >
          {displayName}
        </Text>
        <Text
          numberOfLines={1}
          style={[bodyFontStyle(12.5), { color: theme.textMuted }]}
        >
          Sent you a friend request
        </Text>
      </View>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Accept ${request.fromUsername}`}
          disabled={busy}
          style={[styles.acceptBtn, { backgroundColor: theme.accent }]}
          onPress={onAccept}
        >
          <Text style={[bodyFontStyle(12.5, true), { color: theme.onAccent }]}>
            Accept
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Decline ${request.fromUsername}`}
          disabled={busy}
          style={[
            styles.declineBtn,
            { backgroundColor: theme.bgTertiary, borderColor: theme.border },
          ]}
          onPress={onDecline}
        >
          <Text style={[bodyFontStyle(12.5, true), { color: theme.textSecondary }]}>
            Decline
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function UnreadDmRow({
  title,
  count,
}: Readonly<{ title: string; count: number }>) {
  const theme = useTheme();
  const noun = count === 1 ? 'unread message' : 'unread messages';
  return (
    <View
      style={[
        styles.row,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Avatar name={title} size={36} />
      <View style={styles.rowBody}>
        <Text
          numberOfLines={1}
          style={[bodyFontStyle(14.5, true), { color: theme.text }]}
        >
          {title}
        </Text>
        <Text style={[bodyFontStyle(12.5), { color: theme.textMuted }]}>
          {count} {noun}
        </Text>
      </View>
    </View>
  );
}

export function AlertsTab() {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const selfId = stage.kind === 'signed_in' ? stage.userId : null;
  const incomingRequests = useFriendStore(s => s.incomingRequests);
  const conversations = useDMStore(s => s.conversations);
  const [filter, setFilter] = useState<AlertFilter>('All');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAlerts = useCallback(() => {
    if (
      !api ||
      typeof api.listFriends !== 'function' ||
      typeof api.listFriendRequests !== 'function'
    ) {
      return;
    }
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError(null);
    const execute = async () => {
      try {
        await hydrateFriends(api);
      } catch (err) {
        if (mountedRef.current && loadGenRef.current === gen) {
          setError(describeError(err));
        }
      } finally {
        if (mountedRef.current && loadGenRef.current === gen) {
          setLoading(false);
        }
      }
    };
    execute().catch(() => {});
  }, [api]);

  useEffect(() => {
    loadAlerts();
  }, [loadAlerts]);

  const runAction = (requestId: string, fn: () => Promise<unknown>): void => {
    if (busyId) {
      return;
    }
    setBusyId(requestId);
    setError(null);
    const execute = async () => {
      try {
        await fn();
      } catch (err) {
        if (mountedRef.current) {
          setError(describeError(err));
        }
      } finally {
        if (mountedRef.current) {
          setBusyId(null);
        }
      }
    };
    execute().catch(() => {});
  };

  const unreadDmItems: AlertItem[] = conversations
    .filter(c => c.unreadCount > 0)
    .map(c => ({
      kind: 'unread_dm' as const,
      id: `dm:${c.id}`,
      title: resolveConversationTitle(c, selfId),
      count: c.unreadCount,
    }));

  const requestItems: AlertItem[] = incomingRequests.map(req => ({
    kind: 'friend_request' as const,
    id: `req:${req.id}`,
    request: req,
  }));

  const visibleItems: AlertItem[] = (() => {
    if (filter === 'Mentions') {
      return [];
    }
    return [...requestItems, ...unreadDmItems];
  })();

  const renderContent = () => {
    if (loading && visibleItems.length === 0) {
      return <SkeletonList rows={4} />;
    }
    if (error && visibleItems.length === 0) {
      return (
        <View style={styles.errorWrap}>
          <EmptyState title="Couldn't load alerts" body={error} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading alerts"
            style={[styles.retryBtn, { backgroundColor: theme.accent }]}
            onPress={loadAlerts}
          >
            <Text style={[bodyFontStyle(14, true), { color: theme.onAccent }]}>
              Retry
            </Text>
          </Pressable>
        </View>
      );
    }
    if (visibleItems.length === 0) {
      const body =
        filter === 'All'
          ? 'Mentions, replies, and friend requests will appear here.'
          : `No ${filter.toLowerCase()} notifications right now.`;
      return <EmptyState title="You're all caught up" body={body} />;
    }
    return (
      <FlatList
        data={visibleItems}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) =>
          item.kind === 'friend_request' ? (
            <FriendRequestRow
              request={item.request}
              busy={busyId !== null}
              onAccept={() => {
                if (!api) return;
                runAction(item.request.id, () =>
                  acceptFriendRequest(api, item.request.id),
                );
              }}
              onDecline={() => {
                if (!api) return;
                runAction(item.request.id, () =>
                  declineFriendRequest(api, item.request.id),
                );
              }}
            />
          ) : (
            <UnreadDmRow title={item.title} count={item.count} />
          )
        }
      />
    );
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {FILTERS.map(f => {
          const active = f === filter;
          const badgeCount =
            f === 'All' || f === 'Unread'
              ? requestItems.length + unreadDmItems.length
              : 0;
          const label = badgeCount > 0 ? `${f} (${badgeCount})` : f;
          return (
            <Pressable
              key={f}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? theme.bgActive : theme.bgSecondary,
                  borderColor: active ? theme.accent : theme.border,
                },
              ]}
              onPress={() => setFilter(f)}
            >
              <Text
                style={[
                  bodyFontStyle(13, active),
                  { color: active ? theme.text : theme.textMuted },
                ]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {error && visibleItems.length > 0 ? (
        <View style={styles.inlineError}>
          <Text
            accessibilityRole="alert"
            style={[
              bodyFontStyle(13),
              styles.inlineErrorText,
              { color: theme.danger },
            ]}
          >
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading alerts"
            style={[styles.inlineRetryBtn, { borderColor: theme.border }]}
            onPress={loadAlerts}
          >
            <Text style={[bodyFontStyle(12, true), { color: theme.text }]}>
              Retry
            </Text>
          </Pressable>
        </View>
      ) : null}
      {renderContent()}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  chips: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  listContent: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.lg,
    gap: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  rowBody: { flex: 1, gap: 2 },
  actions: { flexDirection: 'row', gap: 6 },
  acceptBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.sm,
  },
  declineBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.sm,
    borderWidth: 1,
  },
  errorWrap: {
    alignItems: 'center',
    gap: 8,
  },
  retryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: radii.md,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 6,
  },
  inlineErrorText: {
    flex: 1,
  },
  inlineRetryBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.sm,
    borderWidth: 1,
  },
});
