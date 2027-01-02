import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  concordPolicies,
  confirmed,
  isRegistrationPasswordValid,
  registrationPolicies,
  serviceInviteRequired,
} from '../core/registration';
import { checkBaseUrl, type MfaCodeMethod } from '../core/ConcordApi';
import { isPasskeyMfaSupported } from '../core/passkey';
import { isSsoSupported, type SsoProvider } from '../core/sso';
import { forgetServer } from '../e2ee/accountMemory';
import { biometricName, describeError, useSession } from '../state/session';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import { BrandMark, ConcordWordmark } from './components/BrandMark';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
  useTheme,
} from './theme';

export const CVNET_SERVER_URL = 'https://api.concordvoice.chat';
const SELF_HOSTING_HELP_URL = 'https://concordvoice.com/self-hosting';
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
const BARE_LOOPBACK_RE = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;

export type AuthMode =
  | 'connection-select'
  | 'login'
  | 'register'
  | 'self-hosted'
  | 'forgot';

type ConnectionOption = 'hosted-login' | 'hosted' | 'self-hosted';

const OPTION_ICON_HOSTED_LOGIN = require('../../assets/auth/option-hosted-login.png');
const OPTION_ICON_HOSTED = require('../../assets/auth/option-hosted.png');
const OPTION_ICON_SELF_HOSTED = require('../../assets/auth/option-self-hosted.png');

const CONNECTION_OPTIONS: ReadonlyArray<{
  value: ConnectionOption;
  title: string;
  icon: ReturnType<typeof require>;
  features: readonly string[];
}> = [
  {
    value: 'hosted-login',
    title: 'Sign In to Existing Account',
    icon: OPTION_ICON_HOSTED_LOGIN,
    features: [
      'Already have a Concord Voice account',
      'Access your servers and communities',
      'Secure E2EE authentication',
    ],
  },
  {
    value: 'hosted',
    title: 'Create New Account',
    icon: OPTION_ICON_HOSTED,
    features: [
      'New to Concord Voice? Start here',
      'Access public servers and communities',
      'Add self-hosted servers later',
    ],
  },
  {
    value: 'self-hosted',
    title: 'Connect to Self-Hosted Server',
    icon: OPTION_ICON_SELF_HOSTED,
    features: [
      'Private and independent',
      'No hosted account required',
      'Complete control over your data',
    ],
  },
];

export function normalizeSelfHostedServerUrl(raw: string): string {
  const trimmed = raw.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  const stripped = trimmed.slice(0, end);
  if (!stripped) {
    throw new Error('Please enter a server domain or IP address.');
  }
  const defaultScheme = BARE_LOOPBACK_RE.test(stripped) ? 'http' : 'https';
  const candidate = SCHEME_RE.test(stripped)
    ? stripped
    : `${defaultScheme}://${stripped}`;
  return checkBaseUrl(candidate);
}

