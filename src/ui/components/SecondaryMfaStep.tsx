import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { isPasskeyMfaSupported } from '../../core/passkey';
import { bodyFontStyle, radii, useTheme } from '../theme';

export type SecondaryMfaMethod = 'totp' | 'webauthn' | 'backup_email' | 'phone';
export type SecondaryPhoneRoute = 'text' | 'whatsapp';

export interface SecondaryBackupEmail {
  readonly id: string;
  readonly masked_email: string;
}

export interface SecondaryPhoneMfa {
  readonly masked_destination: string;
  readonly routes: ReadonlyArray<SecondaryPhoneRoute>;
}

export interface SendSecondaryCodeRequest {
  readonly challenge_id: string;
  readonly method: 'backup_email' | 'phone';
  readonly backup_email_id?: string;
  readonly route?: SecondaryPhoneRoute;
}

export interface SecondaryMfaSubmission {
  readonly secondaryChallengeId: string;
  readonly secondaryMfa: {
    readonly method: SecondaryMfaMethod;
    readonly code: string;
  };
}

export interface SecondaryMfaResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly code?: string;
}

export interface SecondaryMfaStepProps {
  readonly challengeId: string;
  readonly methods: ReadonlyArray<SecondaryMfaMethod>;
  readonly backupEmails: ReadonlyArray<SecondaryBackupEmail>;
  readonly phoneMfa?: SecondaryPhoneMfa | null;
  readonly onSendCode?: (
    req: SendSecondaryCodeRequest,
  ) => Promise<{ retry_after: string }>;
  readonly onSubmit: (
    submission: SecondaryMfaSubmission,
  ) => Promise<SecondaryMfaResult>;
  readonly onCancel?: () => void;
  readonly busy?: boolean;
}

const MAX_TIMEOUT_MS = 2_147_483_647;
const NUMERIC_SECONDS_RE = /^\d+(?:\.\d+)?$/;

const METHOD_LABELS: Readonly<Record<SecondaryMfaMethod, string>> = {
  totp: 'Authenticator app',
  webauthn: 'Passkey',
  backup_email: 'Backup email',
  phone: 'Phone',
};

const ROUTE_LABELS: Readonly<Record<SecondaryPhoneRoute, string>> = {
  text: 'Text (SMS)',
  whatsapp: 'WhatsApp',
};

function pickInitialMethod(
  methods: ReadonlyArray<SecondaryMfaMethod>,
): SecondaryMfaMethod | null {
  if (methods.length === 0) return null;
  const nonWebauthn = methods.find(m => m !== 'webauthn');
  return nonWebauthn ?? methods[0];
}

function parseRetryAfterMs(retryAfter: string, nowMs: number): number | null {
  const trimmed = retryAfter.trim();
  if (!trimmed) return null;
  if (NUMERIC_SECONDS_RE.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds > 0) {
      return nowMs + Math.ceil(seconds * 1000);
    }
    return null;
  }
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || parsed <= nowMs) return null;
  return parsed;
}

function formatSecondaryMfaError(code?: string, fallback?: string): string {
  if (code === 'secondary_mfa_invalid') {
    return 'That verification code was not accepted. Check the code and try again.';
  }
  if (code === 'secondary_mfa_not_ready') {
    return 'Request a verification code first, then enter it below.';
  }
  if (fallback && fallback.trim().length > 0) {
    return fallback;
  }
  return 'Verification failed. Please try again.';
}

function codeInputLabel(method: SecondaryMfaMethod): string {
  if (method === 'totp') return '6-digit authenticator code';
  if (method === 'backup_email') return 'Email verification code';
  return 'Phone verification code';
}

function codeInputPlaceholder(method: SecondaryMfaMethod): string {
  return method === 'totp' ? '123456' : 'Enter code';
}

function useRetryCooldown(retryAfterUntilMs: number | null): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (retryAfterUntilMs === null) return undefined;
    const remaining = retryAfterUntilMs - Date.now();
    if (remaining <= 0) {
      setNowMs(Date.now());
      return undefined;
    }
    const delay = Math.min(1000, remaining, MAX_TIMEOUT_MS);
    const timer = setTimeout(() => setNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [retryAfterUntilMs, nowMs]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        setNowMs(Date.now());
      }
    });
    return () => sub.remove();
  }, []);

  if (retryAfterUntilMs === null) return 0;
  return Math.max(0, Math.ceil((retryAfterUntilMs - nowMs) / 1000));
}

