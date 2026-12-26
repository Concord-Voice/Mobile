/**
 * Full-screen in-window App Lock overlay (never uses <Modal>, preserving Android FLAG_SECURE).
 * Supports biometric re-unlock, password fallback (re-hydrating native key handles),
 * and a Log out escape hatch.
 */
import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

export type AppLockOverlayProps = Readonly<{
  error: string | null;
  canUseBiometrics: boolean;
  canUsePassword?: boolean;
  onUnlockBiometric: () => Promise<void>;
  onUnlockPassword: (password: string) => Promise<void>;
  onLogOut: () => Promise<void>;
}>;

export function AppLockOverlay({
  error,
  canUseBiometrics,
  canUsePassword = true,
  onUnlockBiometric,
  onUnlockPassword,
  onLogOut,
}: AppLockOverlayProps) {
  const theme = useTheme();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const runAction = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordUnlock = async () => {
    if (busy || password.length === 0) return;
    const submitted = password;
    setPassword('');
    await runAction(() => onUnlockPassword(submitted));
  };

  return (
    <View
      testID="app-lock-overlay"
      style={[
        StyleSheet.absoluteFill,
        styles.container,
        { backgroundColor: theme.bgPrimary },
      ]}
    >
      <View
        style={[
          styles.card,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
      >
        <Text style={[displayFontStyle(24), styles.title, { color: theme.text }]}>
          Concord Locked
        </Text>
        <Text
          style={[
            bodyFontStyle(13.5),
            styles.subtitle,
            { color: theme.textMuted },
          ]}
        >
          Your encryption keys were released while locked. Authenticate to
          continue.
        </Text>

        {canUseBiometrics ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Unlock with biometrics"
            disabled={busy}
            style={[
              styles.primaryButton,
              { backgroundColor: theme.accent },
              busy ? styles.busyOpacity : undefined,
            ]}
            onPress={() => {
              runAction(onUnlockBiometric).catch(() => {});
            }}
          >
            <Text style={[bodyFontStyle(14.5, true), styles.primaryButtonText]}>
              Unlock with Biometrics
            </Text>
          </Pressable>
        ) : null}

        {canUsePassword ? (
          <>
            <TextInput
              accessibilityLabel="Account password"
              value={password}
              onChangeText={setPassword}
              placeholder="Account password"
              placeholderTextColor={theme.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              style={[
                styles.input,
                bodyFontStyle(14),
                {
                  color: theme.text,
                  borderColor: theme.border,
                  backgroundColor: theme.bgPrimary,
                },
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Unlock with password"
              disabled={busy || password.length === 0}
              style={[
                styles.secondaryButton,
                { borderColor: theme.border },
                busy || password.length === 0 ? styles.disabledOpacity : undefined,
              ]}
              onPress={() => {
                handlePasswordUnlock().catch(() => {});
              }}
            >
              <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
                Unlock with Password
              </Text>
            </Pressable>
          </>
        ) : null}

        {!canUsePassword && !canUseBiometrics ? (
          <Text
            style={[
              bodyFontStyle(13),
              styles.subtitle,
              { color: theme.textMuted },
            ]}
          >
            Biometric unlock is unavailable for this session. Log out to sign in
            again.
          </Text>
        ) : null}

        {error ? (
          <Text
            style={[bodyFontStyle(13), styles.error, { color: theme.danger }]}
          >
            {error}
          </Text>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Log out"
          disabled={busy}
          style={styles.logoutButton}
          onPress={() => {
            runAction(onLogOut).catch(() => {});
          }}
        >
          <Text style={[bodyFontStyle(13.5, true), { color: theme.danger }]}>
            Log out
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    zIndex: 1000,
  },
  card: {
    width: '100%',
    maxWidth: 400,
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: 20,
    gap: 12,
  },
  title: {
    textAlign: 'center',
  },
  subtitle: {
    textAlign: 'center',
    marginBottom: 4,
  },
  primaryButton: {
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryButtonText: {
    color: '#ffffff',
  },
  busyOpacity: {
    opacity: 0.6,
  },
  disabledOpacity: {
    opacity: 0.5,
  },
  secondaryButton: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 11,
    alignItems: 'center',
  },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  error: {
    textAlign: 'center',
  },
  logoutButton: {
    paddingVertical: 8,
    alignItems: 'center',
  },
});