function displayServerHost(url: string): string {
  return url.replace(/^https?:\/\//i, '');
}

export function AuthField(
  props: Readonly<{
    label: string;
    value: string;
    onChangeText: (value: string) => void;
    placeholder?: string;
    secure?: boolean;
    onBlur?: () => void;
    keyboard?: 'email-address' | 'url' | 'number-pad' | 'default';
    autoCapitalize?: 'none' | 'sentences';
    hint?: string;
    noAutofill?: boolean;
  }>,
) {
  const theme = useTheme();
  return (
    <View style={styles.field}>
      <Text style={[bodyFontStyle(12.5, true), { color: theme.textMuted }]}>
        {props.label}
      </Text>
      <TextInput
        accessibilityLabel={props.label}
        accessibilityHint={props.hint}
        autoComplete={props.noAutofill ? 'off' : undefined}
        importantForAutofill={props.noAutofill ? 'no' : undefined}
        placeholder={props.placeholder}
        style={[
          styles.input,
          {
            color: theme.text,
            backgroundColor: theme.bgSecondary,
            borderColor: theme.border,
          },
        ]}
        value={props.value}
        onChangeText={props.onChangeText}
        onBlur={props.onBlur}
        secureTextEntry={props.secure}
        keyboardType={props.keyboard}
        autoCapitalize={props.autoCapitalize ?? 'none'}
        autoCorrect={false}
        placeholderTextColor={theme.textMuted}
      />
    </View>
  );
}

export function AuthSubmit(
  props: Readonly<{
    title: string;
    onPress: () => void;
    disabled: boolean;
  }>,
) {
  const theme = useTheme();
  const busy = useSession(s => s.busy);
  return (
    <Pressable
      accessibilityRole="button"
      style={[
        styles.button,
        { backgroundColor: theme.accent },
        (props.disabled || busy) && styles.buttonDisabled,
      ]}
      disabled={props.disabled || busy}
      onPress={props.onPress}
    >
      {busy ? (
        <ActivityIndicator color={theme.onBrand} />
      ) : (
        <Text style={[bodyFontStyle(15.5, true), { color: theme.onBrand }]}>
          {props.title}
        </Text>
      )}
    </Pressable>
  );
}

/** What `isRegistrationPasswordValid` accepts, in words. */
export function PasswordRule() {
  const theme = useTheme();
  return (
    <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
      Use 12–128 UTF-8 bytes and at least three types of characters. Choose
      from uppercase and lowercase English letters, digits and ASCII symbols.
    </Text>
  );
}

export function AuthErrorLine() {
  const theme = useTheme();
  const error = useSession(s => s.error);
  return error ? (
    <Text
      accessibilityRole="alert"
      style={[bodyFontStyle(13.5), { color: theme.danger }]}
    >
      {error}
    </Text>
  ) : null;
}

export function AuthNoticeLine() {
  const theme = useTheme();
  const notice = useSession(s => s.notice);
  return notice ? (
    <Text style={[bodyFontStyle(13.5), { color: theme.success }]}>
      {notice}
    </Text>
  ) : null;
}

function PostRecoveryNoticeBanner() {
  const theme = useTheme();
  const notice = useAccountRecoveryStore(s => s.postRecoveryReloginNotice);
  const clearNotice = () =>
    useAccountRecoveryStore.getState().setPostRecoveryReloginNotice(null);
  if (!notice) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[
        styles.recoveryBanner,
        {
          backgroundColor: theme.bgSecondary,
          borderColor: theme.border,
          borderLeftColor: theme.accent,
        },
      ]}
    >
      <Text
        style={[
          bodyFontStyle(13.5),
          styles.recoveryBannerText,
          { color: theme.text },
        ]}
      >
        {notice}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss notice"
        onPress={clearNotice}
        hitSlop={8}
      >
        <Text style={[bodyFontStyle(12.5, true), { color: theme.linkColor }]}>
          Dismiss
        </Text>
      </Pressable>
    </View>
  );
}

function SsoButtons({
  onUnavailable,
}: Readonly<{ onUnavailable: (provider: SsoProvider) => void }>) {
  const theme = useTheme();
  const googleReady = isSsoSupported('google');
  const appleReady = isSsoSupported('apple');

  const renderBtn = (provider: SsoProvider, label: string, ready: boolean) => (
    <Pressable
      key={provider}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[
        styles.ssoBtn,
        !ready && styles.ssoBtnMuted,
        {
          backgroundColor: theme.bgSecondary,
          borderColor: theme.border,
        },
      ]}
      onPress={() => onUnavailable(provider)}
    >
      <Text style={[bodyFontStyle(14.5, true), { color: theme.text }]}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View style={styles.ssoStack}>
      <View style={styles.dividerRow}>
        <View style={[styles.divider, { backgroundColor: theme.border }]} />
        <Text style={[bodyFontStyle(12), { color: theme.textTertiary }]}>
          or
        </Text>
        <View style={[styles.divider, { backgroundColor: theme.border }]} />
      </View>
      {renderBtn('google', 'Continue with Google', googleReady)}
      {renderBtn('apple', 'Continue with Apple', appleReady)}
    </View>
  );
}

