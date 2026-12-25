import { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DmSummary } from '../core/ConcordApi';
import { describeError, useSession } from '../state/session';
import { useProfileStore } from '../stores/profileStore';
import { useUIStore } from '../stores/uiStore';
import { useUnreadStore } from '../stores/unreadStore';
import type { ServerWithRole } from '../types/server';
import { AlertsTab } from './AlertsTab';
import { Chat } from './Chat';
import { Avatar } from './components/Avatar';
import { ConnectionBanner } from './components/ConnectionBanner';
import { EmptyState } from './components/EmptyState';
import { SkeletonList } from './components/SkeletonList';
import { ServerDrawer } from './ServerDrawer';
import { ServersTab } from './ServersTab';
import { bodyFontStyle, displayFontStyle, useTheme } from './theme';
import { YouTab } from './YouTab';

const TABS = ['Messages', 'Servers', 'Alerts', 'You'] as const;
type Tab = (typeof TABS)[number];

function Messages({ onOpen }: Readonly<{ onOpen: (dm: DmSummary) => void }>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const [dms, setDms] = useState<DmSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api
      ?.conversations()
      .then(list => live && setDms(list))
      .catch(e => live && setError(describeError(e)));
    return () => {
      live = false;
    };
  }, [api]);

  if (error) {
    return <EmptyState title="Couldn't load messages" body={error} />;
  }
  if (!dms) {
    return <SkeletonList rows={6} />;
  }
  if (dms.length === 0) {
    return (
      <EmptyState
        title="No conversations yet"
        body="Start a direct message to chat with end-to-end encryption."
      />
    );
  }

  return (
    <FlatList
      data={dms}
      keyExtractor={d => d.id}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          style={[styles.row, { borderBottomColor: theme.border }]}
          onPress={() => onOpen(item)}
        >
          <Avatar name={item.title} size={42} />
          <Text
            style={[bodyFontStyle(16, item.unreadCount > 0), styles.rowTitle, { color: theme.text }]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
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
      )}
    />
  );
}

function HomeTabBar({
  tab,
  totalUnread,
  bottomInset,
  onSelect,
}: Readonly<{
  tab: Tab;
  totalUnread: number;
  bottomInset: number;
  onSelect: (t: Tab) => void;
}>) {
  const theme = useTheme();
  const profile = useProfileStore(s => s.profile);
  return (
    <View
      style={[
        styles.tabs,
        {
          paddingBottom: bottomInset,
          borderTopColor: theme.border,
          backgroundColor: theme.bgSecondary,
        },
      ]}
      accessibilityRole="tablist"
    >
      {TABS.map(t => {
        const active = t === tab;
        return (
          <Pressable
            key={t}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={styles.tab}
            onPress={() => onSelect(t)}
          >
            {t === 'You' ? (
              <Avatar
                name={profile?.displayName ?? profile?.username ?? 'You'}
                size={22}
                colorScheme={profile?.colorScheme}
                borderColor={active ? theme.accent : 'transparent'}
              />
            ) : null}
            <Text
              style={[
                bodyFontStyle(12, active),
                { color: active ? theme.accent : theme.textMuted },
              ]}
            >
              {t}
            </Text>
            {t === 'Messages' && totalUnread > 0 ? (
              <View
                style={[styles.tabBadge, { backgroundColor: theme.danger }]}
              >
                <Text style={styles.tabBadgeText}>{totalUnread}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function Home() {
  const theme = useTheme();
  const [tab, setTab] = useState<Tab>('Messages');
  const [openDm, setOpenDm] = useState<DmSummary | null>(null);
  const [drawerServer, setDrawerServer] = useState<ServerWithRole | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const notice = useSession(s => s.notice);
  const connectionState = useUIStore(s => s.connectionState);
  const setConnectionState = useUIStore(s => s.setConnectionState);
  const totalUnread = useUnreadStore(s => s.getTotalUnread());
  // Android draws edge to edge, so pad for the status and navigation bars ourselves.
  const insets = useSafeAreaInsets();

  const edgeResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, g) =>
          Boolean(drawerServer) &&
          g.x0 <= 24 &&
          Math.abs(g.dx) > Math.abs(g.dy) * 1.5 &&
          g.dx > 12,
        onPanResponderRelease: (_evt, g) => {
          if (g.dx > 40) setDrawerOpen(true);
        },
      }),
    [drawerServer],
  );

  if (openDm) return <Chat dm={openDm} onBack={() => setOpenDm(null)} />;

  return (
    <View
      style={[
        styles.screen,
        { backgroundColor: theme.bgPrimary, paddingTop: insets.top },
      ]}
    >
      {/* Ambient E2EE hairline (prototype parity) */}
      <View
        style={[
          styles.hairline,
          { backgroundColor: theme.accent },
        ]}
      />
      <ConnectionBanner
        state={connectionState}
        onRetry={() => setConnectionState('reconnecting')}
      />
      <View style={styles.headerRow}>
        {drawerServer ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open server drawer"
            style={styles.hamburger}
            onPress={() => setDrawerOpen(true)}
          >
            <Text style={[bodyFontStyle(20), { color: theme.textSecondary }]}>
              ≡
            </Text>
          </Pressable>
        ) : null}
        <Text style={[displayFontStyle(23), { color: theme.text }]}>
          {tab}
        </Text>
      </View>
      {notice ? (
        <Text style={[bodyFontStyle(13.5), styles.note, { color: theme.textMuted }]}>
          {notice}
        </Text>
      ) : null}
      <View style={styles.pane} {...edgeResponder.panHandlers}>
        {tab === 'Messages' ? <Messages onOpen={setOpenDm} /> : null}
        {tab === 'Servers' ? (
          <ServersTab
            onSelectServer={srv => {
              setDrawerServer(srv);
              setDrawerOpen(true);
            }}
          />
        ) : null}
        {tab === 'Alerts' ? <AlertsTab /> : null}
        {tab === 'You' ? <YouTab /> : null}
      </View>
      <HomeTabBar
        tab={tab}
        totalUnread={totalUnread}
        bottomInset={insets.bottom}
        onSelect={setTab}
      />
      <ServerDrawer
        visible={drawerOpen}
        server={drawerServer}
        onClose={() => setDrawerOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  hairline: { height: 1, width: '100%', opacity: 0.35 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 8,
  },
  hamburger: {
    paddingRight: 4,
    paddingVertical: 2,
  },
  pane: { flex: 1 },
  note: { paddingHorizontal: 16, paddingBottom: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowTitle: { flex: 1 },
  badge: {
    borderRadius: 10,
    overflow: 'hidden',
    paddingHorizontal: 7,
    paddingVertical: 2,
    fontSize: 12,
    fontWeight: '700',
  },
  tabs: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    gap: 3,
    position: 'relative',
  },
  tabBadge: {
    position: 'absolute',
    top: 4,
    right: 18,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadgeText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '800',
  },
});
