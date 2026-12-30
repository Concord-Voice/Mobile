/**
 * Registration email verification & Account Recovery verification/reset screens.
 */
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isRegistrationPasswordValid } from '../core/registration';
import {
  RequesterDeviceRecoveryAttempt,
  type DeviceRecoveryView,
} from '../e2ee/trustedDeviceRecovery';
import { useSession } from '../state/session';
import {
  AuthErrorLine,
  AuthField,
  AuthSubmit,
  PasswordRule,
} from './SignIn';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

export function RegisterVerify({ email }: Readonly<{ email: string }>) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const busy = useSession(s => s.busy);
  const { verifyRegistration, resendRegistrationCode, cancelRegistration } =
    useSession();
  const [code, setCode] = useState('');

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: theme.bgPrimary,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        disabled={busy}
        style={styles.back}
        onPress={cancelRegistration}
      >
        <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
          ‹ Back
        </Text>
      </Pressable>
      <Text style={[displayFontStyle(24), { color: theme.text }]}>
        Check your email
      </Text>
      <Text style={[bodyFontStyle(14), styles.bodyText, { color: theme.textMuted }]}>
        Enter the 6-digit verification code sent to {email}.
      </Text>
      <AuthField
        label="Verification code"
        value={code}
        onChangeText={setCode}
        keyboard="number-pad"
        placeholder="000000"
      />
      <AuthErrorLine />
      <AuthSubmit
        title="Verify"
        disabled={code.trim().length < 6}
        onPress={() => verifyRegistration(code).catch(() => {})}
      />
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => resendRegistrationCode().catch(() => {})}
      >
        <Text
          style={[
            bodyFontStyle(13.5, true),
            styles.center,
            { color: theme.linkColor },
          ]}
        >
          Resend code
        </Text>
      </Pressable>
    </View>
  );
}

export function RecoveryVerify({
  email,
  format,
}: Readonly<{ email: string; format: 'code' | 'token' }>) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const busy = useSession(s => s.busy);
  const { verifyRecovery, cancelRecovery } = useSession();
  const [value, setValue] = useState('');
  const isToken = format === 'token';

  const submit = () => {
    const submitted = value;
    setValue('');
    verifyRecovery(isToken ? { token: submitted } : { code: submitted }).catch(
      () => {},
    );
  };

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: theme.bgPrimary,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        disabled={busy}
        style={styles.back}
        onPress={cancelRecovery}
      >
        <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
          ‹ Back
        </Text>
      </Pressable>
      <Text style={[displayFontStyle(24), { color: theme.text }]}>
        {isToken ? 'Enter recovery key' : 'Enter recovery code'}
      </Text>
      <Text style={[bodyFontStyle(14), styles.bodyText, { color: theme.textMuted }]}>
        {isToken
          ? `Paste the recovery key emailed to ${email}.`
          : `Enter the 6-digit recovery code sent to ${email}.`}
      </Text>
      <AuthField
        label={isToken ? 'Recovery key' : 'Recovery code'}
        value={value}
        onChangeText={setValue}
        keyboard={isToken ? undefined : 'number-pad'}
        placeholder={isToken ? 'Paste key from email' : '000000'}
      />
      <AuthErrorLine />
      <AuthSubmit
        title="Verify"
        disabled={value.trim().length < 6}
        onPress={submit}
      />
    </View>
  );
}

type RecoveryMode = 'key' | 'device' | 'reset';

function defaultRecoveryMode(
  hasRecoveryKey?: boolean,
  hasTrustedDevices?: boolean,
): RecoveryMode {
  if (hasRecoveryKey) return 'key';
  if (hasTrustedDevices) return 'device';
  return 'reset';
}

function canSubmitRecovery(
  mode: RecoveryMode,
  newPassword: string,
  recoveryKey: string,
  acknowledged: boolean,
  deviceStatus?: DeviceRecoveryView['status'],
): boolean {
  if (!isRegistrationPasswordValid(newPassword)) return false;
  if (mode === 'key') return recoveryKey.trim().length > 0;
  if (mode === 'device') return deviceStatus === 'complete';
  return acknowledged;
}

