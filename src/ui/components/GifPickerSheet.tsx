/**
 * Proxied KLIPY GIF search & trending picker.
 * All image requests route through Concord's authenticated `/klipy/media` proxy.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FlatList,
  Image,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { ConcordApi, KlipyGifItem } from '../../core/ConcordApi';
import { describeError } from '../../state/session';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from '../theme';
import { EmptyState } from './EmptyState';
import { SkeletonList } from './SkeletonList';

type ResolvedGifItem = KlipyGifItem & {
  source: { uri: string; headers?: Record<string, string> };
};

export interface GifPickerSheetProps {
  visible: boolean;
  api: ConcordApi | null;
  onSelect: (slug: string) => void;
  onClose: () => void;
}

export function GifPickerSheet({
  visible,
  api,
  onSelect,
  onClose,
}: Readonly<GifPickerSheetProps>) {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<ResolvedGifItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const genRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(
    (q: string) => {
      if (!api) return;
      const trimmed = q.trim();
      const canFetch = trimmed
        ? typeof api.searchGifs === 'function'
        : typeof api.trendingGifs === 'function';
      if (!canFetch || typeof api.mediaSource !== 'function') {
        setItems([]);
        setError(null);
        setLoading(false);
        return;
      }
      const gen = ++genRef.current;
      setLoading(true);
      setError(null);
      const execute = async () => {
        try {
          const results = trimmed
            ? await api.searchGifs(trimmed)
            : await api.trendingGifs();
          const resolved: ResolvedGifItem[] = await Promise.all(
            results.map(async item => ({
              ...item,
              source: await api.mediaSource(item.uri),
            })),
          );
          if (mountedRef.current && genRef.current === gen) {
            setItems(resolved);
          }
        } catch (err) {
          if (mountedRef.current && genRef.current === gen) {
            setError(describeError(err));
          }
        } finally {
          if (mountedRef.current && genRef.current === gen) {
            setLoading(false);
          }
        }
      };
      execute().catch(() => {});
    },
    [api],
  );

  useEffect(() => {
    if (!visible) {
      genRef.current += 1;
      setQuery('');
      setItems([]);
      setError(null);
      setLoading(false);
      return;
    }
    if (!query.trim()) {
      load(query);
      return;
    }
    const timer = setTimeout(() => load(query), 250);
    return () => clearTimeout(timer);
  }, [visible, query, load]);

  if (!visible) return null;

  const renderContent = () => {
    if (loading && items.length === 0) {
      return <SkeletonList rows={3} />;
    }
    if (error && items.length === 0) {
      return (
        <View style={styles.errorWrap}>
          <EmptyState title="Couldn't load GIFs" body={error} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading GIFs"
            style={[styles.retryBtn, { backgroundColor: theme.accent }]}
            onPress={() => load(query)}
          >
            <Text style={[bodyFontStyle(14, true), { color: theme.onAccent }]}>
              Retry
            </Text>
          </Pressable>
        </View>
      );
    }
    if (items.length === 0) {
      return (
        <EmptyState
          title="No GIFs found"
          body="Try another search term or check that GIFs are enabled on this server."
        />
      );
    }
    return (
      <FlatList
        data={items}
        keyExtractor={item => item.slug}
        numColumns={2}
        contentContainerStyle={styles.grid}
        columnWrapperStyle={styles.row}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={item.title || `Send GIF ${item.slug}`}
            style={[
              styles.card,
              { backgroundColor: theme.bgTertiary, borderColor: theme.border },
            ]}
            onPress={() => {
              onSelect(item.slug);
              onClose();
            }}
          >
            <Image
              source={item.source}
              style={styles.thumb}
              resizeMode="cover"
            />
          </Pressable>
        )}
      />
    );
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.border }]}>
            <Text style={[displayFontStyle(18), { color: theme.text }]}>
              GIFs
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close GIF picker"
              onPress={onClose}
            >
              <Text style={[bodyFontStyle(15), { color: theme.linkColor }]}>
                Done
              </Text>
            </Pressable>
          </View>
          <View style={styles.searchWrap}>
            <TextInput
              accessibilityLabel="Search GIFs"
              value={query}
              onChangeText={setQuery}
              placeholder="Search GIFs…"
              placeholderTextColor={theme.textMuted}
              style={[
                styles.searchInput,
                {
                  color: theme.text,
                  backgroundColor: theme.bgPrimary,
                  borderColor: theme.border,
                },
              ]}
            />
          </View>
          {error && items.length > 0 ? (
            <View style={styles.inlineError}>
              <Text
                accessibilityRole="alert"
                style={[bodyFontStyle(13), styles.inlineErrorText, { color: theme.danger }]}
              >
                {error}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Retry loading GIFs"
                style={[styles.inlineRetryBtn, { borderColor: theme.border }]}
                onPress={() => load(query)}
              >
                <Text style={[bodyFontStyle(12, true), { color: theme.text }]}>
                  Retry
                </Text>
              </Pressable>
            </View>
          ) : null}
          {renderContent()}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  sheet: {
    maxHeight: '72%',
    minHeight: 300,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    borderWidth: 1,
    paddingBottom: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
  },
  searchWrap: { padding: spacing.md },
  searchInput: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  grid: { paddingHorizontal: spacing.md, paddingBottom: spacing.md, gap: 8 },
  row: { gap: 8 },
  card: {
    flex: 1,
    height: 112,
    borderRadius: radii.md,
    borderWidth: 1,
    overflow: 'hidden',
  },
  thumb: { width: '100%', height: '100%' },
  errorWrap: { alignItems: 'center', padding: spacing.md, gap: 8 },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radii.md,
  },
  inlineError: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: spacing.md,
    paddingBottom: 6,
  },
  inlineErrorText: { flex: 1 },
  inlineRetryBtn: {
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
});
