import { create } from 'zustand';
import {
  confirmed,
  isRegistrationPasswordValid,
  type RegistrationConsent,
} from '../core/registration';
import {
  clearAttachments,
  createSessionBindingKey,
  deleteAllSessionBindingKeys,
  deleteIdentity,
  deleteSession,
  deleteSessionBindingKey,
  deriveSplitCredential,
  type KeyHandle,
  loadIdentityWithPreferences,
  loadSession,
  nativeErrorCode,
  persistIdentityWithPreferences,
  publicKeySpki,
  randomId,
  releaseAll,
  saveSession,
  signSessionRefreshProof,
  unwrapIdentityWithSplitWrapKey,
} from '../ConcordCrypto';
import {
  knowsRealm,
  rememberAccount,
  SignInStoppedError,
} from '../e2ee/accountMemory';
import { e2eeService } from '../e2ee/e2eeService';
import {
  type Descriptor,
  fetchCredentialSettings,
  newAccountKey,
  type RecoveredAccount,
  recoveredAccountFields,
  releaseBestEffort,
  type SignInContext,
} from '../e2ee/splitCredential';
import {
  KEY_DOES_NOT_OPEN,
  opensNothing,
  prepareSignIn,
  REFUSED_USERNAME,
  releaseAttempt,
  requireSplitKeys,
  type SignInAttempt,
  signInFields,
  UPGRADE_FAILED,
  upgradeAccount,
} from '../e2ee/splitSignIn';
import {
  completeAccountRecoveryWithHandle,
  recoverAccountWithRecoveryKey,
  type RecoveryWrappedData,
} from '../e2ee/recoveryKeyCeremony';
import { Platform } from 'react-native';
import { version as appVersion } from '../../package.json';
import { nativeAttester } from '../ConcordAttest';
import { resetAllStores } from '../stores/resetAll';
import { useAccountRecoveryStore } from '../stores/accountRecoveryStore';
import type { CurrentUserProfile } from '../stores/profileStore';
import { useSecurityStore } from '../stores/securityStore';
import { buildRecoveryPortalUrl } from '../utils/recoveryPortalUrl';
import type { ContinuationTokenPair } from '../core/accountAuthContracts';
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
  type LoginResult,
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
      account: RecoveredAccount;
    }
  | { kind: 'mfa'; challengeToken: string; methods: string[] }
  | {
      kind: 'in_recovery';
      hasActiveSession: boolean;
      portalUrl: string | null;
    }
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
  /** A saved session exists that Face ID can reopen. */
  canResume: boolean;
  /** The wrapped account key is in memory for in-session password re-unlock. */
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
  cancelRecovery(): void;
  sendMfaEmail(): Promise<void>;
  verifyMfa(method: MfaCodeMethod, code: string): Promise<void>;
  lockSessionKeys(): Promise<void>;
  reunlockWithBiometrics(): Promise<boolean>;
  reunlockWithPassword(password: string): Promise<void>;
  enterAccountRecoveryLockdown(
    apiBase: string,
    serverPortalUrl?: string | null,
    initiatingApi?: ConcordApi | null,
  ): Promise<void>;
  applyProfileRecoveryMetadata(
    api: ConcordApi,
    profile: CurrentUserProfile,
  ): void;
  adoptContinuationSession(
    pair: ContinuationTokenPair,
    initiatingApi?: ConcordApi | null,
  ): Promise<boolean>;
  completePasswordChange(
    accepted: {
      continuation: ContinuationTokenPair | null;
      descriptor: Descriptor;
      wrapped: string;
      wrapKeyHandle: KeyHandle;
      preferencesKeyHandle: KeyHandle;
    },
    initiatingApi?: ConcordApi | null,
  ): Promise<boolean>;
  completeForgotPasswordReset(
    accepted: {
      continuation: ContinuationTokenPair | null;
      privateKeyHandle: KeyHandle;
      publicKey: string;
      descriptor: Descriptor;
      wrapped: string;
      wrapKeyHandle: KeyHandle;
      preferencesKeyHandle: KeyHandle;
    },
    initiatingApi?: ConcordApi | null,
  ): Promise<boolean>;
  failClosedToReauth(
    notice?: string,
    initiatingApi?: ConcordApi | null,
  ): Promise<void>;
  signOut(): Promise<void>;
};