function MethodPicker({
  methods,
  selected,
  disabled,
  onSelect,
}: Readonly<{
  methods: ReadonlyArray<SecondaryMfaMethod>;
  selected: SecondaryMfaMethod;
  disabled: boolean;
  onSelect: (method: SecondaryMfaMethod) => void;
}>) {
  const theme = useTheme();
  if (methods.length <= 1) return null;
  return (
    <View style={styles.chipGroup} accessibilityRole="radiogroup">
      {methods.map(method => {
        const isSelected = method === selected;
        return (
          <Pressable
            key={method}
            accessibilityRole="radio"
            accessibilityState={{ selected: isSelected, disabled }}
            accessibilityLabel={METHOD_LABELS[method]}
            disabled={disabled}
            onPress={() => onSelect(method)}
            style={[
              styles.chip,
              {
                borderColor: isSelected ? theme.accent : theme.border,
                backgroundColor: isSelected
                  ? theme.bgActive
                  : theme.bgSecondary,
              },
            ]}
          >
            <Text style={[bodyFontStyle(13.5, isSelected), { color: theme.text }]}>
              {METHOD_LABELS[method]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function BackupEmailSelector({
  backupEmails,
  selectedId,
  disabled,
  onSelect,
}: Readonly<{
  backupEmails: ReadonlyArray<SecondaryBackupEmail>;
  selectedId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
}>) {
  const theme = useTheme();
  if (backupEmails.length === 0) {
    return (
      <Text style={[bodyFontStyle(13.5), { color: theme.textSecondary }]}>
        No backup email address is available for this challenge.
      </Text>
    );
  }
  return (
    <View style={styles.selectorWrap}>
      <Text style={[bodyFontStyle(12.5, true), { color: theme.textMuted }]}>
        Send code to
      </Text>
      <View style={styles.chipGroup}>
        {backupEmails.map(entry => {
          const isSelected = entry.id === selectedId;
          return (
            <Pressable
              key={entry.id}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected, disabled }}
              accessibilityLabel={`Backup email ${entry.masked_email}`}
              disabled={disabled}
              onPress={() => onSelect(entry.id)}
              style={[
                styles.chip,
                {
                  borderColor: isSelected ? theme.accent : theme.border,
                  backgroundColor: isSelected
                    ? theme.bgActive
                    : theme.bgSecondary,
                },
              ]}
            >
              <Text style={[bodyFontStyle(13.5), { color: theme.text }]}>
                {entry.masked_email}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function PhoneRouteSelector({
  phoneMfa,
  selectedRoute,
  disabled,
  onSelectRoute,
}: Readonly<{
  phoneMfa: SecondaryPhoneMfa;
  selectedRoute: SecondaryPhoneRoute;
  disabled: boolean;
  onSelectRoute: (route: SecondaryPhoneRoute) => void;
}>) {
  const theme = useTheme();
  return (
    <View style={styles.selectorWrap}>
      <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
        Destination: {phoneMfa.masked_destination}
      </Text>
      {phoneMfa.routes.length > 0 ? (
        <View style={styles.chipGroup}>
          {phoneMfa.routes.map(route => {
            const isSelected = route === selectedRoute;
            return (
              <Pressable
                key={route}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected, disabled }}
                accessibilityLabel={`Send via ${ROUTE_LABELS[route]}`}
                disabled={disabled}
                onPress={() => onSelectRoute(route)}
                style={[
                  styles.chip,
                  {
                    borderColor: isSelected ? theme.accent : theme.border,
                    backgroundColor: isSelected
                      ? theme.bgActive
                      : theme.bgSecondary,
                  },
                ]}
              >
                <Text style={[bodyFontStyle(13.5), { color: theme.text }]}>
                  {ROUTE_LABELS[route]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function SendCodeButton({
  sending,
  disabled,
  cooldownSeconds,
  onPress,
}: Readonly<{
  sending: boolean;
  disabled: boolean;
  cooldownSeconds: number;
  onPress: () => void;
}>) {
  const theme = useTheme();
  const isDisabled = disabled || sending || cooldownSeconds > 0;
  const label =
    cooldownSeconds > 0 ? `Resend code in ${cooldownSeconds}s` : 'Send code';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: isDisabled, busy: sending }}
      disabled={isDisabled}
      onPress={onPress}
      style={[
        styles.secondaryBtn,
        {
          borderColor: theme.border,
          backgroundColor: theme.bgSecondary,
        },
        isDisabled && styles.disabled,
      ]}
    >
      {sending ? (
        <ActivityIndicator color={theme.text} />
      ) : (
        <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

function WebAuthnNotice({ hasAlternative }: Readonly<{ hasAlternative: boolean }>) {
  const theme = useTheme();
  const supported = isPasskeyMfaSupported();
  let message =
    'Passkeys are not supported on this device yet. Complete this action on the web or Desktop app.';
  if (supported) {
    message =
      'Passkey verification is available on this device. Choose another factor above if you prefer a code.';
  } else if (hasAlternative) {
    message =
      'Passkeys are not supported on this device yet. Choose another verification method above, or complete this action on the web or Desktop app.';
  }
  return (
    <View
      style={[
        styles.noticeBox,
        {
          borderColor: theme.border,
          backgroundColor: theme.bgSecondary,
        },
      ]}
    >
      <Text style={[bodyFontStyle(13.5), styles.lineHeight, { color: theme.textSecondary }]}>
        {message}
      </Text>
    </View>
  );
}

export function SecondaryMfaStep({
  challengeId,
  methods,
  backupEmails,
  phoneMfa = null,
  onSendCode,
  onSubmit,
  onCancel,
  busy = false,
}: Readonly<SecondaryMfaStepProps>) {
  const theme = useTheme();
  const [selectedMethod, setSelectedMethod] =
    useState<SecondaryMfaMethod | null>(() => pickInitialMethod(methods));
  const [selectedEmailId, setSelectedEmailId] = useState(
    () => backupEmails[0]?.id ?? '',
  );
  const [selectedRoute, setSelectedRoute] = useState<SecondaryPhoneRoute>(
    () => phoneMfa?.routes[0] ?? 'text',
  );
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [retryAfterUntilMs, setRetryAfterUntilMs] = useState<number | null>(
    null,
  );

  const sendingRef = useRef(false);
  const submittingRef = useRef(false);
  const cooldownSeconds = useRetryCooldown(retryAfterUntilMs);

  const activeMethod =
    selectedMethod && methods.includes(selectedMethod)
      ? selectedMethod
      : pickInitialMethod(methods);

  const isBusy = busy || sending || submitting;
  const passkeySupported = isPasskeyMfaSupported();
  const hasNonWebAuthn = methods.some(m => m !== 'webauthn');

  const handleSelectMethod = (method: SecondaryMfaMethod) => {
    setSelectedMethod(method);
    setCode('');
    setError(null);
    setNotice(null);
  };

  const canSendCode = (): boolean => {
    if (!onSendCode || !activeMethod) return false;
    if (activeMethod === 'backup_email') return selectedEmailId.length > 0;
    if (activeMethod === 'phone') {
      return Boolean(phoneMfa?.routes.includes(selectedRoute));
    }
    return false;
  };

  const handleSendCode = async () => {
    if (sendingRef.current || isBusy || cooldownSeconds > 0 || !canSendCode()) {
      return;
    }
    if (!onSendCode || (activeMethod !== 'backup_email' && activeMethod !== 'phone')) {
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const req: SendSecondaryCodeRequest =
        activeMethod === 'backup_email'
          ? {
              challenge_id: challengeId,
              method: 'backup_email',
              backup_email_id: selectedEmailId,
            }
          : {
              challenge_id: challengeId,
              method: 'phone',
              route: selectedRoute,
            };
      const result = await onSendCode(req);
      const until = parseRetryAfterMs(result.retry_after, Date.now());
      setRetryAfterUntilMs(until);
      setNotice('Verification code sent.');
    } catch {
      setError(
        formatSecondaryMfaError(
          undefined,
          'Could not send a verification code. Please try again.',
        ),
      );
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const canSubmit = (): boolean => {
    if (!activeMethod || isBusy) return false;
    if (activeMethod === 'webauthn') return passkeySupported;
    return code.trim().length > 0;
  };

  const handleSubmit = async () => {
    if (submittingRef.current || !canSubmit() || !activeMethod) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = await onSubmit({
        secondaryChallengeId: challengeId,
        secondaryMfa: {
          method: activeMethod,
          code: code.trim(),
        },
      });
      if (!result.ok) {
        setError(formatSecondaryMfaError(result.code, result.error));
      }
    } catch {
      setError(
        formatSecondaryMfaError(
          undefined,
          'Verification failed. Please try again.',
        ),
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!activeMethod) {
    return (
      <View style={styles.container}>
        <Text style={[bodyFontStyle(14), { color: theme.danger }]}>
          No secondary verification methods are available for this account.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
        Additional verification required
      </Text>
      <Text style={[bodyFontStyle(13.5), styles.lineHeight, { color: theme.textSecondary }]}>
        Confirm your identity with a second factor to continue.
      </Text>

      <MethodPicker
        methods={methods}
        selected={activeMethod}
        disabled={isBusy}
        onSelect={handleSelectMethod}
      />

      {activeMethod === 'backup_email' ? (
        <View style={styles.section}>
          <BackupEmailSelector
            backupEmails={backupEmails}
            selectedId={selectedEmailId}
            disabled={isBusy}
            onSelect={setSelectedEmailId}
          />
          <SendCodeButton
            sending={sending}
            disabled={!canSendCode() || busy || submitting}
            cooldownSeconds={cooldownSeconds}
            onPress={() => {
              handleSendCode().catch(() => {});
            }}
          />
        </View>
      ) : null}

      {activeMethod === 'phone' && phoneMfa ? (
        <View style={styles.section}>
          <PhoneRouteSelector
            phoneMfa={phoneMfa}
            selectedRoute={selectedRoute}
            disabled={isBusy}
            onSelectRoute={setSelectedRoute}
          />
          <SendCodeButton
            sending={sending}
            disabled={!canSendCode() || busy || submitting}
            cooldownSeconds={cooldownSeconds}
            onPress={() => {
              handleSendCode().catch(() => {});
            }}
          />
        </View>
      ) : null}

      {activeMethod === 'webauthn' ? (
        <WebAuthnNotice hasAlternative={hasNonWebAuthn} />
      ) : (
        <View style={styles.field}>
          <Text style={[bodyFontStyle(12.5, true), { color: theme.textMuted }]}>
            {codeInputLabel(activeMethod)}
          </Text>
          <TextInput
            accessibilityLabel={codeInputLabel(activeMethod)}
            placeholder={codeInputPlaceholder(activeMethod)}
            placeholderTextColor={theme.textMuted}
            value={code}
            onChangeText={setCode}
            keyboardType="number-pad"
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={activeMethod === 'totp' ? 6 : 16}
            editable={!isBusy}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.bgSecondary,
                borderColor: theme.border,
              },
            ]}
          />
        </View>
      )}

      {notice ? (
        <Text style={[bodyFontStyle(13), { color: theme.success }]}>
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
        accessibilityLabel="Verify"
        accessibilityState={{ disabled: !canSubmit(), busy: submitting }}
        disabled={!canSubmit()}
        onPress={() => {
          handleSubmit().catch(() => {});
        }}
        style={[
          styles.primaryBtn,
          { backgroundColor: theme.accent },
          !canSubmit() && styles.disabled,
        ]}
      >
        {submitting || busy ? (
          <ActivityIndicator color={theme.onBrand} />
        ) : (
          <Text style={[bodyFontStyle(15, true), { color: theme.onBrand }]}>
            Verify
          </Text>
        )}
      </Pressable>

      {onCancel ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel verification"
          disabled={isBusy}
          onPress={onCancel}
          style={styles.cancelBtn}
        >
          <Text style={[bodyFontStyle(14), { color: theme.linkColor }]}>
            Cancel
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 12,
  },
  section: {
    gap: 10,
  },
  selectorWrap: {
    gap: 8,
  },
  chipGroup: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  field: {
    gap: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15.5,
  },
  noticeBox: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  primaryBtn: {
    borderRadius: radii.lg,
    paddingVertical: 14,
    alignItems: 'center',
  },
  secondaryBtn: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  cancelBtn: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  disabled: {
    opacity: 0.5,
  },
  lineHeight: {
    lineHeight: 20,
  },
});
