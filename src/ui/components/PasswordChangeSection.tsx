/**
 * In-session password change section (ADR-0051 split-credential flow).
 *
 * Plaintext passwords exist only in local React state, are never persisted or
 * logged, and are cleared immediately on App Lock, cancel, or completion.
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
import { publicKeySpki } from '../../ConcordCrypto';
import type {
  ApiErrorDetails,
  SendSecondaryMFARequest,
} from '../../core/accountAuthContracts';
import { isRegistrationPasswordValid } from '../../core/registration';
import { isSsoSupported } from '../../core/sso';
import {
  performPasswordChange,
  type SecondaryMFACredential,
  type SecondaryMFARequiredInfo,
} from '../../e2ee/passwordChange';
import { useActivePostRecoveryCooldown } from '../../hooks/useActivePostRecoveryCooldown';
import { describeError, useSession } from '../../state/session';
import { useAccountRecoveryStore } from '../../stores/accountRecoveryStore';
import {
  type CurrentUserProfile,
  useProfileStore,
} from '../../stores/profileStore';
import { useSecurityStore } from '../../stores/securityStore';
import { bodyFontStyle, radii, useTheme } from '../theme';
import { PostRecoveryCooldownBanner } from './PostRecoveryCooldownBanner';
import {
  type SecondaryBackupEmail,
  type SecondaryMfaMethod,
  type SecondaryMfaResult,
  SecondaryMfaStep,
  type SecondaryMfaSubmission,
  type SecondaryPhoneMfa,
  type SendSecondaryCodeRequest,
} from './SecondaryMfaStep';

export interface PasswordChangeSectionProps {
  readonly onOpenForgotPassword: () => void;
}

interface SecondaryChallengeState {
  readonly challengeId: string;
  readonly methods: ReadonlyArray<SecondaryMfaMethod>;
  readonly backupEmails: ReadonlyArray<SecondaryBackupEmail>;
  readonly phoneMfa: SecondaryPhoneMfa | null;
}

interface PasswordChangeScope {
  readonly api: ReturnType<typeof useSession.getState>['api'];
  readonly identity: ReturnType<typeof useSession.getState>['identity'];
  readonly preferencesKeyHandle: ReturnType<
    typeof useSession.getState
  >['preferencesKeyHandle'];
  readonly accountId: string | null;
  readonly generation: number;
}

const WEAK_PASSWORD_MESSAGE =
  'Use at least 12 characters and three of these: uppercase letters, lowercase letters, numbers, special characters.';

const SSO_REAUTH_GUIDANCE =
  'Your account uses single sign-on. Change your password with your identity provider, or use the web Recovery Portal or Desktop app to complete this change.';

function isSsoOnlyProfile(profile: CurrentUserProfile | null): boolean {
  if (!profile) return false;
  if (profile.hasPassword === false) return true;
  const provider = profile.authProvider?.toLowerCase();
  return (
    (provider === 'google' || provider === 'apple') &&
    profile.hasPassword !== true
  );
}

function validatePasswordChangeInputs(
  currentPassword: string,
  newPassword: string,
  confirmPassword: string,
): string | null {
  if (!currentPassword) {
    return 'Enter your current password.';
  }
  if (!isRegistrationPasswordValid(newPassword)) {
    return WEAK_PASSWORD_MESSAGE;
  }
  if (newPassword !== confirmPassword) {
    return 'New passwords do not match.';
  }
  return null;
}

function extractSecondaryChallenge(
  details: SecondaryMFARequiredInfo,
): SecondaryChallengeState | null {
  const raw = details.raw as ApiErrorDetails | undefined;
  const challengeId = raw?.secondary_challenge_id ?? details.challenge_id ?? '';
  const methods = raw?.secondary_methods ?? details.methods ?? [];
  if (!challengeId || methods.length === 0) return null;
  return {
    challengeId,
    methods,
    backupEmails: raw?.backup_emails ?? [],
    phoneMfa: raw?.phone_mfa ?? null,
  };
}

function toSendSecondaryRequest(
  req: SendSecondaryCodeRequest,
): SendSecondaryMFARequest {
  return {
    secondary_challenge_id: req.challenge_id,
    method: req.method,
    ...(req.backup_email_id ? { backup_email_id: req.backup_email_id } : {}),
    ...(req.route ? { route: req.route } : {}),
  };
}

function formatRefusedMessage(status: number, fallback: string): string {
  if (status === 401) {
    return 'Your current password was not accepted. Check it and try again.';
  }
  if (status === 429) {
    return 'Too many attempts. Wait a moment and try again.';
  }
  return fallback || 'Could not update your password. Please try again.';
}

function SsoOnlyPasswordNotice() {
  const theme = useTheme();
  const ssoAvailable = isSsoSupported('google') || isSsoSupported('apple');
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
        Password managed by your SSO provider
      </Text>
      <Text
        style={[
          bodyFontStyle(13.5),
          styles.lineHeight,
          { color: theme.textSecondary },
        ]}
      >
        {ssoAvailable
          ? 'This account signs in with SSO and does not have a local password. Manage your password with your identity provider, or add a password on the web Recovery Portal.'
          : 'This account signs in with SSO and does not have a local password. Native SSO re-authentication is not available in this build, so manage your password with your identity provider or on the web Recovery Portal.'}
      </Text>
    </View>
  );
}

export function PasswordChangeSection({
  onOpenForgotPassword,
}: Readonly<PasswordChangeSectionProps>) {
  const api = useSession(s => s.api);
  const identity = useSession(s => s.identity);
  const preferencesKeyHandle = useSession(s => s.preferencesKeyHandle);
  const accountId = useSession(s =>
    s.stage.kind === 'signed_in' ? s.stage.userId : null,
  );
  const [scope, setScope] = useState<PasswordChangeScope>({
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
    <PasswordChangeForm
      key={scope.generation}
      api={api}
      identity={accountId ? identity : null}
      accountId={accountId}
      onOpenForgotPassword={onOpenForgotPassword}
    />
  );
}

interface PasswordChangeFormProps {
  readonly api: ReturnType<typeof useSession.getState>['api'];
  readonly identity: ReturnType<typeof useSession.getState>['identity'];
  readonly accountId: string | null;
  readonly onOpenForgotPassword: () => void;
}

function PasswordChangeForm({
  api,
  identity,
  accountId,
  onOpenForgotPassword,
}: Readonly<PasswordChangeFormProps>) {
  const theme = useTheme();
  const profile = useProfileStore(s => s.profile);
  const cooldown = useActivePostRecoveryCooldown();
  const locked = useSecurityStore(s => s.locked);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [secondaryChallenge, setSecondaryChallenge] =
    useState<SecondaryChallengeState | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

  const clearSensitiveInputs = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setMfaCode('');
    setSecondaryChallenge(null);
  };

  useEffect(() => {
    if (locked) {
      clearSensitiveInputs();
      setError(null);
    }
  }, [locked]);

  if (isSsoOnlyProfile(profile)) {
    return <SsoOnlyPasswordNotice />;
  }

  const assertCurrent = () => {
    if (!mountedRef.current || useSecurityStore.getState().locked) {
      throw new Error('Password change cancelled.');
    }
    const state = useSession.getState();
    if (state.api !== api || state.identity !== identity) {
      throw new Error('Session changed.');
    }
  };

  const applyOutcome = async (
    result: Awaited<ReturnType<typeof performPasswordChange>>,
  ): Promise<SecondaryMfaResult> => {
    if (result.kind === 'accepted') {
      const completed = await useSession
        .getState()
        .completePasswordChange(result);
      if (mountedRef.current) {
        clearSensitiveInputs();
        if (completed) {
          setNotice('Password updated.');
        }
      }
      return { ok: completed };
    }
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
      setError('Additional verification is required. Please try again on Desktop or web.');
      return { ok: false, error: 'Additional verification is required.' };
    }
    if (result.kind === 'cooldown') {
      if (result.cooldownUntil) {
        useAccountRecoveryStore
          .getState()
          .setCooldown(result.cooldownUntil, 'post_recovery_cooldown');
      }
      clearSensitiveInputs();
      setError('Password changes are temporarily paused after account recovery.');
      return { ok: false, code: 'post_recovery_cooldown' };
    }
    if (result.kind === 'in_recovery') {
      clearSensitiveInputs();
      return { ok: false, code: 'account_in_recovery' };
    }
    if (result.kind === 'sso_reauth_required') {
      clearSensitiveInputs();
      setError(SSO_REAUTH_GUIDANCE);
      return { ok: false, code: 'sso_reauth_required', error: SSO_REAUTH_GUIDANCE };
    }
    if (result.kind === 'ambiguous_failure') {
      clearSensitiveInputs();
      await useSession.getState().failClosedToReauth(result.message);
      return { ok: false, error: result.message };
    }
    if (result.status === 401) {
      setCurrentPassword('');
    }
    const msg = formatRefusedMessage(result.status, result.message);
    setError(msg);
    return { ok: false, code: result.code, error: msg };
  };

  const executeChange = async (
    secondary?: Readonly<{
      challengeId: string;
      credential: SecondaryMFACredential;
    }>,
  ): Promise<SecondaryMfaResult> => {
    if (!api || !identity || !accountId || busyRef.current || cooldown.active) {
      return { ok: false, error: 'Cannot change password right now.' };
    }
    const validationError = validatePasswordChangeInputs(
      currentPassword,
      newPassword,
      confirmPassword,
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
    setNotice(null);
    try {
      const spki = await publicKeySpki(identity);
      assertCurrent();
      const result = await performPasswordChange({
        api,
        savedServer: api.apiOrigin,
        assertCurrent,
        signInName,
        currentPassword,
        newPassword,
        privateKeyHandle: identity,
        publicKeySpki: spki,
        ...(mfaCode.trim() ? { mfaCode: mfaCode.trim() } : {}),
        ...(secondary
          ? {
              secondaryChallengeId: secondary.challengeId,
              secondaryMfa: secondary.credential,
            }
          : {}),
      });
      if (result.kind === 'accepted') {
        const completed = await useSession
          .getState()
          .completePasswordChange(result);
        if (mountedRef.current) {
          clearSensitiveInputs();
          if (completed) {
            setNotice('Password updated.');
          }
        }
        return { ok: completed };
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
    executeChange({
      challengeId: submission.secondaryChallengeId,
      credential: submission.secondaryMfa,
    });

  const handleSendSecondaryCode = async (req: SendSecondaryCodeRequest) => {
    if (!api) {
      throw new Error('Session unavailable.');
    }
    const resp = await api.sendSecondaryMfaCode(toSendSecondaryRequest(req));
    return { retry_after: resp.retry_after };
  };

  const disabled = working || cooldown.active || !api || !identity;

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
        Change Password
      </Text>
      <Text
        style={[
          bodyFontStyle(13),
          styles.lineHeight,
          { color: theme.textSecondary },
        ]}
      >
        Your password never leaves this device. We re-wrap your encrypted key
        locally before updating your account.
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
      ) : (
        <View style={styles.form}>
          <TextInput
            accessibilityLabel="Current password"
            placeholder="Current password"
            placeholderTextColor={theme.textMuted}
            value={currentPassword}
            onChangeText={setCurrentPassword}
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

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Update password"
            accessibilityState={{ disabled, busy: working }}
            disabled={disabled}
            onPress={() => {
              executeChange().catch(() => {});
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
                Update password
              </Text>
            )}
          </Pressable>
        </View>
      )}

      {notice ? (
        <Text style={[bodyFontStyle(13.5), { color: theme.success }]}>
          {notice}
        </Text>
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
        accessibilityLabel="Forgot your password?"
        disabled={working || cooldown.active}
        onPress={() => {
          clearSensitiveInputs();
          onOpenForgotPassword();
        }}
        style={styles.linkBtn}
      >
        <Text style={[bodyFontStyle(14), { color: theme.linkColor }]}>
          Forgot your password?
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
