import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DmSummary } from '../core/ConcordApi';
import { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { attachRealtimeBridge } from '../services/realtimeBridge';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useContentReportStore } from '../stores/contentReportStore';
import { type DMConversation, useDMStore } from '../stores/dmStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useProfileStore } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import { useServerStore } from '../stores/serverStore';
import { useUIStore } from '../stores/uiStore';
import { useUnreadStore } from '../stores/unreadStore';
import type { Channel } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import type { LocalSearchHit } from '../utils/localSearch';
import { AlertsTab } from './AlertsTab';
import { ChannelChatScreen } from './ChannelChatScreen';
import { Chat } from './Chat';
import { Avatar } from './components/Avatar';
import { ConnectionBanner } from './components/ConnectionBanner';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { Icon, type IconName } from './components/Icon';
import { GroupInfoSheet } from './GroupInfoSheet';
import { ContentReportModalHost } from './reporting/ContentReportModalHost';
import { MessagesTab, resolveConversationTitle } from './MessagesTab';
import {
  type ChannelSelectionResult,
  channelUnavailableReason,
  ServerDrawer,
} from './ServerDrawer';
import { ServersTab } from './ServersTab';
import { bodyFontStyle, displayFontStyle, useTheme } from './theme';
import { YouTab } from './YouTab';

const TABS = ['Messages', 'Servers', 'Alerts', 'You'] as const;
type Tab = (typeof TABS)[number];

function toDmSummary(conv: DMConversation, selfId: string | null): DmSummary {
  return {
    id: conv.id,
    title: resolveConversationTitle(conv, selfId),
    unreadCount: conv.unreadCount,
    lastActivity: conv.lastMessage?.createdAt ?? conv.createdAt,
  };
}

function tabIconName(tab: Tab): IconName {
  switch (tab) {
    case 'Messages':
      return 'message-square';
    case 'Servers':
      return 'folder';
    case 'Alerts':
      return 'bell';
    default:
      return 'users';
  }
}

