/**
 * Proxied KLIPY GIF picker matching Desktop `GifPicker.tsx` & KLIPY brand
 * guidelines (Trending / Recent / Categories tabs, "Search KLIPY" placeholder,
 * "Powered by" + verbatim KLIPY logo).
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
import { seedGifLookup } from '../../services/gifLookupCache';
import { describeError } from '../../state/session';
import { bodyFontStyle, radii, spacing, useTheme } from '../theme';
import { EmptyState } from './EmptyState';
import { Icon } from './Icon';
import { KlipyLogo } from './KlipyLogo';
import { SkeletonList } from './SkeletonList';

type Tab = 'trending' | 'recent' | 'categories';

type ResolvedGifItem = KlipyGifItem & {
  source: { uri: string; headers?: Record<string, string> };
};

type ResolvedCategoryItem = {
  name: string;
  query: string;
  uri: string;
  source: { uri: string; headers?: Record<string, string> };
};

export interface GifPickerSheetProps {
  visible: boolean;
  api: ConcordApi | null;
  onSelect: (slug: string) => void;
  onClose: () => void;
}

const TAB_LABELS: Readonly<Record<Tab, string>> = {
  trending: 'Trending',
  recent: 'Recent',
  categories: 'Categories',
};

async function withSources<T extends { uri: string }>(
  api: ConcordApi,
  list: T[],
) {
  return Promise.all(
    list.map(async item => ({
      ...item,
      source: await api.mediaSource(item.uri),
    })),
  );
}

export function GifPickerSheet({
  visible,
  api,
  onSelect,
  onClose,
}: Readonly<GifPickerSheetProps>) {
  const theme = useTheme();

  const [activeTab, setActiveTab] = useState<Tab>('trending');
  const [query, setQuery] = useState('');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [items, setItems] = useState<ResolvedGifItem[]>([]);
  const [categories, setCategories] = useState<ResolvedCategoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const genRef = useRef(0);

  useEffect(() => {
    if (!visible || !api) return;
    let live = true;
    api
      .klipyCustomerId()
      .then(id => {
        if (live) setCustomerId(id);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [visible, api]);

  const visibleTabs: Tab[] = customerId
    ? ['trending', 'recent', 'categories']
    : ['trending', 'categories'];

  // Only the Recent tab reads the ID, so its late arrival must not reload Trending.
  const recentId = activeTab === 'recent' ? customerId : null;
  const loadGifs = useCallback(
    async (tab: Tab, q: string) => {
      if (!api) return;
      const gen = ++genRef.current;
      const live = () => genRef.current === gen;
      setLoading(true);
      setError(null);
      try {
        if (tab === 'categories' && !q) {
          const list = await withSources(api, await api.gifCategories());
          if (live()) setCategories(list);
          return;
        }
        let found: Promise<KlipyGifItem[]>;
        if (q) found = api.searchGifs(q);
        else if (recentId) found = api.recentGifs(recentId);
        else found = api.trendingGifs();
        const list = await withSources(api, await found);
        if (live()) setItems(list);
      } catch (err) {
        if (live()) setError(describeError(err));
      } finally {
        if (live()) setLoading(false);
      }
    },
    [api, recentId],
  );

  const searchText = query.trim();
  useEffect(() => {
    // Each view starts empty, so one tab's result never shows as another's.
    setItems([]);
    setCategories([]);
    setError(null);
    setLoading(visible);
    if (!visible) {
      setQuery('');
      setActiveTab('trending');
      return;
    }
    const timer = setTimeout(
      () => loadGifs(activeTab, searchText),
      searchText ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      genRef.current += 1;
    };
  }, [visible, activeTab, searchText, loadGifs]);

  if (!visible) return null;

  const isSearching = searchText.length > 0;

  const handleSelectGif = (item: ResolvedGifItem) => {
    if (api) {
      if (item.full) seedGifLookup(api, item.slug, item.full);
      api
        .notifyGifShared(item.slug, {
          q: searchText || undefined,
          customerId,
        })
        .catch(() => {});
    }
    onSelect(item.slug);
    onClose();
  };

  const renderEmptyMessage = (): string => {
    if (isSearching) return `No GIFs found for "${searchText}"`;
    if (activeTab === 'recent') {
      return "You haven't shared any GIFs yet. Send one to see it here.";
    }
    if (activeTab === 'categories') return 'No categories to show right now.';
    return 'Try another search term or check that GIFs are enabled on this server.';
  };

  const renderContent = () => {
    if (loading) {
      return <SkeletonList rows={3} />;
    }
    if (error) {
      return (
        <View style={styles.errorWrap}>
          <EmptyState title="Couldn't load GIFs" body={error} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading GIFs"
            style={[styles.retryBtn, { backgroundColor: theme.accent }]}
            onPress={() => loadGifs(activeTab, searchText)}
          >
            <Text style={[bodyFontStyle(14, true), { color: theme.onAccent }]}>
              Retry
            </Text>
          </Pressable>
        </View>
      );
    }

    if (activeTab === 'categories' && !isSearching) {
      if (categories.length === 0) {
        return <EmptyState title="No categories" body={renderEmptyMessage()} />;
      }
      return (
        <FlatList
          data={categories}
          keyExtractor={cat => cat.query}
          numColumns={2}
          contentContainerStyle={styles.grid}
          columnWrapperStyle={styles.row}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Browse ${item.name}`}
              style={[
                styles.card,
                {
                  backgroundColor: theme.bgTertiary,
                  borderColor: theme.border,
                },
              ]}
              onPress={() => setQuery(item.query)}
            >
              <Image
                source={item.source}
                style={styles.thumb}
                resizeMode="cover"
              />
              <View style={styles.catLabelWrap}>
                <Text numberOfLines={1} style={styles.catLabel}>
                  {item.name}
                </Text>
              </View>
            </Pressable>
          )}
        />
      );
    }

    if (items.length === 0) {
      return <EmptyState title="No GIFs found" body={renderEmptyMessage()} />;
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
            onPress={() => handleSelectGif(item)}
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
            <View style={styles.tabs}>
              {visibleTabs.map(tab => {
                const active = activeTab === tab && !isSearching;
                return (
                  <Pressable
                    key={tab}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.tabBtn,
                      active ? { backgroundColor: theme.bgTertiary } : null,
                    ]}
                    onPress={() => {
                      setActiveTab(tab);
                      setQuery('');
                    }}
                  >
                    <Text
                      style={[
                        bodyFontStyle(12.5, active),
                        { color: active ? theme.text : theme.textSecondary },
                      ]}
                    >
                      {TAB_LABELS[tab]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close GIF picker"
              hitSlop={8}
              onPress={onClose}
            >
              <Icon name="x" size={18} color={theme.textSecondary} />
            </Pressable>
          </View>

          <View style={styles.searchWrap}>
            <View
              style={[
                styles.searchBox,
                { backgroundColor: theme.bgPrimary, borderColor: theme.border },
              ]}
            >
              <Icon name="search" size={15} color={theme.textMuted} />
              <TextInput
                accessibilityLabel="Search KLIPY"
                value={query}
                onChangeText={setQuery}
                placeholder="Search KLIPY"
                placeholderTextColor={theme.textMuted}
                style={[styles.searchInput, { color: theme.text }]}
              />
            </View>
          </View>

          <View style={styles.body}>{renderContent()}</View>

          <View style={[styles.footer, { borderTopColor: theme.border }]}>
            <Text
              style={[
                bodyFontStyle(10.5, true),
                { color: theme.textSecondary },
              ]}
            >
              Powered by
            </Text>
            <KlipyLogo height={14} />
          </View>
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
    height: '72%',
    minHeight: 340,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    gap: 8,
  },
  tabs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
    flex: 1,
  },
  tabBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.sm,
  },
  searchWrap: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 10,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 8,
    fontSize: 14,
  },
  body: {
    flex: 1,
  },
  grid: { paddingHorizontal: spacing.md, paddingBottom: spacing.md, gap: 8 },
  row: { gap: 8 },
  card: {
    flex: 1,
    height: 112,
    borderRadius: radii.sm,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  thumb: { width: '100%', height: '100%' },
  catLabelWrap: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 6,
    paddingVertical: 4,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  catLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#ffffff',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  errorWrap: { alignItems: 'center', padding: spacing.md, gap: 8 },
  retryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: radii.md,
  },
});
