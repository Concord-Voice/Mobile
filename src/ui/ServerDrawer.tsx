/**
 * Prototype partial server drawer with Channels & Members tabs.
 * Triggered by header hamburger button (primary accessible trigger) or 24px
 * left-edge swipe gesture on the Home shell, honoring Reduce Motion.
 */
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { type ServerMember, useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import type { Channel } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { READ_MESSAGE_HISTORY, VIEW_TEXT_CHANNELS } from '../utils/permissions';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

const DRAWER_WIDTH = 286;
const EMPTY_CHANNELS: Channel[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

export type ChannelSelectionResult =
  | { ok: true }
  | { ok: false; reason: string };

export interface ServerDrawerProps {
  visible: boolean;
  server: ServerWithRole | null;
  onClose: () => void;
  onSelectChannel?: (channelId: string) => ChannelSelectionResult | void;
}

export function channelUnavailableReason(
  server: ServerWithRole,
  channel: Channel,
): string | null {
  if (channel.type === 'voice') {
    return 'Voice channels are not available on mobile yet.';
  }
  const perms = usePermissionStore.getState();
  const hasKnownPerms =
    perms.serverPermissions.has(server.id) ||
    perms.channelPermissions.has(channel.id);
  if (!hasKnownPerms) {
    return "Permissions for this server haven't loaded yet.";
  }
  const canView = perms.hasChannelPermission(
    server.id,
    channel.id,
    VIEW_TEXT_CHANNELS,
  );
  const canRead = perms.hasChannelPermission(
    server.id,
    channel.id,
    READ_MESSAGE_HISTORY,
  );
  if (!canView || !canRead) {
    return `You don't have permission to view #${channel.name}.`;
  }
  return null;
}

function ChannelList({
  channels,
  onSelect,
}: Readonly<{
  channels: Channel[];
  onSelect: (channel: Channel) => void;
}>) {
  const theme = useTheme();
  if (channels.length === 0) {
    return (
      <EmptyState
        title="No channels"
        body="Channels for this server will appear here."
      />
    );
  }
  return (
    <FlatList
      data={channels}
      keyExtractor={c => c.id}
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            item.type === 'voice'
              ? `Voice channel ${item.name}`
              : `Text channel ${item.name}`
          }
          style={styles.row}
          onPress={() => onSelect(item)}
        >
          <Text style={[bodyFontStyle(16), { color: theme.textMuted }]}>
            {item.type === 'voice' ? '🔊' : '#'}
          </Text>
          <Text
            numberOfLines={1}
            style={[bodyFontStyle(14.5), styles.flex, { color: theme.text }]}
          >
            {item.name}
          </Text>
        </Pressable>
      )}
    />
  );
}

function MemberList({ members }: Readonly<{ members: ServerMember[] }>) {
  const theme = useTheme();
  if (members.length === 0) {
    return (
      <EmptyState
        title="No members loaded"
        body="Server members appear here once connected."
      />
    );
  }
  return (
    <FlatList
      data={members}
      keyExtractor={m => m.userId}
      renderItem={({ item }) => (
        <View style={styles.row}>
          <Avatar
            name={item.displayName ?? item.username}
            size={32}
            colorScheme={item.colorScheme}
            status={item.status}
          />
          <Text
            numberOfLines={1}
            style={[bodyFontStyle(14.5), styles.flex, { color: theme.text }]}
          >
            {item.displayName ?? item.username}
          </Text>
        </View>
      )}
    />
  );
}

