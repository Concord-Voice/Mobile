import { create } from 'zustand';
import {
  confirmed,
  isRegistrationPasswordValid,
  type RegistrationConsent,
} from '../core/registration';
import {
  clearAttachments,
  createIdentityWithPreferences,
  createSessionBindingKey,
  deleteAllSessionBindingKeys,
  deleteIdentity,
  deleteSession,
  deleteSessionBindingKey,
  type KeyDerivationAlg,
  type KeyHandle,
  loadIdentityWithPreferences,
  loadSession,
  nativeErrorCode,
  persistIdentityWithPreferences,
  randomId,
  releaseAll,
  releaseKey,
  rewrapIdentityWithPassword,
  saveSession,
  signSessionRefreshProof,
  unlockIdentityWithPreferences,
} from '../ConcordCrypto';
import { e2eeService } from '../e2ee/e2eeService';
import {
  completeAccountRecoveryWithHandle,
  recoverAccountWithRecoveryKey,
  type RecoveryWrappedData,
} from '../e2ee/recoveryKeyCeremony';
import { Platform } from 'react-native';
import { version as appVersion } from '../../package.json';
import { nativeAttester } from '../ConcordAttest';
import { resetAllStores } from '../stores/resetAll';
import { useSecurityStore } from '../stores/securityStore';
import {
  MessageStorageCapacityError,
  WsRateLimitedError,
  WsReconnectCooldownError,
} from '../core/wsEventBudget';
import {
  ApiError,
  type ClientInfo,
  clientVersion,
  ConcordApi,
  type LoginKeys,
  type MfaCodeMethod,
  type RecoveryVerifyResult,
  type SavedSession,
  type SessionBinder,
} from '../core/ConcordApi';

export type Stage =
  | { kind: 'starting' }
  | { kind: 'signed_out' }
  | { kind: 'register_verify'; pendingId: string; email: string }
  | { kind: 'recovery_verify'; email: string; format: 'code' | 'token' }
  | { kind: 'recovery_mfa'; challengeToken: string; methods: string[] }
  | {
      kind: 'recovery_reset';
      recoveryToken: string;
      hasRecoveryKey: boolean;
      hasTrustedDevices?: boolean;
      recoveryData?: RecoveryWrappedData;
    }
  | { kind: 'mfa'; challengeToken: string; methods: string[] }
  | { kind: 'signed_in'; userId: string };

export type SessionState = {
  stage: Stage;
  busy: boolean;
  error: string | null;
  /** Shown while signed in (biometric notice) or on auth completion (reset notice). */
  notice: string | null;
  api: ConcordApi | null;
  identity: KeyHandle | null;
  preferencesKeyHandle: KeyHandle | null;
  needsKeyUpgrade: boolean;
  /** A saved session exists that Face ID can reopen. */
  canResume: boolean;
  /** Closure-only LoginKeys are available for in-session password re-unlock. */
  canUnlockWithPassword: boolean;
  restore(): Promise<void>;
  signIn(server: string, email: string, password: string): Promise<void>;
  beginRegister(
    server: string,
    email: string,
    username: string,
    password: string,
    consent: RegistrationConsent,
    serviceInviteCode?: string,
  ): Promise<void>;
  verifyRegistration(code: string): Promise<void>;
  resendRegistrationCode(): Promise<void>;
  cancelRegistration(): Promise<void>;
  beginRecovery(server: string, email: string): Promise<void>;
  verifyRecovery(
    input: { token: string } | { code: string },
  ): Promise<void>;
  verifyRecoveryMfa(method: MfaCodeMethod, code: string): Promise<void>;
  completeRecoveryResetAccount(newPassword: string): Promise<void>;
  completeRecoveryWithKey(
    recoveryKeyBase58: string,
    newPassword: string,
  ): Promise<void>;
  completeRecoveryWithDeviceHandle(
    privateKeyHandle: KeyHandle,
    newPassword: string,
  ): Promise<void>;
  upgradeLegacyKeys(currentPassword: string, mfaCode?: string): Promise<void>;
  cancelRecovery(): void;
  sendMfaEmail(): Promise<void>;
  verifyMfa(method: MfaCodeMethod, code: string): Promise<void>;
  lockSessionKeys(): Promise<void>;
  reunlockWithBiometrics(): Promise<boolean>;
  reunlockWithPassword(password: string): Promise<void>;
  signOut(): Promise<void>;
};

/** Where a session lives; the machine id must match the one the server session was minted for. */
type Origin = { server: string; machineId: string };
type Persisted = Origin & SavedSession;

const UNLOCK_REASON = 'Unlock your Concord messages';

function ignoreCleanupError(): void {
  // Best-effort cleanup must not replace the operation's original result.
}

