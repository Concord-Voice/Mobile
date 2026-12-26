/**
 * Settings › Privacy & Safety screen:
 * - App Lock toggle & Lock Now action
 * - Inactivity auto-lock timer chips
 * - App-Switcher privacy shield (FLAG_SECURE / SceneDelegate blur)
 * - Device attestation status (Apple App Attest / Google Play Integrity)
 * - Safety Number & Verified Devices summary
 */
import { useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { nativeAttester } from '../ConcordAttest';
import { authenticateAppLock } from '../ConcordSecurity';
import {
  INACTIVITY_TIMEOUT_OPTIONS,
  useSecurityStore,
} from '../stores/securityStore';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

function timeoutLabel(seconds: number): string {
  if (seconds === 0) return 'Immediate';
  if (seconds < 60) return `${seconds}s`;
  return `${Math.round(seconds / 60)}m`;
}

function formatAttestationLabel(
  platform: string,
  supported: boolean,
  reason?: string,
): string {
  const name =
    platform === 'android' ? 'Google Play Integrity' : 'Apple App Attest';
  if (supported) return `${name} — Active`;
  if (reason === 'unconfigured') return `${name} — Not configured`;
  if (reason === 'sdk_not_linked') return `${name} — Not enabled in build`;
  if (reason === 'play_services_unavailable') {
    return `${name} — Unavailable on this device`;
  }
  return `${name} — Unavailable`;
}

export function PrivacySafetyScreen({
  onBack,
  onLockNow,
}: Readonly<{ onBack: () => void; onLockNow?: () => void }>) {
  const theme = useTheme();
  const appLockEnabled = useSecurityStore(s => s.appLockEnabled);
  const inactivityTimeoutSec = useSecurityStore(s => s.inactivityTimeoutSec);
  const privacyScreenEnabled = useSecurityStore(s => s.privacyScreenEnabled);
  const ownSafetyNumber = useSecurityStore(s => s.ownSafetyNumber);
  const verifiedDevices = useSecurityStore(s => s.verifiedDevices);
  const updatePrefs = useSecurityStore(s => s.updatePrefs);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [attestStatus, setAttestStatus] = useState('Checking…');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const attester = nativeAttester();
    if (!attester) {
      setAttestStatus(
        formatAttestationLabel(Platform.OS, false, 'sdk_not_linked'),
      );
      return;
    }
    attester
      .info()
      .then(info => {
        if (!live) return;
        setAttestStatus(
          formatAttestationLabel(
            info.platform ?? Platform.OS,
            info.supported,
            info.reason,
          ),
        );
      })
      .catch(() => {
        if (live) {
          setAttestStatus(formatAttestationLabel(Platform.OS, false));
        }
      });
    return () => {
      live = false;
    };
  }, []);

  const toggleAppLock = async () => {
    if (busy) return;
    setBusy(true);
    setStatusMessage(null);
    try {
      if (!appLockEnabled) {
        try {
          await authenticateAppLock('Enable Concord App Lock');
        } catch {
          setStatusMessage(
            'Biometrics or device passcode is required to enable App Lock.',
          );
          return;
        }
        await updatePrefs({ appLockEnabled: true });
        setStatusMessage('App Lock enabled.');
        return;
      }
      try {
        await authenticateAppLock('Disable Concord App Lock');
      } catch {
        setStatusMessage(
          'Biometrics or device passcode is required to disable App Lock.',
        );
        return;
      }
      await updatePrefs({ appLockEnabled: false });
      setStatusMessage('App Lock disabled.');
    } catch {
      setStatusMessage('Could not update App Lock setting.');
    } finally {
      setBusy(false);
    }
  };

  const togglePrivacyScreen = async () => {
    setStatusMessage(null);
    try {
      await updatePrefs({ privacyScreenEnabled: !privacyScreenEnabled });
    } catch {
      setStatusMessage('Could not update privacy screen setting.');
    }
  };

  return (
    <ScrollView
      style={[styles.screen, { backgroundColor: theme.bgPrimary }]}
      contentContainerStyle={styles.content}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        style={styles.back}
        onPress={onBack}
      >
        <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
          ‹ Back
        </Text>
      </Pressable>

      <Text style={[displayFontStyle(24), { color: theme.text }]}>
        Privacy {'&'} Safety
      </Text>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
      >
        <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
          App Lock
        </Text>
        <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
          Releases unlocked encryption keys when locked and requires biometrics
          or password to resume.
        </Text>
        <View style={styles.row}>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="App Lock"
            accessibilityState={{ checked: appLockEnabled }}
            style={[
              styles.chip,
              {
                borderColor: appLockEnabled ? theme.accent : theme.border,
                backgroundColor: appLockEnabled
                  ? theme.bgActive
                  : theme.bgPrimary,
              },
            ]}
            onPress={() => {
              toggleAppLock().catch(() => {});
            }}
          >
            <Text style={[bodyFontStyle(13.5, true), { color: theme.text }]}>
              {appLockEnabled ? 'Enabled' : 'Disabled'}
            </Text>
          </Pressable>

          {appLockEnabled && onLockNow ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Lock now"
              style={[
                styles.chip,
                { borderColor: theme.border, backgroundColor: theme.bgPrimary },
              ]}
              onPress={onLockNow}
            >
              <Text style={[bodyFontStyle(13.5, true), { color: theme.text }]}>
                Lock now
              </Text>
            </Pressable>
          ) : null}
        </View>

        <Text
          style={[
            bodyFontStyle(12, true),
            styles.subLabel,
            { color: theme.textMuted },
          ]}
        >
          AUTO-LOCK TIMER
        </Text>
        <View style={styles.chipRow}>
          {INACTIVITY_TIMEOUT_OPTIONS.map(sec => {
            const active = inactivityTimeoutSec === sec;
            return (
              <Pressable
                key={sec}
                accessibilityRole="button"
                accessibilityLabel={`Auto-lock ${timeoutLabel(sec)}`}
                accessibilityState={{ selected: active }}
                style={[
                  styles.chip,
                  {
                    borderColor: active ? theme.accent : theme.border,
                    backgroundColor: active ? theme.bgActive : theme.bgPrimary,
                  },
                ]}
                onPress={() => {
                  updatePrefs({ inactivityTimeoutSec: sec }).catch(() => {});
                }}
              >
                <Text style={[bodyFontStyle(13, active), { color: theme.text }]}>
                  {timeoutLabel(sec)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {statusMessage ? (
          <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
            {statusMessage}
          </Text>
        ) : null}
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
      >
        <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
          App-Switcher Privacy
        </Text>
        <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
          Hides app content in task switchers and blocks screenshots on Android.
        </Text>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Hide app in switcher"
          accessibilityState={{ checked: privacyScreenEnabled }}
          style={[
            styles.chip,
            styles.selfStart,
            {
              borderColor: privacyScreenEnabled ? theme.accent : theme.border,
              backgroundColor: privacyScreenEnabled
                ? theme.bgActive
                : theme.bgPrimary,
            },
          ]}
          onPress={() => {
            togglePrivacyScreen().catch(() => {});
          }}
        >
          <Text style={[bodyFontStyle(13.5, true), { color: theme.text }]}>
            {privacyScreenEnabled ? 'On' : 'Off'}
          </Text>
        </Pressable>
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
      >
        <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
          Device Attestation
        </Text>
        <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
          {attestStatus}
        </Text>
      </View>

      <View
        style={[
          styles.card,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
      >
        <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
          Safety Number {'&'} Verified Devices
        </Text>
        {ownSafetyNumber ? (
          <Text
            selectable
            style={[bodyFontStyle(13, true), { color: theme.text }]}
          >
            {ownSafetyNumber}
          </Text>
        ) : (
          <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
            Safety number appears once your account-key authority chain is
            verified.
          </Text>
        )}
        {verifiedDevices.length > 0 ? (
          verifiedDevices.map(dev => (
            <Text
              key={dev.id}
              style={[bodyFontStyle(13), { color: theme.textSecondary }]}
            >
              {dev.label} ({dev.active ? 'Active' : 'Inactive'})
            </Text>
          ))
        ) : (
          <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
            No verified devices recorded yet.
          </Text>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { padding: 16, gap: 14 },
  back: { alignSelf: 'flex-start', paddingVertical: 4 },
  card: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: 14,
    gap: 10,
  },
  row: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  chipRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  chip: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  selfStart: { alignSelf: 'flex-start' },
  subLabel: { marginTop: 4 },
});