function ServerContextNote({
  server,
  onChangeServer,
}: Readonly<{ server: string; onChangeServer: () => void }>) {
  const theme = useTheme();
  const busy = useSession(s => s.busy);
  return (
    <View
      style={[
        styles.serverChip,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[bodyFontStyle(12.5), styles.serverChipText, { color: theme.textSecondary }]}
      >
        Server: {displayServerHost(server)}
      </Text>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={onChangeServer}
      >
        <Text style={[bodyFontStyle(12.5, true), { color: theme.linkColor }]}>
          Change
        </Text>
      </Pressable>
    </View>
  );
}

function ConnectionSelectorView({
  onSelect,
  canResume,
  onRestore,
}: Readonly<{
  onSelect: (option: ConnectionOption) => void;
  canResume: boolean;
  onRestore: () => void;
}>) {
  const theme = useTheme();
  const [selected, setSelected] = useState<ConnectionOption | null>(null);

  return (
    <View style={styles.formWrap}>
      <View style={styles.centeredHeader}>
        <ConcordWordmark width={240} />
        <Text
          style={[
            displayFontStyle(24),
            styles.centerText,
            { color: theme.text },
          ]}
        >
          Choose how you connect
        </Text>
      </View>

      {canResume ? (
        <AuthSubmit
          title={`Unlock with ${biometricName()}`}
          disabled={false}
          onPress={onRestore}
        />
      ) : null}
      <AuthNoticeLine />
      <PostRecoveryNoticeBanner />
      <AuthErrorLine />

      <View style={styles.optionList}>
        {CONNECTION_OPTIONS.map(option => {
          const isSelected = selected === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={option.title}
              accessibilityState={{ checked: isSelected }}
              style={[
                styles.optionCard,
                {
                  backgroundColor: isSelected
                    ? theme.bgTertiary
                    : theme.bgSecondary,
                  borderColor: isSelected ? theme.accent : theme.border,
                },
              ]}
              onPress={() => setSelected(option.value)}
            >
              <View style={styles.optionTopRow}>
                <Image
                  source={option.icon}
                  resizeMode="contain"
                  style={[styles.optionIcon, { tintColor: theme.accent }]}
                />
                <View style={styles.optionTextWrap}>
                  <Text
                    style={[
                      displayFontStyle(15),
                      { color: theme.text },
                    ]}
                  >
                    {option.title}
                  </Text>
                  <View style={styles.optionFeatures}>
                    {option.features.map(feature => (
                      <Text
                        key={feature}
                        style={[
                          bodyFontStyle(12),
                          { color: theme.textSecondary },
                        ]}
                      >
                        {feature}
                      </Text>
                    ))}
                  </View>
                </View>
                <View
                  style={[
                    styles.radioOuter,
                    {
                      borderColor: isSelected ? theme.accent : theme.textMuted,
                    },
                  ]}
                >
                  {isSelected ? (
                    <View
                      style={[
                        styles.radioInner,
                        { backgroundColor: theme.accent },
                      ]}
                    />
                  ) : null}
                </View>
              </View>
            </Pressable>
          );
        })}
      </View>

      <AuthSubmit
        title="Continue"
        disabled={!selected}
        onPress={() => {
          if (selected) {
            onSelect(selected);
          }
        }}
      />

      <Pressable
        accessibilityRole="button"
        onPress={() => Linking.openURL(SELF_HOSTING_HELP_URL).catch(() => {})}
      >
        <Text
          style={[
            bodyFontStyle(13),
            styles.centerLink,
            { color: theme.linkColor },
          ]}
        >
          Learn about self-hosting
        </Text>
      </Pressable>
    </View>
  );
}