function HomeTabBar({
  tab,
  totalUnread,
  bottomInset,
  serverBase,
  onSelect,
}: Readonly<{
  tab: Tab;
  totalUnread: number;
  bottomInset: number;
  serverBase?: string;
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
        const avatarBorder = active ? theme.accent : 'transparent';
        const tint = active ? theme.accent : theme.textMuted;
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
                imageUrl={profile?.avatarUrl}
                serverBase={serverBase}
                size={22}
                colorScheme={profile?.colorScheme}
                borderColor={avatarBorder}
              />
            ) : (
              <Icon name={tabIconName(t)} size={20} color={tint} />
            )}
            <Text style={[bodyFontStyle(12, active), { color: tint }]}>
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
  const [openChannel, setOpenChannel] = useState<{
    server: ServerWithRole;
    channel: Channel;
  } | null>(null);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [wsClient, setWsClient] = useState<MobileWebSocketClient | null>(null);
  const openDmInStoreRef = useRef(false);
  const navGenRef = useRef(0);
  const locked = useSecurityStore(s => s.locked);
  const [drawerServer, setDrawerServer] = useState<ServerWithRole | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const notice = useSession(s => s.notice);
  const connectionState = useUIStore(s => s.connectionState);
  const serverUnread = useUnreadStore(s => s.getTotalUnread());
  const conversations = useDMStore(s => s.conversations);
  const dmUnread = useMemo(
    () => conversations.reduce((sum, c) => sum + c.unreadCount, 0),
    [conversations],
  );
  const totalUnread = serverUnread + dmUnread;
  const selfId = stage.kind === 'signed_in' ? stage.userId : null;
  // Android draws edge to edge, so pad for the status and navigation bars ourselves.
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!api || typeof api.refreshReportingCapability !== 'function') {
      useContentReportStore.getState().setReportingSupported(false);
      return;
    }
    const controller = new AbortController();
    api
      .refreshReportingCapability(controller.signal)
      .then(supported => {
        if (!controller.signal.aborted) {
          useContentReportStore.getState().setReportingSupported(supported);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          useContentReportStore.getState().setReportingSupported(false);
        }
      });
    return () => controller.abort();
  }, [api]);

  useEffect(() => {
    if (!api || typeof api.getMe !== 'function') {
      return;
    }
    let live = true;
    api
      .getMe()
      .then(p => {
        if (live) useProfileStore.getState().setProfile(p);
      })
      .catch(() => {
        // Keep graceful fallback display when offline or mocked.
      });
    return () => {
      live = false;
    };
  }, [api]);

  useEffect(() => {
    if (!api || typeof api.wsTicket !== 'function' || !api.wsReconnect) {
      return;
    }
    const ws = new MobileWebSocketClient(api);
    setWsClient(ws);
    const detach = attachRealtimeBridge(ws, api);
    const prevRenew = api.onTokenRefreshed;
    const nextRenew = (accessToken: string, authGeneration: number) => {
      prevRenew?.(accessToken, authGeneration);
      ws.renewToken(accessToken, authGeneration);
    };
    api.onTokenRefreshed = nextRenew;
    ws.connect();
    return () => {
      if (api.onTokenRefreshed === nextRenew) {
        api.onTokenRefreshed = prevRenew;
      }
      detach();
      ws.disconnect();
      setWsClient(prev => (prev === ws ? null : prev));
    };
  }, [api]);

  useEffect(() => {
    if (locked) {
      setSearchOpen(false);
    }
  }, [locked]);

  const canSwipeDrawer =
    Boolean(drawerServer) && (tab === 'Servers' || Boolean(openChannel));
  const edgeResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_evt, g) =>
          canSwipeDrawer &&
          g.x0 <= 24 &&
          Math.abs(g.dx) > Math.abs(g.dy) * 1.5 &&
          g.dx > 12,
        onPanResponderRelease: (_evt, g) => {
          if (g.dx > 40) setDrawerOpen(true);
        },
      }),
    [canSwipeDrawer],
  );

  const openConversation = (conv: DMConversation) => {
    openDmInStoreRef.current = useDMStore
      .getState()
      .conversations.some(c => c.id === conv.id);
    useDMStore.getState().setActiveConversation(conv.id);
    setOpenDm(toDmSummary(conv, selfId));
  };

  const closeConversation = () => {
    openDmInStoreRef.current = false;
    setGroupInfoOpen(false);
    useDMStore.getState().setActiveConversation(null);
    setOpenDm(null);
  };

  useEffect(() => {
    if (!openDm) {
      openDmInStoreRef.current = false;
      return;
    }
    const present = conversations.some(c => c.id === openDm.id);
    if (present) {
      openDmInStoreRef.current = true;
      return;
    }
    if (openDmInStoreRef.current) {
      openDmInStoreRef.current = false;
      setGroupInfoOpen(false);
      useDMStore.getState().setActiveConversation(null);
      setOpenDm(null);
    }
  }, [openDm, conversations]);

  const liveConversation = openDm
    ? conversations.find(c => c.id === openDm.id)
    : undefined;

  if (openDm) {
    const summary = liveConversation
      ? toDmSummary(liveConversation, selfId)
      : openDm;
    return (
      <View style={styles.screen}>
        <Chat
          dm={summary}
          conversation={liveConversation}
          onBack={closeConversation}
          onOpenGroupInfo={() => setGroupInfoOpen(true)}
        />
        <GroupInfoSheet
          visible={groupInfoOpen}
          conversation={liveConversation ?? null}
          onClose={() => setGroupInfoOpen(false)}
          onLeftOrDeleted={closeConversation}
        />
        <ContentReportModalHost />
      </View>
    );
  }

  const handleSelectChannel = (channelId: string): ChannelSelectionResult => {
    if (!drawerServer) {
      return { ok: false, reason: 'No server selected.' };
    }
    const channel = useChannelStore
      .getState()
      .channelsByServer.get(drawerServer.id)
      ?.find(c => c.id === channelId);
    if (!channel) {
      return { ok: false, reason: 'That channel is no longer available.' };
    }
    const blocked = channelUnavailableReason(drawerServer, channel);
    if (blocked) {
      return { ok: false, reason: blocked };
    }
    closeConversation();
    setOpenChannel({ server: drawerServer, channel });
    return { ok: true };
  };

  const openChannelIfAllowed = async (
    server: ServerWithRole,
    channel: Channel,
  ) => {
    const gen = ++navGenRef.current;
    setDrawerServer(server);
    const perms = usePermissionStore.getState();
    if (
      !perms.serverPermissions.has(server.id) &&
      typeof api?.getServerPermissions === 'function'
    ) {
      try {
        const bits = await api.getServerPermissions(server.id);
        perms.setServerPermissions(server.id, bits);
      } catch {
        // Fall through to fail-closed drawer check below.
      }
    }
    if (
      !usePermissionStore.getState().channelPermissions.has(channel.id) &&
      typeof api?.getChannelPermissions === 'function'
    ) {
      try {
        const bits = await api.getChannelPermissions(channel.id);
        usePermissionStore
          .getState()
          .setChannelPermissions(channel.id, bits, server.id);
      } catch {
        // Fall through to fail-closed drawer check below.
      }
    }
    if (navGenRef.current !== gen) return;
    if (channelUnavailableReason(server, channel)) {
      setTab('Servers');
      setDrawerOpen(true);
      return;
    }
    closeConversation();
    setDrawerOpen(false);
    setOpenChannel({ server, channel });
  };

  const resolveChannelByScope = (
    scopeId: string,
  ): { server: ServerWithRole; channel: Channel } | null => {
    const servers = useServerStore.getState().servers;
    for (const [serverId, chs] of useChannelStore.getState().channelsByServer) {
      const ch = chs.find(c => c.id === scopeId);
      if (!ch) continue;
      const srv = servers.find(s => s.id === serverId);
      return srv ? { server: srv, channel: ch } : null;
    }
    return null;
  };

  const handleSelectSearchHit = (hit: LocalSearchHit) => {
    setSearchOpen(false);
    if (hit.kind === 'server') {
      setTab('Servers');
      setDrawerServer(hit.server);
      setDrawerOpen(true);
      return;
    }
    if (hit.kind === 'channel') {
      openChannelIfAllowed(hit.server, hit.channel).catch(() => {});
      return;
    }
    if (hit.kind === 'person') {
      const conv = useDMStore
        .getState()
        .conversations.find(c =>
          c.participants.some(p => p.userId === hit.userId),
        );
      if (conv) {
        openConversation(conv);
      } else {
        setTab('Messages');
      }
      return;
    }
    const dmConv = useDMStore
      .getState()
      .conversations.find(c => c.id === hit.scopeId);
    if (dmConv) {
      openConversation(dmConv);
      return;
    }
    const match = resolveChannelByScope(hit.scopeId);
    if (match) {
      openChannelIfAllowed(match.server, match.channel).catch(() => {});
    }
  };

  if (openChannel) {
    return (
      <View style={styles.screen} {...edgeResponder.panHandlers}>
        <ChannelChatScreen
          server={openChannel.server}
          channel={openChannel.channel}
          api={api}
          ws={wsClient}
          onBack={() => setOpenChannel(null)}
          onOpenDrawer={() => {
            setDrawerServer(openChannel.server);
            setDrawerOpen(true);
          }}
        />
        <ServerDrawer
          visible={drawerOpen}
          server={openChannel.server}
          ws={wsClient}
          onClose={() => setDrawerOpen(false)}
          onSelectChannel={handleSelectChannel}
        />
        <ContentReportModalHost />
      </View>
    );
  }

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
        onRetry={() => wsClient?.connect()}
      />
      <View style={styles.headerRow}>
        {tab === 'Servers' && drawerServer ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open server drawer"
            style={styles.hamburger}
            onPress={() => setDrawerOpen(true)}
          >
            <Icon name="menu" size={22} color={theme.textSecondary} />
          </Pressable>
        ) : null}
        <Text
          style={[displayFontStyle(23), styles.pane, { color: theme.text }]}
        >
          {tab}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Search"
          style={styles.searchBtn}
          onPress={() => setSearchOpen(true)}
        >
          <Icon name="search" size={20} color={theme.textSecondary} />
        </Pressable>
      </View>
      {notice ? (
        <Text style={[bodyFontStyle(13.5), styles.note, { color: theme.textMuted }]}>
          {notice}
        </Text>
      ) : null}
      <View style={styles.pane} {...edgeResponder.panHandlers}>
        {tab === 'Messages' ? (
          <MessagesTab onOpenConversation={openConversation} />
        ) : null}
        {tab === 'Servers' ? (
          <ServersTab
            onSelectServer={srv => {
              wsClient?.subscribeServer(srv.id);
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
        serverBase={api?.apiOrigin}
        onSelect={setTab}
      />
      <ServerDrawer
        visible={drawerOpen}
        server={drawerServer}
        ws={wsClient}
        onClose={() => setDrawerOpen(false)}
        onSelectChannel={handleSelectChannel}
      />
      <GlobalSearchModal
        visible={searchOpen && !locked}
        onClose={() => setSearchOpen(false)}
        onSelectHit={handleSelectSearchHit}
      />
      <ContentReportModalHost />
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
  channelHeaderBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  hamburger: {
    paddingRight: 4,
    paddingVertical: 2,
  },
  searchBtn: {
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  pane: { flex: 1 },
  note: { paddingHorizontal: 16, paddingBottom: 8 },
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
