/**
 * In-session forgot-password E2EE key reset flow.
 *
 * Resets the user's password via an email verification code, requiring an
 * explicit data-loss acknowledgment before generating a new account key pair.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { isRegistrationPasswordValid } from '../../core/registration';
import {
  performForgotPasswordReset,
  type SecondaryMFACredential,
} from '../../e2ee/passwordChange';
import { fetchCredentialSettings } from '../../e2ee/splitCredential';
import { useActivePostRecoveryCooldown } from '../../hooks/useActivePostRecoveryCooldown';
import { describeError, useSession } from '../../state/session';
import { useAccountRecoveryStore } from '../../stores/accountRecoveryStore';
import { useProfileStore } from '../../stores/profileStore';
import { useSecurityStore } from '../../stores/securityStore';
import { bodyFontStyle, radii, useTheme } from '../theme';
import {
  buildOptionalMfaArgs,
  extractSecondaryChallenge,
  getSsoReauthGuidance,
  type SecondaryChallengeState,
  toSendSecondaryMfaRequest,
} from './accountSettingsShared';
import { PostRecoveryCooldownBanner } from './PostRecoveryCooldownBanner';
import {
  type SecondaryMfaResult,
  SecondaryMfaStep,
  type SecondaryMfaSubmission,
  type SendSecondaryCodeRequest,
} from './SecondaryMfaStep';

export interface ForgotPasswordInSessionFlowProps {
  readonly onCancel: () => void;
  readonly onComplete?: () => void;
}

const WEAK_PASSWORD_MESSAGE =
  'Use at least 12 characters and three of these: uppercase letters, lowercase letters, numbers, special characters.';

const DATA_LOSS_LABEL =
  'I understand resetting my password without my old password resets my encrypted keys and clears older encrypted history';

const SSO_REAUTH_GUIDANCE = getSsoReauthGuidance('reset your password');

function validateResetInputs(
  emailCode: string,
  newPassword: string,
  confirmPassword: string,
  acknowledged: boolean,
): string | null {
  if (!emailCode.trim()) return 'Enter the verification code from your email.';
  if (!isRegistrationPasswordValid(newPassword)) return WEAK_PASSWORD_MESSAGE;
  if (newPassword !== confirmPassword) return 'New passwords do not match.';
  if (!acknowledged) {
    return 'Confirm that you understand older encrypted history will be cleared.';
  }
  return null;
}

export function ForgotPasswordInSessionFlow({
  onCancel,
  onComplete,
}: Readonly<ForgotPasswordInSessionFlowProps>) {
  const api = useSession(s => s.api);
  const identity = useSession(s => s.identity);
  const preferencesKeyHandle = useSession(s => s.preferencesKeyHandle);
  const accountId = useSession(s =>
    s.stage.kind === 'signed_in' ? s.stage.userId : null,
  );
  const [scope, setScope] = useState({
    api,
    identity,
    preferencesKeyHandle,
    accountId,
    generation: 0,
  });

  if (
    scope.api !== api ||
    scope.identity !== identity ||
    scope.preferencesKeyHandle !== preferencesKeyHandle ||
    scope.accountId !== accountId
  ) {
    setScope({
      api,
      identity,
      preferencesKeyHandle,
      accountId,
      generation: scope.generation + 1,
    });
    return null;
  }

  return (
    <ForgotPasswordInSessionForm
      key={scope.generation}
      api={api}
      onCancel={onCancel}
      onComplete={onComplete}
    />
  );
}

interface ForgotPasswordInSessionFormProps {
  readonly api: ReturnType<typeof useSession.getState>['api'];
  readonly onCancel: () => void;
  readonly onComplete?: () => void;
}

function ForgotPasswordInSessionForm({
  api,
  onCancel,
  onComplete,
}: Readonly<ForgotPasswordInSessionFormProps>) {
  const theme = useTheme();
  const profile = useProfileStore(s => s.profile);
  const cooldown = useActivePostRecoveryCooldown();
  const locked = useSecurityStore(s => s.locked);

  const [step, setStep] = useState<'send' | 'reset'>('send');
  const [challengeId, setChallengeId] = useState('');
  const [maskedEmail, setMaskedEmail] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [secondaryChallenge, setSecondaryChallenge] =
    useState<SecondaryChallengeState | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    busyRef.current = working;
    return () => {
      busyRef.current = true;
    };
  });

  const clearSensitiveState = () => {
    setEmailCode('');
    setMfaCode('');
    setNewPassword('');
    setConfirmPassword('');
    setAcknowledged(false);
    setSecondaryChallenge(null);
  };

  useEffect(() => {
    if (locked) {
      clearSensitiveState();
      setError(null);
      setStep('send');
      setChallengeId('');
    }
  }, [locked]);

  const assertCurrent = () => {
    if (!mountedRef.current || useSecurityStore.getState().locked) {
      throw new Error('Password reset cancelled.');
    }
    if (useSession.getState().api !== api) {
      throw new Error('Session changed.');
    }
  };

  const handleSendEmailCode = async () => {
    if (!api || busyRef.current || cooldown.active) return;
    busyRef.current = true;
    setWorking(true);
    setError(null);
    try {
      const resp = await api.sendForgotPasswordEmailCode();
      if (!mountedRef.current) return;
      setChallengeId(resp.challenge_id);
      setMaskedEmail(resp.masked_email);
      setStep('reset');
    } catch (err: unknown) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  };

  const applyOutcome = async (
    result: Exclude<
      Awaited<ReturnType<typeof performForgotPasswordReset>>,
      { kind: 'accepted' }
    >,
  ): Promise<SecondaryMfaResult> => {
    if (result.kind === 'secondary_mfa_required') {
      const challenge = extractSecondaryChallenge(result.details);
      if (challenge) {
        setSecondaryChallenge(challenge);
        return {
          ok: false,
          code: 'secondary_mfa_required',
          error: 'Complete secondary verification to finish.',
        };
      }
      setError('Additional verification is required. Use Desktop or web.');
      return { ok: false, error: 'Additional verification is required.' };
    }
    if (result.kind === 'cooldown') {
      if (result.cooldownUntil) {
        useAccountRecoveryStore
          .getState()
          .setCooldown(result.cooldownUntil, 'post_recovery_cooldown');
      }
      clearSensitiveState();
      setError('Password resets are temporarily paused after account recovery.');
      return { ok: false, code: 'post_recovery_cooldown' };
    }
    if (result.kind === 'in_recovery') {
      clearSensitiveState();
      return { ok: false, code: 'account_in_recovery' };
    }
    if (result.kind === 'sso_reauth_required') {
      clearSensitiveState();
      setError(SSO_REAUTH_GUIDANCE);
      return { ok: false, code: 'sso_reauth_required', error: SSO_REAUTH_GUIDANCE };
    }
    if (result.kind === 'ambiguous_failure') {
      clearSensitiveState();
      await useSession.getState().failClosedToReauth(result.message);
      return { ok: false, error: result.message };
    }
    setError(result.message || 'Could not reset your password.');
    return { ok: false, code: result.code, error: result.message };
  };

  const executeReset = async (
    secondary?: Readonly<{
      challengeId: string;
      credential: SecondaryMFACredential;
    }>,
  ): Promise<SecondaryMfaResult> => {
    if (!api || busyRef.current || cooldown.active) {
      return { ok: false, error: 'Cannot reset password right now.' };
    }
    const validationError = validateResetInputs(
      emailCode,
      newPassword,
      confirmPassword,
      acknowledged,
    );
    if (validationError) {
      setError(validationError);
      return { ok: false, error: validationError };
    }
    const signInName = profile?.email ?? profile?.username ?? '';
    if (!signInName) {
      setError('Could not determine your account identifier.');
      return { ok: false, error: 'Account identifier unavailable.' };
    }

    busyRef.current = true;
    setWorking(true);
    setError(null);
    try {
      const settings = await fetchCredentialSettings(signInName, {
        api,
        savedServer: api.apiOrigin,
        assertCurrent,
      });
      const result = await performForgotPasswordReset({
        api,
        assertCurrent,
        newPassword,
        realm: settings.descriptor.realm,
        accountKeyGeneration: settings.descriptor.generation + 1,
        acknowledgeDataLoss: true,
        supplementalMfa: {
          method: 'email_code',
          challenge_id: challengeId,
          code: emailCode.trim(),
        },
        ...buildOptionalMfaArgs(mfaCode, secondary),
      });
      if (result.kind === 'accepted') {
        const ok = await useSession
          .getState()
          .completeForgotPasswordReset(result);
        if (mountedRef.current) {
          clearSensitiveState();
          if (ok) {
            onComplete?.();
          }
        }
        return { ok };
      }
      if (!mountedRef.current) return { ok: false };
      return await applyOutcome(result);
    } catch (err: unknown) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
      return { ok: false };
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  };

  const handleSecondarySubmit = (submission: SecondaryMfaSubmission) =>
    executeReset({
      challengeId: submission.secondaryChallengeId,
      credential: submission.secondaryMfa,
    });

  const handleSendSecondaryCode = async (req: SendSecondaryCodeRequest) => {
    if (!api) throw new Error('Session unavailable.');
    const resp = await api.sendSecondaryMfaCode(toSendSecondaryMfaRequest(req));
    return { retry_after: resp.retry_after };
  };

  const handleCancel = () => {
    clearSensitiveState();
    onCancel();
  };

  const disabled = working || cooldown.active || !api;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
        Reset Password
      </Text>

      {cooldown.active ? (
        <PostRecoveryCooldownBanner cooldownUntil={cooldown.cooldownUntil} />
      ) : null}

      {secondaryChallenge ? (
        <SecondaryMfaStep
          challengeId={secondaryChallenge.challengeId}
          methods={secondaryChallenge.methods}
          backupEmails={secondaryChallenge.backupEmails}
          phoneMfa={secondaryChallenge.phoneMfa}
          onSendCode={handleSendSecondaryCode}
          onSubmit={handleSecondarySubmit}
          onCancel={() => {
            setSecondaryChallenge(null);
            setError(null);
          }}
          busy={working}
        />
      ) : null}
      {!secondaryChallenge && step === 'send' ? (
        <View style={styles.form}>
          <Text
            style={[
              bodyFontStyle(13.5),
              styles.lineHeight,
              { color: theme.textSecondary },
            ]}
          >
            We can send a verification code to your account email address so you
            can set a new password. Resetting without your old password will
            generate new encrypted keys.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send verification code"
            accessibilityState={{ disabled, busy: working }}
            disabled={disabled}
            onPress={() => {
              handleSendEmailCode().catch(() => {});
            }}
            style={[
              styles.primaryBtn,
              { backgroundColor: theme.accent },
              disabled && styles.disabled,
            ]}
          >
            {working ? (
              <ActivityIndicator color={theme.onAccent} />
                  ) : (
              <Text style={[bodyFontStyle(15, true), { color: theme.onAccent }]}>
                Send verification code
              </Text>
            )}
          </Pressable>
        </View>
      ) : null}
      {!secondaryChallenge && step === 'reset' ? (
        <View style={styles.form}>
          <Text
            style={[
              bodyFontStyle(13),
              styles.lineHeight,
              { color: theme.textSecondary },
            ]}
          >
            Enter the code sent to {maskedEmail || 'your email address'}.
          </Text>
          <TextInput
            accessibilityLabel="Email verification code"
            placeholder="Email verification code"
            placeholderTextColor={theme.textMuted}
            value={emailCode}
            onChangeText={setEmailCode}
            keyboardType="number-pad"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={16}
            editable={!disabled}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          />
          <TextInput
            accessibilityLabel="Authenticator code (optional)"
            placeholder="MFA code (if enabled)"
            placeholderTextColor={theme.textMuted}
            value={mfaCode}
            onChangeText={setMfaCode}
            keyboardType="number-pad"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={16}
            editable={!disabled}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          />
          <TextInput
            accessibilityLabel="New password"
            placeholder="New password"
            placeholderTextColor={theme.textMuted}
            value={newPassword}
            onChangeText={setNewPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            editable={!disabled}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          />
          <TextInput
            accessibilityLabel="Confirm new password"
            placeholder="Confirm new password"
            placeholderTextColor={theme.textMuted}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            editable={!disabled}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgTertiary,
                borderColor: theme.border,
              },
            ]}
          />
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: acknowledged, disabled }}
            disabled={disabled}
            onPress={() => setAcknowledged(prev => !prev)}
            style={[
              styles.checkRow,
              {
                borderColor: acknowledged ? theme.accent : theme.border,
                backgroundColor: theme.bgTertiary,
              },
              disabled && styles.disabled,
            ]}
          >
            <Text
              style={[
                bodyFontStyle(13),
                styles.lineHeight,
                { color: theme.text },
              ]}
            >
              {acknowledged ? '☑ ' : '☐ '}
              {DATA_LOSS_LABEL}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reset password"
            accessibilityState={{ disabled: disabled || !acknowledged, busy: working }}
            disabled={disabled || !acknowledged}
            onPress={() => {
              executeReset().catch(() => {});
            }}
            style={[
              styles.primaryBtn,
              { backgroundColor: theme.danger },
              (disabled || !acknowledged) && styles.disabled,
            ]}
          >
            {working ? (
              <ActivityIndicator color={theme.text} />
                  ) : (
              <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
                Reset password
              </Text>
            )}
          </Pressable>
        </View>
      ) : null}

      {error ? (
        <Text
          accessibilityRole="alert"
          style={[bodyFontStyle(13.5), { color: theme.danger }]}
        >
          {error}
        </Text>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel password reset"
        disabled={working}
        onPress={handleCancel}
        style={styles.linkBtn}
      >
        <Text style={[bodyFontStyle(14), { color: theme.linkColor }]}>
          Cancel
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: 16,
    gap: 12,
  },
  form: {
    gap: 10,
  },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  checkRow: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  primaryBtn: {
    borderRadius: radii.lg,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  linkBtn: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  disabled: {
    opacity: 0.5,
  },
  lineHeight: {
    lineHeight: 19,
  },
});
