/**
 * Prototype Servers tab: collapsible folders with 2x2 preview grid and
 * standalone server cards.
 */
import { useEffect, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { describeError, useSession } from '../state/session';
import { type ServerFolder, useServerStore } from '../stores/serverStore';
import { useUIStore } from '../stores/uiStore';
import type { ServerWithRole } from '../types/server';
import { Avatar } from './components/Avatar';
import { EmptyState } from './components/EmptyState';
import { SkeletonList } from './components/SkeletonList';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

function FolderCard({
  folder,
  members,
  expanded,
  onToggle,
  onSelectServer,
}: Readonly<{
  folder: ServerFolder;
  members: ServerWithRole[];
  expanded: boolean;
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
            <View
              key={m.id}
              style={[styles.gridCell, { backgroundColor: theme.accent }]}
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
        <Text style={[bodyFontStyle(16), { color: theme.textMuted }]}>
          {expanded ? '▾' : '▸'}
        </Text>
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
              <Avatar name={srv.name} size={36} square />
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
              <Text style={[bodyFontStyle(16), { color: theme.textMuted }]}>
                ›
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function ServerCard({
  server,
  onSelectServer,
}: Readonly<{
  server: ServerWithRole;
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
      <Avatar name={server.name} size={42} square />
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
      <Text style={[bodyFontStyle(18), { color: theme.textMuted }]}>›</Text>
    </Pressable>
  );
}

export function ServersTab({
  onSelectServer,
}: Readonly<{ onSelectServer: (server: ServerWithRole) => void }>) {
  const api = useSession(s => s.api);
  const servers = useServerStore(s => s.servers);
  const folders = useServerStore(s => s.folders);
  const setServers = useServerStore(s => s.setServers);
  const expandedFolderIds = useUIStore(s => s.expandedFolderIds);
  const toggleFolder = useUIStore(s => s.toggleFolder);
  const [loading, setLoading] = useState(servers.length === 0);
  const [error, setError] = useState<string | null>(null);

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

  if (loading) return <SkeletonList rows={5} />;
  if (error) return <EmptyState title="Couldn't load servers" body={error} />;
  if (servers.length === 0) {
    return (
      <EmptyState
        title="No servers yet"
        body="Join or create a server to browse channels and connect to voice."
      />
    );
  }

  const byId = new Map(servers.map(s => [s.id, s]));
  const folderedIds = new Set(folders.flatMap(f => f.serverIds));
  const standalone = servers.filter(s => !folderedIds.has(s.id));

  return (
    <FlatList
      contentContainerStyle={styles.list}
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
            onToggle={() => toggleFolder(item.folder.id)}
            onSelectServer={onSelectServer}
          />
        ) : (
          <ServerCard server={item.server} onSelectServer={onSelectServer} />
        )
      }
    />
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
});
