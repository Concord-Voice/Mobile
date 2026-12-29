/**
 * Prototype Servers tab: collapsible folders with 2x2 preview grid and
 * standalone server cards.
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
import { extractInviteCode } from '../core/ConcordApi';
import { describeError, useSession } from '../state/session';
import { useSecurityStore } from '../stores/securityStore';
import { type ServerFolder, useServerStore } from '../stores/serverStore';
import { useUIStore } from '../stores/uiStore';
import type { ServerWithRole } from '../types/server';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { Icon } from './components/Icon';
import { SkeletonList } from './components/SkeletonList';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from './theme';

function FolderCard({
  folder,
  members,
  expanded,
  serverBase,
  onToggle,
  onSelectServer,
}: Readonly<{
  folder: ServerFolder;
  members: ServerWithRole[];
  expanded: boolean;
  serverBase?: string;
  onToggle: () => void;
  onSelectServer: (server: ServerWithRole) => void;
}>) {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.folderCard,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        style={styles.folderHeader}
        onPress={onToggle}
      >
        <View style={[styles.folderGrid, { backgroundColor: theme.bgPrimary }]}>
          {members.slice(0, 4).map(m => (
            <Avatar
              key={m.id}
              name={m.name}
              imageUrl={m.icon_url}
              serverBase={serverBase}
              size={18}
              square
            />
          ))}
        </View>
        <View style={styles.meta}>
          <Text style={[displayFontStyle(16), { color: theme.text }]}>
            {folder.name}
          </Text>
          <Text style={[bodyFontStyle(12.5), { color: theme.textMuted }]}>
            {members.length} {members.length === 1 ? 'server' : 'servers'}
          </Text>
        </View>
        <Icon
          name={expanded ? 'chevron-down' : 'chevron-right'}
          size={18}
          color={theme.textMuted}
        />
      </Pressable>
      {expanded ? (
        <View style={styles.folderChildren}>
          {members.map(srv => (
            <Pressable
              key={srv.id}
              accessibilityRole="button"
              style={styles.serverRow}
              onPress={() => onSelectServer(srv)}
            >
              <Avatar
                name={srv.name}
                imageUrl={srv.icon_url}
                serverBase={serverBase}
                size={36}
                square
              />
              <Text
                numberOfLines={1}
                style={[
                  displayFontStyle(15),
                  styles.flex,
                  { color: theme.text },
                ]}
              >
                {srv.name}
              </Text>
              <Icon name="chevron-right" size={16} color={theme.textMuted} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function ServerCard({
  server,
  serverBase,
  onSelectServer,
}: Readonly<{
  server: ServerWithRole;
  serverBase?: string;
  onSelectServer: (server: ServerWithRole) => void;
}>) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      style={[
        styles.serverCard,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
      onPress={() => onSelectServer(server)}
    >
      <Avatar
        name={server.name}
        imageUrl={server.icon_url}
        serverBase={serverBase}
        size={42}
        square
      />
      <View style={styles.meta}>
        <Text
          numberOfLines={1}
          style={[displayFontStyle(16), { color: theme.text }]}
        >
          {server.name}
        </Text>
        <Text style={[bodyFontStyle(12.5), { color: theme.textMuted }]}>
          {server.role}
        </Text>
      </View>
      <Icon name="chevron-right" size={18} color={theme.textMuted} />
    </Pressable>
  );
}

function JoinModalActions({
  submitting,
  theme,
  onCancel,
  onConfirm,
}: Readonly<{
  submitting: boolean;
  theme: ReturnType<typeof useTheme>;
  onCancel: () => void;
  onConfirm: () => void;
}>) {
  return (
    <View style={styles.modalActions}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel join server"
        style={[styles.modalBtn, { borderColor: theme.border }]}
        onPress={onCancel}
        disabled={submitting}
      >
        <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
          Cancel
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Confirm join server"
        style={[
          styles.modalBtn,
          styles.modalBtnPrimary,
          { backgroundColor: theme.accent },
          submitting && styles.modalBtnDisabled,
        ]}
        onPress={onConfirm}
        disabled={submitting}
      >
        <Text style={[bodyFontStyle(14, true), styles.modalBtnPrimaryText]}>
          {submitting ? 'Joining…' : 'Join'}
        </Text>
      </Pressable>
    </View>
  );
}

function JoinServerModal({
  visible,
  onClose,
  onJoined,
}: Readonly<{
  visible: boolean;
  onClose: () => void;
  onJoined: (joined: ServerWithRole) => Promise<void>;
}>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const locked = useSecurityStore(s => s.locked);
  const [inviteInput, setInviteInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const genRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      genRef.current += 1;
    };
  }, []);

  useEffect(() => {
    genRef.current += 1;
    if (!visible || locked) {
      setInviteInput('');
      setError(null);
      setSubmitting(false);
    }
  }, [visible, locked]);

  useEffect(() => {
    if (visible && locked) {
      onClose();
    }
  }, [visible, locked, onClose]);

  if (!visible || locked) return null;

  const handleSubmit = async () => {
    const code = extractInviteCode(inviteInput);
    if (!code) {
      setError('Enter a valid invite code or link.');
      return;
    }
    if (!api || typeof api.joinServerByInvite !== 'function') {
      setError('Joining servers is unavailable right now.');
      return;
    }
    const gen = ++genRef.current;
    setSubmitting(true);
    setError(null);
    try {
      const joined = await api.joinServerByInvite(code);
      if (!mountedRef.current || genRef.current !== gen) return;
      await onJoined(joined);
      if (mountedRef.current && genRef.current === gen) {
        onClose();
      }
    } catch (e) {
      if (mountedRef.current && genRef.current === gen) {
        setError(describeError(e));
      }
    } finally {
      if (mountedRef.current && genRef.current === gen) {
        setSubmitting(false);
      }
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.modalBackdrop}>
        <View
          accessibilityViewIsModal
          style={[
            styles.modalCard,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <Text style={[displayFontStyle(18), { color: theme.text }]}>
            Join a server
          </Text>
          <Text style={[bodyFontStyle(13.5), { color: theme.textMuted }]}>
            Paste an invite code or invite link.
          </Text>
          <TextInput
            accessibilityLabel="Invite code or link"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="e.g. abc123 or https://..."
            placeholderTextColor={theme.textMuted}
            value={inviteInput}
            onChangeText={setInviteInput}
            editable={!submitting}
            style={[
              styles.input,
              bodyFontStyle(14.5),
              {
                color: theme.text,
                backgroundColor: theme.bgPrimary,
                borderColor: theme.border,
              },
            ]}
          />
          {error ? (
            <Text
              accessibilityRole="alert"
              style={[bodyFontStyle(13), { color: theme.danger }]}
            >
              {error}
            </Text>
          ) : null}
          <JoinModalActions
            submitting={submitting}
            theme={theme}
            onCancel={onClose}
            onConfirm={() => {
              handleSubmit().catch(() => {});
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

export function ServersTab({
  onSelectServer,
}: Readonly<{ onSelectServer: (server: ServerWithRole) => void }>) {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const locked = useSecurityStore(s => s.locked);
  const servers = useServerStore(s => s.servers);
  const folders = useServerStore(s => s.folders);
  const setServers = useServerStore(s => s.setServers);
  const expandedFolderIds = useUIStore(s => s.expandedFolderIds);
  const toggleFolder = useUIStore(s => s.toggleFolder);
  const [loading, setLoading] = useState(servers.length === 0);
  const [error, setError] = useState<string | null>(null);
  const [joinOpen, setJoinOpen] = useState(false);

  useEffect(() => {
    if (locked) {
      setJoinOpen(false);
    }
  }, [locked]);

  const refreshServers = async (joined: ServerWithRole) => {
    const current = useServerStore.getState().servers;
    if (!current.some(s => s.id === joined.id)) {
      setServers([...current, joined]);
    }
    setError(null);
    if (!api || typeof api.listServers !== 'function') {
      return;
    }
    try {
      const list = await api.listServers();
      setServers(list);
      setError(null);
    } catch {
      // Keep the optimistically added server if list refresh transiently fails.
    }
  };

  useEffect(() => {
    let live = true;
    if (!api || typeof api.listServers !== 'function') {
      setLoading(false);
      return;
    }
    api
      .listServers()
      .then(list => {
        if (live) {
          setServers(list);
          setError(null);
          setLoading(false);
        }
      })
      .catch(e => {
        if (live) {
          setError(describeError(e));
          setLoading(false);
        }
      });
    return () => {
      live = false;
    };
  }, [api, setServers]);

  const joinButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Join Server"
      style={[
        styles.joinBtn,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
      onPress={() => setJoinOpen(true)}
    >
      <Text style={[bodyFontStyle(14.5, true), { color: theme.accent }]}>
        + Join Server
      </Text>
    </Pressable>
  );

  if (loading) return <SkeletonList rows={5} />;
  if (error) return <EmptyState title="Couldn't load servers" body={error} />;
  if (servers.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        {joinButton}
        <EmptyState
          title="No servers yet"
          body="Join or create a server to browse channels and connect to voice."
        />
        <JoinServerModal
          visible={joinOpen && !locked}
          onClose={() => setJoinOpen(false)}
          onJoined={refreshServers}
        />
      </View>
    );
  }

  const byId = new Map(servers.map(s => [s.id, s]));
  const folderedIds = new Set(folders.flatMap(f => f.serverIds));
  const standalone = servers.filter(s => !folderedIds.has(s.id));

  return (
    <View style={styles.flex}>
      <FlatList
        contentContainerStyle={styles.list}
        ListHeaderComponent={joinButton}
        data={[
          ...folders.map(f => ({ kind: 'folder' as const, id: f.id, folder: f })),
          ...standalone.map(s => ({
            kind: 'server' as const,
            id: s.id,
            server: s,
          })),
        ]}
        keyExtractor={item => `${item.kind}-${item.id}`}
        renderItem={({ item }) =>
          item.kind === 'folder' ? (
            <FolderCard
              folder={item.folder}
              members={item.folder.serverIds
                .map(id => byId.get(id))
                .filter((s): s is ServerWithRole => Boolean(s))}
              expanded={Boolean(expandedFolderIds[item.folder.id])}
              serverBase={api?.apiOrigin}
              onToggle={() => toggleFolder(item.folder.id)}
              onSelectServer={onSelectServer}
            />
          ) : (
            <ServerCard
              server={item.server}
              serverBase={api?.apiOrigin}
              onSelectServer={onSelectServer}
            />
          )
        }
      />
      <JoinServerModal
        visible={joinOpen && !locked}
        onClose={() => setJoinOpen(false)}
        onJoined={refreshServers}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: 12, gap: 9 },
  folderCard: {
    borderWidth: 1,
    borderRadius: radii.xl,
    overflow: 'hidden',
  },
  folderHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
  },
  folderGrid: {
    width: 44,
    height: 44,
    borderRadius: 14,
    padding: 5,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 3,
  },
  gridCell: {
    width: 15,
    height: 15,
    borderRadius: 4,
  },
  folderChildren: {
    paddingHorizontal: 10,
    paddingBottom: 10,
    gap: 4,
  },
  serverRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 8,
    borderRadius: radii.md,
  },
  serverCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderWidth: 1,
    borderRadius: radii.xl,
  },
  meta: { flex: 1, minWidth: 0, gap: 2 },
  flex: { flex: 1 },
  emptyWrap: { flex: 1, padding: 12, gap: 12 },
  joinBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: radii.xl,
    borderWidth: 1,
    marginBottom: 4,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    borderRadius: radii.xl,
    borderWidth: 1,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  modalBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: radii.md,
    borderWidth: 1,
  },
  modalBtnPrimary: {
    borderWidth: 0,
  },
  modalBtnDisabled: {
    opacity: 0.6,
  },
  modalBtnPrimaryText: {
    color: '#ffffff',
  },
});