function SelfHostedView({
  initialServer,
  onContinue,
  onBack,
}: Readonly<{
  initialServer: string | null;
  onContinue: (serverUrl: string) => void;
  onBack: () => void;
}>) {
  const theme = useTheme();
  const [draftServer, setDraftServer] = useState(
    initialServer ? displayServerHost(initialServer) : '',
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const handleContinue = () => {
    try {
      const normalized = normalizeSelfHostedServerUrl(draftServer);
      setValidationError(null);
      onContinue(normalized);
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : 'Invalid server address.',
      );
    }
  };

  return (
    <View style={styles.formWrap}>
      <View style={styles.centeredHeader}>
        <BrandMark size={72} />
        <Text
          style={[
            displayFontStyle(22),
            styles.centerText,
            { color: theme.text },
          ]}
        >
          Connect to Self-Hosted Server
        </Text>
        <Text
          style={[
            bodyFontStyle(13.5),
            styles.centerText,
            { color: theme.textMuted },
          ]}
        >
          Enter the address provided by your server administrator.
        </Text>
      </View>
      <AuthField
        label="Server address"
        value={draftServer}
        onChangeText={value => {
          setDraftServer(value);
          if (validationError) {
            setValidationError(null);
          }
        }}
        keyboard="url"
        placeholder="concord.example.com"
      />
      {validationError ? (
        <Text
          accessibilityRole="alert"
          style={[bodyFontStyle(13), { color: theme.danger }]}
        >
          {validationError}
        </Text>
      ) : null}
      <AuthSubmit
        title="Connect to Server"
        disabled={draftServer.trim().length === 0}
        onPress={handleContinue}
      />
      <Pressable
        accessibilityRole="button"
        style={[
          styles.secondaryBtn,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
        onPress={onBack}
      >
        <Text style={[bodyFontStyle(14.5, true), { color: theme.text }]}>
          ← Back to Connection Options
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => Linking.openURL(SELF_HOSTING_HELP_URL).catch(() => {})}
      >
        <Text
          style={[
            bodyFontStyle(13),
            styles.centerLink,
            { color: theme.linkColor },
          ]}
        >
          Learn about self-hosting
        </Text>
      </Pressable>
    </View>
  );
}

function RegistrationChoice({
  label,
  checked,
  onChange,
  disabled,
  document,
  href,
}: Readonly<{
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled: boolean;
  document?: string;
  href?: string;
}>) {
  const theme = useTheme();
  const [failed, setFailed] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked, disabled }}
        disabled={disabled}
        style={styles.choice}
        onPress={() => onChange(!checked)}
      >
        <View
          style={[
            styles.check,
            {
              borderColor: checked ? theme.accent : theme.border,
              backgroundColor: checked ? theme.accent : theme.bgSecondary,
            },
          ]}
        >
          {checked && (
            <Text style={[bodyFontStyle(14, true), { color: theme.onBrand }]}>
              ✓
            </Text>
          )}
        </View>
        <Text
          style={[bodyFontStyle(14), styles.choiceText, { color: theme.text }]}
        >
          {label}
        </Text>
      </Pressable>
      {href && document ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`View ${document}`}
          style={styles.documentLink}
          onPress={() => {
            setFailed(false);
            Linking.openURL(href).catch(() => setFailed(true));
          }}
        >
          <Text style={[bodyFontStyle(13), { color: theme.linkColor }]}>
            View {document} ·{' '}
            {href === concordPolicies.terms || href === concordPolicies.privacy
              ? 'Concord Voice'
              : href.split('/')[2]}
          </Text>
          {failed && (
            <Text accessibilityRole="alert" style={{ color: theme.text }}>
              Could not open {href}
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  );
}

