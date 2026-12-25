import { useState } from 'react';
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
import type { MfaCodeMethod } from '../core/ConcordApi';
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
          By continuing you agree to the{' '}
          <Text
            style={{ color: theme.linkColor }}
            onPress={() =>
              Linking.openURL('https://concordvoice.com/terms-of-service').catch(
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
              Linking.openURL('https://concordvoice.com/privacy-policy').catch(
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

  const canSubmit =
    server.length >= 9 &&
    email.trim().length > 3 &&
    username.trim().length >= 2 &&
    password.length >= 8;

  const submit = () => {
    const pw = password;
    setPassword('');
    beginRegister(server, email, username, pw).catch(() => {});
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
        onChangeText={onServerChange}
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
        placeholder="At least 8 characters"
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
        <Text style={[bodyFontStyle(13.5), styles.centerLink, { color: theme.linkColor }]}>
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
  centerLink: { textAlign: 'center', padding: 8 },
  methods: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
});