function DeviceRecoverySection({
  deviceView,
  onStart,
  onConfirm,
  onPoll,
}: Readonly<{
  deviceView: DeviceRecoveryView | null;
  onStart: () => void;
  onConfirm: () => void;
  onPoll: () => void;
}>) {
  const theme = useTheme();
  const canPoll =
    deviceView?.status === 'pending' ||
    deviceView?.status === 'offered' ||
    deviceView?.status === 'approved-locked';
  const canRestart =
    deviceView?.status === 'error' || deviceView?.status === 'rejected';

  return (
    <View
      style={[
        styles.warningBox,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      {deviceView ? (
        <>
          <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
            Status: {deviceView.status}
          </Text>
          {deviceView.fingerprint ? (
            <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
              {deviceView.fingerprint}
            </Text>
          ) : null}
          {deviceView.status === 'offered' && !deviceView.confirmed ? (
            <Pressable
              accessibilityRole="button"
              style={[styles.checkRow, { borderColor: theme.accent }]}
              onPress={onConfirm}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.accent }]}>
                Fingerprints match on both devices
              </Text>
            </Pressable>
          ) : null}
          {canPoll ? (
            <Pressable
              accessibilityRole="button"
              style={[styles.checkRow, { borderColor: theme.border }]}
              onPress={onPoll}
            >
              <Text style={[bodyFontStyle(13), { color: theme.text }]}>
                Check status
              </Text>
            </Pressable>
          ) : null}
          {deviceView.error ? (
            <Text style={[bodyFontStyle(13), { color: theme.danger }]}>
              {deviceView.error}
            </Text>
          ) : null}
          {canRestart ? (
            <Pressable
              accessibilityRole="button"
              style={[styles.checkRow, { borderColor: theme.accent }]}
              onPress={onStart}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.accent }]}>
                Start new device request
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : (
        <Pressable
          accessibilityRole="button"
          style={[styles.checkRow, { borderColor: theme.accent }]}
          onPress={onStart}
        >
          <Text style={[bodyFontStyle(13.5, true), { color: theme.accent }]}>
            Request approval from trusted device
          </Text>
        </Pressable>
      )}
    </View>
  );
}