function useRegistrationPolicies(server: string) {
  const [policies, setPolicies] = useState<ReturnType<
    typeof registrationPolicies
  > | null>(null);
  // Null means the server could not say, so the form offers an optional field.
  const [inviteRequired, setInviteRequired] = useState<boolean | null>(false);
  useEffect(() => {
    let origin: string;
    try {
      const address = server.trim();
      let end = address.length;
      while (end > 0 && address[end - 1] === '/') end--;
      origin = checkBaseUrl(address.slice(0, end));
    } catch {
      return;
    }
    const abort = new AbortController();
    let active = true;
    const timer = setTimeout(() => abort.abort(), 5000);
    async function load() {
      const response = await fetch(`${origin}/api/v1/server/capabilities`, {
        credentials: 'omit',
        signal: abort.signal,
      });
      // Older installations can lack this public endpoint.
      if (response.status === 404) return {};
      if (!response.ok) throw new Error('Capabilities unavailable');
      return (await response.json()) as unknown;
    }
    load()
      .then(capabilities => {
        if (!active) return;
        setPolicies(registrationPolicies(capabilities));
        setInviteRequired(serviceInviteRequired(capabilities));
      })
      .catch(() => {
        if (!active) return;
        setPolicies(registrationPolicies(null));
        setInviteRequired(null);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      abort.abort();
    };
  }, [server]);
  return { policies, inviteRequired };
}

function RegisterView({
  server,
  isSelfHosted,
  onChangeServer,
  onBackToSelector,
  onLogin,
}: Readonly<{
  server: string;
  isSelfHosted: boolean;
  onChangeServer: () => void;
  onBackToSelector: () => void;
  onLogin: () => void;
}>) {
  const theme = useTheme();
  const beginRegister = useSession(s => s.beginRegister);
  const busy = useSession(s => s.busy);
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [ssoNote, setSsoNote] = useState<string | null>(null);

  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const consent = { ageConfirmed, termsAccepted, privacyAccepted };
  const { policies, inviteRequired } = useRegistrationPolicies(server);
  const showInvite = inviteRequired ?? isSelfHosted;
  const inviteHelp = inviteRequired
    ? 'This server needs an invite code to create an account. Its operator can give you one.'
    : 'Enter an invite code if this server needs one. Its operator can give you one.';
  const validPassword = isRegistrationPasswordValid(password);
  const canSubmit =
    policies !== null &&
    email.trim().length > 3 &&
    username.trim().length >= 2 &&
    validPassword &&
    (!inviteRequired || inviteCode.trim().length > 0) &&
    confirmed(consent);

  const submit = () => {
    if (!canSubmit || busy) return;
    beginRegister(
      server,
      email,
      username,
      password,
      consent,
      showInvite ? inviteCode : undefined,
    ).catch(() => {});
  };

  return (
    <View style={styles.formWrap}>
      <View style={styles.centeredHeader}>
        <ConcordWordmark width={216} />
        <Text
          style={[
            displayFontStyle(24),
            styles.centerText,
            { color: theme.text },
          ]}
        >
          Create Your Account
        </Text>
        <Text
          style={[
            bodyFontStyle(13.5),
            styles.centerText,
            { color: theme.textMuted },
          ]}
        >
          {isSelfHosted
            ? `Create an account on ${displayServerHost(server)}`
            : 'Join the Concord Voice network with end-to-end encryption'}
        </Text>
      </View>
      {isSelfHosted ? (
        <ServerContextNote server={server} onChangeServer={onChangeServer} />
      ) : null}
      <AuthField
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboard="email-address"
        placeholder="you@example.com"
      />
      <AuthField
        label="Username"
        value={username}
        onChangeText={setUsername}
        placeholder="yourname"
      />
      <AuthField
        label="Password"
        value={password}
        onChangeText={setPassword}
        secure
        placeholder="12–128 bytes"
      />
      <PasswordRule />
      {showInvite ? (
        <>
          <AuthField
            label="Invite code"
            value={inviteCode}
            onChangeText={setInviteCode}
            placeholder="cvsi1.…"
            hint={inviteHelp}
            noAutofill
          />
          <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
            {inviteHelp}
          </Text>
        </>
      ) : null}
      <RegistrationChoice
        label="I am at least 16 years old"
        checked={ageConfirmed}
        onChange={setAgeConfirmed}
        disabled={busy}
      />
      <RegistrationChoice
        label="Accept Terms of Service"
        checked={termsAccepted}
        onChange={setTermsAccepted}
        disabled={busy || !policies}
        document="Terms of Service"
        href={policies?.terms}
      />
      <RegistrationChoice
        label="Accept Privacy Policy"
        checked={privacyAccepted}
        onChange={setPrivacyAccepted}
        disabled={busy || !policies}
        document="Privacy Policy"
        href={policies?.privacy}
      />
      {busy ? (
        <Text style={[bodyFontStyle(12.5), { color: theme.accentSecondary }]}>
          Generating Argon2id + RSA-4096 keys on this device…
        </Text>
      ) : null}
      {policies?.mfaRequired ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={[bodyFontStyle(13.5), { color: theme.text }]}
        >
          This server requires two-step verification. After creating your
          account, you will need the Concord Voice desktop app to set up an
          authenticator app before you can use your account here.
        </Text>
      ) : null}
      <AuthErrorLine />
      {ssoNote ? (
        <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
          {ssoNote}
        </Text>
      ) : null}
      <AuthSubmit
        title="Create Account"
        disabled={!canSubmit}
        onPress={submit}
      />
      <SsoButtons
        onUnavailable={provider =>
          setSsoNote(
            `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not yet configured for this build. Use email registration.`,
          )
        }
      />
      <Pressable
        accessibilityRole="button"
        style={[
          styles.secondaryBtn,
          { backgroundColor: theme.bgSecondary, borderColor: theme.border },
        ]}
        onPress={onBackToSelector}
      >
        <Text style={[bodyFontStyle(14.5, true), { color: theme.text }]}>
          ← Back to Connection Options
        </Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={onLogin}>
        <Text
          style={[
            bodyFontStyle(13.5),
            styles.centerLink,
            { color: theme.linkColor },
          ]}
        >
          Have an account? Sign In
        </Text>
      </Pressable>
    </View>
  );
}

