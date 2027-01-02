/**
 * Prototype partial server drawer with Channels & Members tabs.
 * Triggered by header hamburger button (primary accessible trigger) or 24px
 * left-edge swipe gesture on the Home shell, honoring Reduce Motion.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { hydrateServerDrawerData } from '../services/channelService';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useContentReportStore } from '../stores/contentReportStore';
import { type ServerMember, useMemberStore } from '../stores/memberStore';
import { usePermissionStore } from '../stores/permissionStore';
import { useUIStore } from '../stores/uiStore';
import type { PresenceStatus } from '../types/auth';
import type { Channel } from '../types/chat';
import type { MemberRoleInfo, ServerWithRole } from '../types/server';
import { READ_MESSAGE_HISTORY, VIEW_TEXT_CHANNELS } from '../utils/permissions';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { Icon } from './components/Icon';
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
  ws?: MobileWebSocketClient | null;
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
  const visible = useMemo(
    () => channels.filter(c => !c.linked_voice_channel_id),
    [channels],
  );
  if (visible.length === 0) {
    return (
      <EmptyState
        title="No channels"
        body="Channels for this server will appear here."
      />
    );
  }
  return (
    <FlatList
      data={visible}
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
          <Icon
            name={item.type === 'voice' ? 'volume-2' : 'hash'}
            size={16}
            color={theme.textMuted}
          />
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

const SAFE_HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function isSafeHexColor(value: string | undefined): value is string {
  return Boolean(value && SAFE_HEX_COLOR.test(value));
}

function getHighestRole(roles: readonly MemberRoleInfo[]): MemberRoleInfo | null {
  let highest: MemberRoleInfo | null = null;
  for (const role of roles) {
    if (!highest || role.position > highest.position) {
      highest = role;
    }
  }
  return highest;
}

function presenceRank(status: ServerMember['status']): number {
  if (status === 'online') return 0;
  if (status === 'dnd') return 1;
  return 2;
}

export function sortMembersByPresence(
  members: readonly ServerMember[],
): ServerMember[] {
  return [...members].sort((a, b) => {
    const rankDiff = presenceRank(a.status) - presenceRank(b.status);
    if (rankDiff !== 0) return rankDiff;
    const nameA = a.displayName ?? a.username;
    const nameB = b.displayName ?? b.username;
    return nameA.localeCompare(nameB);
  });
}

function MemberList({
  members,
  serverBase,
  selfId,
  selfStatus,
}: Readonly<{
  members: ServerMember[];
  serverBase?: string;
  selfId?: string | null;
  selfStatus?: PresenceStatus;
}>) {
  const theme = useTheme();
  const effectiveMembers = useMemo(
    () =>
      members.map(m => {
        if (selfId && m.userId === selfId && selfStatus) {
          return {
            ...m,
            status: selfStatus === 'invisible' ? 'offline' : selfStatus,
          };
        }
        return m;
      }),
    [members, selfId, selfStatus],
  );
  const sorted = useMemo(
    () => sortMembersByPresence(effectiveMembers),
    [effectiveMembers],
  );
  if (sorted.length === 0) {
    return (
      <EmptyState
        title="No members loaded"
        body="Server members appear here once connected."
      />
    );
  }
  return (
    <FlatList
      data={sorted}
      keyExtractor={m => m.userId}
      renderItem={({ item }) => {
        const topRole = getHighestRole(item.roles);
        const safeRoleColor = isSafeHexColor(topRole?.role_color)
          ? topRole?.role_color
          : undefined;
        const roleColor = safeRoleColor ?? theme.textMuted;
        const nameColor = safeRoleColor ?? theme.text;
        return (
          <View style={styles.row}>
            <Avatar
              name={item.displayName ?? item.username}
              size={32}
              imageUrl={item.avatarUrl}
              serverBase={serverBase}
              colorScheme={item.colorScheme}
              status={item.status}
            />
            <Text
              numberOfLines={1}
              style={[bodyFontStyle(14.5), styles.flex, { color: nameColor }]}
            >
              {item.displayName ?? item.username}
            </Text>
            {topRole ? (
              <View
                style={[
                  styles.roleBadge,
                  {
                    borderColor: roleColor,
                    backgroundColor: theme.bgTertiary,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[bodyFontStyle(10.5, true), { color: roleColor }]}
                >
                  {topRole.role_name}
                </Text>
              </View>
            ) : null}
          </View>
        );
      }}
    />
  );
}

export function ServerDrawer({
  visible,
  server,
  ws,
  onClose,
  onSelectChannel,
}: Readonly<ServerDrawerProps>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const stage = useSession(s => s.stage);
  const contentReportingSupported = useContentReportStore(
    s => s.contentReportingSupported,
  );
  const selfStatus = useUIStore(s => s.presenceStatus);
  const selfId = stage.kind === 'signed_in' ? stage.userId : null;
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
    if (!visible || !serverId) {
      return;
    }
    ws?.subscribeServer(serverId);
    if (api) {
      hydrateServerDrawerData(api, serverId).catch(() => {});
    }
  }, [visible, serverId, api, ws]);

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
    if (channel.type === 'voice') {
      setChannelNotice('Voice channels are not available on mobile yet.');
      return;
    }
    if (permsLoading && !hasServerPerms) {
      setChannelNotice('Loading permissions for this server…');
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
          <Avatar
            name={server.name}
            imageUrl={server.icon_url}
            serverBase={api?.apiOrigin}
            size={36}
          />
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
            <Icon name="x" size={18} color={theme.textMuted} />
          </Pressable>
        </View>
        {contentReportingSupported ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Report server"
            style={[
              styles.reportRow,
              { borderBottomColor: theme.border },
            ]}
            onPress={() => {
              onClose();
              useContentReportStore.getState().openReport(api, {
                contextType: 'server',
                contextId: server.id,
                label: server.name,
              });
            }}
          >
            <Text style={[bodyFontStyle(13.5, true), { color: theme.danger }]}>
              Report server
            </Text>
          </Pressable>
        ) : null}

        <View style={[styles.tabBar, { borderBottomColor: theme.border }]}>
          {(['channels', 'members'] as const).map(t => {
            const active = t === tab;
            const label = t === 'channels' ? 'Channels' : 'Members';
            return (
              <Pressable
                key={t}
                accessibilityRole="tab"
                accessibilityLabel={label}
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
                  {label}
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
          <MemberList
            members={members}
            serverBase={api?.apiOrigin}
            selfId={selfId}
            selfStatus={selfStatus}
          />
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
  reportRow: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 16,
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
  roleBadge: {
    maxWidth: 96,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.sm,
    borderWidth: 1,
  },
  flex: { flex: 1 },
});
