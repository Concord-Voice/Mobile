/**
 * Pure React Native curated Unicode emoji picker with category tabs and search.
 * Zero extra npm packages or native dependencies.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { bodyFontStyle, displayFontStyle, radii, spacing, useTheme } from '../theme';

type EmojiEntry = { emoji: string; name: string };
type EmojiCategory = { label: string; items: readonly EmojiEntry[] };

const CATEGORIES: readonly EmojiCategory[] = [
  {
    label: 'Smileys',
    items: [
      { emoji: '😀', name: 'grinning smile happy' },
      { emoji: '😂', name: 'joy laugh tears' },
      { emoji: '🥹', name: 'holding back tears touched' },
      { emoji: '😊', name: 'blush warm smile' },
      { emoji: '😍', name: 'heart eyes love' },
      { emoji: '😎', name: 'cool sunglasses' },
      { emoji: '🤔', name: 'thinking hmm' },
      { emoji: '😮', name: 'open mouth wow surprised' },
      { emoji: '😢', name: 'sad cry tear' },
      { emoji: '😡', name: 'angry mad' },
      { emoji: '🥳', name: 'party celebrate' },
      { emoji: '😴', name: 'sleeping tired' },
    ],
  },
  {
    label: 'Gestures',
    items: [
      { emoji: '👍', name: 'thumbs up yes ok' },
      { emoji: '👎', name: 'thumbs down no' },
      { emoji: '👏', name: 'clap applause' },
      { emoji: '🙌', name: 'hands raised hooray' },
      { emoji: '🙏', name: 'please thanks folded hands' },
      { emoji: '🤝', name: 'handshake deal' },
      { emoji: '👋', name: 'wave hello bye' },
      { emoji: '👌', name: 'ok hand' },
      { emoji: '💪', name: 'muscle strong' },
      { emoji: '✌️', name: 'peace victory' },
      { emoji: '🫡', name: 'salute respect' },
      { emoji: '👀', name: 'eyes look' },
    ],
  },
  {
    label: 'Hearts',
    items: [
      { emoji: '❤️', name: 'red heart love' },
      { emoji: '🧡', name: 'orange heart' },
      { emoji: '💛', name: 'yellow heart' },
      { emoji: '💚', name: 'green heart' },
      { emoji: '💙', name: 'blue heart' },
      { emoji: '💜', name: 'purple heart' },
      { emoji: '🖤', name: 'black heart' },
      { emoji: '💯', name: 'hundred perfect' },
      { emoji: '🔥', name: 'fire hot lit' },
      { emoji: '✨', name: 'sparkles magic' },
      { emoji: '⭐', name: 'star favorite' },
      { emoji: '🎉', name: 'confetti party celebrate' },
    ],
  },
  {
    label: 'Objects',
    items: [
      { emoji: '🚀', name: 'rocket launch ship' },
      { emoji: '🎧', name: 'headphones audio voice' },
      { emoji: '🎤', name: 'microphone voice' },
      { emoji: '🔒', name: 'lock security encrypted' },
      { emoji: '📌', name: 'pin pushpin' },
      { emoji: '✅', name: 'check done yes' },
      { emoji: '⚠️', name: 'warning alert' },
      { emoji: '☕', name: 'coffee drink' },
      { emoji: '💡', name: 'idea lightbulb' },
      { emoji: '📎', name: 'paperclip attachment' },
      { emoji: '🎵', name: 'music note' },
      { emoji: '🏆', name: 'trophy win' },
    ],
  },
];

export interface EmojiPickerSheetProps {
  visible: boolean;
  title?: string;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export function EmojiPickerSheet({
  visible,
  title = 'Emoji',
  onSelect,
  onClose,
}: Readonly<EmojiPickerSheetProps>) {
  const theme = useTheme();
  const [tab, setTab] = useState(0);
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible) {
      setQuery('');
      setTab(0);
    }
  }, [visible]);

  const items = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      return CATEGORIES[tab]?.items ?? [];
    }
    return CATEGORIES.flatMap(c => c.items).filter(e =>
      e.name.includes(trimmed),
    );
  }, [query, tab]);

  if (!visible) return null;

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
              {title}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close emoji picker"
              onPress={onClose}
            >
              <Text style={[bodyFontStyle(15), { color: theme.linkColor }]}>
                Done
              </Text>
            </Pressable>
          </View>
          <View style={styles.controls}>
            <TextInput
              accessibilityLabel="Search emoji"
              value={query}
              onChangeText={setQuery}
              placeholder="Search emoji…"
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
            {query.trim() ? null : (
              <View style={styles.tabs}>
                {CATEGORIES.map((c, idx) => {
                  const active = idx === tab;
                  return (
                    <Pressable
                      key={c.label}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: active }}
                      style={[
                        styles.tab,
                        {
                          backgroundColor: active
                            ? theme.bgActive
                            : theme.bgTertiary,
                        },
                      ]}
                      onPress={() => setTab(idx)}
                    >
                      <Text
                        style={[
                          bodyFontStyle(12, active),
                          { color: active ? theme.text : theme.textMuted },
                        ]}
                      >
                        {c.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
          <FlatList
            data={items}
            keyExtractor={item => item.emoji}
            numColumns={6}
            contentContainerStyle={styles.grid}
            ListEmptyComponent={
              <Text style={[styles.empty, { color: theme.textMuted }]}>
                No matching emoji.
              </Text>
            }
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={item.name}
                style={styles.cell}
                onPress={() => {
                  onSelect(item.emoji);
                  onClose();
                }}
              >
                <Text style={styles.glyph}>{item.emoji}</Text>
              </Pressable>
            )}
          />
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
    maxHeight: '60%',
    minHeight: 280,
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
  controls: { padding: spacing.md, gap: 8 },
  searchInput: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  tabs: { flexDirection: 'row', gap: 6 },
  tab: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radii.pill,
  },
  grid: { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  cell: {
    width: '16.666%',
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyph: { fontSize: 24 },
  empty: { textAlign: 'center', padding: spacing.lg, fontSize: 14 },
});