export function ServerDrawer({
  visible,
  server,
  onClose,
  onSelectChannel,
}: Readonly<ServerDrawerProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const [tab, setTab] = useState<'channels' | 'members'>('channels');
  const [channelNotice, setChannelNotice] = useState<string | null>(null);
  const [permsLoading, setPermsLoading] = useState(false);
  const loadGenRef = useRef(0);
  const channelCheckGenRef = useRef(0);
  const mountedRef = useRef(true);
  const translateX = useRef(new Animated.Value(-DRAWER_WIDTH)).current;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      channelCheckGenRef.current += 1;
    };
  }, []);
  const serverId = server?.id ?? null;
  const hasServerPerms = usePermissionStore(s =>
    serverId ? s.serverPermissions.has(serverId) : false,
  );
  const channels = useChannelStore(s =>
    server ? s.channelsByServer.get(server.id) ?? EMPTY_CHANNELS : EMPTY_CHANNELS,
  );
  const members = useMemberStore(s =>
    server ? s.membersByServer.get(server.id) ?? EMPTY_MEMBERS : EMPTY_MEMBERS,
  );

  useEffect(() => {
    channelCheckGenRef.current += 1;
    setChannelNotice(null);
  }, [visible, serverId, tab]);

  useEffect(() => {
    if (
      !visible ||
      !serverId ||
      hasServerPerms ||
      typeof api?.getServerPermissions !== 'function'
    ) {
      setPermsLoading(false);
      return;
    }
    let active = true;
    const gen = ++loadGenRef.current;
    setPermsLoading(true);
    const execute = async () => {
      try {
        const bits = await api.getServerPermissions(serverId);
        if (active && loadGenRef.current === gen) {
          usePermissionStore.getState().setServerPermissions(serverId, bits);
        }
      } catch {
        if (active && loadGenRef.current === gen) {
          setChannelNotice("Couldn't load permissions for this server.");
        }
      } finally {
        if (active && loadGenRef.current === gen) {
          setPermsLoading(false);
        }
      }
    };
    execute().catch(() => {});
    return () => {
      active = false;
    };
  }, [visible, serverId, api, hasServerPerms]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    let anim: Animated.CompositeAnimation | null = null;
    AccessibilityInfo.isReduceMotionEnabled()
      .then(reduced => {
        if (!active) return;
        if (reduced) {
          translateX.setValue(0);
        } else {
          translateX.setValue(-DRAWER_WIDTH);
          anim = Animated.timing(translateX, {
            toValue: 0,
            duration: 200,
            useNativeDriver: true,
          });
          anim.start();
        }
      })
      .catch(() => {
        if (active) translateX.setValue(0);
      });
    return () => {
      active = false;
      anim?.stop();
    };
  }, [visible, translateX]);

  if (!visible || !server) return null;

  const commitChannelOpen = (channel: Channel) => {
    const blocked = channelUnavailableReason(server, channel);
    if (blocked) {
      setChannelNotice(blocked);
      return;
    }
    if (!onSelectChannel) {
      setChannelNotice(`Unable to open #${channel.name} right now.`);
      return;
    }
    const result = onSelectChannel(channel.id);
    if (result && !result.ok) {
      setChannelNotice(result.reason);
      return;
    }
    setChannelNotice(null);
    onClose();
  };

  const handleSelectChannel = (channel: Channel) => {
    if (permsLoading && !hasServerPerms) {
      setChannelNotice('Loading permissions for this server…');
      return;
    }
    const blocked = channelUnavailableReason(server, channel);
    if (blocked) {
      setChannelNotice(blocked);
      return;
    }
    const hasChannelPerms = usePermissionStore
      .getState()
      .channelPermissions.has(channel.id);
    if (
      !hasChannelPerms &&
      typeof api?.getChannelPermissions === 'function'
    ) {
      const checkGen = ++channelCheckGenRef.current;
      const execute = async () => {
        try {
          const bits = await api.getChannelPermissions(channel.id);
          if (mountedRef.current && channelCheckGenRef.current === checkGen) {
            usePermissionStore
              .getState()
              .setChannelPermissions(channel.id, bits, server.id);
            commitChannelOpen(channel);
          }
        } catch {
          if (mountedRef.current && channelCheckGenRef.current === checkGen) {
            setChannelNotice(`Couldn't load permissions for #${channel.name}.`);
          }
        }
      };
      execute().catch(() => {});
      return;
    }
    commitChannelOpen(channel);
  };

  return (
    <View style={styles.overlay}>
      <Animated.View
        accessibilityRole="menu"
        accessibilityLabel={`${server.name} drawer`}
        style={[
          styles.panel,
          {
            backgroundColor: theme.bgSecondary,
            borderRightColor: theme.border,
            transform: [{ translateX }],
          },
        ]}
      >
        <View style={[styles.header, { borderBottomColor: theme.border }]}>
          <Avatar name={server.name} size={36} square />
          <Text
            numberOfLines={1}
            style={[displayFontStyle(17), styles.flex, { color: theme.text }]}
          >
            {server.name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close drawer"
            onPress={onClose}
          >
            <Text style={[bodyFontStyle(18), { color: theme.textMuted }]}>
              ×
            </Text>
          </Pressable>
        </View>

        <View style={[styles.tabBar, { borderBottomColor: theme.border }]}>
          {(['channels', 'members'] as const).map(t => {
            const active = t === tab;
            return (
              <Pressable
                key={t}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[
                  styles.tabBtn,
                  active && [
                    styles.tabBtnActive,
                    { borderBottomColor: theme.accent },
                  ],
                ]}
                onPress={() => setTab(t)}
              >
                <Text
                  style={[
                    bodyFontStyle(13.5, active),
                    { color: active ? theme.text : theme.textMuted },
                  ]}
                >
                  {t === 'channels' ? 'Channels' : 'Members'}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {channelNotice ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.noticeBox,
              {
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          >
            <Text style={[bodyFontStyle(13), { color: theme.danger }]}>
              {channelNotice}
            </Text>
          </View>
        ) : null}

        {tab === 'channels' ? (
          <ChannelList channels={channels} onSelect={handleSelectChannel} />
        ) : (
          <MemberList members={members} />
        )}
      </Animated.View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss server drawer"
        style={styles.scrim}
        onPress={onClose}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 60,
    flexDirection: 'row',
  },
  panel: {
    width: DRAWER_WIDTH,
    height: '100%',
    borderRightWidth: 1,
    paddingTop: 48,
  },
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
  },
  tabBtnActive: {
    borderBottomWidth: 2,
  },
  noticeBox: {
    marginHorizontal: 12,
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  flex: { flex: 1 },
});
