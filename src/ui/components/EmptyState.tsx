/**
 * Prototype empty-state card with optional primary action.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from '../theme';

export interface EmptyStateProps {
  title: string;
  body: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({
  title,
  body,
  actionLabel,
  onAction,
}: Readonly<EmptyStateProps>) {
  const theme = useTheme();
  return (
    <View style={styles.wrap}>
      <Text
        style={[
          displayFontStyle(19),
          styles.title,
          { color: theme.text },
        ]}
      >
        {title}
      </Text>
      <Text
        style={[
          bodyFontStyle(14),
          styles.body,
          { color: theme.textMuted },
        ]}
      >
        {body}
      </Text>
      {actionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          style={[
            styles.btn,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
          onPress={onAction}
        >
          <Text style={[bodyFontStyle(14, true), { color: theme.accent }]}>
            {actionLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 40,
    gap: 10,
  },
  title: { textAlign: 'center' },
  body: { textAlign: 'center', lineHeight: 20 },
  btn: {
    marginTop: 8,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: 1,
  },
});