/** Where a session lives; the machine id must match the one the server session was minted for. */
type Origin = { server: string; machineId: string };
type Persisted = Origin & SavedSession;

/** What opens the account key again after an app lock. Holds no secret. */
type PasswordUnlock = {
  readonly descriptor: Descriptor;
  readonly wrapped: string;
};

/** The user went on to something else, so nobody waits for this result. */
class SupersededError extends Error {}

const CODE_TOO_LATE =
  'The sign-in waited too long for the code. Sign in again.';

const SECOND_CODE_NOTICE =
  'Your account now has stronger sign-in protection. To finish, enter one more code.';

const NOT_REMEMBERED =
  'This device could not remember how this account signs in, so it cannot notice a server that asks for an older, weaker sign-in. The next sign-in tries again.';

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
  account_in_recovery:
    'This account is in recovery mode. Complete recovery in your browser before signing in again.',
  post_recovery_cooldown:
    'This account is in a post-recovery security cooldown. Try again after the cooldown ends.',
  account_recovery_in_progress:
    'Account recovery is currently in progress. Complete it before making this change.',
  secondary_mfa_required:
    'An additional verification step is required to complete this change.',
  secondary_mfa_not_ready:
    'This secondary verification method is not ready yet. Choose another method or try again shortly.',
  secondary_mfa_invalid:
    'That secondary verification code is not valid. Check it and try again.',
  sso_reauth_required:
    'Re-authenticate with your single sign-on provider before continuing.',
  sso_reauth_not_allowed:
    'Single sign-on re-authentication is not allowed for this request.',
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
  if (
    error instanceof MessageStorageCapacityError ||
    error instanceof SignInStoppedError
  )
    return error.message;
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

