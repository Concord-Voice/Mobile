/**
 * Prototype network connection banner:
 * offline (+ Retry) -> reconnecting (spinner) -> just_connected (check) -> hidden.
 */
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { ShellConnectionState } from '../../stores/uiStore';
import { bodyFontStyle, useTheme } from '../theme';

export interface ConnectionBannerProps {
  state: ShellConnectionState;
  onRetry?: () => void;
}

export function ConnectionBanner({
  state,
  onRetry,
}: Readonly<ConnectionBannerProps>) {
  const theme = useTheme();
  if (state === 'connected') return null;

  const isOffline = state === 'offline';
  const isReconnecting = state === 'reconnecting';
  const bg = isOffline
    ? theme.danger
    : isReconnecting
      ? theme.statusConnecting
      : theme.statusConnected;
  const fg = isReconnecting ? '#0d0821' : '#ffffff';
  const label = isOffline
    ? 'Offline — check your connection'
    : isReconnecting
      ? 'Reconnecting…'
      : 'Connected';

  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.banner, { backgroundColor: bg }]}
    >
      {isReconnecting ? (
        <ActivityIndicator size="small" color={fg} />
      ) : null}
      <Text style={[bodyFontStyle(13, true), { color: fg }]}>{label}</Text>
      {isOffline && onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Retry connection"
          style={styles.retryBtn}
          onPress={onRetry}
        >
          <Text style={[bodyFontStyle(12, true), styles.retryText]}>
            Retry
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  retryBtn: {
    marginLeft: 6,
    paddingHorizontal: 12,
    paddingVertical: 3,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.55)',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  retryText: {
    color: '#ffffff',
  },
});
