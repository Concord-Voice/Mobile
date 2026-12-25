/**
 * Registration email verification & Account Recovery verification/reset screens.
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../state/session';
import {
  AuthErrorLine,
  AuthField,
  AuthSubmit,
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

export function RecoveryReset() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const busy = useSession(s => s.busy);
  const { completeRecoveryResetAccount, cancelRecovery } = useSession();
  const [newPassword, setNewPassword] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  const submit = () => {
    const pw = newPassword;
    setNewPassword('');
    completeRecoveryResetAccount(pw).catch(() => {});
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
        Reset account keys
      </Text>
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
      <AuthField
        label="New password"
        value={newPassword}
        onChangeText={setNewPassword}
        secure
        placeholder="At least 8 characters"
      />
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
      <AuthErrorLine />
      <AuthSubmit
        title="Reset password and keys"
        disabled={newPassword.length < 8 || !acknowledged}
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
});
