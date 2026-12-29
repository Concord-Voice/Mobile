/**
 * Proxied KLIPY GIF picker matching Desktop `GifPicker.tsx` & KLIPY brand
 * guidelines (Trending / Recent / Categories / Saved tabs, "Search KLIPY"
 * placeholder, save/bookmark toggle, "Powered by" + verbatim KLIPY logo).
 * All image requests route through Concord's authenticated `/klipy/media` proxy.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { useSavedGifsStore } from '../../stores/savedGifsStore';
import { bodyFontStyle, radii, spacing, useTheme } from '../theme';
import { EmptyState } from './EmptyState';
import { Icon } from './Icon';
import { KlipyLogo } from './KlipyLogo';
import { SkeletonList } from './SkeletonList';

type Tab = 'trending' | 'recent' | 'categories' | 'saved';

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
  saved: 'Saved',
};

export function GifPickerSheet({
  visible,
  api,
  onSelect,
  onClose,
}: Readonly<GifPickerSheetProps>) {
  const theme = useTheme();
  const savedSlugs = useSavedGifsStore(s => s.slugs);
  const addSlug = useSavedGifsStore(s => s.addSlug);
  const removeSlug = useSavedGifsStore(s => s.removeSlug);

  const [activeTab, setActiveTab] = useState<Tab>('trending');
  const [query, setQuery] = useState('');
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [items, setItems] = useState<ResolvedGifItem[]>([]);
  const [categories, setCategories] = useState<ResolvedCategoryItem[]>([]);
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

  useEffect(() => {
    if (!visible || !api || typeof api.klipyCustomerId !== 'function') return;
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

  const visibleTabs = useMemo<Tab[]>(() => {
    const tabs: Tab[] = ['trending'];
    if (customerId && typeof api?.recentGifs === 'function') {
      tabs.push('recent');
    }
    if (typeof api?.gifCategories === 'function') {
      tabs.push('categories');
    }
    tabs.push('saved');
    return tabs;
  }, [customerId, api]);

  const loadGifs = useCallback(
    (tab: Tab, q: string) => {
      if (!api || typeof api.mediaSource !== 'function') {
        setItems([]);
        setCategories([]);
        setError(null);
        setLoading(false);
        return;
      }
      const trimmed = q.trim();
      const gen = ++genRef.current;
      setLoading(true);
      setError(null);

      const execute = async () => {
        try {
          if (trimmed) {
            if (typeof api.searchGifs !== 'function') {
              if (mountedRef.current && genRef.current === gen) setItems([]);
              return;
            }
            const results = await api.searchGifs(trimmed);
            const resolved = await Promise.all(
              results.map(async item => ({
                ...item,
                source: await api.mediaSource(item.uri),
              })),
            );
            if (mountedRef.current && genRef.current === gen) {
              setItems(resolved);
              setCategories([]);
            }
            return;
          }

          if (tab === 'categories' && typeof api.gifCategories === 'function') {
            const rawCats = await api.gifCategories();
            const resolvedCats = await Promise.all(
              rawCats.map(async cat => ({
                ...cat,
                source: await api.mediaSource(cat.uri),
              })),
            );
            if (mountedRef.current && genRef.current === gen) {
              setCategories(resolvedCats);
              setItems([]);
            }
            return;
          }

          if (
            tab === 'recent' &&
            customerId &&
            typeof api.recentGifs === 'function'
          ) {
            const results = await api.recentGifs(customerId);
            const resolved = await Promise.all(
              results.map(async item => ({
                ...item,
                source: await api.mediaSource(item.uri),
              })),
            );
            if (mountedRef.current && genRef.current === gen) {
              setItems(resolved);
              setCategories([]);
            }
            return;
          }

          if (tab === 'saved') {
            const currentSlugs = useSavedGifsStore.getState().slugs;
            if (currentSlugs.length === 0 || typeof api.gif !== 'function') {
              if (mountedRef.current && genRef.current === gen) {
                setItems([]);
                setCategories([]);
              }
              return;
            }
            const settled = await Promise.allSettled(
              currentSlugs.map(async slug => {
                const gif = await api.gif(slug);
                if (!gif) return null;
                return {
                  slug,
                  title: '',
                  uri: gif.uri,
                  width: gif.width,
                  height: gif.height,
                  source: await api.mediaSource(gif.uri),
                } as ResolvedGifItem;
              }),
            );
            const resolved: ResolvedGifItem[] = [];
            for (const entry of settled) {
              if (entry.status === 'fulfilled' && entry.value) {
                resolved.push(entry.value);
              }
            }
            if (mountedRef.current && genRef.current === gen) {
              setItems(resolved);
              setCategories([]);
            }
            return;
          }

          if (typeof api.trendingGifs !== 'function') {
            if (mountedRef.current && genRef.current === gen) setItems([]);
            return;
          }
          const results = await api.trendingGifs();
          const resolved = await Promise.all(
            results.map(async item => ({
              ...item,
              source: await api.mediaSource(item.uri),
            })),
          );
          if (mountedRef.current && genRef.current === gen) {
            setItems(resolved);
            setCategories([]);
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
    [api, customerId],
  );

  useEffect(() => {
    if (!visible) {
      genRef.current += 1;
      setQuery('');
      setActiveTab('trending');
      setItems([]);
      setCategories([]);
      setError(null);
      setLoading(false);
      return;
    }
    if (!query.trim()) {
      loadGifs(activeTab, query);
      return;
    }
    const timer = setTimeout(() => loadGifs(activeTab, query), 250);
    return () => clearTimeout(timer);
  }, [visible, activeTab, query, loadGifs]);

  if (!visible) return null;

  const isSearching = query.trim().length > 0;

  const handleSelectGif = (item: ResolvedGifItem) => {
    if (api) {
      seedGifLookup(api, item.slug, {
        uri: item.uri,
        width: item.width,
        height: item.height,
      });
      if (typeof api.notifyGifShared === 'function') {
        api
          .notifyGifShared(item.slug, {
            q: isSearching ? query.trim() : undefined,
            customerId,
          })
          .catch(() => {});
      }
    }
    onSelect(item.slug);
    onClose();
  };

  const renderEmptyMessage = (): string => {
    if (isSearching) return `No GIFs found for "${query.trim()}"`;
    if (activeTab === 'saved') return 'No saved GIFs yet.';
    if (activeTab === 'recent') {
      return "You haven't shared any GIFs yet. Send one to see it here.";
    }
    if (activeTab === 'categories') return 'No categories to show right now.';
    return 'Try another search term or check that GIFs are enabled on this server.';
  };

  const renderContent = () => {
    if (loading && items.length === 0 && categories.length === 0) {
      return <SkeletonList rows={3} />;
    }
    if (error && items.length === 0 && categories.length === 0) {
      return (
        <View style={styles.errorWrap}>
          <EmptyState title="Couldn't load GIFs" body={error} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry loading GIFs"
            style={[styles.retryBtn, { backgroundColor: theme.accent }]}
            onPress={() => loadGifs(activeTab, query)}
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
                { backgroundColor: theme.bgTertiary, borderColor: theme.border },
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
        renderItem={({ item }) => {
          const isSaved = savedSlugs.includes(item.slug);
          return (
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
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isSaved ? 'Remove from saved' : 'Save GIF'}
                hitSlop={6}
                style={[
                  styles.saveOverlay,
                  isSaved ? { backgroundColor: theme.accent } : null,
                ]}
                onPress={e => {
                  e.stopPropagation();
                  if (isSaved) removeSlug(item.slug);
                  else addSlug(item.slug);
                }}
              >
                <Icon
                  name="pin"
                  size={13}
                  color={isSaved ? theme.onAccent : '#ffffff'}
                />
              </Pressable>
            </Pressable>
          );
        }}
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

          {error && items.length > 0 ? (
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
                accessibilityLabel="Retry loading GIFs"
                style={[styles.inlineRetryBtn, { borderColor: theme.border }]}
                onPress={() => loadGifs(activeTab, query)}
              >
                <Text style={[bodyFontStyle(12, true), { color: theme.text }]}>
                  Retry
                </Text>
              </Pressable>
            </View>
          ) : null}

          <View style={styles.body}>{renderContent()}</View>

          <View style={[styles.footer, { borderTopColor: theme.border }]}>
            <Text style={[bodyFontStyle(10.5, true), { color: theme.textSecondary }]}>
              Powered by
            </Text>
            <KlipyLogo dark height={14} />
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
  saveOverlay: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 24,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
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
