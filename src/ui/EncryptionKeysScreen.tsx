/**
 * Encryption Keys settings screen:
 * - Legacy PBKDF2 -> Argon2id key-format upgrade
 * - Recovery Key ceremony (generate Base58 key, confirm saved, store via PUT /mfa/recovery-key)
 * - Trusted Device Recovery v2 responder (list requests, P-384 offer, fingerprint match, approve/reject)
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  commitRecoveryKey,
  prepareRecoveryKeyCeremony,
  type PreparedRecoveryKey,
} from '../e2ee/recoveryKeyCeremony';
import {
  listDeviceRecoveryRequests,
  ResponderDeviceRecoveryAttempt,
  type DeviceRecoveryView,
  type ReviewableDeviceRecoveryRequest,
} from '../e2ee/trustedDeviceRecovery';
import { recordUserActivity } from '../security/appLockController';
import { useSession } from '../state/session';
import { useSecurityStore } from '../stores/securityStore';
import { bodyFontStyle, displayFontStyle, radii, useTheme } from './theme';

function UpgradeCard() {
  const theme = useTheme();
  const needsKeyUpgrade = useSession(s => s.needsKeyUpgrade);
  const busy = useSession(s => s.busy);
  const upgradeLegacyKeys = useSession(s => s.upgradeLegacyKeys);
  const [password, setPassword] = useState('');
  const [mfaCode, setMfaCode] = useState('');

  if (!needsKeyUpgrade) return null;

  const submit = () => {
    const pw = password;
    const code = mfaCode;
    setPassword('');
    setMfaCode('');
    upgradeLegacyKeys(pw, code).catch(() => {});
  };

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgSecondary, borderColor: theme.accent },
      ]}
    >
      <Text style={[bodyFontStyle(15, true), { color: theme.accent }]}>
        Upgrade key format to Argon2id
      </Text>
      <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
        This account uses legacy PBKDF2 key derivation. Enter your current
        password to upgrade without changing your encryption keys.
      </Text>
      <TextInput
        accessibilityLabel="Current password"
        secureTextEntry
        value={password}
        onChangeText={text => {
          recordUserActivity();
          setPassword(text);
        }}
        placeholder="Current password"
        placeholderTextColor={theme.textMuted}
        style={[
          styles.input,
          { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgTertiary },
        ]}
      />
      <TextInput
        accessibilityLabel="MFA code (optional)"
        value={mfaCode}
        onChangeText={text => {
          recordUserActivity();
          setMfaCode(text);
        }}
        placeholder="MFA code (if prompted)"
        placeholderTextColor={theme.textMuted}
        style={[
          styles.input,
          { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgTertiary },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        disabled={busy || password.length === 0}
        style={[
          styles.primaryBtn,
          { backgroundColor: theme.accent },
          (busy || !password) && styles.disabled,
        ]}
        onPress={submit}
      >
        <Text style={[bodyFontStyle(14, true), { color: theme.onAccent }]}>
          Upgrade to Argon2id
        </Text>
      </Pressable>
    </View>
  );
}

function RecoveryKeyCard() {
  const api = useSession(s => s.api);
  const identity = useSession(s => s.identity);
  const preferencesKeyHandle = useSession(s => s.preferencesKeyHandle);
  const accountId = useSession(s => s.stage.kind === 'signed_in' ? s.stage.userId : null);
  const [scope, setScope] = useState({ api, identity, preferencesKeyHandle, accountId, generation: 0 });

  // Remount before displaying a different session. A late response can only
  // update its original form. Never use a key handle as a React key.
  if (scope.api !== api || scope.identity !== identity ||
      scope.preferencesKeyHandle !== preferencesKeyHandle || scope.accountId !== accountId) {
    setScope({ api, identity, preferencesKeyHandle, accountId, generation: scope.generation + 1 });
    return null;
  }

  return (
    <RecoveryKeyForm
      key={scope.generation}
      api={api}
      identity={accountId ? identity : null}
      preferencesKeyHandle={preferencesKeyHandle}
      cancel={() => setScope(prev => ({ ...prev, generation: prev.generation + 1 }))}
    />
  );
}

type RecoveryKeyFormProps = Pick<ReturnType<typeof useSession.getState>, 'api' | 'identity' | 'preferencesKeyHandle'> & {
  cancel: () => void;
};

function RecoveryKeyForm({ api, identity, preferencesKeyHandle, cancel }: RecoveryKeyFormProps) {
  const theme = useTheme();
  const [prepared, setPrepared] = useState<PreparedRecoveryKey | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  // Disable the handler synchronously, including taps before React renders.
  const busy = useRef(false);
  useLayoutEffect(() => {
    busy.current = working;
    return () => { busy.current = true; };
  });

  const generate = async () => {
    if (!identity || !api || busy.current) return;
    busy.current = true;
    setWorking(true);
    setStatus(null);
    setConfirmed(false);
    try {
      setPrepared(await prepareRecoveryKeyCeremony(identity, preferencesKeyHandle));
    } catch {
      setStatus('Could not generate a recovery key on this device.');
    } finally {
      setWorking(false);
    }
  };

  const save = async () => {
    if (!api || !prepared || !confirmed || busy.current) return;
    busy.current = true;
    setWorking(true);
    setStatus(null);
    const outcome = await commitRecoveryKey(api, prepared).catch(() => 'failed');
    if (outcome === 'created' || outcome === 'kept') {
      setStatus(outcome === 'created'
        ? 'Recovery key saved to your account.'
        : 'A recovery key is already stored on your account. Keep your original key. The new key will not work.');
      setPrepared(null);
      setConfirmed(false);
    } else {
      setStatus('Could not confirm that this recovery key was saved. Retry with the same key. Keep your copy until you get confirmation.');
    }
    setWorking(false);
  };

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
        Account Recovery Key
      </Text>
      <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
        Save a Base58 recovery key to restore your encrypted messages if you
        forget your password.
      </Text>
      {prepared ? (
        <>
          <View
            style={[
              styles.codeBox,
              { backgroundColor: theme.bgTertiary, borderColor: theme.border },
            ]}
          >
            <Text
              selectable
              style={[bodyFontStyle(14, true), styles.mono, { color: theme.text }]}
            >
              {prepared.recoveryKey}
            </Text>
          </View>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: confirmed, disabled: working }}
            disabled={working}
            style={[
              styles.checkRow,
              { borderColor: confirmed ? theme.accent : theme.border },
              working && styles.disabled,
            ]}
            onPress={() => setConfirmed(prev => !prev)}
          >
            <Text style={[bodyFontStyle(13), { color: theme.text }]}>
              {confirmed ? '☑ ' : '☐ '}I have saved this recovery key somewhere safe.
            </Text>
          </Pressable>
          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              disabled={working}
              style={[
                styles.secondaryBtn,
                styles.flexOne,
                { borderColor: theme.border },
                working && styles.disabled,
              ]}
              onPress={() => {
                if (!busy.current) cancel();
              }}
            >
              <Text style={[bodyFontStyle(14, true), { color: theme.text }]}>
                Cancel
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!confirmed || working}
              style={[
                styles.primaryBtn,
                styles.flexOne,
                { backgroundColor: theme.accent },
                (!confirmed || working) && styles.disabled,
              ]}
              onPress={() => {
                save().catch(() => {});
              }}
            >
              <Text style={[bodyFontStyle(14, true), { color: theme.onAccent }]}>
                Save recovery key
              </Text>
            </Pressable>
          </View>
        </>
      ) : (
        <Pressable
          accessibilityRole="button"
          disabled={!api || !identity || working}
          style={[
            styles.secondaryBtn,
            { borderColor: theme.accent },
            (!api || !identity || working) && styles.disabled,
          ]}
          onPress={() => {
            generate().catch(() => {});
          }}
        >
          <Text style={[bodyFontStyle(14, true), { color: theme.accent }]}>
            Generate recovery key
          </Text>
        </Pressable>
      )}
      {status ? (
        <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
          {status}
        </Text>
      ) : null}
    </View>
  );
}

function TrustedDeviceResponderCard() {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const identity = useSession(s => s.identity);
  const stage = useSession(s => s.stage);
  const locked = useSecurityStore(s => s.locked);
  const [requests, setRequests] = useState<ReviewableDeviceRecoveryRequest[]>([]);
  const [view, setView] = useState<DeviceRecoveryView | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const attemptRef = useRef<ResponderDeviceRecoveryAttempt | null>(null);

  useEffect(() => {
    if ((locked || !identity) && (attemptRef.current || view)) {
      attemptRef.current?.dispose();
      attemptRef.current = null;
      setView(null);
      setStatus('App was locked; restart device recovery review.');
    }
  }, [locked, identity, view]);

  useEffect(() => {
    return () => {
      attemptRef.current?.dispose();
      attemptRef.current = null;
    };
  }, []);

  const refresh = async () => {
    if (!api || stage.kind !== 'signed_in') return;
    setStatus(null);
    try {
      setRequests(await listDeviceRecoveryRequests(api, stage.userId));
    } catch {
      setStatus('Could not load pending recovery requests.');
    }
  };

  const review = async (req: ReviewableDeviceRecoveryRequest) => {
    if (!api || !identity || working) return;
    setWorking(true);
    try {
      attemptRef.current?.dispose();
      const attempt = new ResponderDeviceRecoveryAttempt(
        api,
        req,
        identity,
        next => setView(next),
      );
      attemptRef.current = attempt;
      await attempt.start();
    } finally {
      setWorking(false);
    }
  };

  const rejectDirectly = async (req: ReviewableDeviceRecoveryRequest) => {
    if (!api || !identity || working) return;
    setWorking(true);
    try {
      const attempt = new ResponderDeviceRecoveryAttempt(
        api,
        req,
        identity,
        next => setView(next),
      );
      await attempt.reject();
      await refresh();
    } finally {
      setWorking(false);
    }
  };

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: theme.bgSecondary, borderColor: theme.border },
      ]}
    >
      <Text style={[bodyFontStyle(15, true), { color: theme.text }]}>
        Trusted Device Recovery
      </Text>
      <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
        Approve another device signing in after verifying the matching
        128-bit fingerprint on both screens.
      </Text>
      <Pressable
        accessibilityRole="button"
        style={[styles.secondaryBtn, { borderColor: theme.border }]}
        onPress={() => {
          refresh().catch(() => {});
        }}
      >
        <Text style={[bodyFontStyle(13.5, true), { color: theme.text }]}>
          Refresh requests
        </Text>
      </Pressable>
      {requests.map(req => (
        <View
          key={req.request_id}
          style={[styles.reqRow, { borderColor: theme.border }]}
        >
          <Text style={[bodyFontStyle(12.5), { color: theme.textSecondary }]}>
            Request {req.request_id.slice(0, 8)} · {req.status}
          </Text>
          {req.status === 'pending' ? (
            <Pressable
              accessibilityRole="button"
              disabled={working}
              style={[
                styles.secondaryBtn,
                { borderColor: theme.accent },
                working && styles.disabled,
              ]}
              onPress={() => {
                review(req).catch(() => {});
              }}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.accent }]}>
                Review
              </Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              disabled={working}
              style={[
                styles.secondaryBtn,
                { borderColor: theme.danger },
                working && styles.disabled,
              ]}
              onPress={() => {
                rejectDirectly(req).catch(() => {});
              }}
            >
              <Text style={[bodyFontStyle(13, true), { color: theme.danger }]}>
                Reject
              </Text>
            </Pressable>
          )}
        </View>
      ))}
      {view?.fingerprint ? (
        <View style={[styles.codeBox, { backgroundColor: theme.bgTertiary, borderColor: theme.border }]}>
          <Text style={[bodyFontStyle(12), { color: theme.textMuted }]}>
            Compare fingerprint on both devices:
          </Text>
          <Text style={[bodyFontStyle(14, true), styles.mono, { color: theme.text }]}>
            {view.fingerprint}
          </Text>
        </View>
      ) : null}
      {view?.status === 'offered' ? (
        <>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: view.confirmed }}
            style={[styles.checkRow, { borderColor: view.confirmed ? theme.accent : theme.border }]}
            onPress={() => attemptRef.current?.confirmMatch()}
          >
            <Text style={[bodyFontStyle(13), { color: theme.text }]}>
              {view.confirmed ? '☑ ' : '☐ '}Fingerprints match on both devices.
            </Text>
          </Pressable>
          <View style={styles.actionRow}>
            <Pressable
              accessibilityRole="button"
              disabled={working}
              style={[
                styles.secondaryBtn,
                styles.flexOne,
                { borderColor: theme.danger },
                working && styles.disabled,
              ]}
              onPress={() => {
                setWorking(true);
                attemptRef.current
                  ?.reject()
                  .then(() => refresh())
                  .catch(() => {})
                  .finally(() => setWorking(false));
              }}
            >
              <Text style={[bodyFontStyle(13.5, true), { color: theme.danger }]}>
                Reject
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={!view.confirmed || working}
              style={[
                styles.primaryBtn,
                styles.flexOne,
                { backgroundColor: theme.accent },
                (!view.confirmed || working) && styles.disabled,
              ]}
              onPress={() => {
                setWorking(true);
                attemptRef.current
                  ?.approve()
                  .then(() => refresh())
                  .catch(() => {})
                  .finally(() => setWorking(false));
              }}
            >
              <Text style={[bodyFontStyle(13.5, true), { color: theme.onAccent }]}>
                Approve
              </Text>
            </Pressable>
          </View>
        </>
      ) : null}
      {view?.error ? (
        <Text style={[bodyFontStyle(13), { color: theme.danger }]}>
          {view.error}
        </Text>
      ) : null}
      {view?.status === 'rejected' ? (
        <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
          Recovery request rejected.
        </Text>
      ) : null}
      {view?.status === 'submitted' ? (
        <Text style={[bodyFontStyle(13), { color: theme.success }]}>
          Recovery approval sent to the requesting device.
        </Text>
      ) : null}
      {status ? (
        <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
          {status}
        </Text>
      ) : null}
    </View>
  );
}

export function EncryptionKeysScreen({
  onBack,
}: Readonly<{ onBack: () => void }>) {
  const theme = useTheme();
  const notice = useSession(s => s.notice);
  const error = useSession(s => s.error);

  return (
    <ScrollView contentContainerStyle={styles.content}>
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
      <Text style={[displayFontStyle(22), { color: theme.text }]}>
        Encryption Keys
      </Text>
      {notice ? (
        <Text style={[bodyFontStyle(13), { color: theme.success }]}>{notice}</Text>
      ) : null}
      {error ? (
        <Text style={[bodyFontStyle(13), { color: theme.danger }]}>{error}</Text>
      ) : null}
      <UpgradeCard />
      <RecoveryKeyCard />
      <TrustedDeviceResponderCard />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  back: { alignSelf: 'flex-start', paddingVertical: 6 },
  card: {
    borderWidth: 1,
    borderRadius: radii.lg,
    padding: 14,
    gap: 10,
  },
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  codeBox: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 12,
    gap: 4,
    alignItems: 'center',
  },
  mono: { letterSpacing: 0.8 },
  checkRow: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 10,
  },
  reqRow: {
    borderWidth: 1,
    borderRadius: radii.md,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  actionRow: { flexDirection: 'row', gap: 10 },
  flexOne: { flex: 1 },
  primaryBtn: {
    borderRadius: radii.md,
    paddingVertical: 11,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  secondaryBtn: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 9,
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  disabled: {
    opacity: 0.5,
  },
});