function ForgotPasswordView({
  server,
  isSelfHosted,
  onChangeServer,
  onBack,
}: Readonly<{
  server: string;
  isSelfHosted: boolean;
  onChangeServer: () => void;
  onBack: () => void;
}>) {
  const theme = useTheme();
  const beginRecovery = useSession(s => s.beginRecovery);
  const [email, setEmail] = useState('');

  return (
    <View style={styles.formWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back"
        style={styles.backBtn}
        onPress={onBack}
      >
        <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
          ‹ Back
        </Text>
      </Pressable>
      <Text style={[displayFontStyle(24), { color: theme.text }]}>
        Reset password
      </Text>
      <Text style={[bodyFontStyle(14), styles.bodyText, { color: theme.textMuted }]}>
        {isSelfHosted
          ? `Enter your email address to recover your account on ${displayServerHost(server)}.`
          : 'Enter your email address to start account recovery.'}
      </Text>
      {isSelfHosted ? (
        <ServerContextNote server={server} onChangeServer={onChangeServer} />
      ) : null}
      <AuthField
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboard="email-address"
        placeholder="you@example.com"
      />
      <AuthErrorLine />
      <AuthSubmit
        title="Send recovery email"
        disabled={email.trim().length < 4}
        onPress={() => beginRecovery(server, email).catch(() => {})}
      />
    </View>
  );
}

export function SignIn() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { signIn, restore, canResume, busy } = useSession();
  const [mode, setMode] = useState<AuthMode>('connection-select');
  const [customServer, setCustomServer] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ssoNote, setSsoNote] = useState<string | null>(null);
  const [serverReturnMode, setServerReturnMode] = useState<
    'login' | 'register' | 'forgot'
  >('login');

  const activeServer = customServer ?? CVNET_SERVER_URL;
  const isSelfHosted = customServer !== null;

  const submitLogin = () => {
    const pw = password;
    setPassword('');
    useAccountRecoveryStore.getState().setPostRecoveryReloginNotice(null);
    signIn(activeServer, email, pw).catch(() => {});
  };

  // An error about one server must not show on another server's form.
  const clearError = () => useSession.setState({ error: null });

  const forget = () => {
    clearError();
    forgetServer(activeServer).then(
      done => {
        if (done)
          useSession.setState({
            notice: `This device forgot your accounts on ${displayServerHost(activeServer)}.`,
          });
      },
      (error: unknown) => useSession.setState({ error: describeError(error) }),
    );
  };

  const handleSelectOption = (option: ConnectionOption) => {
    clearError();
    if (option === 'hosted-login') {
      setCustomServer(null);
      setServerReturnMode('login');
      setMode('login');
      return;
    }
    if (option === 'hosted') {
      setCustomServer(null);
      setServerReturnMode('login');
      setMode('register');
      return;
    }
    setServerReturnMode('login');
    setMode('self-hosted');
  };

  const returnToSelector = () => {
    clearError();
    setCustomServer(null);
    setEmail('');
    setPassword('');
    setSsoNote(null);
    setServerReturnMode('login');
    setMode('connection-select');
  };

  const openServerChange = (from: 'login' | 'register' | 'forgot') => {
    clearError();
    setServerReturnMode(from);
    setMode('self-hosted');
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { backgroundColor: theme.bgPrimary }]}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {mode === 'connection-select' ? (
          <ConnectionSelectorView
            onSelect={handleSelectOption}
            canResume={canResume}
            onRestore={restore}
          />
        ) : null}
        {mode === 'self-hosted' ? (
          <SelfHostedView
            initialServer={customServer}
            onContinue={url => {
              if (url !== activeServer) {
                setEmail('');
                setPassword('');
              }
              setCustomServer(url);
              setMode(serverReturnMode);
            }}
            onBack={returnToSelector}
          />
        ) : null}
        {mode === 'register' ? (
          <RegisterView
            key={activeServer}
            server={activeServer}
            isSelfHosted={isSelfHosted}
            onChangeServer={() => openServerChange('register')}
            onBackToSelector={returnToSelector}
            onLogin={() => setMode('login')}
          />
        ) : null}
        {mode === 'forgot' ? (
          <ForgotPasswordView
            server={activeServer}
            isSelfHosted={isSelfHosted}
            onChangeServer={() => openServerChange('forgot')}
            onBack={() => setMode('login')}
          />
        ) : null}
        {mode === 'login' ? (
          <View style={styles.formWrap}>
            <View style={styles.centeredHeader}>
              <ConcordWordmark width={216} />
              <Text style={[displayFontStyle(24), { color: theme.text }]}>
                Sign In
              </Text>
              <Text
                style={[
                  bodyFontStyle(13.5),
                  styles.centerText,
                  { color: theme.textMuted },
                ]}
              >
                {isSelfHosted
                  ? `Sign in to ${displayServerHost(activeServer)}`
                  : 'Sign in to your Concord Voice account'}
              </Text>
            </View>
            {isSelfHosted ? (
              <ServerContextNote
                server={activeServer}
                onChangeServer={() => openServerChange('login')}
              />
            ) : null}
            <AuthField
              label="Email"
              value={email}
              onChangeText={setEmail}
              keyboard="email-address"
              placeholder="you@example.com"
            />
            <AuthField
              label="Password"
              value={password}
              onChangeText={setPassword}
              secure
            />
            <Pressable
              accessibilityRole="button"
              style={styles.forgotLink}
              onPress={() => setMode('forgot')}
            >
              <Text style={[bodyFontStyle(12.5, true), { color: theme.linkColor }]}>
                Forgot password?
              </Text>
            </Pressable>
            <AuthNoticeLine />
            <PostRecoveryNoticeBanner />
            <AuthErrorLine />
            {ssoNote ? (
              <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
                {ssoNote}
              </Text>
            ) : null}
            <AuthSubmit
              title="Sign In"
              disabled={!email.trim() || !password}
              onPress={submitLogin}
            />
            <SsoButtons
              onUnavailable={provider =>
                setSsoNote(
                  `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not yet configured for this build. Use email and password.`,
                )
              }
            />
            <Pressable
              accessibilityRole="button"
              style={[
                styles.secondaryBtn,
                { backgroundColor: theme.bgSecondary, borderColor: theme.border },
              ]}
              onPress={returnToSelector}
            >
              <Text style={[bodyFontStyle(14.5, true), { color: theme.text }]}>
                ← Back to Connection Options
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => setMode('register')}
            >
              <Text
                style={[
                  bodyFontStyle(13.5),
                  styles.centerLink,
                  { color: theme.linkColor },
                ]}
              >
                Don&apos;t have an account? Create one
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={forget}
            >
              <Text
                style={[
                  bodyFontStyle(12.5),
                  styles.centerLink,
                  { color: theme.textMuted },
                ]}
              >
                Forget my accounts on this server
              </Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const METHOD_LABELS: Record<MfaCodeMethod, string> = {
  totp: 'Authenticator code',
  email: 'Emailed code',
  backup_code: 'Backup code',
};

export function MfaCode({
  methods,
  isRecovery = false,
}: Readonly<{ methods: string[]; isRecovery?: boolean }>) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const {
    verifyMfa,
    verifyRecoveryMfa,
    sendMfaEmail,
    signOut,
    cancelRecovery,
  } = useSession();
  const usable = (Object.keys(METHOD_LABELS) as MfaCodeMethod[]).filter(m =>
    methods.includes(m),
  );
  const offersPasskey = methods.includes('webauthn');
  const passkeyReady = isPasskeyMfaSupported();
  const [method, setMethod] = useState<MfaCodeMethod | undefined>(usable[0]);
  const [code, setCode] = useState('');

  const handleVerify = () => {
    if (!method) return;
    const submitted = code;
    setCode('');
    const action = isRecovery ? verifyRecoveryMfa : verifyMfa;
    action(method, submitted).catch(() => {});
  };

  return (
    <View
      style={[
        styles.root,
        styles.mfaScreen,
        {
          backgroundColor: theme.bgPrimary,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 24,
        },
      ]}
    >
      <Text style={[displayFontStyle(26), { color: theme.text }]}>
        Two-step check
      </Text>
      <AuthNoticeLine />
      {usable.length === 0 ? (
        <Text style={[bodyFontStyle(15), { color: theme.textSecondary }]}>
          This account needs a passkey, which the app cannot use yet.
        </Text>
      ) : (
        <View style={styles.methods}>
          {usable.map(m => (
            <Pressable
              key={m}
              accessibilityRole="button"
              accessibilityState={{ selected: m === method }}
              style={[
                styles.chip,
                {
                  borderColor: m === method ? theme.accent : theme.border,
                  backgroundColor:
                    m === method ? theme.bgActive : theme.bgSecondary,
                },
              ]}
              onPress={() => setMethod(m)}
            >
              <Text style={[bodyFontStyle(14), { color: theme.text }]}>
                {METHOD_LABELS[m]}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {offersPasskey && passkeyReady ? (
        <Pressable
          accessibilityRole="button"
          style={[
            styles.ssoBtn,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
          onPress={() => {}}
        >
          <Text style={[bodyFontStyle(14.5, true), { color: theme.text }]}>
            Use Passkey
          </Text>
        </Pressable>
      ) : null}
      {method ? (
        <AuthField
          label={METHOD_LABELS[method]}
          value={code}
          onChangeText={setCode}
          keyboard={method === 'backup_code' ? undefined : 'number-pad'}
        />
      ) : null}
      {method === 'email' ? (
        <Pressable accessibilityRole="button" onPress={sendMfaEmail}>
          <Text style={[bodyFontStyle(14), styles.centerLink, { color: theme.linkColor }]}>
            Email me a code
          </Text>
        </Pressable>
      ) : null}
      <AuthErrorLine />
      <AuthSubmit
        title="Continue"
        disabled={!method || !code}
        onPress={handleVerify}
      />
      <Pressable
        accessibilityRole="button"
        onPress={isRecovery ? cancelRecovery : signOut}
      >
        <Text style={[bodyFontStyle(14), styles.centerLink, { color: theme.linkColor }]}>
          Back
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
  },
  mfaScreen: {
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 14,
  },
  centeredHeader: {
    alignItems: 'center',
    gap: 10,
    marginBottom: 10,
  },
  centerText: {
    textAlign: 'center',
  },
  optionList: {
    gap: 12,
  },
  optionCard: {
    borderWidth: 2,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  optionTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  optionIcon: {
    width: 36,
    height: 36,
    flexShrink: 0,
  },
  optionTextWrap: {
    flex: 1,
    gap: 4,
  },
  optionFeatures: {
    gap: 2,
  },
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  serverChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  serverChipText: {
    flex: 1,
  },
  welcomeWrap: {
    flex: 1,
    justifyContent: 'space-between',
    paddingVertical: 16,
  },
  welcomeHero: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 12,
  },
  welcomeActions: {
    gap: 10,
    paddingTop: 24,
  },
  formWrap: { gap: 12 },
  field: { gap: 6 },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15.5,
  },
  button: {
    borderRadius: radii.lg,
    paddingVertical: 14,
    alignItems: 'center',
  },
  buttonDisabled: { opacity: 0.5 },
  secondaryBtn: {
    borderRadius: radii.lg,
    borderWidth: 1,
    paddingVertical: 14,
    alignItems: 'center',
  },
  backBtn: {
    alignSelf: 'flex-start',
    paddingVertical: 6,
  },
  forgotLink: {
    alignSelf: 'flex-end',
    paddingVertical: 2,
  },
  ssoStack: { gap: 10, marginTop: 6 },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginVertical: 4,
  },
  divider: { flex: 1, height: 1 },
  ssoBtn: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
  },
  ssoBtnMuted: { opacity: 0.72 },
  welcomeCopy: { textAlign: 'center', lineHeight: 22 },
  welcomeLegal: { textAlign: 'center', marginTop: 4 },
  bodyText: { lineHeight: 20 },
  footerStack: {
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
  },
  choice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
  },
  choiceText: { flex: 1 },
  check: {
    width: 22,
    height: 22,
    borderRadius: 5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  documentLink: { paddingLeft: 32, minHeight: 44, justifyContent: 'center' },
  recoveryBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  recoveryBannerText: { flex: 1, lineHeight: 19 },
  centerLink: { textAlign: 'center', padding: 8 },
  methods: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
});
