/**
 * Pure-RN Concord Voice crescent + sparkle emblem inspired by
 * `assets/brand/logo-symbol.svg` without adding a native SVG dependency.
 */
import { StyleSheet, View } from 'react-native';
import { useTheme } from '../theme';

export function BrandMark({ size = 84 }: Readonly<{ size?: number }>) {
  const theme = useTheme();
  const cutout = Math.round(size * 0.72);
  const starLg = Math.round(size * 0.28);
  const starSm = Math.round(size * 0.16);
  return (
    <View
      accessibilityLabel="Concord Voice"
      accessibilityRole="image"
      style={[
        styles.outer,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: theme.accent,
        },
      ]}
    >
      <View
        style={[
          styles.cutout,
          {
            width: cutout,
            height: cutout,
            borderRadius: cutout / 2,
            backgroundColor: theme.bgPrimary,
            top: Math.round(size * 0.04),
            right: -Math.round(size * 0.04),
          },
        ]}
      />
      <View
        style={[
          styles.sparkle,
          {
            width: starLg,
            height: starLg,
            borderRadius: Math.round(starLg * 0.22),
            backgroundColor: theme.accentSecondary,
            top: Math.round(size * 0.18),
            right: Math.round(size * 0.22),
            transform: [{ rotate: '45deg' }],
          },
        ]}
      />
      <View
        style={[
          styles.sparkle,
          {
            width: starSm,
            height: starSm,
            borderRadius: Math.round(starSm * 0.22),
            backgroundColor: theme.accentSecondary,
            top: Math.round(size * 0.44),
            right: Math.round(size * 0.08),
            transform: [{ rotate: '45deg' }],
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    overflow: 'hidden',
    position: 'relative',
  },
  cutout: {
    position: 'absolute',
  },
  sparkle: {
    position: 'absolute',
  },
});