/** "https://h//" -> "https://h", without a regex that backtracks on many slashes. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

function account(p: { server: string; userId: string }): string {
  return `${p.userId}@${p.server}`;
}

const BINDING_KEY_RE =
  /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

function parsePersisted(raw: string): Persisted | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const field = (k: string) =>
      typeof v[k] === 'string' && v[k] !== '' ? v[k] : null;
    const [server, machineId, refreshToken, sessionId, userId] = [
      'server',
      'machineId',
      'refreshToken',
      'sessionId',
      'userId',
    ].map(field);
    if (!server || !machineId || !refreshToken || !sessionId || !userId)
      return null;
    const bindingKeyId =
      typeof v.bindingKeyId === 'string' && BINDING_KEY_RE.test(v.bindingKeyId)
        ? (v.bindingKeyId as KeyHandle)
        : undefined;
    // Only the known fields: anything else in the record never reaches the api.
    return bindingKeyId
      ? { server, machineId, refreshToken, sessionId, userId, bindingKeyId }
      : { server, machineId, refreshToken, sessionId, userId };
  } catch {
    return null;
  }
}

/** What the platform's biometric unlock is called in user-facing copy. */
export function biometricName(): string {
  return Platform.OS === 'ios' ? 'Face ID' : 'Fingerprint or face unlock';
}

/** Writes the session record; best effort, since a lost write only costs a sign-in later. */
function persist(at: Origin, saved: SavedSession | null): void {
  if (saved)
    saveSession(
      JSON.stringify({
        server: at.server,
        machineId: at.machineId,
        ...saved,
      }),
    ).catch(ignoreCleanupError);
}

/** Why the saved sign-in was not kept, in words; the password still works every launch. */
export function persistNotice(code: string | null): string {
  const next = 'You will sign in with your password next time.';
  switch (code) {
    case 'E_CONCORD_CRYPTO_NOBIOMETRICS':
      return `Fingerprint unlock is off because this phone has no fingerprint set up. ${next}`;
    case 'E_CONCORD_CRYPTO_NOSECUREHARDWARE':
      return `This phone has no secure hardware for ${biometricName()}. ${next}`;
    case 'E_CONCORD_CRYPTO_USERCANCELLED':
      return `${biometricName()} was not turned on. ${next}`;
    default:
      return `${biometricName()} could not be turned on. ${next}`;
  }
}

const API_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  email_already_registered: 'An account with this email already exists.',
  username_taken: 'That username is already taken.',
  registration_disabled: 'This server is not accepting new accounts.',
  service_invite_required:
    'This server requires a valid invite code. Ask its operator for one.',
  service_invite_invalid:
    'That invite code is not valid for this server. It may have expired or already been used.',
  registration_pending:
    'A verification code was already sent to this email. Check your inbox or try again shortly.',
  invalid_code: 'That code is not valid. Check it and try again.',
  code_expired: 'That code expired. Request a new code to continue.',
  too_many_attempts: 'Too many attempts. Try again later.',
  pending_expired: 'Your registration expired. Start again to create an account.',
  resends_exhausted:
    'You have reached the resend limit. Start registration again later.',
  cooldown_active: 'Please wait a moment before requesting another code.',
  // An authenticator app only: this app cannot sign in with a security key yet.
  mfa_setup_required:
    'This server requires two-step verification. Set up an authenticator app in the Concord Voice desktop app, then log out here and log in again.',
  // The refresh refusal for a session that is older than the account's MFA.
  mfa_upgrade_required:
    'Two-step verification is now on for this account. Log out here and log in again.',
};

/** Maps HTTP failures without exposing server text or changing auth state. */
function describeApiError(error: ApiError): string {
  if (
    error.code &&
    Object.prototype.hasOwnProperty.call(API_ERROR_MESSAGES, error.code)
  ) {
    return API_ERROR_MESSAGES[error.code];
  }
  if (error.status === 401) return 'Wrong email, password or code.';
  if (error.status === 429) return 'Too many attempts. Try again later.';
  if (
    error.status === 403 &&
    (error.code === 'ATTESTATION_REVOKED' ||
      error.code === 'CLIENT_VERSION_TOO_OLD')
  )
    return 'This version of the app is no longer supported. Update it to continue.';
  if (error.status === 403) return 'This server does not accept this app yet.';
  return 'The server could not complete that. Try again.';
}

/** What a person sees: never a raw server body, which may echo their input. */
export function describeError(error: unknown): string {
  if (error instanceof WsReconnectCooldownError)
    return 'The server is busy. Wait a moment, then go back and reopen this conversation.';
  if (error instanceof WsRateLimitedError)
    return 'The server is busy. Try again later.';
  if (error instanceof MessageStorageCapacityError) return error.message;
  if (error instanceof ApiError) return describeApiError(error);
  // No native code emits a password-specific case: a wrong password and a tampered key both
  // fail AES-GCM authentication. Any native crypto failure is a device-side failure, not a network one.
  if (nativeErrorCode(error) !== null) {
    return 'Encryption failed on this device. Try again.';
  }
  if (
    error instanceof Error &&
    error.message === 'Concord native crypto is unavailable'
  ) {
    return 'This build of the app has no secure encryption module, so it cannot sign in.';
  }
  if (
    error instanceof Error &&
    /^(Invalid API base URL|Plain http)/.test(error.message)
  ) {
    return 'Enter a server address like https://chat.example.com.';
  }
  if (
    error instanceof Error &&
    error.message.startsWith('Unsupported key derivation')
  ) {
    return 'This account uses an older key format the app cannot open yet.';
  }
  return 'Could not reach the server. Check your connection.';
}