export function RecoveryReset({
  recoveryToken,
  hasRecoveryKey,
  hasTrustedDevices,
}: Readonly<{
  recoveryToken?: string;
  hasRecoveryKey?: boolean;
  hasTrustedDevices?: boolean;
}> = {}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const busy = useSession(s => s.busy);
  const api = useSession(s => s.api);
  const completeRecoveryResetAccount = useSession(
    s => s.completeRecoveryResetAccount,
  );
  const completeRecoveryWithKey = useSession(s => s.completeRecoveryWithKey);
  const completeRecoveryWithDeviceHandle = useSession(
    s => s.completeRecoveryWithDeviceHandle,
  );
  const cancelRecovery = useSession(s => s.cancelRecovery);
  const [mode, setMode] = useState<RecoveryMode>(
    defaultRecoveryMode(hasRecoveryKey, hasTrustedDevices),
  );
  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [deviceView, setDeviceView] = useState<DeviceRecoveryView | null>(null);
  const attemptRef = useRef<RequesterDeviceRecoveryAttempt | null>(null);

  useEffect(() => {
    return () => {
      attemptRef.current?.dispose();
      attemptRef.current = null;
    };
  }, []);

  const startDeviceRequest = async () => {
    if (!api || !recoveryToken) return;
    attemptRef.current?.dispose();
    const attempt = new RequesterDeviceRecoveryAttempt(
      api,
      recoveryToken,
      next => setDeviceView(next),
    );
    attemptRef.current = attempt;
    await attempt.start();
  };

  const submit = () => {
    const pw = newPassword;
    setNewPassword('');
    if (mode === 'key') {
      const rk = recoveryKey;
      setRecoveryKey('');
      completeRecoveryWithKey(rk, pw).catch(() => {});
      return;
    }
    if (mode === 'device') {
      const handle = attemptRef.current?.takeRecoveredKeyHandle();
      if (handle)
        completeRecoveryWithDeviceHandle(handle, pw)
          .then(() => {
            // The recovered key works once, so a failed reset needs a new request.
            if (useSession.getState().stage.kind === 'recovery_reset')
              setDeviceView({
                status: 'error',
                fingerprint: '',
                confirmed: false,
                error: 'The reset did not finish. Start a new request.',
                retryAt: 0,
              });
          })
          .catch(() => {});
      return;
    }
    completeRecoveryResetAccount(pw).catch(() => {});
  };

  const modeTabs: Array<{ id: RecoveryMode; label: string }> = [
    ...(hasRecoveryKey ? [{ id: 'key' as const, label: 'Recovery Key' }] : []),
    ...(hasTrustedDevices
      ? [{ id: 'device' as const, label: 'Trusted Device' }]
      : []),
    { id: 'reset', label: 'Reset Keys' },
  ];

  const canSubmit = canSubmitRecovery(
    mode,
    newPassword,
    recoveryKey,
    acknowledged,
    deviceView?.status,
  );

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: theme.bgPrimary,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        disabled={busy}
        style={styles.back}
        onPress={cancelRecovery}
      >
        <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
          ‹ Back
        </Text>
      </Pressable>
      <Text style={[displayFontStyle(24), { color: theme.text }]}>
        {mode === 'reset' ? 'Reset account keys' : 'Recover encryption keys'}
      </Text>
      {modeTabs.length > 1 ? (
        <View style={styles.modeRow}>
          {modeTabs.map(tab => (
            <Pressable
              key={tab.id}
              accessibilityRole="button"
              accessibilityState={{ selected: mode === tab.id }}
              style={[
                styles.modeChip,
                {
                  borderColor: mode === tab.id ? theme.accent : theme.border,
                  backgroundColor: theme.bgSecondary,
                },
              ]}
              onPress={() => setMode(tab.id)}
            >
              <Text style={[bodyFontStyle(12.5, mode === tab.id), { color: theme.text }]}>
                {tab.label}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {mode === 'key' ? (
        <AuthField
          label="Account recovery key"
          value={recoveryKey}
          onChangeText={setRecoveryKey}
          placeholder="Paste your Base58 recovery key"
        />
      ) : null}

      {mode === 'device' ? (
        <DeviceRecoverySection
          deviceView={deviceView}
          onStart={() => {
            startDeviceRequest().catch(() => {});
          }}
          onConfirm={() => {
            attemptRef.current?.confirmMatch().catch(() => {});
          }}
          onPoll={() => {
            attemptRef.current?.poll().catch(() => {});
          }}
        />
      ) : null}

      {mode === 'reset' ? (
        <View
          style={[
            styles.warningBox,
            { backgroundColor: theme.bgSecondary, borderColor: theme.danger },
          ]}
        >
          <Text style={[bodyFontStyle(13.5, true), { color: theme.danger }]}>
            Encrypted history will be reset
          </Text>
          <Text
            style={[bodyFontStyle(13), styles.warningBody, { color: theme.textSecondary }]}
          >
            Setting a new password without your recovery phrase generates fresh
            encryption keys. Previous encrypted messages cannot be decrypted.
          </Text>
        </View>
      ) : null}

      <AuthField
        label="New password"
        value={newPassword}
        onChangeText={setNewPassword}
        secure
        placeholder="12–128 bytes"
      />
      <PasswordRule />
      {mode === 'reset' ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: acknowledged }}
          style={[
            styles.checkRow,
            {
              borderColor: acknowledged ? theme.accent : theme.border,
              backgroundColor: theme.bgSecondary,
            },
          ]}
          onPress={() => setAcknowledged(prev => !prev)}
        >
          <Text style={[bodyFontStyle(13.5), { color: theme.text }]}>
            {acknowledged ? '☑ ' : '☐ '}I understand my old encrypted history will
            be permanently unreadable.
          </Text>
        </Pressable>
      ) : null}
      <AuthErrorLine />
      <AuthSubmit
        title={mode === 'reset' ? 'Reset password and keys' : 'Recover and set password'}
        disabled={!canSubmit}
        onPress={submit}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 14,
  },
  back: { alignSelf: 'flex-start', paddingVertical: 6 },
  bodyText: { lineHeight: 20 },
  warningBody: { lineHeight: 19 },
  center: { textAlign: 'center', padding: 8 },
  warningBox: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 14,
    gap: 6,
  },
  checkRow: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 12,
  },
  modeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  modeChip: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
});
