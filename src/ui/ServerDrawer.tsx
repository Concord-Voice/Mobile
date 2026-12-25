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
import { useChannelStore } from '../stores/channelStore';
import { type ServerMember, useMemberStore } from '../stores/memberStore';
import type { Channel } from '../types/chat';
import type { ServerWithRole } from '../types/server';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

const DRAWER_WIDTH = 286;
const EMPTY_CHANNELS: Channel[] = [];
const EMPTY_MEMBERS: ServerMember[] = [];

export interface ServerDrawerProps {
  visible: boolean;
  server: ServerWithRole | null;
  onClose: () => void;
  onSelectChannel?: (channelId: string) => void;
}

function ChannelList({
  channels,
  onSelect,
}: Readonly<{
  channels: Channel[];
  onSelect: (channelId: string) => void;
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
          style={styles.row}
          onPress={() => onSelect(item.id)}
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
  const [tab, setTab] = useState<'channels' | 'members'>('channels');
  const translateX = useRef(new Animated.Value(-DRAWER_WIDTH)).current;
  const channels = useChannelStore(s =>
    server ? s.channelsByServer.get(server.id) ?? EMPTY_CHANNELS : EMPTY_CHANNELS,
  );
  const members = useMemberStore(s =>
    server ? s.membersByServer.get(server.id) ?? EMPTY_MEMBERS : EMPTY_MEMBERS,
  );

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

        {tab === 'channels' ? (
          <ChannelList
            channels={channels}
            onSelect={channelId => {
              onSelectChannel?.(channelId);
              onClose();
            }}
          />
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
  },
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 11,
  },
  tabBtnActive: {
    borderBottomWidth: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radii.sm,
  },
  flex: { flex: 1 },
});
