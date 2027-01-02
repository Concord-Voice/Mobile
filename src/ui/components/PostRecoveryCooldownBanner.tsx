import { useEffect, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { bodyFontStyle, radii, useTheme } from '../theme';

export interface PostRecoveryCooldownBannerProps {
  readonly cooldownUntil: string | null;
  readonly compact?: boolean;
  readonly testID?: string;
}

const MAX_TIMEOUT_MS = 2_147_483_647;
const MINUTE_MS = 60_000;

function parseCooldownUntilMs(value: string | null): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatRemainingDuration(remainingMs: number): string {
  if (remainingMs < MINUTE_MS) {
    return 'Less than a minute remaining';
  }
  const totalMinutes = Math.ceil(remainingMs / MINUTE_MS);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m remaining`;
  }
  return `${minutes}m remaining`;
}

export function PostRecoveryCooldownBanner({
  cooldownUntil,
  compact = false,
  testID,
}: Readonly<PostRecoveryCooldownBannerProps>) {
  const theme = useTheme();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const targetMs = parseCooldownUntilMs(cooldownUntil);

  useEffect(() => {
    if (targetMs === null) return undefined;
    const remaining = targetMs - Date.now();
    if (remaining <= 0) return undefined;
    const delay = Math.min(remaining, MINUTE_MS, MAX_TIMEOUT_MS);
    const timer = setTimeout(() => setNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [targetMs, nowMs]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        setNowMs(Date.now());
      }
    });
    return () => sub.remove();
  }, []);

  if (targetMs === null) return null;
  const remainingMs = targetMs - nowMs;
  if (remainingMs <= 0) return null;

  const durationText = formatRemainingDuration(remainingMs);
  const bodySize = compact ? 12.5 : 13.5;

  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      accessibilityLabel={`Email and password changes are temporarily paused after account recovery. ${durationText}.`}
      style={[
        styles.banner,
        compact ? styles.bannerCompact : styles.bannerRegular,
        {
          backgroundColor: theme.bgSecondary,
          borderColor: theme.border,
          borderLeftColor: theme.danger,
        },
      ]}
    >
      <Text style={[bodyFontStyle(bodySize, true), { color: theme.danger }]}>
        Security cooldown active
      </Text>
      <Text
        style={[
          bodyFontStyle(bodySize),
          styles.message,
          { color: theme.textSecondary },
        ]}
      >
        Email and password changes are temporarily paused after account
        recovery. {durationText}.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: radii.md,
    gap: 4,
  },
  bannerRegular: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  bannerCompact: {
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  message: {
    lineHeight: 19,
  },
});