/**
 * This build's platform and version: iOS reads the bundle via the attest module.
 * Android has no attest module, so it reports package.json's version, which CI keeps
 * equal to versionName (sync-native-version --check). Without a platform the server
 * would judge the phone against the desktop minimum and refuse it as too old.
 * A failed lookup is not cached, so the next request retries it.
 */
let client: Promise<ClientInfo | null> | null = null;
export function appClient(): Promise<ClientInfo | null> {
  client ??= (
    nativeAttester()?.info() ??
    Promise.resolve(Platform.OS === 'android' ? { version: appVersion } : null)
  ).then(
    info =>
      info
        ? { platform: Platform.OS, version: clientVersion(info.version) }
        : null,
    () => {
      client = null;
      return null;
    },
  );
  return client;
}

function nativeSessionBinder(): SessionBinder {
  return {
    createKey: createSessionBindingKey,
    signProof: signSessionRefreshProof,
    deleteKey: deleteSessionBindingKey,
    deleteAllKeys: deleteAllSessionBindingKeys,
  };
}

function toRecoveryResetStage(
  result: Extract<RecoveryVerifyResult, { kind: 'verified' }>,
): Extract<Stage, { kind: 'recovery_reset' }> {
  const recoveryData: RecoveryWrappedData | undefined =
    result.recoveryWrappedPrivateKey && result.recoveryKeySalt
      ? {
          wrappedPrivateKey: result.recoveryWrappedPrivateKey,
          keySalt: result.recoveryKeySalt,
          wrappedPrefsKey: result.recoveryWrappedPrefsKey,
          prefsKeySalt: result.recoveryPrefsKeySalt,
        }
      : undefined;
  return {
    kind: 'recovery_reset',
    recoveryToken: result.recoveryToken,
    hasRecoveryKey: result.hasRecoveryKey,
    hasTrustedDevices: result.hasTrustedDevices,
    recoveryData,
  };
}

