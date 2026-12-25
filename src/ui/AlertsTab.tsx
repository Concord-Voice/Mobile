/**
 * Prototype Alerts / Notifications tab with filter chips and empty state.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { EmptyState } from './components/EmptyState';
import { bodyFontStyle, radii, useTheme } from './theme';

const FILTERS = ['All', 'Mentions', 'Unread'] as const;
type AlertFilter = (typeof FILTERS)[number];

export function AlertsTab() {
  const theme = useTheme();
  const [filter, setFilter] = useState<AlertFilter>('All');

  return (
    <View style={styles.wrap}>
      <View style={styles.chips}>
        {FILTERS.map(f => {
          const active = f === filter;
          return (
            <Pressable
              key={f}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? theme.bgActive : theme.bgSecondary,
                  borderColor: active ? theme.accent : theme.border,
                },
              ]}
              onPress={() => setFilter(f)}
            >
              <Text
                style={[
                  bodyFontStyle(13, active),
                  { color: active ? theme.text : theme.textMuted },
                ]}
              >
                {f}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <EmptyState
        title="You're all caught up"
        body={
          filter === 'All'
            ? 'Mentions, replies, and friend requests will appear here.'
            : `No ${filter.toLowerCase()} notifications right now.`
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1 },
  chips: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  chip: {
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
});
