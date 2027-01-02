/**
 * Settings › Account screen: current email status, pending email indicator,
 * and two-step primary email change with split-credential proof derivation.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { type AuthText, deriveSplitCredential } from '../ConcordCrypto';
import {
  type ApiErrorDetails,
  parseContinuationTokenPair,
  type SecondaryMFACredential,
  type SendSecondaryMFARequest,
} from '../core/accountAuthContracts';
import { ApiError } from '../core/ConcordApi';
import { isSsoSupported } from '../core/sso';
import {
  fetchCredentialSettings,
  releaseBestEffort,
} from '../e2ee/splitCredential';
import { useActivePostRecoveryCooldown } from '../hooks/useActivePostRecoveryCooldown';
import { describeError, useSession } from '../state/session';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import { useProfileStore } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import { Icon } from './components/Icon';
import { PostRecoveryCooldownBanner } from './components/PostRecoveryCooldownBanner';
import {
  type SecondaryBackupEmail,
  type SecondaryMfaMethod,
  type SecondaryMfaResult,
  SecondaryMfaStep,
  type SecondaryMfaSubmission,
  type SecondaryPhoneMfa,
  type SendSecondaryCodeRequest,
} from './components/SecondaryMfaStep';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

export interface AccountSettingsScreenProps {
  readonly onBack: () => void;
}

interface SecondaryChallengeState {
  readonly challengeId: string;
  readonly methods: ReadonlyArray<SecondaryMfaMethod>;
  readonly backupEmails: ReadonlyArray<SecondaryBackupEmail>;
  readonly phoneMfa: SecondaryPhoneMfa | null;
}

const EMAIL_UPDATED_RELOGIN_NOTICE =
  'Your email was updated. Please sign in again.';

function extractApiErrorDetails(err: unknown): ApiErrorDetails | undefined {
  if (!(err instanceof ApiError)) return undefined;
  return (err as ApiError & { details?: ApiErrorDetails }).details;
}

function extractSecondaryChallengeFromError(
  err: unknown,
): SecondaryChallengeState | null {
  const details = extractApiErrorDetails(err);
  if (!details?.secondary_challenge_id || !details.secondary_methods?.length) {
    return null;
  }
  return {
    challengeId: details.secondary_challenge_id,
    methods: details.secondary_methods,
    backupEmails: details.backup_emails ?? [],
    phoneMfa: details.phone_mfa ?? null,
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

function ssoReauthGuidanceMessage(): string {
  const supported = isSsoSupported('google') || isSsoSupported('apple');
  return supported
    ? 'Complete SSO re-authentication on the web Recovery Portal or Desktop app to change your primary email.'
    : 'Native SSO re-authentication is not yet available in this build. Please use the web Recovery Portal or Desktop app to change your primary email.';
}

async function derivePasswordProof(
  password: string,
  descriptorText: string,
  realm: string,
): Promise<AuthText> {
  const derived = await deriveSplitCredential(password, descriptorText, realm);
  try {
    return derived.authProofBase64Url;
  } finally {
    releaseBestEffort(derived.wrapKeyHandle, derived.preferencesKeyHandle);
  }
}

export function AccountSettingsScreen({
  onBack,
}: Readonly<AccountSettingsScreenProps>) {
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
    <AccountSettingsForm
      key={scope.generation}
      api={api}
      identity={accountId ? identity : null}
      onBack={onBack}
    />
  );
}

interface AccountSettingsFormProps {
  readonly api: ReturnType<typeof useSession.getState>['api'];
  readonly identity: ReturnType<typeof useSession.getState>['identity'];
  readonly onBack: () => void;
}

function AccountSettingsForm({
  api,
  identity,
  onBack,
}: Readonly<AccountSettingsFormProps>) {
  const theme = useTheme();
  const profile = useProfileStore(s => s.profile);
  const setProfile = useProfileStore(s => s.setProfile);
  const cooldown = useActivePostRecoveryCooldown();
  const locked = useSecurityStore(s => s.locked);

  const [step, setStep] = useState<'begin' | 'confirm'>('begin');
  const [newEmail, setNewEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const [changeId, setChangeId] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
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

  const clearSensitiveState = () => {
    setCurrentPassword('');
    setMfaCode('');
    setVerificationCode('');
    setSecondaryChallenge(null);
  };

  useEffect(() => {
    if (locked) {
      clearSensitiveState();
      setError(null);
    }
  }, [locked]);

  const assertCurrent = () => {
    if (!mountedRef.current || useSecurityStore.getState().locked) {
      throw new Error('Email change cancelled.');
    }
    const state = useSession.getState();
    if (state.api !== api || state.identity !== identity) {
      throw new Error('Session changed.');
    }
  };

  const handleBeginError = (err: unknown): SecondaryMfaResult => {
    if (err instanceof ApiError && err.status === 403) {
      if (err.code === 'secondary_mfa_required') {
        const challenge = extractSecondaryChallengeFromError(err);
        if (challenge) {
          setSecondaryChallenge(challenge);
          return {
            ok: false,
            code: 'secondary_mfa_required',
            error: 'Complete secondary verification to continue.',
          };
        }
      }
      if (err.code === 'post_recovery_cooldown') {
        const until = extractApiErrorDetails(err)?.cooldown_until ?? null;
        if (until) {
          useAccountRecoveryStore
            .getState()
            .setCooldown(until, 'post_recovery_cooldown');
        }
        clearSensitiveState();
        setError('Email changes are temporarily paused after account recovery.');
        return { ok: false, code: 'post_recovery_cooldown' };
      }
      if (
        err.code === 'sso_reauth_required' ||
        err.code === 'sso_reauth_not_allowed'
      ) {
        clearSensitiveState();
        const msg = ssoReauthGuidanceMessage();
        setError(msg);
        return { ok: false, code: err.code, error: msg };
      }
    }
    if (err instanceof ApiError && err.status === 401) {
      setCurrentPassword('');
      const msg = 'Your current password was not accepted.';
      setError(msg);
      return { ok: false, code: err.code, error: msg };
    }
    const msg = describeError(err);
    setError(msg);
    return { ok: false, error: msg };
  };

  const executeBegin = async (
    secondary?: Readonly<{
      challengeId: string;
      credential: SecondaryMFACredential;
    }>,
  ): Promise<SecondaryMfaResult> => {
    if (!api || busyRef.current || cooldown.active) {
      return { ok: false, error: 'Cannot update email right now.' };
    }
    const trimmedEmail = newEmail.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Enter a valid new email address.');
      return { ok: false, error: 'Enter a valid new email address.' };
    }
    if (!currentPassword) {
      setError('Enter your current password.');
      return { ok: false, error: 'Enter your current password.' };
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
      const settings = await fetchCredentialSettings(signInName, {
        api,
        savedServer: api.apiOrigin,
        assertCurrent,
      });
      const proof = await derivePasswordProof(
        currentPassword,
        settings.descriptor.text,
        settings.descriptor.realm,
      );
      assertCurrent();
      const resp = await api.beginPrimaryEmailChange({
        new_email: trimmedEmail,
        password: proof,
        ...(mfaCode.trim() ? { mfa_code: mfaCode.trim() } : {}),
        ...(secondary
          ? {
              secondary_challenge_id: secondary.challengeId,
              secondary_mfa: secondary.credential,
            }
          : {}),
      });
      if (!mountedRef.current) return { ok: false };
      setChangeId(resp.change_id);
      clearSensitiveState();
      setStep('confirm');
      setNotice('Verification code sent to your new email address.');
      return { ok: true };
    } catch (err: unknown) {
      if (!mountedRef.current) return { ok: false };
      return handleBeginError(err);
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  };

  const handleConfirm = async () => {
    if (!api || busyRef.current || cooldown.active || !changeId) return;
    const code = verificationCode.trim();
    if (!code) {
      setError('Enter the 6-digit verification code sent to your new email.');
      return;
    }

    busyRef.current = true;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      const resp = await api.confirmPrimaryEmailChange({
        change_id: changeId,
        code,
      });
      const pair = parseContinuationTokenPair(resp);
      if (!pair) {
        clearSensitiveState();
        await useSession
          .getState()
          .failClosedToReauth(EMAIL_UPDATED_RELOGIN_NOTICE);
        return;
      }
      const adopted = await useSession
        .getState()
        .adoptContinuationSession(pair);
      if (!adopted) {
        clearSensitiveState();
        await useSession
          .getState()
          .failClosedToReauth(EMAIL_UPDATED_RELOGIN_NOTICE);
        return;
      }
      clearSensitiveState();
      setNewEmail('');
      setChangeId('');
      setStep('begin');
      setNotice('Primary email updated.');
      try {
        const refreshed = await api.getMe();
        if (mountedRef.current) setProfile(refreshed);
      } catch {
        // Keep session active; profile refresh can retry later.
      }
    } catch (err: unknown) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  };

  const handleSecondarySubmit = (submission: SecondaryMfaSubmission) =>
    executeBegin({
      challengeId: submission.secondaryChallengeId,
      credential: submission.secondaryMfa,
    });

  const handleSendSecondaryCode = async (req: SendSecondaryCodeRequest) => {
    if (!api) throw new Error('Session unavailable.');
    const resp = await api.sendSecondaryMfaCode(toSendSecondaryRequest(req));
    return { retry_after: resp.retry_after };
  };

  const disabled = working || cooldown.active || !api;
  const emailVerifiedLabel = profile?.emailVerified
    ? 'Verified'
    : 'Not verified';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => {
            clearSensitiveState();
            onBack();
          }}
          hitSlop={10}
          style={styles.backBtn}
        >
          <Icon name="chevron-left" size={20} color={theme.accent} />
          <Text style={[bodyFontStyle(15, true), { color: theme.accent }]}>
            Back
          </Text>
        </Pressable>
        <Text style={[displayFontStyle(20), { color: theme.text }]}>
          Account
        </Text>
      </View>

      <View style={styles.body}>
        <View
          style={[
            styles.card,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <Text style={[bodyFontStyle(12, true), { color: theme.textMuted }]}>
            CURRENT EMAIL
          </Text>
          <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
            {profile?.email ?? 'Unavailable'}
          </Text>
          <Text
            style={[
              bodyFontStyle(12.5, true),
              {
                color: profile?.emailVerified ? theme.success : theme.textMuted,
              },
            ]}
          >
            {emailVerifiedLabel}
          </Text>
          {profile?.pendingEmail ? (
            <View
              style={[
                styles.pendingBadge,
                {
                  backgroundColor: theme.bgTertiary,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text style={[bodyFontStyle(12.5), { color: theme.textSecondary }]}>
                Pending email: {profile.pendingEmail}
              </Text>
            </View>
          ) : null}
        </View>

        {cooldown.active ? (
          <PostRecoveryCooldownBanner cooldownUntil={cooldown.cooldownUntil} />
        ) : null}

        <View
          style={[
            styles.card,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
            Update Primary Email
          </Text>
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
          ) : step === 'begin' ? (
            <View style={styles.form}>
              <TextInput
                accessibilityLabel="New email address"
                placeholder="New email address"
                placeholderTextColor={theme.textMuted}
                value={newEmail}
                onChangeText={setNewEmail}
                keyboardType="email-address"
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
                accessibilityLabel="Send verification code"
                accessibilityState={{ disabled, busy: working }}
                disabled={disabled}
                onPress={() => {
                  executeBegin().catch(() => {});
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
                  <Text
                    style={[bodyFontStyle(15, true), { color: theme.onAccent }]}
                  >
                    Send verification code
                  </Text>
                )}
              </Pressable>
            </View>
          ) : (
            <View style={styles.form}>
              <Text
                style={[
                  bodyFontStyle(13),
                  styles.lineHeight,
                  { color: theme.textSecondary },
                ]}
              >
                Enter the 6-digit code sent to your new email address. Your
                current email stays active until you confirm this change.
              </Text>
              <TextInput
                accessibilityLabel="Verification code"
                placeholder="6-digit code"
                placeholderTextColor={theme.textMuted}
                value={verificationCode}
                onChangeText={setVerificationCode}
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
                accessibilityLabel="Confirm email change"
                accessibilityState={{ disabled, busy: working }}
                disabled={disabled}
                onPress={() => {
                  handleConfirm().catch(() => {});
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
                  <Text
                    style={[bodyFontStyle(15, true), { color: theme.onAccent }]}
                  >
                    Confirm email change
                  </Text>
                )}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Cancel email change"
                disabled={working}
                onPress={() => {
                  clearSensitiveState();
                  setChangeId('');
                  setStep('begin');
                  setError(null);
                  setNotice(null);
                }}
                style={styles.linkBtn}
              >
                <Text style={[bodyFontStyle(14), { color: theme.linkColor }]}>
                  Cancel
                </Text>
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
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  body: {
    padding: 16,
    gap: 14,
  },
  card: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: 16,
    gap: 10,
  },
  pendingBadge: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignSelf: 'flex-start',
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
