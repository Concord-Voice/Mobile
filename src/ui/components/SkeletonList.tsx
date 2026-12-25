/**
 * Accessible loading skeleton rows honoring Reduce Motion.
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, View } from 'react-native';
import { radii, useTheme } from '../theme';

export function SkeletonList({ rows = 5 }: Readonly<{ rows?: number }>) {
  const theme = useTheme();
  const [pulseHigh, setPulseHigh] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    AccessibilityInfo.isReduceMotionEnabled()
      .then(reduced => {
        if (!active || reduced) return;
        timer = setInterval(() => {
          setPulseHigh(prev => !prev);
        }, 700);
      })
      .catch(() => {
        // Leave static skeleton if OS query is unavailable.
      });
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, []);

  const barColor = pulseHigh ? theme.bgActive : theme.bgTertiary;

  return (
    <View
      accessibilityLabel="Loading"
      accessibilityRole="progressbar"
      style={styles.wrap}
    >
      {Array.from({ length: rows }, (_, i) => (
        <View
          key={i}
          style={[
            styles.row,
            { borderBottomColor: theme.border },
          ]}
        >
          <View style={[styles.avatar, { backgroundColor: barColor }]} />
          <View style={styles.lines}>
            <View
              style={[
                styles.linePrimary,
                i % 2 === 0 ? styles.primaryWide : styles.primaryNarrow,
                { backgroundColor: barColor },
              ]}
            />
            <View
              style={[
                styles.lineSecondary,
                i % 2 === 0 ? styles.secondaryWide : styles.secondaryNarrow,
                { backgroundColor: barColor },
              ]}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
  },
  lines: {
    flex: 1,
    gap: 8,
  },
  linePrimary: {
    height: 14,
    borderRadius: radii.sm,
  },
  lineSecondary: {
    height: 11,
    borderRadius: radii.sm,
  },
  primaryWide: { width: '58%' },
  primaryNarrow: { width: '44%' },
  secondaryWide: { width: '82%' },
  secondaryNarrow: { width: '68%' },
});
