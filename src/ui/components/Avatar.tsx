/**
 * Identity avatar using Desktop `schemeColors.ts` palettes, authenticated
 * identity media loading, fallback-on-error, and optional presence dot.
 */
import { useState } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import type { PresenceStatus } from '../../types/auth';
import {
  identityInitialStyle,
  resolveUserColors,
} from '../../utils/schemeColors';
import { bodyFontStyle, useTheme } from '../theme';
import { useIdentityImageSource } from './useIdentityImageSource';
import { useImageBackdrop } from './useImageBackdrop';

const PRESENCE_FALLBACK: Record<PresenceStatus, string> = {
  online: '#43b581',
  dnd: '#f04747',
  offline: '#7f7f9e',
  invisible: '#7f7f9e',
};

export interface AvatarProps {
  name: string;
  size?: number;
  colorScheme?: string | null;
  imageUrl?: string | null;
  serverBase?: string | null;
  status?: PresenceStatus;
  square?: boolean;
  borderColor?: string;
}

export function Avatar({
  name,
  size = 40,
  colorScheme,
  imageUrl,
  serverBase,
  status,
  square = false,
  borderColor,
}: Readonly<AvatarProps>) {
  const theme = useTheme();
  const initial = (name.trim().charAt(0) || '?').toUpperCase();
  const resolved = resolveUserColors(colorScheme);
  const swatch = identityInitialStyle(resolved);
  const imageSource = useIdentityImageSource(imageUrl, serverBase);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const activeSource =
    imageSource && imageSource.uri !== failedUri ? imageSource : undefined;
  const imageBackdrop = useImageBackdrop(activeSource);
  const borderRadius = square ? Math.round(size * 0.32) : size / 2;
  const dotSize = Math.max(10, Math.round(size * 0.3));
  let dotColor: string | undefined;
  if (status === 'online') {
    dotColor = theme.statusConnected;
  } else if (status) {
    dotColor = PRESENCE_FALLBACK[status];
  }
  // Never paint the magenta/pink identity swatch behind a loaded or loading image.
  const backgroundColor = activeSource
    ? (imageBackdrop ?? theme.bgTertiary)
    : (swatch?.backgroundColor ?? theme.accent);

  return (
    <View style={[styles.wrap, { width: size, height: size }]}>
      <View
        style={[
          styles.circle,
          borderColor ? styles.circleBordered : null,
          {
            width: size,
            height: size,
            borderRadius,
            backgroundColor,
            borderColor: borderColor ?? 'transparent',
          },
        ]}
      >
        {activeSource ? (
          <Image
            accessibilityLabel={`${name} avatar`}
            source={activeSource}
            onError={() => setFailedUri(activeSource.uri)}
            style={{ width: size, height: size, borderRadius }}
          />
        ) : (
          <Text
            style={[
              bodyFontStyle(Math.round(size * 0.42), true),
              { color: swatch?.color ?? theme.onBrand },
            ]}
          >
            {initial}
          </Text>
        )}
      </View>
      {dotColor ? (
        <View
          accessibilityLabel={`Status ${status}`}
          style={[
            styles.dot,
            {
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: dotColor,
              borderColor: theme.bgPrimary,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'relative',
    flexShrink: 0,
  },
  circle: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  circleBordered: {
    borderWidth: 2,
  },
  dot: {
    position: 'absolute',
    right: -1,
    bottom: -1,
    borderWidth: 2,
  },
});
