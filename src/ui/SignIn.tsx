import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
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
import { concordPolicies, confirmed, isRegistrationPasswordValid, registrationPolicies } from '../core/registration';
import { checkBaseUrl, type MfaCodeMethod } from '../core/ConcordApi';
import { isPasskeyMfaSupported } from '../core/passkey';
import { isSsoSupported, type SsoProvider } from '../core/sso';
import { biometricName, useSession } from '../state/session';
import { BrandMark } from './components/BrandMark';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
  useTheme,
} from './theme';

export type AuthMode = 'login' | 'welcome' | 'register' | 'forgot';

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

function WelcomeView({
  onLogin,
  onRegister,
}: Readonly<{ onLogin: () => void; onRegister: () => void }>) {
  const theme = useTheme();
  return (
    <View style={styles.welcomeWrap}>
      <View style={styles.welcomeHero}>
        <BrandMark size={96} />
        <Text style={[displayFontStyle(30), { color: theme.text }]}>
          Concord Voice
        </Text>
        <Text
          style={[
            bodyFontStyle(15),
            styles.welcomeCopy,
            { color: theme.textSecondary },
          ]}
        >
          Private, end-to-end encrypted voice, video, and chat.
        </Text>
        <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
          Own Your Voice
        </Text>
      </View>
      <View style={styles.welcomeActions}>
        <AuthSubmit
          title="Create account"
          disabled={false}
          onPress={onRegister}
        />
        <Pressable
          accessibilityRole="button"
          style={[
            styles.secondaryBtn,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
          onPress={onLogin}
        >
          <Text style={[bodyFontStyle(15.5, true), { color: theme.text }]}>
            Log in
          </Text>
        </Pressable>
        <Text
          style={[
            bodyFontStyle(11.5),
            styles.welcomeLegal,
            { color: theme.textTertiary },
          ]}
        >
          Review the Concord Voice{' '}
          <Text
            style={{ color: theme.linkColor }}
            onPress={() =>
              Linking.openURL(concordPolicies.terms).catch(
                () => {},
              )
            }
          >
            Terms
          </Text>{' '}
          &amp;{' '}
          <Text
            style={{ color: theme.linkColor }}
            onPress={() =>
              Linking.openURL(concordPolicies.privacy).catch(
                () => {},
              )
            }
          >
            Privacy Policy
          </Text>
          .
        </Text>
      </View>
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
  // Load on entry and on blur, never while the user is typing a hostname.
  const [selected, setSelected] = useState(server);
  const [policies, setPolicies] = useState<typeof concordPolicies | null>(null);
  useEffect(() => {
    if (!selected) return;
    let origin: string;
    try {
      const address = selected.trim();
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
      return response.ok
        ? registrationPolicies(await response.json())
        : concordPolicies;
    }
    load()
      .then(links => {
        if (active) setPolicies(links);
      })
      .catch(() => {
        // Older installations can lack this public endpoint.
        if (active) setPolicies(concordPolicies);
      })
      .finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      abort.abort();
    };
  }, [selected]);
  return {
    policies: selected === server ? policies : null,
    select: () => setSelected(server),
    reset: () => {
      setSelected('');
      setPolicies(null);
    },
  };
}

function RegisterView({
  server,
  onServerChange,
  onBack,
  onLogin,
}: Readonly<{
  server: string;
  onServerChange: (v: string) => void;
  onBack: () => void;
  onLogin: () => void;
}>) {
  const theme = useTheme();
  const beginRegister = useSession(s => s.beginRegister);
  const busy = useSession(s => s.busy);
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [ssoNote, setSsoNote] = useState<string | null>(null);

  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const consent = { ageConfirmed, termsAccepted, privacyAccepted };
  const { policies, select, reset } = useRegistrationPolicies(server);
  const validPassword = isRegistrationPasswordValid(password);
  const canSubmit =
    policies !== null &&
    email.trim().length > 3 &&
    username.trim().length >= 2 &&
    validPassword &&
    confirmed(consent);

  const submit = () => {
    if (!canSubmit || busy) return;
    beginRegister(server, email, username, password, consent).catch(() => {});
  };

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
        Create account
      </Text>
      <Text style={[bodyFontStyle(14), { color: theme.textMuted }]}>
        Your encryption keys are generated natively on this device.
      </Text>
      <AuthField
        label="Server"
        value={server}
        onBlur={select}
        onChangeText={value => {
          reset();
          setAgeConfirmed(false);
          setTermsAccepted(false);
          setPrivacyAccepted(false);
          onServerChange(value);
        }}
        keyboard="url"
        placeholder="https://chat.example.com"
      />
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
      <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
        Use 12–128 UTF-8 bytes and at least three types of characters. Choose
        from uppercase and lowercase English letters, digits and ASCII symbols.
      </Text>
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
      <AuthErrorLine />
      {ssoNote ? (
        <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
          {ssoNote}
        </Text>
      ) : null}
      <AuthSubmit
        title="Create account"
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
      <Pressable accessibilityRole="button" onPress={onLogin}>
        <Text
          style={[
            bodyFontStyle(13.5),
            styles.centerLink,
            { color: theme.linkColor },
          ]}
        >
          Have an account? Log in
        </Text>
      </Pressable>
    </View>
  );
}

function ForgotPasswordView({
  server,
  onServerChange,
  onBack,
}: Readonly<{
  server: string;
  onServerChange: (v: string) => void;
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
        Enter your server and email address to start account recovery.
      </Text>
      <AuthField
        label="Server"
        value={server}
        onChangeText={onServerChange}
        keyboard="url"
      />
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
        disabled={server.length < 9 || email.trim().length < 4}
        onPress={() => beginRecovery(server, email).catch(() => {})}
      />
    </View>
  );
}

export function SignIn() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { signIn, restore, canResume } = useSession();
  const [mode, setMode] = useState<AuthMode>('login');
  const [server, setServer] = useState('https://');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ssoNote, setSsoNote] = useState<string | null>(null);

  const submitLogin = () => {
    const pw = password;
    setPassword('');
    signIn(server, email, pw).catch(() => {});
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
        {mode === 'welcome' ? (
          <WelcomeView
            onLogin={() => setMode('login')}
            onRegister={() => setMode('register')}
          />
        ) : null}
        {mode === 'register' ? (
          <RegisterView
            server={server}
            onServerChange={setServer}
            onBack={() => setMode('login')}
            onLogin={() => setMode('login')}
          />
        ) : null}
        {mode === 'forgot' ? (
          <ForgotPasswordView
            server={server}
            onServerChange={setServer}
            onBack={() => setMode('login')}
          />
        ) : null}
        {mode === 'login' ? (
          <View style={styles.formWrap}>
            <View style={styles.brandHeader}>
              <BrandMark size={52} />
              <View>
                <Text style={[displayFontStyle(24), { color: theme.text }]}>
                  Concord Voice
                </Text>
                <Text style={[bodyFontStyle(13), { color: theme.textMuted }]}>
                  Own Your Voice
                </Text>
              </View>
            </View>
            {canResume ? (
              <AuthSubmit
                title={`Unlock with ${biometricName()}`}
                disabled={false}
                onPress={restore}
              />
            ) : null}
            <AuthField
              label="Server"
              value={server}
              onChangeText={setServer}
              keyboard="url"
              placeholder="https://chat.example.com"
            />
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
            <AuthErrorLine />
            {ssoNote ? (
              <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
                {ssoNote}
              </Text>
            ) : null}
            <AuthSubmit
              title="Log in"
              disabled={!email || !password || server.length < 9}
              onPress={submitLogin}
            />
            <SsoButtons
              onUnavailable={provider =>
                setSsoNote(
                  `${provider === 'google' ? 'Google' : 'Apple'} sign-in is not yet configured for this build. Use email and password.`,
                )
              }
            />
            <View style={styles.footerRow}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setMode('register')}
              >
                <Text style={[bodyFontStyle(13.5, true), { color: theme.linkColor }]}>
                  Create account
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setMode('welcome')}
              >
                <Text style={[bodyFontStyle(13.5), { color: theme.textMuted }]}>
                  About Concord
                </Text>
              </Pressable>
            </View>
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
  brandHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 8,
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
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 8,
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
  centerLink: { textAlign: 'center', padding: 8 },
  methods: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
});
