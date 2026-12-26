/**
 * Pure-TS E2EE Service — Desktop non-media parity over opaque native KeyHandles.
 *
 * Key bytes never enter JavaScript. All crypto executes through src/ConcordCrypto.ts.
 */

import {
  decryptBlob,
  decryptBlobV1,
  decryptMessage,
  decryptMessageV1,
  encryptBlob,
  encryptMessage,
  generateChannelKey,
  type BlobV1Context,
  type KeyHandle,
  type MessageV1Context,
  releaseKey,
  sha256Base64,
  unwrapChannelKey,
  wrapChannelKey,
} from '../ConcordCrypto';
import type { ConcordApi, RawApiResponse } from '../core/ConcordApi';
import {
  DMRotationError,
  E2EEEpochClaimStaleError,
  E2EEKeyUnavailableError,
  type E2EEKeyErrorCode,
} from '../protocol/e2eeErrors';

const EXPECTED_WRAP_BYTES = 512;
const MISSING_KEY_BACKOFF_MS = 30_000;
const PENDING_KEY_RETRY_DELAY_MS = 60_000;
const PENDING_KEY_MAX_PAGES = 20;
const ROTATION_BATCH_SIZE = 500;
const PENDING_CURSOR_RE = /^[A-Za-z0-9_-]{1,160}$/;
const CANONICAL_BASE64_RE =
  /^(?=.)(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Optional Account-Key Authority gate verified before wrapping a CSK to a recipient. */
export type RecipientKeyGate = (
  userId: string,
  servedPublicKeyBase64: string,
) => Promise<string | null>;

interface CachedWrappedKey {
  wrappedKey: string;
  keyVersion: number;
  handle: KeyHandle | null;
  lastUsed: number;
  refetchAfterMalformed: number;
}

export interface ChannelKeyMaterial {
  channelKey: KeyHandle;
  keyVersion: number;
}

export interface E2EEChannelOperationGuard {
  assertCurrent: () => void;
}

interface PendingKeyRequest {
  user_id: string;
  channel_id: string;
  key_version?: number;
}

interface PendingKeyRequestsResponse {
  pending_requests?: PendingKeyRequest[];
  next_cursor?: string | null;
}

interface PendingRecipientPublicKey {
  public_key: string;
  key_version: number;
}

interface KeyResponseShape {
  key?: { wrapped_key?: unknown; key_version?: unknown };
}

interface ErrorResponseShape {
  error?: unknown;
  code?: unknown;
  pending?: unknown;
  successor_epoch?: unknown;
  current_version?: unknown;
}

type PendingKeyAction = 'continue' | 'stop' | 'rate-limited';
type PendingKeyStepResult<T> =
  | { action: 'process'; data: T }
  | { action: PendingKeyAction };

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isValidPendingKeyRequest(value: unknown): value is PendingKeyRequest {
  if (value === null || typeof value !== 'object') return false;
  const req = value as Partial<PendingKeyRequest>;
  return (
    typeof req.user_id === 'string' &&
    req.user_id.length > 0 &&
    typeof req.channel_id === 'string' &&
    req.channel_id.length > 0 &&
    (req.key_version === undefined || isPositiveSafeInt(req.key_version))
  );
}

function isPendingKeyMiss(err: unknown): boolean {
  return err instanceof E2EEKeyUnavailableError && err.pending;
}

function isNotMember(err: unknown): boolean {
  return err instanceof E2EEKeyUnavailableError && err.code === 'NOT_MEMBER';
}

function isAeadAuthFailure(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'E_CONCORD_CRYPTO_AUTHENTICATIONFAILED';
}

function epochOneFailure(epochOneError: unknown, fallbackError: unknown): unknown {
  if (isPendingKeyMiss(fallbackError)) return fallbackError;
  if (isAeadAuthFailure(fallbackError)) {
    return isPendingKeyMiss(epochOneError) ? fallbackError : epochOneError;
  }
  return isNotMember(fallbackError) || !isPendingKeyMiss(epochOneError)
    ? fallbackError
    : epochOneError;
}

function parseRetryAfterSeconds(raw: string | null, fallback: number): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function base64DecodedLength(b64: string): number {
  if (!CANONICAL_BASE64_RE.test(b64)) return -1;
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return (b64.length / 4) * 3 - padding;
}

function parseErrorBody(data: unknown): ErrorResponseShape {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return {};
  }
  return data as ErrorResponseShape;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function releaseHandleBestEffort(handle: KeyHandle | null | undefined): void {
  if (!handle) return;
  releaseKey(handle).catch(() => {});
}

export function validateWrapShape(wrappedKeyBase64: string): void {
  if (base64DecodedLength(wrappedKeyBase64) !== EXPECTED_WRAP_BYTES) {
    throw new E2EEKeyUnavailableError('MALFORMED_PAYLOAD', false);
  }
}

export function validateServedEpoch(raw: unknown): number {
  if (!isPositiveSafeInt(raw)) {
    throw new E2EEKeyUnavailableError('MALFORMED_PAYLOAD', false);
  }
  return raw;
}

export class E2EEService {
  private api: ConcordApi | null = null;
  private identityHandle: KeyHandle | null = null;
  private preferencesHandle: KeyHandle | null = null;
  private readonly channelKeyCache = new Map<string, CachedWrappedKey>();
  private readonly versionedKeyCache = new Map<string, Map<number, CachedWrappedKey>>();
  private readonly versionedRefetchFlags = new Set<string>();
  private readonly pendingKeyFetches = new Map<string, Promise<ChannelKeyMaterial>>();
  private readonly pendingVersionedKeyFetches = new Map<string, Promise<KeyHandle>>();
  private readonly channelKeyGenerations = new Map<string, number>();
  private readonly channelAccessRevocationGenerations = new Map<string, number>();
  private readonly keyMissBackoff = new Map<
    string,
    { until: number; code: E2EEKeyErrorCode; pending: boolean; successorEpoch?: number }
  >();
  private readonly keyRotationListeners = new Set<
    (e: { channelId: string; keyVersion: number }) => void
  >();
  private readonly highestSeenVersion = new Map<string, number>();
  private pendingKeyRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingKeyThrottled = false;
  private pendingKeyRequestProcessor: Promise<void> | null = null;
  private pendingKeyRequestProcessorGeneration: number | null = null;
  private pendingKeyRequestRerun = false;
  private pendingKeyPageCursor: string | null = null;
  private pendingKeyRetryFromStart = false;
  private recipientKeyGate: RecipientKeyGate | null = null;

  setRecipientKeyGate(gate: RecipientKeyGate | null): void {
    this.recipientKeyGate = gate;
  }

  hasRecipientKeyGate(): boolean {
    return this.recipientKeyGate !== null;
  }
  private keySessionGeneration = 0;
  private keyClearGeneration = 0;
  private rateLimitedUntil = 0;

  initialize(
    api: ConcordApi,
    identityHandle: KeyHandle,
    preferencesHandle: KeyHandle | null,
  ): void {
    this.resetSessionState();
    this.api = api;
    this.identityHandle = identityHandle;
    this.preferencesHandle = preferencesHandle;
  }

  /** Updates handles after an in-session PBKDF2-to-Argon2id upgrade. */
  updateHandles(
    identityHandle: KeyHandle,
    preferencesHandle: KeyHandle | null,
  ): void {
    if (!this.isInitialized) return;
    this.identityHandle = identityHandle;
    this.preferencesHandle = preferencesHandle;
  }

  get isInitialized(): boolean {
    return this.api !== null && this.identityHandle !== null;
  }

  get hasPreferencesKey(): boolean {
    return this.preferencesHandle !== null;
  }

  getIdentityHandle(): KeyHandle | null {
    return this.identityHandle;
  }

  getPreferencesHandle(): KeyHandle | null {
    return this.preferencesHandle;
  }

  captureTeardownEpoch(): number {
    return this.keyClearGeneration;
  }

  wasTornDownSince(epoch: number): boolean {
    return this.keyClearGeneration !== epoch;
  }

  private requireApi(): ConcordApi {
    if (!this.api) throw new Error('E2EE service not initialized');
    return this.api;
  }

  private requireIdentity(): KeyHandle {
    if (!this.identityHandle) throw new Error('E2EE service not initialized');
    return this.identityHandle;
  }

  private requirePreferences(): KeyHandle {
    if (!this.preferencesHandle) {
      throw new Error('E2EE preferences key unavailable');
    }
    return this.preferencesHandle;
  }

  private getChannelKeyGeneration(channelId: string): number {
    return this.channelKeyGenerations.get(channelId) ?? 0;
  }

  private assertCurrentKeySession(generation: number): void {
    if (generation !== this.keySessionGeneration) {
      throw new Error('E2EE key session changed');
    }
  }

  private assertCurrentKeyContext(
    sessionGeneration: number,
    channelId: string,
    channelGeneration: number,
  ): void {
    this.assertCurrentKeySession(sessionGeneration);
    const revocation = this.channelAccessRevocationGenerations.get(channelId) ?? -1;
    if (channelGeneration < revocation) {
      throw new E2EEKeyUnavailableError('NOT_MEMBER', false);
    }
    if (channelGeneration !== this.getChannelKeyGeneration(channelId)) {
      throw new E2EEKeyUnavailableError('NO_KEY_YET', true);
    }
  }

  createChannelOperationGuard(channelId: string): E2EEChannelOperationGuard {
    const sessionGeneration = this.keySessionGeneration;
    const channelGeneration = this.getChannelKeyGeneration(channelId);
    return {
      assertCurrent: () =>
        this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration),
    };
  }

  createChannelRotationGuard(channelId: string): E2EEChannelOperationGuard {
    const sessionGeneration = this.keySessionGeneration;
    const revocation = this.channelAccessRevocationGenerations.get(channelId) ?? -1;
    return {
      assertCurrent: () => {
        this.assertCurrentKeySession(sessionGeneration);
        if ((this.channelAccessRevocationGenerations.get(channelId) ?? -1) !== revocation) {
          throw new E2EEKeyUnavailableError('NOT_MEMBER', false);
        }
      },
    };
  }

  private noteChannelVersion(channelId: string, keyVersion: number): void {
    const prev = this.highestSeenVersion.get(channelId) ?? -1;
    if (keyVersion <= prev) return;
    this.highestSeenVersion.set(channelId, keyVersion);
    if (prev < 0) return;
    for (const listener of this.keyRotationListeners) {
      try {
        listener({ channelId, keyVersion });
      } catch {
        // Listener errors never break the key flow.
      }
    }
  }

  onKeyRotation(
    listener: (e: { channelId: string; keyVersion: number }) => void,
  ): () => void {
    this.keyRotationListeners.add(listener);
    return () => this.keyRotationListeners.delete(listener);
  }

  getCurrentKeyVersion(channelId: string): number {
    return this.channelKeyCache.get(channelId)?.keyVersion ?? 1;
  }

  getChannelKeyVersion(channelId: string): number {
    return this.channelKeyCache.get(channelId)?.keyVersion ?? 0;
  }

  getHighestSeenKeyVersion(channelId: string): number {
    return this.highestSeenVersion.get(channelId) ?? 0;
  }

  private noteKeyMiss(
    channelId: string,
    err: unknown,
    sessionGeneration: number,
    channelGeneration: number,
  ): void {
    if (!(err instanceof E2EEKeyUnavailableError)) return;
    if (err.code !== 'NO_KEY_YET' && err.code !== 'REVOKED_EPOCH') return;
    if (
      sessionGeneration !== this.keySessionGeneration ||
      channelGeneration !== this.getChannelKeyGeneration(channelId)
    ) {
      return;
    }
    this.keyMissBackoff.set(channelId, {
      until: Date.now() + MISSING_KEY_BACKOFF_MS,
      code: err.code,
      pending: err.pending,
      successorEpoch: err.successorEpoch,
    });
  }

  private pruneExpiredKeyMisses(): void {
    const now = Date.now();
    for (const [key, miss] of this.keyMissBackoff) {
      if (miss.until <= now) this.keyMissBackoff.delete(key);
    }
  }

  private assertVersionNotBackedOff(missKey: string): void {
    const miss = this.keyMissBackoff.get(missKey);
    if (!miss) return;
    if (Date.now() < miss.until) {
      throw new E2EEKeyUnavailableError(miss.code, miss.pending, miss.successorEpoch);
    }
    this.keyMissBackoff.delete(missKey);
  }

  private throwKeyFetchError(
    res: RawApiResponse,
    sessionGeneration: number,
    channelId: string,
    channelGeneration: number,
  ): never {
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    if (res.status === 429) {
      const retryAfter = parseRetryAfterSeconds(res.retryAfter, 30);
      this.rateLimitedUntil = Date.now() + retryAfter * 1000;
    }
    const body = parseErrorBody(res.data);
    const code = (
      typeof body.code === 'string' ? body.code : 'NO_KEY_YET'
    ) as E2EEKeyErrorCode;
    const pending = body.pending === true;
    if (code === 'NO_KEY_YET' && pending) {
      this.requestRewrap(channelId).catch(() => {});
    }
    const successorEpoch = isPositiveSafeInt(body.successor_epoch)
      ? body.successor_epoch
      : undefined;
    throw new E2EEKeyUnavailableError(code, pending, successorEpoch);
  }

  async requestRewrap(contextId: string): Promise<void> {
    if (Date.now() < this.rateLimitedUntil) return;
    const res = await this.requireApi().e2eeRawRequest(
      'POST',
      `/e2ee/keys/${encodeURIComponent(contextId)}/rewrap`,
    );
    if (res.status === 429) {
      const retryAfter = parseRetryAfterSeconds(res.retryAfter, 60);
      this.rateLimitedUntil = Date.now() + retryAfter * 1000;
      return;
    }
    if (!res.ok) {
      throw new Error(`requestRewrap failed: ${res.status}`);
    }
  }

  async getChannelKey(channelId: string): Promise<KeyHandle> {
    return (await this.getChannelKeyMaterial(channelId)).channelKey;
  }

  async getChannelKeyMaterial(channelId: string): Promise<ChannelKeyMaterial> {
    if (!channelId) throw new E2EEKeyUnavailableError('INVALID_REQUEST', false);
    const sessionGeneration = this.keySessionGeneration;
    const channelGeneration = this.getChannelKeyGeneration(channelId);
    const cached = this.channelKeyCache.get(channelId);
    if (cached?.wrappedKey) {
      cached.lastUsed = Date.now();
      this.noteChannelVersion(channelId, cached.keyVersion);
      if (cached.handle) {
        return { channelKey: cached.handle, keyVersion: cached.keyVersion };
      }
      const handle = await unwrapChannelKey(cached.wrappedKey, this.requireIdentity());
      try {
        this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
      } catch (err) {
        releaseHandleBestEffort(handle);
        throw err;
      }
      if (cached.handle && cached.handle !== handle) {
        releaseHandleBestEffort(handle);
        return { channelKey: cached.handle, keyVersion: cached.keyVersion };
      }
      cached.handle = handle;
      return { channelKey: handle, keyVersion: cached.keyVersion };
    }

    const miss = this.keyMissBackoff.get(channelId);
    if (miss && Date.now() < miss.until) {
      throw new E2EEKeyUnavailableError(miss.code, miss.pending, miss.successorEpoch);
    }
    if (Date.now() < this.rateLimitedUntil) {
      throw new E2EEKeyUnavailableError('NO_KEY_YET', false);
    }
    const existing = this.pendingKeyFetches.get(channelId);
    if (existing) return existing;

    const promise = this.fetchAndUnwrapChannelKey(
      channelId,
      sessionGeneration,
      channelGeneration,
    );
    this.pendingKeyFetches.set(channelId, promise);
    try {
      return await promise;
    } catch (err) {
      this.noteKeyMiss(channelId, err, sessionGeneration, channelGeneration);
      throw err;
    } finally {
      if (this.pendingKeyFetches.get(channelId) === promise) {
        this.pendingKeyFetches.delete(channelId);
      }
    }
  }

  private async fetchAndUnwrapChannelKey(
    channelId: string,
    sessionGeneration: number,
    channelGeneration: number,
  ): Promise<ChannelKeyMaterial> {
    const res = await this.requireApi().e2eeRawRequest(
      'GET',
      `/e2ee/keys/${encodeURIComponent(channelId)}`,
    );
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    if (!res.ok) {
      this.throwKeyFetchError(res, sessionGeneration, channelId, channelGeneration);
    }
    const data = res.data as KeyResponseShape | null;
    const wrappedKey = typeof data?.key?.wrapped_key === 'string' ? data.key.wrapped_key : '';
    let keyVersion: number;
    try {
      validateWrapShape(wrappedKey);
      keyVersion = validateServedEpoch(data?.key?.key_version);
    } catch (err) {
      if (this.handleMalformedMainWrap(channelId, err)) {
        return this.fetchAndUnwrapChannelKey(channelId, sessionGeneration, channelGeneration);
      }
      throw err;
    }
    const handle = await unwrapChannelKey(wrappedKey, this.requireIdentity());
    try {
      this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    } catch (err) {
      releaseHandleBestEffort(handle);
      throw err;
    }
    const prev = this.channelKeyCache.get(channelId);
    if (prev?.handle && prev.handle !== handle) releaseHandleBestEffort(prev.handle);
    this.channelKeyCache.set(channelId, {
      wrappedKey,
      keyVersion,
      handle,
      lastUsed: Date.now(),
      refetchAfterMalformed: 0,
    });
    this.noteChannelVersion(channelId, keyVersion);
    return { channelKey: handle, keyVersion };
  }

  private handleMalformedMainWrap(channelId: string, err: unknown): boolean {
    if (!(err instanceof E2EEKeyUnavailableError) || err.code !== 'MALFORMED_PAYLOAD') {
      return false;
    }
    const existing = this.channelKeyCache.get(channelId);
    const alreadyRefetched = existing && !existing.wrappedKey ? existing.refetchAfterMalformed : 0;
    if (existing?.handle) releaseHandleBestEffort(existing.handle);
    this.channelKeyCache.delete(channelId);
    if (alreadyRefetched >= 1) throw err;
    this.channelKeyCache.set(channelId, {
      wrappedKey: '',
      keyVersion: 0,
      handle: null,
      lastUsed: 0,
      refetchAfterMalformed: 1,
    });
    return true;
  }

  private handleMalformedVersionedWrap(channelId: string, version: number, err: unknown): boolean {
    if (!(err instanceof E2EEKeyUnavailableError) || err.code !== 'MALFORMED_PAYLOAD') {
      return false;
    }
    const flagKey = `${channelId}:v${version}`;
    const alreadyRefetched = this.versionedRefetchFlags.has(flagKey);
    const versionMap = this.versionedKeyCache.get(channelId);
    const oldEntry = versionMap?.get(version);
    if (oldEntry?.handle) releaseHandleBestEffort(oldEntry.handle);
    versionMap?.delete(version);
    if (alreadyRefetched) {
      this.versionedRefetchFlags.delete(flagKey);
      throw err;
    }
    this.versionedRefetchFlags.add(flagKey);
    return true;
  }

  async getChannelKeyByVersion(channelId: string, version: number): Promise<KeyHandle> {
    if (!channelId || !isPositiveSafeInt(version)) {
      throw new E2EEKeyUnavailableError('INVALID_REQUEST', false);
    }
    const sessionGeneration = this.keySessionGeneration;
    const channelGeneration = this.getChannelKeyGeneration(channelId);
    const main = this.channelKeyCache.get(channelId);
    if (main?.wrappedKey && main.keyVersion === version && main.handle) {
      main.lastUsed = Date.now();
      this.noteChannelVersion(channelId, version);
      return main.handle;
    }
    const cached = this.versionedKeyCache.get(channelId)?.get(version);
    if (cached?.wrappedKey && cached.handle) {
      cached.lastUsed = Date.now();
      this.noteChannelVersion(channelId, version);
      return cached.handle;
    }
    const missKey = `${channelId}:v${version}`;
    this.assertVersionNotBackedOff(missKey);
    if (Date.now() < this.rateLimitedUntil) {
      throw new E2EEKeyUnavailableError('NO_KEY_YET', false);
    }
    const inflight = this.pendingVersionedKeyFetches.get(missKey);
    if (inflight) return inflight;

    const promise = this.fetchChannelKeyByVersion(
      channelId,
      version,
      sessionGeneration,
      channelGeneration,
    );
    this.pendingVersionedKeyFetches.set(missKey, promise);
    try {
      return await promise;
    } catch (err) {
      if (
        err instanceof E2EEKeyUnavailableError &&
        (err.code === 'NO_KEY_YET' || err.code === 'REVOKED_EPOCH') &&
        sessionGeneration === this.keySessionGeneration &&
        channelGeneration === this.getChannelKeyGeneration(channelId)
      ) {
        this.pruneExpiredKeyMisses();
        this.keyMissBackoff.set(missKey, {
          until: Date.now() + MISSING_KEY_BACKOFF_MS,
          code: err.code,
          pending: err.pending,
          successorEpoch: err.successorEpoch,
        });
      }
      throw err;
    } finally {
      if (this.pendingVersionedKeyFetches.get(missKey) === promise) {
        this.pendingVersionedKeyFetches.delete(missKey);
      }
    }
  }

  private async fetchChannelKeyByVersion(
    channelId: string,
    version: number,
    sessionGeneration: number,
    channelGeneration: number,
  ): Promise<KeyHandle> {
    const res = await this.requireApi().e2eeRawRequest(
      'GET',
      `/e2ee/keys/${encodeURIComponent(channelId)}?version=${version}`,
    );
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    if (!res.ok) {
      this.throwKeyFetchError(res, sessionGeneration, channelId, channelGeneration);
    }
    const data = res.data as KeyResponseShape | null;
    const wrappedKey = typeof data?.key?.wrapped_key === 'string' ? data.key.wrapped_key : '';
    let servedVersion: number;
    try {
      validateWrapShape(wrappedKey);
      servedVersion = validateServedEpoch(data?.key?.key_version);
      if (servedVersion !== version) {
        throw new E2EEKeyUnavailableError('MALFORMED_PAYLOAD', false);
      }
    } catch (err) {
      if (this.handleMalformedVersionedWrap(channelId, version, err)) {
        return this.fetchChannelKeyByVersion(
          channelId,
          version,
          sessionGeneration,
          channelGeneration,
        );
      }
      throw err;
    }
    this.versionedRefetchFlags.delete(`${channelId}:v${version}`);
    const handle = await unwrapChannelKey(wrappedKey, this.requireIdentity());
    try {
      this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    } catch (err) {
      releaseHandleBestEffort(handle);
      throw err;
    }
    let map = this.versionedKeyCache.get(channelId);
    if (!map) {
      map = new Map();
      this.versionedKeyCache.set(channelId, map);
    }
    const prev = map.get(servedVersion);
    if (prev?.handle && prev.handle !== handle) releaseHandleBestEffort(prev.handle);
    map.set(servedVersion, {
      wrappedKey,
      keyVersion: servedVersion,
      handle,
      lastUsed: Date.now(),
      refetchAfterMalformed: 0,
    });
    const staleMarker = this.channelKeyCache.get(channelId);
    if (staleMarker && !staleMarker.wrappedKey) this.channelKeyCache.delete(channelId);
    this.noteChannelVersion(channelId, servedVersion);
    return handle;
  }

  async encryptForChannelWithVersion(
    channelId: string,
    plaintext: string,
  ): Promise<{ ciphertext: string; keyVersion: number }> {
    const guard = this.createChannelOperationGuard(channelId);
    const { channelKey, keyVersion } = await this.getChannelKeyMaterial(channelId);
    guard.assertCurrent();
    const ciphertext = await encryptMessage(plaintext, channelKey);
    guard.assertCurrent();
    return { ciphertext, keyVersion };
  }

  async decryptForChannel(
    channelId: string,
    ciphertext: string,
    v1Context?: MessageV1Context,
  ): Promise<string> {
    const sessionGeneration = this.keySessionGeneration;
    const channelGeneration = this.getChannelKeyGeneration(channelId);
    const channelKey = await this.getChannelKey(channelId);
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    const plaintext = await this.decryptMessageWithOptionalV1(
      ciphertext,
      channelKey,
      v1Context,
    );
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    return plaintext;
  }

  async decryptForChannelWithVersion(
    channelId: string,
    ciphertext: string,
    version: number,
    v1Context?: MessageV1Context,
  ): Promise<string> {
    if (!version || version < 1) {
      return this.decryptForChannel(channelId, ciphertext, v1Context);
    }
    if (version === 1) {
      return this.decryptEpochOne(channelId, ciphertext, v1Context);
    }
    if (version === this.getCurrentKeyVersion(channelId)) {
      return this.decryptForChannel(channelId, ciphertext, v1Context);
    }
    const sessionGeneration = this.keySessionGeneration;
    const channelGeneration = this.getChannelKeyGeneration(channelId);
    const channelKey = await this.getChannelKeyByVersion(channelId, version);
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    const plaintext = await this.decryptMessageWithOptionalV1(
      ciphertext,
      channelKey,
      v1Context,
    );
    this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
    return plaintext;
  }

  private async decryptEpochOne(
    channelId: string,
    ciphertext: string,
    v1Context?: MessageV1Context,
  ): Promise<string> {
    const sessionGeneration = this.keySessionGeneration;
    const channelGeneration = this.getChannelKeyGeneration(channelId);
    try {
      const epochOneKey = await this.getChannelKeyByVersion(channelId, 1);
      this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
      const plaintext = await this.decryptMessageWithOptionalV1(
        ciphertext,
        epochOneKey,
        v1Context,
      );
      this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
      return plaintext;
    } catch (epochOneError) {
      this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
      if (isNotMember(epochOneError)) throw epochOneError;
      try {
        return await this.decryptForChannel(channelId, ciphertext, v1Context);
      } catch (fallbackError) {
        this.assertCurrentKeyContext(sessionGeneration, channelId, channelGeneration);
        throw epochOneFailure(epochOneError, fallbackError);
      }
    }
  }

  private decryptMessageWithOptionalV1(
    ciphertext: string,
    channelKey: KeyHandle,
    v1Context?: MessageV1Context,
  ): Promise<string> {
    if (v1Context && ciphertext.startsWith('m1:')) {
      return decryptMessageV1(ciphertext, channelKey, v1Context);
    }
    return decryptMessage(ciphertext, channelKey);
  }

  async encryptPreferences<T>(data: T): Promise<string> {
    return encryptBlob(JSON.stringify(data), this.requirePreferences());
  }

  async decryptPreferences<T>(
    ciphertextBase64: string,
    v1Context?: BlobV1Context,
  ): Promise<T> {
    const key = this.requirePreferences();
    const json =
      v1Context && ciphertextBase64.startsWith('b1:')
        ? await decryptBlobV1(ciphertextBase64, key, v1Context)
        : await decryptBlob(ciphertextBase64, key);
    return JSON.parse(json) as T;
  }

  async createChannelKeys(
    memberPublicKeys: Map<string, string>,
  ): Promise<Map<string, string>> {
    const channelKey = await generateChannelKey();
    const wrappedKeys = new Map<string, string>();
    try {
      for (const [userId, publicKey] of memberPublicKeys) {
        let targetKey = publicKey;
        if (this.recipientKeyGate) {
          const allowed = await this.recipientKeyGate(userId, publicKey);
          if (!allowed) continue;
          targetKey = allowed;
        }
        wrappedKeys.set(userId, await wrapChannelKey(channelKey, targetKey));
      }
      return wrappedKeys;
    } finally {
      releaseHandleBestEffort(channelKey);
    }
  }

  async wrapKeyForMember(
    channelId: string,
    memberPublicKeyBase64: string,
    keyVersion?: number,
    recipientUserId?: string,
  ): Promise<string> {
    let targetPublicKey = memberPublicKeyBase64;
    if (this.recipientKeyGate && recipientUserId) {
      const allowed = await this.recipientKeyGate(
        recipientUserId,
        memberPublicKeyBase64,
      );
      if (!allowed) {
        throw new Error('Recipient key refused by account-key authority');
      }
      targetPublicKey = allowed;
    }
    const channelKey =
      keyVersion !== undefined && keyVersion > 0
        ? await this.getChannelKeyByVersion(channelId, keyVersion)
        : await this.getChannelKey(channelId);
    return wrapChannelKey(channelKey, targetPublicKey);
  }

  private async wrapFreshKeyForMembers(
    memberPublicKeys: Map<string, string>,
    guard: E2EEChannelOperationGuard,
  ): Promise<{ wrappedKeys: Record<string, string>; keyFingerprint: string }> {
    const channelKey = await generateChannelKey();
    try {
      guard.assertCurrent();
      const wrappedKeys: Record<string, string> = {};
      for (const [userId, publicKey] of memberPublicKeys) {
        guard.assertCurrent();
        let targetKey = publicKey;
        if (this.recipientKeyGate) {
          // Tamper/rollback errors propagate fail-closed (never silently skipped).
          const allowed = await this.recipientKeyGate(userId, publicKey);
          if (!allowed) continue;
          targetKey = allowed;
        }
        try {
          wrappedKeys[userId] = await wrapChannelKey(channelKey, targetKey);
        } catch {
          // Skip invalid recipient key; callers enforce completeness (DM requires all).
        }
        guard.assertCurrent();
      }
      const fingerprint = await sha256Base64(Object.values(wrappedKeys).join(':'));
      return { wrappedKeys, keyFingerprint: fingerprint };
    } finally {
      releaseHandleBestEffort(channelKey);
    }
  }

  async rotateChannelKey(
    channelId: string,
    newKeyVersion: number,
    memberPublicKeys: Map<string, string>,
    wrappedKeyVersions: Record<string, number>,
    operationGuard: E2EEChannelOperationGuard = this.createChannelOperationGuard(channelId),
  ): Promise<void> {
    operationGuard.assertCurrent();
    const versionedMembers = new Map(
      [...memberPublicKeys].filter(([userId]) =>
        isPositiveSafeInt(wrappedKeyVersions[userId]),
      ),
    );
    const { wrappedKeys, keyFingerprint } = await this.wrapFreshKeyForMembers(
      versionedMembers,
      operationGuard,
    );
    const entries = Object.entries(wrappedKeys);
    if (entries.length === 0 || entries.length !== versionedMembers.size) {
      throw new Error('channel key rotation has invalid or incomplete recipients');
    }
    for (let start = 0; start < entries.length; start += ROTATION_BATCH_SIZE) {
      const batch = Object.fromEntries(entries.slice(start, start + ROTATION_BATCH_SIZE));
      await this.postRotationBatch(
        channelId,
        batch,
        newKeyVersion,
        keyFingerprint,
        wrappedKeyVersions,
        operationGuard,
      );
    }
    operationGuard.assertCurrent();
    this.invalidateChannelKey(channelId);
  }

  private async postRotationBatch(
    channelId: string,
    batch: Record<string, string>,
    newKeyVersion: number,
    keyFingerprint: string,
    wrappedKeyVersions: Record<string, number>,
    guard: E2EEChannelOperationGuard,
  ): Promise<void> {
    const batchKeyVersions: Record<string, number> = {};
    for (const userId of Object.keys(batch)) {
      const version = wrappedKeyVersions[userId];
      if (!isPositiveSafeInt(version)) {
        throw new Error('channel key rotation batch has a recipient without a key version');
      }
      batchKeyVersions[userId] = version;
    }
    guard.assertCurrent();
    const res = await this.requireApi().e2eeRawRequest(
      'POST',
      `/e2ee/keys/${encodeURIComponent(channelId)}`,
      {
        wrapped_keys: batch,
        key_version: newKeyVersion,
        key_fingerprint: keyFingerprint,
        wrapped_key_versions: batchKeyVersions,
      },
    );
    guard.assertCurrent();
    if (res.ok) return;
    const body = parseErrorBody(res.data);
    if (res.status === 409 && typeof body.current_version === 'number') {
      throw new E2EEEpochClaimStaleError(body.current_version);
    }
    if (res.status === 409 && body.code === 'stale_recipients') {
      throw new Error('stale_recipients');
    }
    throw new Error('channel key rotation distribution failed');
  }

  private async readCurrentDMKeyVersion(
    conversationId: string,
    allowRevokedSuccessor = false,
  ): Promise<number> {
    try {
      const { keyVersion } = await this.getChannelKeyMaterial(conversationId);
      return keyVersion;
    } catch (err) {
      if (err instanceof E2EEKeyUnavailableError) {
        if (err.code === 'REVOKED_EPOCH') {
          if (
            allowRevokedSuccessor &&
            isPositiveSafeInt(err.successorEpoch) &&
            err.successorEpoch >= 2
          ) {
            return err.successorEpoch - 1;
          }
          throw new DMRotationError(
            'This conversation is being re-keyed; try again shortly',
          );
        }
        if (err.code === 'NO_KEY_YET') {
          throw new DMRotationError('You need the current key to rotate it');
        }
      }
      throw new DMRotationError("Couldn't read the current key; try again");
    }
  }

  private async fetchDMParticipantKeys(
    api: ConcordApi,
    participantIds: string[],
  ): Promise<{ memberPublicKeys: Map<string, string>; wrappedKeyVersions: Record<string, number> }> {
    const memberPublicKeys = new Map<string, string>();
    const wrappedKeyVersions: Record<string, number> = {};
    for (const userId of new Set(participantIds)) {
      let info: { publicKey: string; keyVersion: number };
      try {
        info = await api.publicKey(userId);
      } catch {
        throw new DMRotationError('A participant has no encryption key yet');
      }
      if (!isPositiveSafeInt(info.keyVersion)) {
        throw new DMRotationError("A participant's encryption key is not ready");
      }
      memberPublicKeys.set(userId, info.publicKey);
      wrappedKeyVersions[userId] = info.keyVersion;
    }
    return { memberPublicKeys, wrappedKeyVersions };
  }

  async rotateDMKey(
    conversationId: string,
    participantIds: string[],
    operationGuard: E2EEChannelOperationGuard = this.createChannelOperationGuard(conversationId),
    expectedNextVersion?: number,
  ): Promise<RawApiResponse> {
    operationGuard.assertCurrent();
    const nextVersion =
      expectedNextVersion !== undefined &&
      isPositiveSafeInt(expectedNextVersion) &&
      expectedNextVersion >= 2
        ? expectedNextVersion
        : (await this.readCurrentDMKeyVersion(conversationId, true)) + 1;
    operationGuard.assertCurrent();
    const api = this.requireApi();
    const { memberPublicKeys, wrappedKeyVersions } = await this.fetchDMParticipantKeys(
      api,
      participantIds,
    );
    operationGuard.assertCurrent();
    const { wrappedKeys, keyFingerprint } = await this.wrapFreshKeyForMembers(
      memberPublicKeys,
      operationGuard,
    );
    if (Object.keys(wrappedKeys).length !== memberPublicKeys.size) {
      throw new DMRotationError("A participant's encryption key could not be used");
    }
    const res = await api.e2eeRawRequest(
      'POST',
      `/dm/conversations/${encodeURIComponent(conversationId)}/rotate-key`,
      {
        wrapped_keys: wrappedKeys,
        key_version: nextVersion,
        key_fingerprint: keyFingerprint,
        wrapped_key_versions: wrappedKeyVersions,
      },
    );
    operationGuard.assertCurrent();
    if (res.ok) {
      this.invalidateChannelKey(conversationId);
    } else if (res.status === 409 && parseErrorBody(res.data).code === 'stale_recipients') {
      throw new DMRotationError('Recipient encryption keys changed; retry rotation');
    }
    return res;
  }

  /** Claims a server-fenced successor epoch after another member leaves/is removed. */
  async claimDMSuccessorEpoch(
    conversationId: string,
    participantIds: string[],
    targetEpoch: number,
    operationGuard: E2EEChannelOperationGuard = this.createChannelOperationGuard(conversationId),
  ): Promise<'claimed' | 'already_claimed'> {
    if (!isPositiveSafeInt(targetEpoch) || targetEpoch < 2) {
      throw new DMRotationError('Invalid successor key epoch');
    }
    operationGuard.assertCurrent();
    const api = this.requireApi();
    const { memberPublicKeys, wrappedKeyVersions } =
      await this.fetchDMParticipantKeys(api, participantIds);
    operationGuard.assertCurrent();
    const { wrappedKeys, keyFingerprint } = await this.wrapFreshKeyForMembers(
      memberPublicKeys,
      operationGuard,
    );
    if (Object.keys(wrappedKeys).length !== memberPublicKeys.size) {
      throw new DMRotationError("A participant's encryption key could not be used");
    }
    const res = await api.e2eeRawRequest(
      'POST',
      `/e2ee/keys/${encodeURIComponent(conversationId)}`,
      {
        wrapped_keys: wrappedKeys,
        key_version: targetEpoch,
        key_fingerprint: keyFingerprint,
        wrapped_key_versions: wrappedKeyVersions,
      },
    );
    operationGuard.assertCurrent();
    if (res.ok) {
      this.invalidateChannelKey(conversationId);
      return 'claimed';
    }
    if (res.status === 409) {
      const code = (res.data as ErrorResponseShape | null)?.code;
      if (code === 'stale_recipients') {
        throw new DMRotationError(
          'A participant changed their encryption key; please retry',
        );
      }
      this.invalidateChannelKey(conversationId);
      return 'already_claimed';
    }
    throw new DMRotationError('Failed to claim successor key epoch');
  }

  private isPendingSessionCurrent(generation: number): boolean {
    return this.isInitialized && this.keySessionGeneration === generation;
  }

  processPendingKeyRequests(): Promise<void> {
    if (!this.isInitialized || this.pendingKeyThrottled) return Promise.resolve();
    const sessionGeneration = this.keySessionGeneration;
    if (
      this.pendingKeyRequestProcessor !== null &&
      this.pendingKeyRequestProcessorGeneration === sessionGeneration
    ) {
      this.pendingKeyRequestRerun = true;
      return this.pendingKeyRequestProcessor;
    }
    const processor = (async () => {
      do {
        this.pendingKeyRequestRerun = false;
        await this.processPendingKeyRequestsOnce(sessionGeneration);
      } while (
        this.pendingKeyRequestRerun &&
        this.isPendingSessionCurrent(sessionGeneration)
      );
    })();
    this.pendingKeyRequestProcessor = processor;
    this.pendingKeyRequestProcessorGeneration = sessionGeneration;
    return processor.finally(() => {
      if (
        this.pendingKeyRequestProcessor === processor &&
        this.pendingKeyRequestProcessorGeneration === sessionGeneration
      ) {
        this.pendingKeyRequestProcessor = null;
        this.pendingKeyRequestProcessorGeneration = null;
      }
    });
  }

  private async processPendingKeyRequestsOnce(sessionGeneration: number): Promise<void> {
    if (!this.isPendingSessionCurrent(sessionGeneration)) return;
    const page = await this.fetchPendingKeyRequests(sessionGeneration);
    if (!this.isPendingSessionCurrent(sessionGeneration)) return;
    let stopped = false;
    for (const request of page.requests) {
      const action = await this.processOnePendingRequest(request, sessionGeneration);
      if (!this.isPendingSessionCurrent(sessionGeneration)) return;
      if (action === 'rate-limited') {
        this.pendingKeyRequestRerun = false;
        this.pendingKeyThrottled = true;
        this.pendingKeyPageCursor = page.nextCursor;
        this.pendingKeyRetryFromStart = true;
        this.schedulePendingKeyRetry(sessionGeneration, true);
        return;
      }
      if (action === 'stop') stopped = true;
    }
    if (stopped) this.pendingKeyRetryFromStart = true;
    const retryFromStart = page.nextCursor === null && this.pendingKeyRetryFromStart;
    this.pendingKeyPageCursor = page.nextCursor;
    if (page.nextCursor === null) this.pendingKeyRetryFromStart = false;
    if (page.nextCursor !== null || retryFromStart) {
      this.schedulePendingKeyRetry(sessionGeneration);
    }
  }

  private parsePendingPage(
    res: RawApiResponse,
    cursor: string | null,
    requests: Map<string, PendingKeyRequest>,
    sessionGeneration: number,
  ): { done: boolean; nextCursor: string | null } {
    if (!res.ok) {
      const cursorExpired = cursor !== null && res.status === 400;
      if (cursorExpired) this.pendingKeyPageCursor = null;
      if (isRetryableStatus(res.status) || cursorExpired) {
        this.schedulePendingKeyRetry(sessionGeneration);
      }
      return { done: true, nextCursor: cursorExpired ? null : cursor };
    }
    const page = res.data as PendingKeyRequestsResponse | null;
    if (
      !page ||
      typeof page !== 'object' ||
      (page.pending_requests !== undefined &&
        (!Array.isArray(page.pending_requests) ||
          !page.pending_requests.every(isValidPendingKeyRequest)))
    ) {
      this.schedulePendingKeyRetry(sessionGeneration);
      return { done: true, nextCursor: cursor };
    }
    for (const req of page.pending_requests ?? []) {
      requests.set(JSON.stringify([req.channel_id, req.user_id, req.key_version]), req);
    }
    if (page.next_cursor == null) return { done: true, nextCursor: null };
    if (typeof page.next_cursor !== 'string' || !PENDING_CURSOR_RE.test(page.next_cursor)) {
      this.pendingKeyPageCursor = null;
      this.schedulePendingKeyRetry(sessionGeneration);
      return { done: true, nextCursor: null };
    }
    return { done: false, nextCursor: page.next_cursor };
  }

  private async fetchPendingKeyRequests(
    sessionGeneration: number,
  ): Promise<{ requests: PendingKeyRequest[]; nextCursor: string | null }> {
    const requests = new Map<string, PendingKeyRequest>();
    let cursor = this.pendingKeyPageCursor;
    for (let i = 0; i < PENDING_KEY_MAX_PAGES; i++) {
      const query = cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`;
      let res: RawApiResponse;
      try {
        res = await this.requireApi().e2eeRawRequest('GET', `/e2ee/pending-keys${query}`);
      } catch {
        if (this.isPendingSessionCurrent(sessionGeneration)) {
          this.schedulePendingKeyRetry(sessionGeneration);
        }
        return { requests: [...requests.values()], nextCursor: cursor };
      }
      if (!this.isPendingSessionCurrent(sessionGeneration)) {
        return { requests: [], nextCursor: null };
      }
      const step = this.parsePendingPage(res, cursor, requests, sessionGeneration);
      cursor = step.nextCursor;
      if (step.done) break;
    }
    return { requests: [...requests.values()], nextCursor: cursor };
  }

  private async processOnePendingRequest(
    request: PendingKeyRequest,
    sessionGeneration: number,
  ): Promise<PendingKeyAction> {
    const recipient = await this.fetchPendingRecipient(request, sessionGeneration);
    if (recipient.action !== 'process') return recipient.action;
    let wrappedKey: string;
    try {
      wrappedKey = await this.wrapKeyForMember(
        request.channel_id,
        recipient.data.public_key,
        request.key_version,
        request.user_id,
      );
    } catch (err) {
      if (
        err instanceof E2EEKeyUnavailableError &&
        (err.code === 'INTERNAL_ERROR' || err.code === 'NO_KEY_YET')
      ) {
        this.schedulePendingKeyRetry(sessionGeneration);
        return 'stop';
      }
      return 'continue';
    }
    if (!this.isPendingSessionCurrent(sessionGeneration)) return 'stop';
    const body: Record<string, unknown> = {
      wrapped_keys: { [request.user_id]: wrappedKey },
      wrapped_key_versions: { [request.user_id]: recipient.data.key_version },
    };
    if (request.key_version !== undefined && request.key_version > 0) {
      body.key_version = request.key_version;
    }
    let res: RawApiResponse;
    try {
      res = await this.requireApi().e2eeRawRequest(
        'POST',
        `/e2ee/keys/${encodeURIComponent(request.channel_id)}`,
        body,
      );
    } catch {
      if (this.isPendingSessionCurrent(sessionGeneration)) {
        this.schedulePendingKeyRetry(sessionGeneration);
      }
      return 'stop';
    }
    if (!this.isPendingSessionCurrent(sessionGeneration)) return 'stop';
    if (res.status === 429) return 'rate-limited';
    if (!res.ok && isRetryableStatus(res.status)) {
      this.schedulePendingKeyRetry(sessionGeneration);
      return 'stop';
    }
    return 'continue';
  }

  private async fetchPendingRecipient(
    request: PendingKeyRequest,
    sessionGeneration: number,
  ): Promise<PendingKeyStepResult<PendingRecipientPublicKey>> {
    let res: RawApiResponse;
    try {
      res = await this.requireApi().e2eeRawRequest(
        'GET',
        `/users/${encodeURIComponent(request.user_id)}/public-key`,
      );
    } catch {
      if (this.isPendingSessionCurrent(sessionGeneration)) {
        this.schedulePendingKeyRetry(sessionGeneration);
      }
      return { action: 'stop' };
    }
    if (!this.isPendingSessionCurrent(sessionGeneration)) return { action: 'stop' };
    if (!res.ok) {
      if (res.status === 429) return { action: 'rate-limited' };
      if (isRetryableStatus(res.status)) {
        this.schedulePendingKeyRetry(sessionGeneration);
        return { action: 'stop' };
      }
      return { action: 'continue' };
    }
    const data = res.data as { public_key?: unknown; key_version?: unknown } | null;
    if (typeof data?.public_key !== 'string' || !isPositiveSafeInt(data.key_version)) {
      return { action: 'continue' };
    }
    return {
      action: 'process',
      data: { public_key: data.public_key, key_version: data.key_version },
    };
  }

  private schedulePendingKeyRetry(sessionGeneration: number, restart = false): void {
    if (!this.isPendingSessionCurrent(sessionGeneration)) return;
    if (this.pendingKeyRetryTimer !== null) {
      if (!restart) return;
      clearTimeout(this.pendingKeyRetryTimer);
    }
    this.pendingKeyRetryTimer = setTimeout(() => {
      this.pendingKeyRetryTimer = null;
      this.pendingKeyThrottled = false;
      if (this.isPendingSessionCurrent(sessionGeneration)) {
        this.processPendingKeyRequests().catch(() => {});
      }
    }, PENDING_KEY_RETRY_DELAY_MS);
  }

  fencePendingOperations(): void {
    if (this.pendingKeyRetryTimer !== null) {
      clearTimeout(this.pendingKeyRetryTimer);
      this.pendingKeyRetryTimer = null;
    }
    this.keySessionGeneration += 1;
    this.pendingKeyThrottled = false;
    this.pendingKeyPageCursor = null;
    this.pendingKeyRetryFromStart = false;
    this.pendingKeyFetches.clear();
    this.pendingVersionedKeyFetches.clear();
  }

  private deletePrefixedEntries(prefix: string): void {
    for (const k of this.pendingVersionedKeyFetches.keys()) {
      if (k.startsWith(prefix)) this.pendingVersionedKeyFetches.delete(k);
    }
    for (const k of this.keyMissBackoff.keys()) {
      if (k.startsWith(prefix)) this.keyMissBackoff.delete(k);
    }
    for (const k of this.versionedRefetchFlags) {
      if (k.startsWith(prefix)) this.versionedRefetchFlags.delete(k);
    }
  }

  invalidateChannelKey(channelId: string): void {
    this.channelKeyGenerations.set(channelId, this.getChannelKeyGeneration(channelId) + 1);
    const main = this.channelKeyCache.get(channelId);
    if (main?.handle) releaseHandleBestEffort(main.handle);
    this.channelKeyCache.delete(channelId);
    const versionMap = this.versionedKeyCache.get(channelId);
    if (versionMap) {
      for (const entry of versionMap.values()) {
        if (entry.handle) releaseHandleBestEffort(entry.handle);
      }
      this.versionedKeyCache.delete(channelId);
    }
    this.pendingKeyFetches.delete(channelId);
    this.keyMissBackoff.delete(channelId);
    this.deletePrefixedEntries(`${channelId}:v`);
  }

  revokeChannelAccess(channelId: string): void {
    this.invalidateChannelKey(channelId);
    this.channelAccessRevocationGenerations.set(
      channelId,
      this.getChannelKeyGeneration(channelId),
    );
  }

  private releaseAllCachedHandles(): void {
    for (const entry of this.channelKeyCache.values()) {
      releaseHandleBestEffort(entry.handle);
    }
    for (const map of this.versionedKeyCache.values()) {
      for (const entry of map.values()) releaseHandleBestEffort(entry.handle);
    }
    this.channelKeyCache.clear();
    this.versionedKeyCache.clear();
  }

  private resetSessionState(): void {
    this.pendingKeyRequestProcessor = null;
    this.pendingKeyRequestProcessorGeneration = null;
    this.pendingKeyRequestRerun = false;
    this.fencePendingOperations();
    this.keyClearGeneration += 1;
    this.rateLimitedUntil = 0;
    this.releaseAllCachedHandles();
    this.api = null;
    this.identityHandle = null;
    this.preferencesHandle = null;
    this.keyMissBackoff.clear();
    this.versionedRefetchFlags.clear();
    this.channelKeyGenerations.clear();
    this.channelAccessRevocationGenerations.clear();
    this.highestSeenVersion.clear();
  }

  clearKeys(): void {
    this.resetSessionState();
  }
}

export const e2eeService = new E2EEService();