export function createSessionStore(
  makeApi: (server: string, machineId: string) => ConcordApi = (s, m) => {
    const api = new ConcordApi(s, m);
    api.attester = nativeAttester();
    api.sessionBinder = nativeSessionBinder();
    api.client = appClient;
    return api;
  },
) {
  // Held only between the password step and the MFA step, never in state.
  // Monotonic TTL matches the server's 15-minute challenge window so OS autofill
  // and switching to Mail/Authenticator never prematurely abort sign-in.
  const PENDING_PASSWORD_TTL_MS = 15 * 60_000;
  let pendingPassword: string | null = null;
  let pendingPasswordExpiresAt = 0;
  // Held only between native keygen in beginRegister and confirm/cancel.
  let pendingRegistrationHandle: KeyHandle | null = null;
  let pendingRegistrationPrefsHandle: KeyHandle | null = null;
  let pendingRegistrationKeys: LoginKeys | null = null;
  let registeringInFlight = false;
  // Held only in closure memory while signed in so app-lock password re-unlock can
  // re-derive the native identity handle without persisting LoginKeys to Zustand state.
  let activeLoginKeys: LoginKeys | null = null;
  // Where the current api points, for persisting and forgetting its session.
  let origin: Origin | null = null;
  // Per-account KDF floor: once an account unlocks with or upgrades to argon2id,
  // refuse any subsequent server response claiming pbkdf2.
  const kdfFloorByAccount = new Map<string, 'argon2id'>();

  const setPendingPassword = (value: string | null) => {
    pendingPassword = value;
    pendingPasswordExpiresAt = value ? Date.now() + PENDING_PASSWORD_TTL_MS : 0;
  };

  const readPendingPassword = (): string | null => {
    if (pendingPassword !== null && Date.now() > pendingPasswordExpiresAt) {
      setPendingPassword(null);
    }
    return pendingPassword;
  };

  const releasePendingRegistration = async () => {
    const handle = pendingRegistrationHandle;
    const prefs = pendingRegistrationPrefsHandle;
    pendingRegistrationHandle = null;
    pendingRegistrationPrefsHandle = null;
    pendingRegistrationKeys = null;
    if (handle) await releaseKey(handle).catch(ignoreCleanupError);
    if (prefs) await releaseKey(prefs).catch(ignoreCleanupError);
  };

  /** Drops the saved session and the Face ID copy of the identity, retrying once; rejects if either survives. */
  const forget = async (p?: { server: string; userId: string }) => {
    const wipe = () =>
      Promise.all([deleteSession(), p && deleteIdentity(account(p))]);
    await wipe().catch(wipe);
  };

  return create<SessionState>((set, get) => {
    const run = async (work: () => Promise<void>) => {
      set({ busy: true, error: null });
      try {
        await work();
      } catch (error) {
        set({ error: describeError(error) });
      } finally {
        set({ busy: false });
      }
    };

    /** knownUserId: the account a resumed session belongs to, before any stage says so. */
    const connect = (at: Origin, knownUserId?: string): ConcordApi => {
      const api = makeApi(at.server, at.machineId);
      get().api?.wsReconnect.retire();
      api.onExpired = () => {
        if (get().api !== api) return;
        api.wsReconnect.retire();
        // The api has already dropped its session, so its userId is gone: read ours.
        const { stage } = get();
        const userId = stage.kind === 'signed_in' ? stage.userId : knownUserId;
        setPendingPassword(null);
        activeLoginKeys = null;
        releasePendingRegistration().catch(ignoreCleanupError);
        set({
          stage: { kind: 'signed_out' },
          api: null,
          identity: null,
          preferencesKeyHandle: null,
          needsKeyUpgrade: false,
          canResume: false,
          canUnlockWithPassword: false,
          notice: null,
          error: 'Your session ended. Log in again.',
        });
        e2eeService.clearKeys();
        releaseAll().catch(ignoreCleanupError);
        clearAttachments().catch(ignoreCleanupError);
        resetAllStores();
        // A record that survives is refused again next launch, which retries this.
        forget(userId ? { ...at, userId } : undefined).catch(
          ignoreCleanupError,
        );
      };
      origin = at;
      set({ api, notice: null });
      return api;
    };

    /** Saves each rotated token pair while this api is the live one, best effort. */
    const writer = (api: ConcordApi, at: Origin) => () => {
      // ponytail: a write racing a sign-out can outlive it; the next launch finds no identity and cleans up.
      if (get().api === api) persist(at, api.saved());
    };

    /** Keeps the session across launches: the identity behind Face ID, the tokens beside it. */
    const remember = async (
      api: ConcordApi,
      identity: KeyHandle,
      preferencesKey: KeyHandle | null,
    ) => {
      const at = origin;
      if (!at) return;
      useSecurityStore.getState().beginNativePrompt();
      try {
        const userId = api.userId;
        await persistIdentityWithPreferences(
          identity,
          preferencesKey,
          account({ ...at, userId }),
        );
        // Signed out while saving: the sign-out's wipe may have run first, so undo the save.
        if (get().api === null) {
          await forget({ ...at, userId }).catch(ignoreCleanupError);
          return;
        }
        if (get().api !== api) return;
      } catch (error) {
        // Sign in on every launch, drop any older record so it is not offered, and say why.
        const code = nativeErrorCode(error);
        console.warn(`Biometric unlock not saved: ${code ?? 'unknown'}`);
        if (get().api === api) set({ notice: persistNotice(code) });
        await deleteSession().catch(ignoreCleanupError);
        return;
      } finally {
        useSecurityStore.getState().endNativePrompt();
      }
      api.onRotated = writer(api, at);
      api.onRotated();
      if (get().api === api) set({ canResume: true });
    };

    const finish = async (
      api: ConcordApi,
      keys: LoginKeys,
      password: string,
    ) => {
      setPendingPassword(null);
      if (keys.keyDerivationAlg !== 'argon2id' && keys.keyDerivationAlg !== 'pbkdf2') {
        if (get().api === api) {
          await api.logout().catch(ignoreCleanupError);
          set({ stage: { kind: 'signed_out' }, api: null });
        }
        throw new Error(`Unsupported key derivation: ${keys.keyDerivationAlg}`);
      }
      const acctKey = origin ? account({ ...origin, userId: api.userId }) : api.userId;
      if (
        keys.keyDerivationAlg === 'pbkdf2' &&
        kdfFloorByAccount.get(acctKey) === 'argon2id'
      ) {
        if (get().api === api) {
          await api.logout().catch(ignoreCleanupError);
          set({ stage: { kind: 'signed_out' }, api: null });
        }
        throw new Error('Unsupported key derivation downgrade');
      }
      let unlocked: {
        privateKeyHandle: KeyHandle;
        preferencesKeyHandle: KeyHandle;
      };
      try {
        unlocked = await unlockIdentityWithPreferences(
          password,
          keys.keyDerivationSalt,
          keys.wrappedPrivateKey,
          keys.keyDerivationAlg as KeyDerivationAlg,
        );
      } catch (error) {
        // Without the key the app is useless, so the fresh server session goes too.
        if (get().api !== api) return;
        await api.logout().catch(ignoreCleanupError);
        set({ stage: { kind: 'signed_out' }, api: null });
        throw error;
      }
      // Signed out (or signed in elsewhere) while unlocking: drop these keys.
      if (get().api !== api) {
        await Promise.allSettled([
          releaseKey(unlocked.privateKeyHandle),
          releaseKey(unlocked.preferencesKeyHandle),
          api.logout(),
        ]);
        return;
      }
      const needsKeyUpgrade = keys.keyDerivationAlg === 'pbkdf2';
      if (!needsKeyUpgrade) {
        kdfFloorByAccount.set(acctKey, 'argon2id');
      }
      activeLoginKeys = keys;
      e2eeService.initialize(
        api,
        unlocked.privateKeyHandle,
        unlocked.preferencesKeyHandle,
      );
      set({
        identity: unlocked.privateKeyHandle,
        preferencesKeyHandle: unlocked.preferencesKeyHandle,
        needsKeyUpgrade,
        canUnlockWithPassword: true,
        stage: { kind: 'signed_in', userId: api.userId },
      });
      if (needsKeyUpgrade) {
        // Do not persist a legacy PBKDF2 identity; keep needsKeyUpgrade visible
        // until upgraded to Argon2id.
        set({
          notice:
            'Upgrade your account encryption keys to Argon2id in Encryption Keys to enable biometric unlock.',
        });
        return;
      }
      await remember(
        api,
        unlocked.privateKeyHandle,
        unlocked.preferencesKeyHandle,
      );
    };

    const recoverMissingIdentity = async (saved: Persisted, error: unknown) => {
      set({ stage: { kind: 'signed_out' } });
      const code = nativeErrorCode(error);
      // Anything but a missing key: keep everything, so "Unlock" can try again.
      if (code === 'E_CONCORD_CRYPTO_USERCANCELLED') return;
      if (code !== 'E_CONCORD_CRYPTO_NOTFOUND') {
        // Lockout or a Keychain fault: say so, and leave the password as the way in.
        set({
          error: `${biometricName()} could not unlock your saved sign-in. Try again, or log in with your password.`,
        });
        return;
      }
      // Face ID set changed, so the key copy is gone: end the server session too.
      const api = makeApi(saved.server, saved.machineId);
      api.onRotated = () => persist(saved, api.saved());
      let revoked = true;
      try {
        await api.resume(saved);
        await api.logout();
      } catch (e) {
        revoked = e instanceof ApiError && e.status === 401;
      }
      // Not revoked (offline): keep the rotated record, so the next launch tries again.
      await (revoked ? forget(saved) : deleteIdentity(account(saved))).catch(
        ignoreCleanupError,
      );
      set({
        canResume: false,
        error: 'Log in again to unlock your messages on this device.',
      });
    };

    const isRestoreStage = () => {
      const { kind } = get().stage;
      return kind === 'starting' || kind === 'signed_out';
    };

    const releaseBundle = async (bundle: {
      privateKeyHandle: KeyHandle;
      preferencesKeyHandle: KeyHandle | null;
    }) => {
      await releaseKey(bundle.privateKeyHandle).catch(ignoreCleanupError);
      if (bundle.preferencesKeyHandle) {
        await releaseKey(bundle.preferencesKeyHandle).catch(ignoreCleanupError);
      }
    };

    const restore = async () => {
      // Only from launch or the sign-in screen: never over a live session or MFA step.
      if (!isRestoreStage()) return;
      const raw = await loadSession().catch(() => null);
      if (!isRestoreStage()) return;
      const saved = raw === null ? null : parsePersisted(raw);
      if (!saved) {
        set({ stage: { kind: 'signed_out' }, canResume: false });
        return;
      }
      set({ canResume: true });
      let bundle: {
        privateKeyHandle: KeyHandle;
        preferencesKeyHandle: KeyHandle | null;
      };
      try {
        bundle = await loadIdentityWithPreferences(account(saved), UNLOCK_REASON);
      } catch (error) {
        if (isRestoreStage()) await recoverMissingIdentity(saved, error);
        return;
      }
      if (!isRestoreStage()) {
        await releaseBundle(bundle);
        return;
      }
      const api = connect(saved, saved.userId);
      try {
        await api.resume(saved);
      } catch {
        // Only a refusal (401) gets here, and onExpired has already reset the store.
        await releaseBundle(bundle);
        return;
      }
      if (get().api !== api) {
        await releaseBundle(bundle);
        return;
      }
      e2eeService.initialize(
        api,
        bundle.privateKeyHandle,
        bundle.preferencesKeyHandle,
      );
      api.onRotated = writer(api, saved);
      api.onRotated();
      set({
        identity: bundle.privateKeyHandle,
        preferencesKeyHandle: bundle.preferencesKeyHandle,
        needsKeyUpgrade: false,
        stage: { kind: 'signed_in', userId: api.userId },
      });
    };

    return {
      stage: { kind: 'starting' },
      busy: false,
      error: null,
      notice: null,
      api: null,
      identity: null,
      preferencesKeyHandle: null,
      needsKeyUpgrade: false,
      canResume: false,
      canUnlockWithPassword: false,

      restore: () => run(restore),

      signIn: (server, email, password) =>
        run(async () => {
          setPendingPassword(null);
          await releasePendingRegistration();
          const api = connect({
            server: withoutTrailingSlashes(server.trim()),
            // One id per sign-in, persisted with the session it belongs to.
            machineId: await randomId(),
          });
          const result = await api.login(email.trim(), password);
          if (get().api !== api) return api.logout().catch(ignoreCleanupError);
          if (result.kind === 'mfa') {
            setPendingPassword(password);
            set({
              stage: {
                kind: 'mfa',
                challengeToken: result.challengeToken,
                methods: result.methods,
              },
            });
            return;
          }
          await finish(api, result.keys, password);
        }),

      beginRegister: (
        server,
        email,
        username,
        password,
        consent,
        serviceInviteCode,
      ) => {
        if (registeringInFlight) return Promise.resolve();
        if (!confirmed(consent) || !isRegistrationPasswordValid(password)) {
          return run(async () => {
            throw new Error('Check the password and registration choices.');
          });
        }
        registeringInFlight = true;
        return run(async () => {
          try {
            setPendingPassword(null);
            await releasePendingRegistration();
            const api = connect({
              server: withoutTrailingSlashes(server.trim()),
              machineId: await randomId(),
            });
            const created = await createIdentityWithPreferences(password);
            if (get().api !== api) {
              await releaseKey(created.privateKeyHandle).catch(
                ignoreCleanupError,
              );
              await releaseKey(created.preferencesKeyHandle).catch(
                ignoreCleanupError,
              );
              return;
            }
            pendingRegistrationHandle = created.privateKeyHandle;
            pendingRegistrationPrefsHandle = created.preferencesKeyHandle;
            pendingRegistrationKeys = {
              wrappedPrivateKey: created.wrappedPrivateKeyBase64,
              keyDerivationSalt: created.keyDerivationSalt,
              keyDerivationAlg: 'argon2id',
            };
            let pendingId: string;
            try {
              pendingId = await api.register({
                ...consent,
                email: email.trim(),
                username: username.trim(),
                password,
                publicKey: created.publicKeySpkiBase64,
                wrappedPrivateKey: created.wrappedPrivateKeyBase64,
                keyDerivationSalt: created.keyDerivationSalt,
                // A pasted code can carry line breaks from the message it came in.
                serviceInviteCode:
                  serviceInviteCode?.replaceAll(/\s+/g, '') || undefined,
              });
            } catch (error) {
              await releasePendingRegistration();
              throw error;
            }
            if (get().api !== api) {
              await releasePendingRegistration();
              return;
            }
            set({
              stage: {
                kind: 'register_verify',
                pendingId,
                email: email.trim(),
              },
            });
          } finally {
            registeringInFlight = false;
          }
        });
      },

      verifyRegistration: code =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'register_verify') {
            throw new Error('No pending registration');
          }
          try {
            await api.confirm(stage.pendingId, code.trim());
          } catch (error) {
            if (
              get().api === api &&
              error instanceof ApiError &&
              ['pending_expired', 'service_invite_invalid'].includes(
                error.code ?? '',
              )
            ) {
              // The server keeps the row after a refused invite, which would
              // block a new attempt with the same email. An expired row is a 404.
              api.abandonRegistration(stage.pendingId).catch(ignoreCleanupError);
              await releasePendingRegistration();
              set({ stage: { kind: 'signed_out' }, api: null });
            }
            throw error;
          }
          const handle = pendingRegistrationHandle;
          const prefsHandle = pendingRegistrationPrefsHandle;
          const regKeys = pendingRegistrationKeys;
          pendingRegistrationHandle = null;
          pendingRegistrationPrefsHandle = null;
          pendingRegistrationKeys = null;
          if (get().api !== api) {
            if (handle) await releaseKey(handle).catch(ignoreCleanupError);
            if (prefsHandle) await releaseKey(prefsHandle).catch(ignoreCleanupError);
            await api.logout().catch(ignoreCleanupError);
            return;
          }
          if (!handle) {
            if (prefsHandle) await releaseKey(prefsHandle).catch(ignoreCleanupError);
            await api.logout().catch(ignoreCleanupError);
            set({ stage: { kind: 'signed_out' }, api: null });
            throw new Error('Concord native crypto is unavailable');
          }
          activeLoginKeys = regKeys;
          e2eeService.initialize(api, handle, prefsHandle);
          set({
            identity: handle,
            preferencesKeyHandle: prefsHandle,
            needsKeyUpgrade: false,
            canUnlockWithPassword: regKeys !== null,
            stage: { kind: 'signed_in', userId: api.userId },
          });
          await remember(api, handle, prefsHandle);
        }),

      resendRegistrationCode: () =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'register_verify') {
            throw new Error('No pending registration');
          }
          await api.resendRegistrationCode(stage.pendingId);
        }),

      cancelRegistration: async () => {
        const { api, stage } = get();
        // Best effort: frees the invite code the server holds for this attempt.
        if (api && stage.kind === 'register_verify')
          api.abandonRegistration(stage.pendingId).catch(ignoreCleanupError);
        api?.wsReconnect.retire();
        await releasePendingRegistration();
        setPendingPassword(null);
        set({
          stage: { kind: 'signed_out' },
          api: null,
          error: null,
          notice: null,
        });
      },

      beginRecovery: (server, email) =>
        run(async () => {
          setPendingPassword(null);
          activeLoginKeys = null;
          set({ canUnlockWithPassword: false });
          await releasePendingRegistration();
          const api = connect({
            server: withoutTrailingSlashes(server.trim()),
            machineId: await randomId(),
          });
          const res = await api.recoveryBegin(email.trim(), 'token');
          if (get().api !== api) return;
          set({
            stage: {
              kind: 'recovery_verify',
              email: email.trim(),
              format: res.format,
            },
          });
        }),

      verifyRecovery: input =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_verify') {
            throw new Error('No recovery in progress');
          }
          const payload =
            'token' in input
              ? { token: input.token.replaceAll(/\s+/g, '') }
              : { email: stage.email, code: input.code.trim() };
          const result = await api.recoveryVerify(payload);
          if (get().api !== api) return;
          if (result.kind === 'mfa') {
            set({
              stage: {
                kind: 'recovery_mfa',
                challengeToken: result.challengeToken,
                methods: result.methods,
              },
            });
            return;
          }
          set({
            stage: toRecoveryResetStage(result),
          });
        }),

      verifyRecoveryMfa: (method, code) =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_mfa') {
            throw new Error('No recovery MFA challenge');
          }
          if (typeof api.verifyRecoveryMfaDetailed === 'function') {
            const result = await api.verifyRecoveryMfaDetailed(
              stage.challengeToken,
              method,
              code.trim(),
            );
            if (get().api !== api) return;
            set({ stage: toRecoveryResetStage(result) });
            return;
          }
          const recoveryToken = await api.verifyRecoveryMfa(
            stage.challengeToken,
            method,
            code.trim(),
          );
          if (get().api !== api) return;
          set({
            stage: {
              kind: 'recovery_reset',
              recoveryToken,
              hasRecoveryKey: false,
            },
          });
        }),

      completeRecoveryResetAccount: newPassword =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_reset') {
            throw new Error('No recovery reset active');
          }
          const created = await createIdentityWithPreferences(newPassword);
          try {
            await api.recoveryResetAccount({
              recoveryToken: stage.recoveryToken,
              newPassword,
              publicKey: created.publicKeySpkiBase64,
              wrappedPrivateKey: created.wrappedPrivateKeyBase64,
              keyDerivationSalt: created.keyDerivationSalt,
            });
          } finally {
            // Reset endpoint does not mint a session; never leak native handles.
            await releaseKey(created.privateKeyHandle).catch(
              ignoreCleanupError,
            );
            await releaseKey(created.preferencesKeyHandle).catch(
              ignoreCleanupError,
            );
          }
          if (get().api !== api) return;
          setPendingPassword(null);
          await deleteSession().catch(ignoreCleanupError);
          set({
            stage: { kind: 'signed_out' },
            api: null,
            identity: null,
            preferencesKeyHandle: null,
            needsKeyUpgrade: false,
            canResume: false,
            notice: 'Account password reset. Log in with your new password.',
          });
        }),

      completeRecoveryWithKey: (recoveryKeyBase58, newPassword) =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_reset' || !stage.recoveryData) {
            throw new Error('No recovery key data available');
          }
          await recoverAccountWithRecoveryKey(
            api,
            stage.recoveryToken,
            stage.recoveryData,
            recoveryKeyBase58,
            newPassword,
          );
          if (get().api !== api) return;
          setPendingPassword(null);
          activeLoginKeys = null;
          await deleteSession().catch(ignoreCleanupError);
          set({
            stage: { kind: 'signed_out' },
            api: null,
            identity: null,
            preferencesKeyHandle: null,
            needsKeyUpgrade: false,
            canResume: false,
            canUnlockWithPassword: false,
            notice: 'Account recovered. Log in with your new password.',
          });
        }),

      completeRecoveryWithDeviceHandle: (privateKeyHandle, newPassword) =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_reset') {
            throw new Error('No recovery reset active');
          }
          await completeAccountRecoveryWithHandle(
            api,
            stage.recoveryToken,
            privateKeyHandle,
            newPassword,
          );
          await releaseKey(privateKeyHandle).catch(ignoreCleanupError);
          if (get().api !== api) return;
          setPendingPassword(null);
          activeLoginKeys = null;
          await deleteSession().catch(ignoreCleanupError);
          set({
            stage: { kind: 'signed_out' },
            api: null,
            identity: null,
            preferencesKeyHandle: null,
            needsKeyUpgrade: false,
            canResume: false,
            canUnlockWithPassword: false,
            notice: 'Account recovered. Log in with your new password.',
          });
        }),

      upgradeLegacyKeys: (currentPassword, mfaCode) =>
        run(async () => {
          const { api, identity, preferencesKeyHandle } = get();
          if (!api || !identity) throw new Error('Not signed in');
          const rewrapped = await rewrapIdentityWithPassword(
            identity,
            currentPassword,
          );
          if (get().api !== api || get().identity !== identity) {
            await releaseKey(rewrapped.preferencesKeyHandle).catch(
              ignoreCleanupError,
            );
            return;
          }
          try {
            await api.upgradeIdentityKeys({
              publicKey: rewrapped.publicKeySpkiBase64,
              wrappedPrivateKey: rewrapped.wrappedPrivateKeyBase64,
              keyDerivationSalt: rewrapped.keyDerivationSalt,
              currentPassword,
              mfaCode: mfaCode?.trim() || undefined,
            });
          } catch (error) {
            await releaseKey(rewrapped.preferencesKeyHandle).catch(
              ignoreCleanupError,
            );
            throw error;
          }
          if (get().api !== api || get().identity !== identity) {
            await releaseKey(rewrapped.preferencesKeyHandle).catch(
              ignoreCleanupError,
            );
            return;
          }
          if (origin) {
            kdfFloorByAccount.set(
              account({ ...origin, userId: api.userId }),
              'argon2id',
            );
          }
          activeLoginKeys = {
            wrappedPrivateKey: rewrapped.wrappedPrivateKeyBase64,
            keyDerivationSalt: rewrapped.keyDerivationSalt,
            keyDerivationAlg: 'argon2id',
          };
          e2eeService.updateHandles(identity, rewrapped.preferencesKeyHandle);
          if (preferencesKeyHandle) {
            await releaseKey(preferencesKeyHandle).catch(ignoreCleanupError);
          }
          set({
            preferencesKeyHandle: rewrapped.preferencesKeyHandle,
            needsKeyUpgrade: false,
            canUnlockWithPassword: true,
            notice: 'Encryption key format upgraded to Argon2id.',
          });
          await remember(api, identity, rewrapped.preferencesKeyHandle);
        }),

      cancelRecovery: () => {
        get().api?.wsReconnect.retire();
        releasePendingRegistration().catch(ignoreCleanupError);
        setPendingPassword(null);
        activeLoginKeys = null;
        set({
          stage: { kind: 'signed_out' },
          api: null,
          canUnlockWithPassword: false,
          error: null,
        });
      },

      sendMfaEmail: () =>
        run(async () => {
          const { api, stage } = get();
          if (!api || (stage.kind !== 'mfa' && stage.kind !== 'recovery_mfa')) {
            throw new Error('No MFA challenge');
          }
          await api.sendMfaEmail(stage.challengeToken);
        }),

      verifyMfa: (method, code) =>
        run(async () => {
          const { api, stage } = get();
          const password = readPendingPassword();
          if (!api || stage.kind !== 'mfa' || password === null)
            throw new Error('No MFA challenge');
          const keys = await api.verifyMfa(
            stage.challengeToken,
            method,
            code.trim(),
          );
          if (get().api !== api) return api.logout().catch(ignoreCleanupError);
          await finish(api, keys, password);
        }),

      lockSessionKeys: async () => {
        const { stage } = get();
        if (stage.kind !== 'signed_in') return;
        useSecurityStore.getState().setLocked(true);
        e2eeService.clearKeys();
        set({ identity: null, preferencesKeyHandle: null });
        await Promise.all([
          releaseAll().catch(ignoreCleanupError),
          clearAttachments().catch(ignoreCleanupError),
        ]);
      },

      reunlockWithBiometrics: async () => {
        const { api, stage, needsKeyUpgrade } = get();
        if (!api || stage.kind !== 'signed_in' || needsKeyUpgrade || !origin) {
          return false;
        }
        try {
          const loaded = await loadIdentityWithPreferences(
            account({ ...origin, userId: stage.userId }),
            UNLOCK_REASON,
          );
          if (get().api !== api || get().stage.kind !== 'signed_in') {
            await releaseKey(loaded.privateKeyHandle).catch(ignoreCleanupError);
            if (loaded.preferencesKeyHandle) {
              await releaseKey(loaded.preferencesKeyHandle).catch(
                ignoreCleanupError,
              );
            }
            return false;
          }
          e2eeService.initialize(
            api,
            loaded.privateKeyHandle,
            loaded.preferencesKeyHandle,
          );
          set({
            identity: loaded.privateKeyHandle,
            preferencesKeyHandle: loaded.preferencesKeyHandle,
          });
          useSecurityStore.getState().setLocked(false);
          useSecurityStore.getState().setUnlockError(null);
          return true;
        } catch {
          return false;
        }
      },

      reunlockWithPassword: async password => {
        const { api, stage } = get();
        if (!api || stage.kind !== 'signed_in' || !activeLoginKeys) {
          throw new Error('Password unlock unavailable; sign in again.');
        }
        const unlocked = await unlockIdentityWithPreferences(
          password,
          activeLoginKeys.keyDerivationSalt,
          activeLoginKeys.wrappedPrivateKey,
          activeLoginKeys.keyDerivationAlg as KeyDerivationAlg,
        );
        if (get().api !== api || get().stage.kind !== 'signed_in') {
          await releaseKey(unlocked.privateKeyHandle).catch(ignoreCleanupError);
          await releaseKey(unlocked.preferencesKeyHandle).catch(
            ignoreCleanupError,
          );
          return;
        }
        e2eeService.initialize(
          api,
          unlocked.privateKeyHandle,
          unlocked.preferencesKeyHandle,
        );
        set({
          identity: unlocked.privateKeyHandle,
          preferencesKeyHandle: unlocked.preferencesKeyHandle,
        });
        useSecurityStore.getState().setLocked(false);
        useSecurityStore.getState().setUnlockError(null);
      },

      signOut: async () => {
        const { api, stage } = get();
        api?.wsReconnect.retire();
        const at = origin;
        setPendingPassword(null);
        activeLoginKeys = null;
        const regHandle = pendingRegistrationHandle;
        const regPrefs = pendingRegistrationPrefsHandle;
        pendingRegistrationHandle = null;
        pendingRegistrationPrefsHandle = null;
        set({
          stage: { kind: 'signed_out' },
          api: null,
          identity: null,
          preferencesKeyHandle: null,
          needsKeyUpgrade: false,
          canResume: false,
          canUnlockWithPassword: false,
          error: null,
          notice: null,
        });
        // Local state is gone first; server revocation, key release and deleting attachment
        // files are best effort.
        e2eeService.clearKeys();
        resetAllStores();
        const [, , , , wiped] = await Promise.allSettled([
          api?.logout(),
          regHandle ? releaseKey(regHandle) : Promise.resolve(),
          regPrefs ? releaseKey(regPrefs) : Promise.resolve(),
          releaseAll(),
          forget(
            at && stage.kind === 'signed_in'
              ? { ...at, userId: stage.userId }
              : undefined,
          ),
          clearAttachments(),
          deleteAllSessionBindingKeys().catch(ignoreCleanupError),
        ]);
        // The saved sign-in survived: say so rather than reopen it silently next launch.
        if (wiped.status === 'rejected')
          set({
            error:
              'Signed out, but this device could not remove your saved sign-in. If the app reopens it, sign out again.',
          });
      },
    };
  });
}

export const useSession = createSessionStore();
