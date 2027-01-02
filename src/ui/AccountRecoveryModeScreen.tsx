import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { copyToClipboard } from '../ConcordCrypto';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
  useTheme,
} from './theme';

export interface AccountRecoveryModeScreenProps {
  readonly hasActiveSession: boolean;
  readonly portalUrl: string | null;
  readonly onExit: () => void | Promise<void>;
}

const COPIED_FEEDBACK_MS = 2500;

function VerifiedPortalActions({
  portalUrl,
}: Readonly<{ portalUrl: string }>) {
  const theme = useTheme();
  const [openError, setOpenError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleOpenPortal = async () => {
    setOpenError(null);
    try {
      await Linking.openURL(portalUrl);
    } catch {
      setOpenError(
        'Could not open your browser automatically. Copy the link below and open it in a trusted browser.',
      );
    }
  };

  const handleCopyPortal = async () => {
    setCopyError(null);
    try {
      await copyToClipboard(portalUrl, { sensitive: false });
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, COPIED_FEEDBACK_MS);
    } catch {
      setCopyError('Could not copy the link. Select and copy the URL below.');
    }
  };

  return (
    <View style={styles.portalSection}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open Recovery Portal"
        onPress={() => {
          handleOpenPortal().catch(() => {});
        }}
        style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
      >
        <Text style={[bodyFontStyle(15.5, true), { color: theme.onBrand }]}>
          Open Recovery Portal
        </Text>
      </Pressable>

      {openError ? (
        <Text
          accessibilityRole="alert"
          style={[bodyFontStyle(13.5), styles.lineHeight, { color: theme.danger }]}
        >
          {openError}
        </Text>
      ) : null}

      <View
        style={[
          styles.urlCard,
          {
            backgroundColor: theme.bgSecondary,
            borderColor: theme.border,
          },
        ]}
      >
        <Text style={[bodyFontStyle(12, true), { color: theme.textMuted }]}>
          Recovery portal link
        </Text>
        <Text
          selectable
          accessibilityLabel={`Recovery portal URL ${portalUrl}`}
          style={[
            bodyFontStyle(13.5),
            styles.urlText,
            { color: theme.linkColor },
          ]}
        >
          {portalUrl}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copied ? 'Portal link copied' : 'Copy portal link'}
          onPress={() => {
            handleCopyPortal().catch(() => {});
          }}
          style={[
            styles.copyBtn,
            {
              backgroundColor: theme.bgTertiary,
              borderColor: theme.border,
            },
          ]}
        >
          <Text style={[bodyFontStyle(13.5, true), { color: theme.text }]}>
            {copied ? 'Copied' : 'Copy portal link'}
          </Text>
        </Pressable>
        {copyError ? (
          <Text
            accessibilityRole="alert"
            style={[bodyFontStyle(12.5), { color: theme.danger }]}
          >
            {copyError}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function UnverifiedPortalNotice() {
  const theme = useTheme();
  return (
    <View
      style={[
        styles.urlCard,
        {
          backgroundColor: theme.bgSecondary,
          borderColor: theme.border,
        },
      ]}
    >
      <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
        Recovery portal link unavailable
      </Text>
      <Text
        style={[
          bodyFontStyle(13.5),
          styles.lineHeight,
          { color: theme.textSecondary },
        ]}
      >
        The server&apos;s recovery portal URL could not be verified. Open your
        server&apos;s /recovery/ URL directly in a trusted browser to finish
        recovery.
      </Text>
    </View>
  );
}

export function AccountRecoveryModeScreen({
  hasActiveSession,
  portalUrl,
  onExit,
}: Readonly<AccountRecoveryModeScreenProps>) {
  const theme = useTheme();
  const [exiting, setExiting] = useState(false);
  const exitingRef = useRef(false);

  const handleExit = async () => {
    if (exitingRef.current) return;
    exitingRef.current = true;
    setExiting(true);
    try {
      await onExit();
    } finally {
      exitingRef.current = false;
      setExiting(false);
    }
  };

  const exitLabel = hasActiveSession ? 'Log out' : 'Back to Sign In';

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: theme.bgPrimary }]}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.content}>
          <View
            style={[
              styles.badge,
              {
                backgroundColor: theme.bgSecondary,
                borderColor: theme.danger,
              },
            ]}
          >
            <Text style={[bodyFontStyle(12, true), { color: theme.danger }]}>
              Containment active
            </Text>
          </View>

          <Text
            accessibilityRole="header"
            style={[displayFontStyle(26), { color: theme.text }]}
          >
            Account in Recovery Mode
          </Text>

          <Text
            style={[
              bodyFontStyle(14.5),
              styles.lineHeight,
              { color: theme.textSecondary },
            ]}
          >
            Your sessions are paused and your messages and account data are
            hidden until account recovery finishes.
          </Text>

          <View
            style={[
              styles.warningCard,
              {
                backgroundColor: theme.bgSecondary,
                borderColor: theme.border,
                borderLeftColor: theme.danger,
              },
            ]}
          >
            <Text style={[bodyFontStyle(13.5, true), { color: theme.text }]}>
              Check your device before continuing
            </Text>
            <Text
              style={[
                bodyFontStyle(13.5),
                styles.lineHeight,
                { color: theme.textSecondary },
              ]}
            >
              If you think this device may be compromised or infected with
              malware, complete recovery from a separate trusted device on a
              cellular network instead.
            </Text>
          </View>

          {portalUrl ? (
            <VerifiedPortalActions portalUrl={portalUrl} />
          ) : (
            <UnverifiedPortalNotice />
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={exitLabel}
            accessibilityState={{ disabled: exiting, busy: exiting }}
            disabled={exiting}
            onPress={() => {
              handleExit().catch(() => {});
            }}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: theme.bgSecondary,
                borderColor: theme.border,
              },
              exiting && styles.disabled,
            ]}
          >
            {exiting ? (
              <ActivityIndicator color={theme.text} />
            ) : (
              <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
                {exitLabel}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingVertical: 24,
  },
  content: {
    gap: 16,
  },
  badge: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radii.pill,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  warningCard: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 6,
  },
  portalSection: {
    gap: 12,
  },
  urlCard: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  urlText: {
    lineHeight: 20,
  },
  primaryBtn: {
    borderRadius: radii.lg,
    paddingVertical: 14,
    alignItems: 'center',
  },
  copyBtn: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 10,
    alignItems: 'center',
    marginTop: 2,
  },
  secondaryBtn: {
    borderWidth: 1,
    borderRadius: radii.lg,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 4,
  },
  disabled: {
    opacity: 0.5,
  },
  lineHeight: {
    lineHeight: 21,
  },
});