function resolveRecoveryPortalUrl(
  apiBase: string,
  serverPortalUrl?: string | null,
): string | null {
  if (serverPortalUrl) {
    const fromServer = buildRecoveryPortalUrl(serverPortalUrl);
    if (fromServer) return fromServer;
  }
  return buildRecoveryPortalUrl(apiBase);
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
    account: { credential: result.credential, publicKey: result.publicKey },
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
  // This limit matches the server's 15-minute challenge window so OS autofill
  // and switching to Mail/Authenticator never prematurely abort sign-in.
  const ATTEMPT_TTL_MS = 15 * 60_000;
  let heldAttempt: SignInAttempt | null = null;
  let heldAttemptExpiresAt = 0;
  let heldAttemptTimer: ReturnType<typeof setTimeout> | undefined;
  // Held only between native keygen in beginRegister and confirm/cancel.
  let pendingRegistration: {
    readonly privateKeyHandle: KeyHandle;
    readonly preferencesKeyHandle: KeyHandle;
    readonly publicKey: string;
    readonly names: readonly string[];
    readonly unlock: PasswordUnlock;
  } | null = null;
  let registeringInFlight = false;
  // Held only in closure memory while signed in, so that the password can open the
  // account key again after an app lock.
  let passwordUnlock: PasswordUnlock | null = null;
  // Where the current api points, for persisting and forgetting its session.
  let origin: Origin | null = null;
  // Tracks the known userId for each ConcordApi before stage becomes signed_in
  // (e.g. during restore /auth/refresh).
  const apiUserIds = new WeakMap<ConcordApi, string>();

  const dropAttempt = () => {
    clearTimeout(heldAttemptTimer);
    if (heldAttempt) releaseAttempt(heldAttempt);
    heldAttempt = null;
  };

  const holdAttempt = (attempt: SignInAttempt, expireAttempt: () => void) => {
    dropAttempt();
    heldAttempt = attempt;
    heldAttemptExpiresAt = Date.now() + ATTEMPT_TTL_MS;
    // It holds the password. A paused app runs no timer, so `verifyMfa` checks the time too.
    heldAttemptTimer = setTimeout(expireAttempt, ATTEMPT_TTL_MS);
  };

  const releasePendingRegistration = () => {
    releaseBestEffort(
      pendingRegistration?.privateKeyHandle,
      pendingRegistration?.preferencesKeyHandle,
    );
    pendingRegistration = null;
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
        if (!(error instanceof SupersededError))
          set({ error: describeError(error) });
      } finally {
        set({ busy: false });
      }
    };

    const expireAttempt = () => {
      dropAttempt();
      if (get().stage.kind !== 'mfa') return;
      const { api } = get();
      api?.wsReconnect.retire();
      api?.logout().catch(ignoreCleanupError);
      set({
        stage: { kind: 'signed_out' },
        api: null,
        notice: null,
        error: CODE_TOO_LATE,
      });
    };

    /** Where a sign-in, sign-up or recovery goes, while `api` is the live one. */
    const contextOf = async (api: ConcordApi): Promise<SignInContext> => {
      const savedServer = await loadSession().then(
        raw =>
          raw === null ? null : (parsePersisted(raw)?.server ?? 'unknown'),
        () => 'unknown',
      );
      return {
        api,
        savedServer,
        assertCurrent: () => {
          if (get().api !== api) throw new SupersededError();
        },
      };
    };

    const enterRecoveryLockdown = async (
      apiBase: string,
      serverPortalUrl?: string | null,
      initiatingApi?: ConcordApi | null,
    ) => {
      if (
        initiatingApi !== undefined &&
        initiatingApi !== null &&
        get().api !== initiatingApi
      ) {
        return;
      }
      const { api, stage } = get();
      const portalUrl = resolveRecoveryPortalUrl(apiBase, serverPortalUrl);
      if (stage.kind === 'in_recovery' && stage.portalUrl === portalUrl) {
        return;
      }
      const hasActiveSession = stage.kind === 'signed_in';
      const at = origin;
      const userId =
        (stage.kind === 'signed_in' ? stage.userId : null) ??
        (api ? (apiUserIds.get(api) ?? null) : null);
      const capturedAccount =
        at && userId ? { server: at.server, userId } : null;

      dropAttempt();
      passwordUnlock = null;
      releasePendingRegistration();
      origin = null;

      api?.invalidateLocalSession();
      e2eeService.clearKeys();
      resetAllStores();
      useAccountRecoveryStore.getState().enterRecovery({
        hasActiveSession,
        portalUrl,
      });
      set({
        stage: { kind: 'in_recovery', hasActiveSession, portalUrl },
        api: null,
        identity: null,
        preferencesKeyHandle: null,
        canResume: false,
        canUnlockWithPassword: false,
        error: null,
        notice: null,
      });

      await Promise.allSettled([
        releaseAll().catch(ignoreCleanupError),
        clearAttachments().catch(ignoreCleanupError),
        deleteSession().catch(ignoreCleanupError),
        capturedAccount
          ? deleteIdentity(account(capturedAccount)).catch(ignoreCleanupError)
          : Promise.resolve(),
      ]);
    };

    const applyRecoveryMetadata = (
      api: ConcordApi,
      profile: CurrentUserProfile,
    ): void => {
      if (get().api !== api) return;
      if (profile.accountInRecovery === true) {
        enterRecoveryLockdown(api.apiOrigin, null, api).catch(
          ignoreCleanupError,
        );
        return;
      }
      if (profile.postRecoveryCooldownUntil) {
        useAccountRecoveryStore
          .getState()
          .setCooldown(profile.postRecoveryCooldownUntil);
      }
    };

    const isSessionActiveAndUnlocked = (
      targetApi: ConcordApi | null,
    ): boolean =>
      Boolean(
        targetApi &&
          get().api === targetApi &&
          get().stage.kind === 'signed_in' &&
          !useSecurityStore.getState().locked,
      );

    /** knownUserId: the account a resumed session belongs to, before any stage says so. */
    const connect = (at: Origin, knownUserId?: string): ConcordApi => {
      const api = makeApi(at.server, at.machineId);
      if (knownUserId) apiUserIds.set(api, knownUserId);
      get().api?.wsReconnect.retire();
      api.onAccountInRecovery = (apiBase, portalUrl) => {
        if (get().api !== api) return;
        enterRecoveryLockdown(apiBase, portalUrl, api).catch(
          ignoreCleanupError,
        );
      };
      api.onExpired = () => {
        if (get().api !== api) return;
        api.wsReconnect.retire();
        // The api has already dropped its session, so its userId is gone: read ours.
        const { stage } = get();
        const userId = stage.kind === 'signed_in' ? stage.userId : knownUserId;
        dropAttempt();
        passwordUnlock = null;
        releasePendingRegistration();
        set({
          stage: { kind: 'signed_out' },
          api: null,
          identity: null,
          preferencesKeyHandle: null,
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
        if (get().api === api)
          set({
            notice: [get().notice, persistNotice(code)]
              .filter(Boolean)
              .join('\n'),
          });
        await deleteSession().catch(ignoreCleanupError);
        return;
      } finally {
        useSecurityStore.getState().endNativePrompt();
      }
      api.onRotated = writer(api, at);
      api.onRotated();
      if (get().api === api) set({ canResume: true });
    };

    /** Opens the account key. Releases the wrap key, and on a failure both keys. */
    const unwrapAccountKey = async (
      wrapped: string,
      keys: Pick<SignInAttempt, 'wrapKeyHandle' | 'preferencesKeyHandle'>,
    ) => {
      try {
        return await unwrapIdentityWithSplitWrapKey(wrapped, keys.wrapKeyHandle);
      } catch (error) {
        releaseBestEffort(keys.preferencesKeyHandle);
        throw error;
      } finally {
        releaseBestEffort(keys.wrapKeyHandle);
      }
    };

    /** Opens the account key of a new session. Takes over the handles of `attempt`. */
    const openAccountKey = async (
      attempt: SignInAttempt,
      keys: LoginKeys,
    ) => {
      try {
        requireSplitKeys(attempt, keys);
      } catch (error) {
        releaseAttempt(attempt);
        throw error;
      }
      try {
        return await unwrapAccountKey(keys.wrappedPrivateKey, attempt);
      } catch (error) {
        throw opensNothing(error)
          ? new SignInStoppedError(KEY_DOES_NOT_OPEN)
          : error;
      }
    };

    const finish = async (
      api: ConcordApi,
      attempt: SignInAttempt,
      keys: LoginKeys,
    ) => {
      const { privateKeyHandle, publicKeySpkiBase64 } = await openAccountKey(
        attempt,
        keys,
      );
      const { preferencesKeyHandle } = attempt;
      // Signed out (or signed in elsewhere) while unlocking: drop these keys.
      if (get().api !== api) {
        releaseBestEffort(privateKeyHandle, preferencesKeyHandle);
        await api.logout().catch(ignoreCleanupError);
        return;
      }
      passwordUnlock = {
        descriptor: attempt.settings.descriptor,
        wrapped: keys.wrappedPrivateKey,
      };
      e2eeService.initialize(api, privateKeyHandle, preferencesKeyHandle);
      set({
        identity: privateKeyHandle,
        preferencesKeyHandle,
        canUnlockWithPassword: true,
        stage: { kind: 'signed_in', userId: api.userId },
        notice: null,
      });
      await keepAccount(
        api,
        [attempt.name, ...keys.names],
        publicKeySpkiBase64,
        privateKeyHandle,
        preferencesKeyHandle,
      );
    };

    /** Remembers a split account that just signed in, and then keeps its session. */
    const keepAccount = async (
      api: ConcordApi,
      names: readonly string[],
      publicKey: string,
      identity: KeyHandle,
      preferencesKeyHandle: KeyHandle,
    ) => {
      const noted = await rememberAccount(
        api.apiOrigin,
        names,
        publicKey,
        true,
      ).then(
        () => true,
        () => false,
      );
      if (get().api !== api) return;
      if (!noted) set({ notice: NOT_REMEMBERED });
      await remember(api, identity, preferencesKeyHandle);
    };

    /** The key of a saved session. A failure costs only the memory: the next launch tries again. */
    const noteSavedKey = async (
      server: string,
      names: readonly string[],
      identity: KeyHandle,
    ) => {
      try {
        await rememberAccount(server, names, await publicKeySpki(identity), false);
      } catch {
        console.warn('Could not remember this account');
      }
    };

    /**
     * Follows a sign-in answer to its end. A legacy account is upgraded and signs in again,
     * which can ask for a second MFA code. Takes over the handles of `attempt`. A failure
     * ends the sign-in: a session without the key is useless, and a challenge works once.
     */
    const proceed = async (
      context: SignInContext,
      attempt: SignInAttempt,
      answer: LoginResult,
    ) => {
      const { api } = context;
      let current: SignInAttempt | null = attempt;
      let result = answer;
      try {
        // The second round is for an account that changed during the first upgrade.
        for (let upgrades = 0; ; upgrades++) {
          context.assertCurrent();
          if (result.kind === 'signed_in') {
            const ready: SignInAttempt = current;
            current = null;
            await finish(api, ready, result.keys);
            return;
          }
          if (result.kind === 'mfa') {
            holdAttempt(current, expireAttempt);
            set({
              stage: {
                kind: 'mfa',
                challengeToken: result.challengeToken,
                methods: result.methods,
              },
              notice: current.upgraded ? SECOND_CODE_NOTICE : null,
            });
            current = null;
            return;
          }
          if (upgrades === 2) throw new SignInStoppedError(UPGRADE_FAILED);
          const next: SignInAttempt = await upgradeAccount(
            result.offer,
            current,
            context,
          );
          releaseAttempt(current);
          current = next;
          result = await api.login(signInFields(next));
        }
      } catch (error) {
        // Without a session this still removes the device key of the attempt.
        await api.logout().catch(ignoreCleanupError);
        if (get().api !== api) throw new SupersededError();
        set({ stage: { kind: 'signed_out' }, api: null, notice: null });
        throw error;
      } finally {
        if (current) releaseAttempt(current);
      }
    };

    /**
     * For a restored session: claims the server's identity when this device has none for the
     * address, and remembers the account's public key under its names too. Derives nothing,
     * and never ends the session.
     */
    const settleRestoredSession = async (
      api: ConcordApi,
      identity: KeyHandle,
    ) => {
      const me = await api.getMe();
      applyRecoveryMetadata(api, me);
      if (me.accountInRecovery || get().api !== api) {
        return;
      }
      if (!(await knowsRealm(api.apiOrigin)))
        await fetchCredentialSettings(
          me.email || me.username,
          await contextOf(api),
        ).catch(ignoreCleanupError);
      await noteSavedKey(
        api.apiOrigin,
        [me.id, ...(me.email ? [me.email] : []), me.username],
        identity,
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
      // Before the server can answer: a server that refuses this session, or lies about the
      // names of the account, must not keep the app from knowing its key at the next sign-in.
      await noteSavedKey(saved.server, [saved.userId], bundle.privateKeyHandle);
      const releaseBundle = () =>
        releaseBestEffort(bundle.privateKeyHandle, bundle.preferencesKeyHandle);
      if (!isRestoreStage()) {
        releaseBundle();
        return;
      }
      const api = connect(saved, saved.userId);
      try {
        await api.resume(saved);
      } catch {
        // Only a refusal (401) gets here, and onExpired has already reset the store.
        releaseBundle();
        return;
      }
      if (get().api !== api) {
        releaseBundle();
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
        stage: { kind: 'signed_in', userId: api.userId },
      });
      settleRestoredSession(api, bundle.privateKeyHandle).catch(
        ignoreCleanupError,
      );
    };

    /** The reset ended every session of the account, and made none. */
    const endRecovery = async (api: ConcordApi, notice: string) => {
      if (get().api !== api) return;
      dropAttempt();
      passwordUnlock = null;
      await deleteSession().catch(ignoreCleanupError);
      set({
        stage: { kind: 'signed_out' },
        api: null,
        identity: null,
        preferencesKeyHandle: null,
        canResume: false,
        canUnlockWithPassword: false,
        notice,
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
      canResume: false,
      canUnlockWithPassword: false,

      restore: () => run(restore),

      signIn: (server, email, password) =>
        run(async () => {
          dropAttempt();
          releasePendingRegistration();
          const api = connect({
            server: withoutTrailingSlashes(server.trim()),
            // One id per sign-in, persisted with the session it belongs to.
            machineId: await randomId(),
          });
          const context = await contextOf(api);
          const attempt = await prepareSignIn(email.trim(), password, context);
          let result: LoginResult;
          try {
            result = await api.login(signInFields(attempt));
          } catch (error) {
            releaseAttempt(attempt);
            // Removes the device key of the attempt.
            await api.logout().catch(ignoreCleanupError);
            if (
              error instanceof ApiError &&
              error.status === 403 &&
              error.code === 'account_in_recovery'
            ) {
              await enterRecoveryLockdown(
                api.apiOrigin,
                error.details?.portal_url ?? null,
                api,
              );
              return;
            }
            // A random proof went out, so a legacy account is refused even with the right
            // password. That happens when a username moved from a split account to it.
            if (
              error instanceof ApiError &&
              error.status === 401 &&
              attempt.decoy &&
              !attempt.name.includes('@')
            )
              throw new SignInStoppedError(REFUSED_USERNAME);
            throw error;
          }
          await proceed(context, attempt, result);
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
            dropAttempt();
            releasePendingRegistration();
            const api = connect({
              server: withoutTrailingSlashes(server.trim()),
              machineId: await randomId(),
            });
            const context = await contextOf(api);
            const address = email.trim();
            const { descriptor } = await fetchCredentialSettings(
              address,
              context,
            );
            // The descriptor of a sign-up that waits for its code, if there is one.
            const pending = await deriveSplitCredential(
              password,
              descriptor.text,
              descriptor.realm,
            );
            releaseBestEffort(
              pending.wrapKeyHandle,
              pending.preferencesKeyHandle,
            );
            const created = await newAccountKey(password, descriptor.realm, 1);
            releaseBestEffort(created.wrapKeyHandle);
            pendingRegistration = {
              privateKeyHandle: created.privateKeyHandle,
              preferencesKeyHandle: created.preferencesKeyHandle,
              publicKey: created.publicKey,
              names: [address, username.trim()],
              unlock: {
                descriptor: created.descriptor,
                wrapped: created.wrapped,
              },
            };
            let pendingId: string;
            try {
              context.assertCurrent();
              pendingId = await api.register({
                ...consent,
                email: address,
                username: username.trim(),
                auth: created.auth,
                pendingAuth: pending.authProofBase64Url,
                publicKey: created.publicKey,
                keyFields: created.fields,
                // A pasted code can carry line breaks from the message it came in.
                serviceInviteCode:
                  serviceInviteCode?.replaceAll(/\s+/g, '') || undefined,
              });
              context.assertCurrent();
            } catch (error) {
              releasePendingRegistration();
              throw error;
            }
            set({
              stage: { kind: 'register_verify', pendingId, email: address },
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
              releasePendingRegistration();
              set({ stage: { kind: 'signed_out' }, api: null });
            }
            throw error;
          }
          const created = pendingRegistration;
          pendingRegistration = null;
          if (get().api !== api) {
            releaseBestEffort(
              created?.privateKeyHandle,
              created?.preferencesKeyHandle,
            );
            await api.logout().catch(ignoreCleanupError);
            return;
          }
          if (!created) {
            await api.logout().catch(ignoreCleanupError);
            set({ stage: { kind: 'signed_out' }, api: null });
            throw new Error('Concord native crypto is unavailable');
          }
          const { privateKeyHandle, preferencesKeyHandle } = created;
          passwordUnlock = created.unlock;
          e2eeService.initialize(api, privateKeyHandle, preferencesKeyHandle);
          set({
            identity: privateKeyHandle,
            preferencesKeyHandle,
            canUnlockWithPassword: true,
            stage: { kind: 'signed_in', userId: api.userId },
          });
          await keepAccount(
            api,
            [...created.names, api.userId],
            created.publicKey,
            privateKeyHandle,
            preferencesKeyHandle,
          );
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
        releasePendingRegistration();
        dropAttempt();
        set({
          stage: { kind: 'signed_out' },
          api: null,
          error: null,
          notice: null,
        });
      },

      beginRecovery: (server, email) =>
        run(async () => {
          dropAttempt();
          passwordUnlock = null;
          set({ canUnlockWithPassword: false });
          releasePendingRegistration();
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
          const result = await api.verifyRecoveryMfa(
            stage.challengeToken,
            method,
            code.trim(),
          );
          if (get().api !== api) return;
          set({ stage: toRecoveryResetStage(result) });
        }),

      completeRecoveryResetAccount: newPassword =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_reset') {
            throw new Error('No recovery reset active');
          }
          await api.recoveryResetAccount(
            stage.recoveryToken,
            await recoveredAccountFields(
              stage.account,
              newPassword,
              null,
              await contextOf(api),
            ),
          );
          await endRecovery(
            api,
            'Account password reset. Log in with your new password.',
          );
        }),

      completeRecoveryWithKey: (recoveryKeyBase58, newPassword) =>
        run(async () => {
          const { api, stage } = get();
          if (!api || stage.kind !== 'recovery_reset' || !stage.recoveryData) {
            throw new Error('No recovery key data available');
          }
          await recoverAccountWithRecoveryKey(
            await contextOf(api),
            stage.recoveryToken,
            stage.account,
            stage.recoveryData,
            recoveryKeyBase58,
            newPassword,
          );
          await endRecovery(
            api,
            'Account recovered. Log in with your new password.',
          );
        }),

      completeRecoveryWithDeviceHandle: (privateKeyHandle, newPassword) =>
        run(async () => {
          const { api, stage } = get();
          try {
            if (!api || stage.kind !== 'recovery_reset') {
              throw new Error('No recovery reset active');
            }
            await completeAccountRecoveryWithHandle(
              await contextOf(api),
              stage.recoveryToken,
              stage.account,
              privateKeyHandle,
              newPassword,
            );
          } finally {
            releaseBestEffort(privateKeyHandle);
          }
          await endRecovery(
            api,
            'Account recovered. Log in with your new password.',
          );
        }),

      cancelRecovery: () => {
        get().api?.wsReconnect.retire();
        releasePendingRegistration();
        dropAttempt();
        passwordUnlock = null;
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
          if (heldAttempt && Date.now() > heldAttemptExpiresAt) {
            expireAttempt();
            return;
          }
          const { api, stage } = get();
          const attempt = heldAttempt;
          if (!api || stage.kind !== 'mfa' || !attempt)
            throw new Error('No MFA challenge');
          const result = await api
            .verifyMfa(stage.challengeToken, method, code.trim())
            .catch(error => {
              if (get().api !== api) throw new SupersededError();
              throw error;
            });
          // Cancelled meanwhile: that released the attempt already.
          if (heldAttempt !== attempt) {
            await api.logout().catch(ignoreCleanupError);
            return;
          }
          clearTimeout(heldAttemptTimer);
          heldAttempt = null;
          await proceed(await contextOf(api), attempt, result);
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
        const { api, stage } = get();
        if (!api || stage.kind !== 'signed_in' || !origin) {
          return false;
        }
        try {
          const loaded = await loadIdentityWithPreferences(
            account({ ...origin, userId: stage.userId }),
            UNLOCK_REASON,
          );
          if (get().api !== api || get().stage.kind !== 'signed_in') {
            releaseBestEffort(
              loaded.privateKeyHandle,
              loaded.preferencesKeyHandle,
            );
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
        if (!api || stage.kind !== 'signed_in' || !passwordUnlock) {
          throw new Error('Password unlock unavailable; sign in again.');
        }
        const { descriptor, wrapped } = passwordUnlock;
        const derived = await deriveSplitCredential(
          password,
          descriptor.text,
          descriptor.realm,
        );
        const { preferencesKeyHandle } = derived;
        const { privateKeyHandle: identity } = await unwrapAccountKey(
          wrapped,
          derived,
        );
        if (get().api !== api || get().stage.kind !== 'signed_in') {
          releaseBestEffort(identity, preferencesKeyHandle);
          return;
        }
        e2eeService.initialize(api, identity, preferencesKeyHandle);
        set({ identity, preferencesKeyHandle });
        useSecurityStore.getState().setLocked(false);
        useSecurityStore.getState().setUnlockError(null);
      },

      enterAccountRecoveryLockdown: enterRecoveryLockdown,

      applyProfileRecoveryMetadata: applyRecoveryMetadata,

      adoptContinuationSession: async (pair, initiatingApi) => {
        if (
          initiatingApi !== undefined &&
          initiatingApi !== null &&
          get().api !== initiatingApi
        ) {
          return false;
        }
        const { api } = get();
        const at = origin;
        if (!api || !at) return false;
        try {
          api.adoptContinuationTokens(pair);
          const saved = api.saved();
          if (saved) {
            await saveSession(
              JSON.stringify({
                server: at.server,
                machineId: at.machineId,
                ...saved,
              }),
            );
          }
          return true;
        } catch {
          return false;
        }
      },

      failClosedToReauth: async (notice, initiatingApi) => {
        if (get().stage.kind === 'in_recovery') return;
        if (
          initiatingApi !== undefined &&
          initiatingApi !== null &&
          get().api !== initiatingApi
        ) {
          return;
        }
        await get().signOut();
        if (notice) {
          useAccountRecoveryStore
            .getState()
            .setPostRecoveryReloginNotice(notice);
        }
      },

      completePasswordChange: async (accepted, initiatingApi) => {
        releaseBestEffort(accepted.wrapKeyHandle);
        const targetApi = initiatingApi ?? get().api;
        if (!targetApi || !isSessionActiveAndUnlocked(targetApi)) {
          releaseBestEffort(accepted.preferencesKeyHandle);
          return false;
        }
        const { identity, preferencesKeyHandle: prevPrefs } = get();
        if (
          !identity ||
          !accepted.continuation ||
          !(await get().adoptContinuationSession(
            accepted.continuation,
            targetApi,
          ))
        ) {
          releaseBestEffort(accepted.preferencesKeyHandle);
          await get().failClosedToReauth(
            'Your password was updated. Please sign in again to continue.',
            targetApi,
          );
          return false;
        }
        if (!isSessionActiveAndUnlocked(targetApi)) {
          releaseBestEffort(accepted.preferencesKeyHandle);
          return false;
        }
        passwordUnlock = {
          descriptor: accepted.descriptor,
          wrapped: accepted.wrapped,
        };
        e2eeService.initialize(
          targetApi,
          identity,
          accepted.preferencesKeyHandle,
        );
        set({
          preferencesKeyHandle: accepted.preferencesKeyHandle,
          canUnlockWithPassword: true,
        });
        if (prevPrefs && prevPrefs !== accepted.preferencesKeyHandle) {
          releaseBestEffort(prevPrefs);
        }
        await remember(targetApi, identity, accepted.preferencesKeyHandle);
        return true;
      },

      completeForgotPasswordReset: async (accepted, initiatingApi) => {
        releaseBestEffort(accepted.wrapKeyHandle);
        const targetApi = initiatingApi ?? get().api;
        if (!targetApi || !isSessionActiveAndUnlocked(targetApi)) {
          releaseBestEffort(
            accepted.privateKeyHandle,
            accepted.preferencesKeyHandle,
          );
          return false;
        }
        const { identity: prevIdentity, preferencesKeyHandle: prevPrefs } =
          get();
        if (
          !accepted.continuation ||
          !(await get().adoptContinuationSession(
            accepted.continuation,
            targetApi,
          ))
        ) {
          releaseBestEffort(
            accepted.privateKeyHandle,
            accepted.preferencesKeyHandle,
          );
          await get().failClosedToReauth(
            'Your password and encryption key were reset. Please sign in with your new password.',
            targetApi,
          );
          return false;
        }
        if (!isSessionActiveAndUnlocked(targetApi)) {
          releaseBestEffort(
            accepted.privateKeyHandle,
            accepted.preferencesKeyHandle,
          );
          return false;
        }
        passwordUnlock = {
          descriptor: accepted.descriptor,
          wrapped: accepted.wrapped,
        };
        e2eeService.initialize(
          targetApi,
          accepted.privateKeyHandle,
          accepted.preferencesKeyHandle,
        );
        set({
          identity: accepted.privateKeyHandle,
          preferencesKeyHandle: accepted.preferencesKeyHandle,
          canUnlockWithPassword: true,
        });
        if (prevIdentity && prevIdentity !== accepted.privateKeyHandle) {
          releaseBestEffort(prevIdentity);
        }
        if (prevPrefs && prevPrefs !== accepted.preferencesKeyHandle) {
          releaseBestEffort(prevPrefs);
        }
        await remember(
          targetApi,
          accepted.privateKeyHandle,
          accepted.preferencesKeyHandle,
        );
        return true;
      },

      signOut: async () => {
        const { api, stage } = get();
        api?.wsReconnect.retire();
        const at = origin;
        dropAttempt();
        passwordUnlock = null;
        releasePendingRegistration();
        set({
          stage: { kind: 'signed_out' },
          api: null,
          identity: null,
          preferencesKeyHandle: null,
          canResume: false,
          canUnlockWithPassword: false,
          error: null,
          notice: null,
        });
        // Local state is gone first; server revocation, key release and deleting attachment
        // files are best effort.
        e2eeService.clearKeys();
        resetAllStores();
        const [, , wiped] = await Promise.allSettled([
          api?.logout(),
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

export function enterAccountRecoveryLockdown(
  apiBase: string,
  serverPortalUrl?: string | null,
  initiatingApi?: ConcordApi | null,
): Promise<void> {
  return useSession
    .getState()
    .enterAccountRecoveryLockdown(apiBase, serverPortalUrl, initiatingApi);
}

export function applyProfileRecoveryMetadata(
  api: ConcordApi,
  profile: CurrentUserProfile,
): void {
  useSession.getState().applyProfileRecoveryMetadata(api, profile);
}
