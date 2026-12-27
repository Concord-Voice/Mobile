/**
 * Control-plane client for the mobile app, carried over from the #663 probe.
 * Holds tokens in memory; key material never passes through here.
 * Not yet covered: WebAuthn MFA. The session store persists what `saved()` returns.
 */

import { INVALID_KEY, type Attester } from '../ConcordAttest';
import { type KeyHandle, nativeErrorCode } from '../ConcordCrypto';
import type {
  DMConversation,
  DMLastMessage,
  DMParticipant,
} from '../stores/dmStore';
import type { Friend, FriendRequest } from '../stores/friendStore';
import {
  type CurrentUserProfile,
  sanitizeProfileImageUrl,
} from '../stores/profileStore';
import type { ServerTag, ServerWithRole } from '../types/server';
import { WsReconnectGate } from './wsEventBudget';

export type UserSearchHit = {
  id: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
};

export type FriendRequestsSnapshot = {
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
};

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function optionalKeyVersion(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) {
    return value;
  }
  return undefined;
}

function parseParticipantRole(value: unknown): 'admin' | 'member' | undefined {
  if (value === 'admin' || value === 'member') return value;
  return undefined;
}

function parseDmParticipant(
  raw: unknown,
  origin: string,
): DMParticipant | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const userId = optionalString(r.user_id) ?? optionalString(r.id);
  if (!userId) return null;
  return {
    userId,
    username: typeof r.username === 'string' ? r.username : '',
    displayName: optionalString(r.display_name),
    avatarUrl: sanitizeProfileImageUrl(optionalString(r.avatar_url), origin),
    colorScheme: optionalString(r.color_scheme),
    serverTag: (r.server_tag as ServerTag | null | undefined) ?? undefined,
    status: optionalString(r.status),
    role: parseParticipantRole(r.role),
  };
}

function parseDmLastMessage(raw: unknown): DMLastMessage | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.content !== 'string' || typeof r.created_at !== 'string') {
    return null;
  }
  return {
    id: optionalString(r.id),
    content: r.content,
    userId: typeof r.user_id === 'string' ? r.user_id : '',
    username: optionalString(r.username),
    createdAt: r.created_at,
    keyVersion: optionalKeyVersion(r.key_version),
    type: optionalString(r.type),
    callEventPayload: r.call_event_payload as DMLastMessage['callEventPayload'],
    attachmentType: optionalString(r.attachment_type),
    attachmentMime: optionalString(r.attachment_mime),
  };
}

/** Maps a control-plane ConversationDTO (REST or WS) into DMConversation. */
export function parseDmConversation(
  raw: unknown,
  origin: string,
): DMConversation {
  const r = record(raw);
  const rawParticipants = Array.isArray(r.participants) ? r.participants : [];
  const participants: DMParticipant[] = [];
  for (const item of rawParticipants) {
    const parsed = parseDmParticipant(item, origin);
    if (parsed) participants.push(parsed);
  }
  const unreadCount =
    typeof r.unread_count === 'number' && Number.isSafeInteger(r.unread_count)
      ? Math.max(0, r.unread_count)
      : 0;
  return {
    id: text(r.id),
    isGroup: r.is_group === true,
    isPersonal: r.is_personal === true,
    name: typeof r.name === 'string' && r.name.length > 0 ? r.name : null,
    iconUrl: sanitizeProfileImageUrl(optionalString(r.icon_url), origin),
    createdBy: optionalString(r.created_by),
    participants,
    lastMessage: parseDmLastMessage(r.last_message),
    unreadCount,
    createdAt: typeof r.created_at === 'string' ? r.created_at : '',
  };
}

function parseFriendRow(raw: unknown, origin: string): Friend | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const userId = optionalString(r.user_id);
  const username = optionalString(r.username);
  if (!userId || !username) return null;
  return {
    id: optionalString(r.id),
    userId,
    username,
    displayName: optionalString(r.display_name),
    avatarUrl: sanitizeProfileImageUrl(optionalString(r.avatar_url), origin),
    colorScheme: optionalString(r.color_scheme),
    serverTag: (r.server_tag as ServerTag | null | undefined) ?? undefined,
    createdAt: optionalString(r.created_at),
    status: 'offline',
  };
}

function parseFriendRequestRow(
  raw: unknown,
  origin: string,
): { direction: 'sent' | 'received'; request: FriendRequest } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const id = optionalString(r.id);
  const fromUserId = optionalString(r.from_user_id);
  const fromUsername = optionalString(r.from_username);
  if (!id || !fromUserId || !fromUsername) return null;
  const direction = r.direction === 'sent' ? 'sent' : 'received';
  return {
    direction,
    request: {
      id,
      fromUserId,
      fromUsername,
      fromDisplayName: optionalString(r.from_display_name),
      fromAvatarUrl: sanitizeProfileImageUrl(
        optionalString(r.from_avatar_url),
        origin,
      ),
      fromServerTag:
        (r.from_server_tag as ServerTag | null | undefined) ?? undefined,
      toUserId: optionalString(r.to_user_id),
      toUsername: optionalString(r.to_username),
      toDisplayName: optionalString(r.to_display_name),
      toAvatarUrl: sanitizeProfileImageUrl(
        optionalString(r.to_avatar_url),
        origin,
      ),
      createdAt: typeof r.created_at === 'string' ? r.created_at : '',
    },
  };
}

export type Fetch = typeof fetch;

/** Which app and version this is, for the server's per-platform minimum-version check. */
export type ClientInfo = { platform: string; version: string };

/** "1.0(5)" from the bundle becomes "1.0.0": the server wants exactly major.minor.patch. */
export function clientVersion(bundleVersion: string): string {
  // Cut a trailing "(build)" at its first "(": a regex here backtracks on long input.
  const open = bundleVersion.indexOf('(');
  const base =
    open >= 0 && bundleVersion.endsWith(')')
      ? bundleVersion.slice(0, open)
      : bundleVersion;
  const parts = base.split('.');
  while (parts.length < 3) parts.push('0');
  return parts.slice(0, 3).join('.');
}

/** ADR-0050 hardware-backed ES256 session-binding key provider. */
export type SessionBinder = {
  createKey(): Promise<{ keyId: KeyHandle; jwkThumbprint: string }>;
  signProof(
    keyId: KeyHandle,
    method: 'POST',
    url: string,
    refreshToken: string | null,
    iatSeconds: number | null,
  ): Promise<string>;
  deleteKey(keyId: KeyHandle): Promise<void>;
  deleteAllKeys(): Promise<void>;
};

/** What survives a relaunch: enough to rotate back into the same server session. */
export type SavedSession = {
  refreshToken: string;
  sessionId: string;
  userId: string;
  bindingKeyId?: KeyHandle;
};

export type Session = {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  userId: string;
  /** When the access token expires (ms since epoch), if the server said. */
  expiresAt?: number;
  /** Hardware-backed ADR-0050 binding key id for this session, if bound. */
  bindingKeyId?: KeyHandle;
};

/** Code-based second factors; WebAuthn needs a native passkey bridge first. */
export type MfaCodeMethod = 'totp' | 'backup_code' | 'email';

export type LoginResult =
  | { kind: 'signed_in'; keys: LoginKeys }
  | { kind: 'mfa'; challengeToken: string; methods: string[] };

export type RecoveryVerifyResult =
  | {
      kind: 'verified';
      recoveryToken: string;
      hasRecoveryKey: boolean;
      hasTrustedDevices?: boolean;
      recoveryWrappedPrivateKey?: string;
      recoveryKeySalt?: string;
      recoveryWrappedPrefsKey?: string;
      recoveryPrefsKeySalt?: string;
    }
  | {
      kind: 'mfa';
      challengeToken: string;
      methods: string[];
    };

export type RawApiResponse = {
  status: number;
  ok: boolean;
  retryAfter: string | null;
  data: unknown;
};

export type LoginKeys = {
  wrappedPrivateKey: string;
  keyDerivationSalt: string;
  keyDerivationAlg: string;
};

/** A stored DM, still encrypted. Server-authored rows (call and expiration events) are left out. */
export type DmEncrypted = {
  id: string;
  userId: string;
  sender: string;
  content: string;
  keyVersion: number;
  createdAt: string;
  attachments: Attachment[];
};

/** A GIF's proxied URL and size. Load it through `mediaSource()`: the proxy needs the session. */
export type Gif = { uri: string; width?: number; height?: number };

type KlipyRendition = { url?: unknown; width?: number; height?: number };
type KlipyItem = {
  file?: Partial<Record<'hd' | 'md' | 'sm', { gif?: KlipyRendition }>> & {
    gif?: KlipyRendition;
  };
  preview?: { gif?: KlipyRendition };
};

/** The server's slug rule (internal/klipy/validate.go): letters, digits and dashes. */
const GIF_SLUG = /^[A-Za-z0-9-]{1,100}$/;
/** A server-issued id, as it may appear in a request path. */
const UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function assertUuid(value: string, label: string): string {
  if (!UUID.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

/** File details the server sends beside a message. The file itself stays encrypted. */
export type Attachment = {
  id: string;
  fileType: string;
  fileSize: number;
  /** The sender's declared type; empty when the server sent none. */
  mimeType: string;
};

/** The attachment summaries on a history row or live frame; malformed entries are dropped. */
export function attachments(value: unknown): Attachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(a => {
    const v = (typeof a === 'object' && a !== null ? a : {}) as Record<
      string,
      unknown
    >;
    return typeof v.id === 'string' &&
      typeof v.file_type === 'string' &&
      Number.isSafeInteger(v.file_size) &&
      (v.file_size as number) >= 0
      ? [
          {
            id: v.id,
            fileType: v.file_type,
            fileSize: v.file_size as number,
            mimeType: typeof v.mime_type === 'string' ? v.mime_type : '',
          },
        ]
      : [];
  });
}

/** A DM conversation as the conversation list shows it. */
export type DmSummary = {
  id: string;
  title: string;
  unreadCount: number;
  lastActivity: string;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly serverTime?: number,
  ) {
    // Status and error code only: response bodies may echo user data.
    const suffix = code ? ` ${code}` : '';
    super(`Concord API ${status}${suffix}`);
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const CREDENTIAL_ROUTE =
  /^\/auth\/(login|register|mfa\/|recovery\/|refresh|logout)/;

type RequestRetryState = { refreshed: boolean; attested: boolean };

/** Attestation refusals that a fresh App Attest proof can cure (ADR-0010 D17). */
const ATTEST_AND_RETRY = new Set([
  'ATTESTATION_MISSING',
  'ATTESTATION_EXPIRED',
  'ATTESTATION_INVALID',
]);

/** http only for the local dev stack; anything else must be https. */
export function checkBaseUrl(base: string): string {
  const match = /^(https?):\/\/([A-Za-z0-9.-]+)(:\d+)?$/.exec(base);
  if (!match) throw new Error('Invalid API base URL');
  if (match[1] === 'http' && !LOCAL_HOSTS.has(match[2])) {
    throw new Error('Plain http is only allowed for the local dev stack');
  }
  return base;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid API response');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('Invalid API response');
  }
  return value;
}

export class ConcordApi {
  /** Shared by manual DM reopens for this sign-in, including token rotations. */
  readonly wsReconnect = new WsReconnectGate();
  private session: Session | null = null;
  private readonly origin: string;
  private readonly base: string;
  /** Called when the server refuses a rotation and the session ends on its own. */
  onExpired: (() => void) | null = null;
  /** Called whenever the token pair changes, so a persisted copy can be rewritten (best effort). */
  onRotated: (() => void) | null = null;
  /** Called on every token adoption with the current access token and auth generation. */
  onTokenRefreshed:
    | ((accessToken: string, authGeneration: number) => void)
    | null = null;
  private _authGeneration = 0;
  /** App Attest, used only when the server asks for attestation. Null: never attest. */
  attester: Attester | null = null;
  /** ADR-0050 hardware P-256 DPoP session binder. Null: unbound sessions. */
  sessionBinder: SessionBinder | null = null;
  private pendingBindingKeyId: KeyHandle | null = null;
  private attestation: { token: string; sessionId: string } | null = null;
  /** Sent on every request and the socket URL; null sends nothing (tests, unknown builds). */
  client: () => Promise<ClientInfo | null> = () => Promise.resolve(null);
  private clientNow: ClientInfo | null = null;
  private attesting: Promise<void> | null = null;

  constructor(
    base: string,
    private readonly machineId: string,
    private readonly fetchImpl: Fetch = fetch,
    private readonly requestTimeoutMs = 15000,
  ) {
    this.origin = checkBaseUrl(base);
    this.base = `${this.origin}/api/v1`;
  }

  get userId(): string {
    if (!this.session) throw new Error('Not signed in');
    return this.session.userId;
  }

  /** Current in-memory access token, or null when signed out or awaiting first resume refresh. */
  get accessToken(): string | null {
    return this.session?.accessToken || null;
  }

  /** Current session id, or null when signed out. */
  get sessionId(): string | null {
    return this.session?.sessionId || null;
  }

  /** Control-plane origin (scheme + host + optional port). */
  get apiOrigin(): string {
    return this.origin;
  }

  /** Control-plane API base URL including `/api/v1`. */
  get apiBase(): string {
    return this.base;
  }

  /** Monotonic auth lineage counter; advances on login, resume, and logout, NOT same-login refresh. */
  get authGeneration(): number {
    return this._authGeneration;
  }

  /** Call after a request (the ticket), so the client info has resolved. */
  wsUrl(ticket: string, options?: { voiceRosterV2?: boolean }): string {
    // ponytail: no URLSearchParams, React Native's polyfill lacks set().
    let query = `ticket=${encodeURIComponent(ticket)}`;
    if (this.clientNow)
      query += `&client_version=${encodeURIComponent(
        this.clientNow.version,
      )}&client_platform=${encodeURIComponent(this.clientNow.platform)}`;
    if (options?.voiceRosterV2) query += '&voice_roster_v2=1';
    return `${this.base.replace(/^http/, 'ws')}/ws?${query}`;
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
    refreshOn401 = true,
  ): Promise<Record<string, unknown>> {
    const retry: RequestRetryState = { refreshed: false, attested: false };
    for (;;) {
      try {
        return await this.request(method, path, body);
      } catch (error) {
        await this.recoverRequest(error, path, refreshOn401, retry);
      }
    }
  }

  private async recoverRequest(
    error: unknown,
    path: string,
    refreshOn401: boolean,
    retry: RequestRetryState,
  ): Promise<void> {
    // Credential routes never retry: their 401 means a wrong password or code.
    if (
      !(error instanceof ApiError) ||
      !this.session ||
      CREDENTIAL_ROUTE.test(path)
    ) {
      throw error;
    }
    // An expired access token gets one refresh, and a missing or stale
    // attestation one fresh proof; each retries the request once.
    if (error.status === 401 && !retry.refreshed && refreshOn401) {
      retry.refreshed = true;
      await this.refresh();
      return;
    }
    if (
      error.status !== 403 ||
      retry.attested ||
      !this.attester ||
      !ATTEST_AND_RETRY.has(error.code ?? '')
    ) {
      throw error;
    }
    retry.attested = true;
    await this.recoverAttestation(error, retry);
  }

  private async recoverAttestation(
    refusal: ApiError,
    retry: RequestRetryState,
  ): Promise<void> {
    try {
      await this.attest();
    } catch (proofError) {
      // No App Attest here (simulator, old device): the caller sees the refusal.
      if (!(proofError instanceof ApiError)) throw refusal;
      // The access token can expire while the proof is generated: refresh once
      // and start over, which allows one more proof.
      if (proofError.status !== 401 || retry.refreshed) throw proofError;
      retry.refreshed = true;
      retry.attested = false;
      await this.refresh();
    }
  }

  /** The identity headers every request carries: machine, client version, session, attestation. */
  private async headers(
    extra: Record<string, string> = {},
  ): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      ...extra,
      'X-Machine-Id': this.machineId,
    };
    this.clientNow = await this.client().catch(() => null);
    if (this.clientNow) {
      headers['X-Concord-Client-Version'] = this.clientNow.version;
      headers['X-Concord-Client-Platform'] = this.clientNow.platform;
    }
    if (this.session) {
      // A resumed session has no access token until its first rotation.
      if (this.session.accessToken)
        headers.Authorization = `Bearer ${this.session.accessToken}`;
      headers['X-Session-ID'] = this.session.sessionId;
      // The token is bound to the session that minted it.
      if (this.attestation?.sessionId === this.session.sessionId)
        headers['X-Attestation-Token'] = this.attestation.token;
    }
    return headers;
  }

  private async fetchRawWithTimeout(
    method: string,
    path: string,
    body: unknown,
    signal?: AbortSignal,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ response: Response; parsed: unknown }> {
    const headers = await this.headers({
      ...extraHeaders,
      Accept: 'application/json',
    });
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.requestTimeoutMs);
    const onCallerAbort = () => abort.abort();
    if (signal) {
      if (signal.aborted) abort.abort();
      else signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    try {
      const response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit',
        signal: abort.signal,
      });
      const parsed = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) return {};
        throw error;
      });
      return { response, parsed };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (abort.signal.aborted)
        throw new Error('Concord API request timed out');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    const { response, parsed } = await this.fetchRawWithTimeout(
      method,
      path,
      body,
      undefined,
      extraHeaders,
    );
    if (!response.ok) {
      const errBody = parsed as { code?: unknown; server_time?: unknown } | null;
      const code = typeof errBody?.code === 'string' ? errBody.code : undefined;
      const serverTime =
        typeof errBody?.server_time === 'number' &&
        Number.isSafeInteger(errBody.server_time)
          ? errBody.server_time
          : undefined;
      throw new ApiError(response.status, code, serverTime);
    }
    return record(parsed);
  }

  /**
   * Authenticated request returning structured status/headers/body without throwing
   * on application-level non-2xx statuses (404, 409, 410, 429, etc.). Still performs
   * single 401 refresh and attestation retry on non-credential routes.
   */
  async e2eeRawRequest(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    options?: {
      signal?: AbortSignal;
      refreshOn401?: boolean;
      extraHeaders?: Record<string, string>;
    },
  ): Promise<RawApiResponse> {
    const refreshOn401 = options?.refreshOn401 ?? true;
    const retry: RequestRetryState = { refreshed: false, attested: false };
    for (;;) {
      const { response, parsed } = await this.fetchRawWithTimeout(
        method,
        path,
        body,
        options?.signal,
        options?.extraHeaders,
      );
      if (response.ok) {
        return {
          status: response.status,
          ok: true,
          retryAfter: response.headers.get('Retry-After'),
          data: parsed,
        };
      }
      const errBody = parsed as { code?: unknown } | null;
      const code = typeof errBody?.code === 'string' ? errBody.code : undefined;
      const canRecover =
        this.session !== null &&
        !CREDENTIAL_ROUTE.test(path) &&
        ((response.status === 401 && !retry.refreshed && refreshOn401) ||
          (response.status === 403 &&
            !retry.attested &&
            this.attester !== null &&
            ATTEST_AND_RETRY.has(code ?? '')));
      if (!canRecover) {
        return {
          status: response.status,
          ok: false,
          retryAfter: response.headers.get('Retry-After'),
          data: parsed,
        };
      }
      await this.recoverRequest(new ApiError(response.status, code), path, refreshOn401, retry);
    }
  }

  /**
   * Authenticated headers for native streaming chunk upload PUT requests.
   * Ensures the access token is fresh before handing headers to native code.
   */
  async attachmentUploadHeaders(): Promise<Record<string, string>> {
    await this.fresh();
    return this.headers({ 'Content-Type': 'application/octet-stream' });
  }

  private adopt(
    result: Record<string, unknown>,
    userId?: string,
    newGeneration = false,
    bindingKeyId?: KeyHandle,
  ): void {
    const accessToken = text(result.access_token);
    const refreshToken = text(result.refresh_token);
    const sessionId = text(result.session_id);
    const resolvedUserId = userId ?? text(record(result.user).id);
    if (newGeneration) {
      this._authGeneration += 1;
      this.refreshing = null;
      this.attesting = null;
    }
    const expiresIn = result.expires_in;
    this.session = {
      accessToken,
      refreshToken,
      sessionId,
      userId: resolvedUserId,
      expiresAt:
        typeof expiresIn === 'number' && expiresIn > 0
          ? Date.now() + expiresIn * 1000
          : undefined,
      bindingKeyId,
    };
    this.onRotated?.();
    this.onTokenRefreshed?.(this.session.accessToken, this._authGeneration);
  }

  /**
   * Rotates first when the access token is missing or has under a minute left. For
   * requests that cannot refresh on a 401 themselves: images, and the GIF proxy, whose
   * 401 can be KLIPY's rather than ours.
   */
  private async fresh(): Promise<void> {
    const session = this.session;
    if (
      session &&
      (!session.accessToken ||
        (session.expiresAt !== undefined &&
          session.expiresAt - Date.now() < 60_000))
    )
      await this.refresh();
  }

  /**
   * An image source for a Concord media URL, with the session headers it needs. Only
   * this server's media proxy gets the credentials.
   */
  async mediaSource(
    uri: string,
  ): Promise<{ uri: string; headers: Record<string, string> }> {
    if (!uri.startsWith(`${this.base}/klipy/media?`))
      throw new Error('Not a Concord media URL');
    await this.fresh();
    return { uri, headers: await this.headers() };
  }

  /**
   * Where to download an attachment's ciphertext, with the session headers it needs. The
   * download itself runs natively, so the bytes never pass through JavaScript.
   */
  async attachmentRequest(
    fileId: string,
  ): Promise<{ url: string; headers: Record<string, string> }> {
    // The id goes into the path, so it must be the server's shape: a UUID.
    if (!UUID.test(fileId)) throw new Error('Invalid attachment id');
    await this.fresh();
    return {
      url: `${this.base}/media/attachments/${fileId}`,
      headers: await this.headers(),
    };
  }

  /** The user's "load GIFs automatically" privacy setting, shared with desktop. */
  async loadGifsAutomatically(): Promise<boolean> {
    const result = await this.call('GET', '/users/me/privacy');
    return record(result.privacy).load_gifs_automatically === true;
  }

  saved(): SavedSession | null {
    if (!this.session) return null;
    const { refreshToken, sessionId, userId, bindingKeyId } = this.session;
    return bindingKeyId
      ? { refreshToken, sessionId, userId, bindingKeyId }
      : { refreshToken, sessionId, userId };
  }

  /**
   * Picks a persisted session back up and rotates it. Only a refusal (401) ends it; a
   * network failure keeps it, and the next call refreshes again.
   */
  async resume(saved: SavedSession): Promise<void> {
    // Picked field by field: a tampered record cannot smuggle in an access token.
    const { refreshToken, sessionId, userId, bindingKeyId } = saved;
    this._authGeneration += 1;
    this.session = {
      accessToken: '',
      refreshToken,
      sessionId,
      userId,
      bindingKeyId,
    };
    try {
      await this.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) throw error;
    }
  }

  private refreshing: Promise<void> | null = null;

  private expireSession(current: Session): void {
    this.wsReconnect.retire();
    this._authGeneration += 1;
    this.session = null;
    if (current.bindingKeyId && this.sessionBinder) {
      this.sessionBinder.deleteKey(current.bindingKeyId).catch(() => {});
    }
    this.onExpired?.();
  }

  private async ensureBindingKey(): Promise<KeyHandle | undefined> {
    if (!this.sessionBinder) return undefined;
    if (this.pendingBindingKeyId) return this.pendingBindingKeyId;
    try {
      const created = await this.sessionBinder.createKey();
      this.pendingBindingKeyId = created.keyId;
      return created.keyId;
    } catch (error) {
      if (nativeErrorCode(error) === 'E_CONCORD_CRYPTO_NOSECUREHARDWARE') {
        return undefined;
      }
      throw error;
    }
  }

  private async discardPendingBindingKey(): Promise<void> {
    const keyId = this.pendingBindingKeyId;
    this.pendingBindingKeyId = null;
    if (keyId && this.sessionBinder) {
      await this.sessionBinder.deleteKey(keyId).catch(() => {});
    }
  }

  private async sendRefreshRequest(
    current: Session,
    iatSeconds: number | null,
  ): Promise<Record<string, unknown>> {
    const extra: Record<string, string> = {
      'X-Refresh-Token': current.refreshToken,
    };
    if (current.bindingKeyId) {
      if (!this.sessionBinder) {
        throw new ApiError(401, 'refresh_pop_required');
      }
      try {
        extra.DPoP = await this.sessionBinder.signProof(
          current.bindingKeyId,
          'POST',
          `${this.base}/auth/refresh`,
          current.refreshToken,
          iatSeconds,
        );
      } catch {
        throw new ApiError(401, 'refresh_pop_invalid');
      }
    }
    return this.request('POST', '/auth/refresh', undefined, extra);
  }

  private async performRefreshRequest(
    current: Session,
  ): Promise<Record<string, unknown>> {
    try {
      return await this.sendRefreshRequest(current, null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        if (
          error.code === 'refresh_pop_stale_iat' &&
          error.serverTime !== undefined
        ) {
          return this.sendRefreshRequest(current, error.serverTime);
        }
        if (error.code === 'refresh_pop_replayed') {
          return this.sendRefreshRequest(current, null);
        }
      }
      throw error;
    }
  }

  /**
   * Rotates the token pair. Concurrent callers share one request, because the server
   * revokes the presented refresh token: a second parallel rotation would replay it.
   */
  refresh(): Promise<void> {
    if (!this.session) return Promise.reject(new Error('Not signed in'));
    if (!this.refreshing) {
      // A logout or new sign-in during the rotation wins: its outcome is not overwritten.
      const current = this.session;
      this.refreshing = this.performRefreshRequest(current)
        .then(
          result => {
            if (this.session === current) {
              this.adopt(result, current.userId, false, current.bindingKeyId);
            }
          },
          error => {
            if (
              error instanceof ApiError &&
              error.status === 401 &&
              this.session === current
            ) {
              this.expireSession(current);
            }
            throw error;
          },
        )
        .finally(() => {
          this.refreshing = null;
        });
    }
    return this.refreshing;
  }

  /** Revokes this session server-side; the local session is cleared even if that fails. */
  async logout(): Promise<void> {
    this.wsReconnect.retire();
    this.refreshing = null;
    await this.discardPendingBindingKey();
    const session = this.session;
    if (!session) return;
    try {
      await this.request('POST', '/auth/logout', undefined, {
        'X-Refresh-Token': session.refreshToken,
      });
    } finally {
      this._authGeneration += 1;
      this.session = null;
      this.attestation = null;
      if (session.bindingKeyId && this.sessionBinder) {
        await this.sessionBinder.deleteKey(session.bindingKeyId).catch(() => {});
      }
    }
  }

  /**
   * Proves this is the genuine app on a genuine device with App Attest and stores
   * the server's attestation token. Reuses the stored key (an assertion) and falls
   * back to a new key (an attestation) when the server or Apple no longer knows it.
   * Concurrent callers share one run, since each proof spends a challenge.
   */
  attest(): Promise<void> {
    this.attesting ??= this.runAttest().finally(() => {
      this.attesting = null;
    });
    return this.attesting;
  }

  private async runAndroidAttest(
    attester: Attester,
    session: { sessionId: string },
    version: string,
  ): Promise<void> {
    if (typeof attester.requestIntegrityToken !== 'function') {
      throw new Error('Client attestation unavailable: sdk_not_linked');
    }
    const challenge = text(
      (await this.request('POST', '/attestation/challenge')).challenge,
    );
    const integrityToken = await attester.requestIntegrityToken(challenge);
    const result = await this.request('POST', '/attestation/verify', {
      version,
      platform: 'android',
      machine_id: this.machineId,
      challenge,
      integrity_token: integrityToken,
    });
    if (this.session?.sessionId === session.sessionId) {
      this.attestation = {
        token: text(result.attestation_token),
        sessionId: session.sessionId,
      };
    }
  }

  private async runAttest(): Promise<void> {
    const attester = this.attester;
    const session = this.session;
    if (!attester || !session) throw new Error('Not signed in');
    const info = await attester.info();
    if (!info.supported) {
      throw new Error(
        `Client attestation unavailable: ${info.reason ?? 'unsupported'}`,
      );
    }

    if (info.platform === 'android') {
      await this.runAndroidAttest(attester, session, info.version);
      return;
    }

    let result: Record<string, unknown> | null = null;
    if (info.keyId) {
      try {
        result = await this.prove(info.keyId, info.version, 'assertion', c =>
          attester.generateAssertion(info.keyId as string, c),
        );
      } catch (error) {
        const stale =
          (error instanceof ApiError &&
            error.code === 'ATTESTATION_KEY_UNKNOWN') ||
          (error as { code?: unknown } | null)?.code === INVALID_KEY;
        if (!stale) throw error;
        await attester.forgetKey();
      }
    }
    if (!result) {
      const keyId = await attester.generateKey();
      result = await this.prove(keyId, info.version, 'attestation', c =>
        attester.attestKey(keyId, c),
      );
    }
    // A sign-out or new sign-in meanwhile wins: its state is not overwritten.
    // A token refresh mints a new session id, so the token is sent only until the
    // next refresh; the server then asks again and the stored key re-proves.
    if (this.session?.sessionId === session.sessionId) {
      this.attestation = {
        token: text(result.attestation_token),
        sessionId: session.sessionId,
      };
    }
  }

  private async prove(
    keyId: string,
    version: string,
    field: 'attestation' | 'assertion',
    sign: (challenge: string) => Promise<string>,
  ): Promise<Record<string, unknown>> {
    const challenge = text(
      (await this.request('POST', '/attestation/challenge')).challenge,
    );
    return this.request('POST', '/attestation/verify', {
      version,
      platform: 'ios',
      machine_id: this.machineId,
      key_id: keyId,
      challenge,
      [field]: await sign(challenge),
    });
  }

  private loginKeys(result: Record<string, unknown>): LoginKeys {
    const keys = record(result.e2ee_keys);
    return {
      wrappedPrivateKey: text(keys.wrapped_private_key),
      keyDerivationSalt: text(keys.key_derivation_salt),
      keyDerivationAlg: text(keys.key_derivation_alg),
    };
  }

  async register(input: {
    email: string;
    username: string;
    password: string;
    publicKey: string;
    wrappedPrivateKey: string;
    keyDerivationSalt: string;
  }): Promise<string> {
    const result = await this.call('POST', '/auth/register', {
      email: input.email,
      username: input.username,
      password: input.password,
      age_confirmation: true,
      public_key: input.publicKey,
      wrapped_private_key: input.wrappedPrivateKey,
      key_derivation_salt: input.keyDerivationSalt,
      key_derivation_alg: 'argon2id',
    });
    return text(result.pending_id);
  }

  async confirm(pendingId: string, code: string): Promise<void> {
    this.adopt(
      await this.call('POST', '/auth/register/confirm', {
        pending_id: pendingId,
        code,
      }),
      undefined,
      true,
    );
  }

  async resendRegistrationCode(pendingId: string): Promise<void> {
    await this.call('POST', '/auth/register/resend', {
      pending_id: pendingId,
    });
  }

  async recoveryBegin(
    email: string,
    format: 'code' | 'token' = 'token',
  ): Promise<{ format: 'code' | 'token' }> {
    const result = await this.call('POST', '/auth/recovery/begin', {
      email,
      format,
    });
    return {
      format: result.format === 'code' ? 'code' : 'token',
    };
  }

  async recoveryVerify(
    input: { token: string } | { email: string; code: string },
  ): Promise<RecoveryVerifyResult> {
    const body =
      'token' in input
        ? { token: input.token }
        : { email: input.email, code: input.code };
    const result = await this.call('POST', '/auth/recovery/verify-code', body);
    if (result.mfa_required === true) {
      const methods = Array.isArray(result.methods)
        ? result.methods.filter((m): m is string => typeof m === 'string')
        : [];
      return {
        kind: 'mfa',
        challengeToken: text(result.mfa_challenge_token),
        methods,
      };
    }
    return this.parseVerifiedRecovery(result);
  }

  private parseVerifiedRecovery(
    result: Record<string, unknown>,
  ): Extract<RecoveryVerifyResult, { kind: 'verified' }> {
    const verified: Extract<RecoveryVerifyResult, { kind: 'verified' }> = {
      kind: 'verified',
      recoveryToken: text(result.recovery_token),
      hasRecoveryKey: result.has_recovery_key === true,
    };
    if (result.has_trusted_devices === true) verified.hasTrustedDevices = true;
    if (typeof result.recovery_wrapped_private_key === 'string' && result.recovery_wrapped_private_key) {
      verified.recoveryWrappedPrivateKey = result.recovery_wrapped_private_key;
    }
    if (typeof result.recovery_key_salt === 'string' && result.recovery_key_salt) {
      verified.recoveryKeySalt = result.recovery_key_salt;
    }
    if (typeof result.recovery_wrapped_prefs_key === 'string' && result.recovery_wrapped_prefs_key) {
      verified.recoveryWrappedPrefsKey = result.recovery_wrapped_prefs_key;
    }
    if (typeof result.recovery_prefs_key_salt === 'string' && result.recovery_prefs_key_salt) {
      verified.recoveryPrefsKeySalt = result.recovery_prefs_key_salt;
    }
    return verified;
  }

  async verifyRecoveryMfa(
    challengeToken: string,
    method: MfaCodeMethod,
    code: string,
  ): Promise<string> {
    const result = await this.call('POST', '/auth/mfa/verify', {
      mfa_challenge_token: challengeToken,
      method,
      code,
    });
    return text(result.recovery_token);
  }

  async verifyRecoveryMfaDetailed(
    challengeToken: string,
    method: MfaCodeMethod,
    code: string,
  ): Promise<Extract<RecoveryVerifyResult, { kind: 'verified' }>> {
    const result = await this.call('POST', '/auth/mfa/verify', {
      mfa_challenge_token: challengeToken,
      method,
      code,
    });
    return this.parseVerifiedRecovery(result);
  }

  async recoveryResetAccount(input: {
    recoveryToken: string;
    newPassword: string;
    publicKey: string;
    wrappedPrivateKey: string;
    keyDerivationSalt: string;
  }): Promise<void> {
    await this.call('POST', '/auth/recovery/reset-account', {
      recovery_token: input.recoveryToken,
      new_password: input.newPassword,
      public_key: input.publicKey,
      wrapped_private_key: input.wrappedPrivateKey,
      key_derivation_salt: input.keyDerivationSalt,
      key_derivation_alg: 'argon2id',
      acknowledge_data_loss: true,
    });
  }

  /** Preserves the existing RSA identity key after recovery-key or TDR v2 unwrap. */
  async recoveryResetPassword(input: {
    recoveryToken: string;
    newPassword: string;
    wrappedPrivateKey: string;
    keyDerivationSalt: string;
  }): Promise<void> {
    await this.call('POST', '/auth/recovery/reset-password', {
      recovery_token: input.recoveryToken,
      new_password: input.newPassword,
      wrapped_private_key: input.wrappedPrivateKey,
      key_derivation_salt: input.keyDerivationSalt,
      key_derivation_alg: 'argon2id',
    });
  }

  /** Stores recovery-wrapped identity + preferences key blobs on the account. */
  async putRecoveryKey(body: {
    recovery_wrapped_private_key: string;
    recovery_key_salt: string;
    recovery_wrapped_prefs_key?: string;
    recovery_prefs_key_salt?: string;
  }): Promise<{ ok: boolean; status: number; stepUpRequired: boolean }> {
    const res = await this.e2eeRawRequest('PUT', '/mfa/recovery-key', body);
    const reply = res.data as {
      message?: unknown;
      delete_rate_limited?: unknown;
      password_required?: unknown;
      mfa_required?: unknown;
    } | null;
    // Both the first store and its byte-for-byte retry return this receipt.
    // A generic 200 (for example, an HTML sign-in page) is not a receipt.
    return {
      ok: res.ok && res.status === 200 && reply?.message === 'Recovery key stored',
      status: res.status,
      stepUpRequired:
        res.status === 403 &&
        reply?.delete_rate_limited !== true &&
        (reply?.password_required === true || reply?.mfa_required === true),
    };
  }

  /** Upgrades a legacy PBKDF2-wrapped identity to Argon2id without resetting keys. */
  async upgradeIdentityKeys(input: {
    publicKey: string;
    wrappedPrivateKey: string;
    keyDerivationSalt: string;
    currentPassword: string;
    mfaCode?: string;
  }): Promise<void> {
    const body: Record<string, unknown> = {
      public_key: input.publicKey,
      wrapped_private_key: input.wrappedPrivateKey,
      key_derivation_salt: input.keyDerivationSalt,
      key_derivation_alg: 'argon2id',
      current_password: input.currentPassword,
    };
    if (input.mfaCode) body.mfa_code = input.mfaCode;
    await this.call('PUT', '/users/me/keys', body);
  }

  private async buildAuthDPoPHeader(
    path: string,
    bindingKeyId: KeyHandle | undefined,
  ): Promise<Record<string, string>> {
    if (!bindingKeyId || !this.sessionBinder) return {};
    return {
      DPoP: await this.sessionBinder.signProof(
        bindingKeyId,
        'POST',
        `${this.base}${path}`,
        null,
        null,
      ),
    };
  }

  async login(email: string, password: string): Promise<LoginResult> {
    const bindingKeyId = await this.ensureBindingKey();
    const extra = await this.buildAuthDPoPHeader('/auth/login', bindingKeyId);
    let result: Record<string, unknown>;
    try {
      result = await this.request(
        'POST',
        '/auth/login',
        { email, password, remember_me: true },
        extra,
      );
    } catch (error) {
      await this.discardPendingBindingKey();
      throw error;
    }
    if (result.mfa_required === true) {
      const methods = Array.isArray(result.methods)
        ? result.methods.filter((m): m is string => typeof m === 'string')
        : [];
      return {
        kind: 'mfa',
        challengeToken: text(result.mfa_challenge_token),
        methods,
      };
    }
    const keys = this.loginKeys(result);
    this.pendingBindingKeyId = null;
    this.adopt(result, undefined, true, bindingKeyId);
    return { kind: 'signed_in', keys };
  }

  /** Asks the server to email a login code for an MFA challenge. */
  async sendMfaEmail(challengeToken: string): Promise<void> {
    await this.call('POST', '/auth/mfa/email/send', {
      mfa_challenge_token: challengeToken,
    });
  }

  async verifyMfa(
    challengeToken: string,
    method: MfaCodeMethod,
    code: string,
  ): Promise<LoginKeys> {
    const bindingKeyId = await this.ensureBindingKey();
    const extra = await this.buildAuthDPoPHeader(
      '/auth/mfa/verify',
      bindingKeyId,
    );
    const result = await this.request(
      'POST',
      '/auth/mfa/verify',
      { mfa_challenge_token: challengeToken, method, code },
      extra,
    );
    const keys = this.loginKeys(result);
    this.pendingBindingKeyId = null;
    this.adopt(result, undefined, true, bindingKeyId);
    return keys;
  }

  async findUserId(username: string): Promise<string> {
    const result = await this.call(
      'GET',
      `/users/search?q=${encodeURIComponent(username)}`,
    );
    const users = Array.isArray(result.users) ? result.users.map(record) : [];
    const hit = users.find(u => u.username === username);
    if (!hit) throw new Error('User not found');
    return text(hit.id);
  }

  /** The current public key and its key_version, which a wrap must be reported against. */
  async publicKey(
    userId: string,
  ): Promise<{ publicKey: string; keyVersion: number }> {
    const result = await this.call(
      'GET',
      `/users/${encodeURIComponent(userId)}/public-key`,
    );
    const keyVersion = result.key_version;
    if (
      typeof keyVersion !== 'number' ||
      !Number.isSafeInteger(keyVersion) ||
      keyVersion < 1
    )
      throw new Error('Invalid API response');
    return { publicKey: text(result.public_key), keyVersion };
  }

  async openDm(userId: string): Promise<string> {
    const result = await this.call('POST', '/dm/conversations', {
      user_id: userId,
    });
    return text(record(result.conversation).id);
  }

  async distributeDmKey(
    conversationId: string,
    wrappedKeys: Record<string, string>,
    wrappedKeyVersions: Record<string, number>,
  ): Promise<void> {
    // The versions let the server refuse a wrap made against a key that rotated meanwhile.
    await this.call(
      'POST',
      `/e2ee/keys/${encodeURIComponent(conversationId)}`,
      {
        wrapped_keys: wrappedKeys,
        wrapped_key_versions: wrappedKeyVersions,
      },
    );
  }

  async dmMessages(
    conversationId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const result = await this.call(
      'GET',
      `/dm/conversations/${encodeURIComponent(conversationId)}/messages`,
    );
    return Array.isArray(result.messages) ? result.messages.map(record) : [];
  }

  /** The caller's wrapped copy of a conversation key: the current one, or a given epoch. */
  async dmKey(
    conversationId: string,
    version?: number,
  ): Promise<{ wrappedKey: string; keyVersion: number }> {
    if (
      version !== undefined &&
      (!Number.isSafeInteger(version) || version < 1)
    ) {
      throw new Error('Invalid key version');
    }
    const query = version === undefined ? '' : `?version=${version}`;
    const key = record(
      (
        await this.call(
          'GET',
          `/e2ee/keys/${encodeURIComponent(conversationId)}${query}`,
        )
      ).key,
    );
    const keyVersion = key.key_version;
    if (!Number.isSafeInteger(keyVersion) || (keyVersion as number) < 1)
      throw new Error('Invalid API response');
    return {
      wrappedKey: text(key.wrapped_key),
      keyVersion: keyVersion as number,
    };
  }

  /** The newest page of a conversation, oldest first, ready to decrypt. */
  async dmHistory(conversationId: string): Promise<DmEncrypted[]> {
    const rows = await this.dmMessages(conversationId);
    return (
      rows
        // Ordinary messages are type 'user' (or untyped, as on desktop); the rest are server-authored.
        .filter(m => (m.type ?? 'user') === 'user')
        .map(m => ({
          id: text(m.id),
          userId: text(m.user_id),
          sender:
            typeof m.display_name === 'string' && m.display_name
              ? m.display_name
              : text(m.username),
          content: text(m.content),
          // Unlabelled (or garbled) rows predate epochs: 0 means the current key, as on desktop.
          keyVersion:
            Number.isSafeInteger(m.key_version) &&
            (m.key_version as number) >= 1
              ? (m.key_version as number)
              : 0,
          createdAt: text(m.created_at),
          attachments: attachments(m.attachments),
        }))
        .reverse()
    );
  }

  /**
   * A KLIPY GIF as an image source, through Concord's proxy so KLIPY never sees the
   * phone. Null when the server has no GIF for the slug (or no KLIPY integration).
   */
  async gif(slug: string): Promise<Gif | null> {
    // Same rule as the server: a slug is interpolated into a credentialed request.
    if (!GIF_SLUG.test(slug)) return null;
    let result: Record<string, unknown>;
    try {
      // The proxy passes KLIPY's own 401 through, which says nothing about our
      // session: rotate ahead of time instead of on a 401.
      await this.fresh();
      result = await this.call(
        'GET',
        `/klipy/gifs/items?slugs=${slug}&format_filter=gif`,
        undefined,
        false,
      );
    } catch (error) {
      // 404: this server runs without KLIPY.
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
    // KLIPY nests the list differently by endpoint; desktop accepts the same shapes.
    const data = result.data as
      | { data?: unknown; result?: unknown }
      | unknown[]
      | undefined;
    const list = Array.isArray(data)
      ? data
      : data?.data ?? data?.result ?? result.result;
    const item = (Array.isArray(list) ? list[0] : undefined) as
      | KlipyItem
      | undefined;
    const file = item?.file;
    const gif =
      file?.hd?.gif ??
      file?.md?.gif ??
      file?.sm?.gif ??
      file?.gif ??
      item?.preview?.gif;
    if (typeof gif?.url !== 'string' || !gif.url.startsWith('https://'))
      return null;
    return {
      uri: `${this.base}/klipy/media?url=${encodeURIComponent(gif.url)}`,
      width: Number.isFinite(gif.width) ? gif.width : undefined,
      height: Number.isFinite(gif.height) ? gif.height : undefined,
    };
  }

  async markDmRead(conversationId: string): Promise<void> {
    await this.call(
      'POST',
      `/dm/conversations/${encodeURIComponent(conversationId)}/read`,
    );
  }

  /** The caller's DM conversations, newest activity first as the server orders them. */
  async conversations(): Promise<DmSummary[]> {
    const me = this.userId;
    const result = await this.call('GET', '/dm/conversations');
    const list = Array.isArray(result.conversations)
      ? result.conversations.map(record)
      : [];
    return list.map(c => {
      const others = (Array.isArray(c.participants) ? c.participants : [])
        .map(record)
        .filter(p => p.user_id !== me)
        .map(p =>
          typeof p.display_name === 'string' && p.display_name
            ? p.display_name
            : text(p.username),
        );
      const last = c.last_message ? record(c.last_message) : null;
      return {
        id: text(c.id),
        title:
          typeof c.name === 'string' && c.name
            ? c.name
            : others.join(', ') || 'Notes to self',
        unreadCount: Number.isSafeInteger(c.unread_count)
          ? (c.unread_count as number)
          : 0,
        lastActivity: text(last ? last.created_at : c.created_at),
      };
    });
  }

  /** Rich DM conversation list for dmStore, preserving key_version and roles. */
  async listDmConversations(): Promise<DMConversation[]> {
    const result = await this.call('GET', '/dm/conversations');
    const list = Array.isArray(result.conversations) ? result.conversations : [];
    return list.map(item => parseDmConversation(item, this.origin));
  }

  async getDmConversation(conversationId: string): Promise<DMConversation> {
    const id = assertUuid(conversationId, 'conversation id');
    const result = await this.call('GET', `/dm/conversations/${id}`);
    return parseDmConversation(result.conversation, this.origin);
  }

  async openDmConversation(userId: string): Promise<DMConversation> {
    const result = await this.call('POST', '/dm/conversations', {
      user_id: assertUuid(userId, 'user id'),
    });
    return parseDmConversation(result.conversation, this.origin);
  }

  async openPersonalThread(): Promise<DMConversation> {
    const result = await this.call('POST', '/dm/conversations/personal');
    return parseDmConversation(result.conversation, this.origin);
  }

  async createGroupDm(
    userIds: string[],
    name?: string,
  ): Promise<DMConversation> {
    const uniqueIds = [...new Set(userIds.filter(Boolean))];
    if (uniqueIds.length < 1 || uniqueIds.length > 9) {
      throw new Error('Group conversations require 1 to 9 other members');
    }
    const trimmedName = name?.trim();
    const body: Record<string, unknown> = { user_ids: uniqueIds };
    if (trimmedName) {
      body.name = trimmedName.slice(0, 100);
    }
    const result = await this.call('POST', '/dm/conversations/group', body);
    return parseDmConversation(result.conversation, this.origin);
  }

  async updateGroupDm(
    conversationId: string,
    name: string | null,
  ): Promise<void> {
    const id = assertUuid(conversationId, 'conversation id');
    const normalized =
      name === null ? null : name.trim().slice(0, 100) || null;
    await this.call('PATCH', `/dm/conversations/${id}`, { name: normalized });
  }

  async addGroupMember(
    conversationId: string,
    userId: string,
  ): Promise<DMConversation> {
    const id = assertUuid(conversationId, 'conversation id');
    const result = await this.call('POST', `/dm/conversations/${id}/members`, {
      user_id: assertUuid(userId, 'user id'),
    });
    return parseDmConversation(result.conversation, this.origin);
  }

  async removeGroupMember(
    conversationId: string,
    userId: string,
  ): Promise<void> {
    const id = assertUuid(conversationId, 'conversation id');
    const memberId = assertUuid(userId, 'user id');
    try {
      await this.call('DELETE', `/dm/conversations/${id}/members/${memberId}`);
    } catch (err) {
      // Only treat 503 as committed if re-reading confirms the member is gone.
      if (err instanceof ApiError && err.status === 503) {
        const committed = await this.confirmMemberRemoved(id, memberId);
        if (committed) {
          return;
        }
      }
      throw err;
    }
  }

  private async confirmMemberRemoved(
    conversationId: string,
    userId: string,
  ): Promise<boolean> {
    try {
      const conv = await this.getDmConversation(conversationId);
      return !conv.participants.some(p => p.userId === userId);
    } catch (err) {
      return (
        err instanceof ApiError &&
        (err.status === 403 || err.status === 404) &&
        userId === this.userId
      );
    }
  }

  async updateGroupMemberRole(
    conversationId: string,
    userId: string,
    role: 'admin' | 'member',
  ): Promise<void> {
    const id = assertUuid(conversationId, 'conversation id');
    const memberId = assertUuid(userId, 'user id');
    await this.call('PATCH', `/dm/conversations/${id}/members/${memberId}`, {
      role,
    });
  }

  async deleteGroupDm(conversationId: string): Promise<void> {
    const id = assertUuid(conversationId, 'conversation id');
    await this.call('DELETE', `/dm/conversations/${id}`);
  }

  async hideDmConversation(conversationId: string): Promise<void> {
    const id = assertUuid(conversationId, 'conversation id');
    await this.call('POST', `/dm/conversations/${id}/hide`);
  }

  async unhideDmConversation(conversationId: string): Promise<void> {
    const id = assertUuid(conversationId, 'conversation id');
    await this.call('DELETE', `/dm/conversations/${id}/hide`);
  }

  async dmIconSource(
    conversationId: string,
  ): Promise<{ uri: string; headers: Record<string, string> } | null> {
    if (!UUID.test(conversationId)) return null;
    await this.fresh();
    return {
      uri: `${this.base}/media/dm-icons/${encodeURIComponent(conversationId)}`,
      headers: await this.headers(),
    };
  }

  async searchUsers(query: string): Promise<UserSearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const result = await this.call(
      'GET',
      `/users/search?q=${encodeURIComponent(trimmed)}`,
    );
    const list = Array.isArray(result.users) ? result.users : [];
    const out: UserSearchHit[] = [];
    for (const raw of list) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        continue;
      }
      const r = raw as Record<string, unknown>;
      const id = optionalString(r.id);
      const username = optionalString(r.username);
      if (!id || !username) continue;
      out.push({
        id,
        username,
        displayName: optionalString(r.display_name),
        avatarUrl: sanitizeProfileImageUrl(
          optionalString(r.avatar_url),
          this.origin,
        ),
      });
    }
    return out;
  }

  async listFriends(): Promise<Friend[]> {
    const result = await this.call('GET', '/friends');
    const list = Array.isArray(result.friends) ? result.friends : [];
    const out: Friend[] = [];
    for (const raw of list) {
      const parsed = parseFriendRow(raw, this.origin);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  async listFriendRequests(): Promise<FriendRequestsSnapshot> {
    const result = await this.call('GET', '/friends/requests');
    const list = Array.isArray(result.requests) ? result.requests : [];
    const incoming: FriendRequest[] = [];
    const outgoing: FriendRequest[] = [];
    for (const raw of list) {
      const parsed = parseFriendRequestRow(raw, this.origin);
      if (!parsed) continue;
      if (parsed.direction === 'sent') outgoing.push(parsed.request);
      else incoming.push(parsed.request);
    }
    return { incoming, outgoing };
  }

  async sendFriendRequest(
    target: { username: string } | { userId: string },
  ): Promise<{ id: string; status: string; createdAt: string }> {
    const body =
      'username' in target
        ? { username: target.username.trim() }
        : { user_id: target.userId };
    const result = await this.call('POST', '/friends/request', body);
    return {
      id: typeof result.id === 'string' ? result.id : '',
      status: typeof result.status === 'string' ? result.status : 'pending',
      createdAt:
        typeof result.created_at === 'string' ? result.created_at : '',
    };
  }

  async respondFriendRequest(
    requestId: string,
    action: 'accept' | 'decline',
  ): Promise<void> {
    const id = assertUuid(requestId, 'friend request id');
    await this.call('PATCH', `/friends/request/${id}`, { action });
  }

  async removeFriend(userId: string): Promise<void> {
    const id = assertUuid(userId, 'user id');
    await this.call('DELETE', `/friends/${id}`);
  }

  async blockUser(userId: string): Promise<void> {
    const id = assertUuid(userId, 'user id');
    await this.call('POST', `/friends/${id}/block`);
  }

  async getMe(): Promise<CurrentUserProfile> {
    const result = await this.call('GET', '/users/me');
    const u = record(result.user);
    return {
      id: text(u.id),
      email: typeof u.email === 'string' ? u.email : '',
      username: text(u.username),
      displayName:
        typeof u.display_name === 'string' && u.display_name
          ? u.display_name
          : undefined,
      bio: typeof u.bio === 'string' && u.bio ? u.bio : undefined,
      avatarUrl: sanitizeProfileImageUrl(
        typeof u.avatar_url === 'string' ? u.avatar_url : undefined,
        this.origin,
      ),
      // Control-plane PublicUser emits header_image_url (not banner_url).
      headerImageUrl: sanitizeProfileImageUrl(
        typeof u.header_image_url === 'string'
          ? u.header_image_url
          : undefined,
        this.origin,
      ),
      colorScheme:
        typeof u.color_scheme === 'string' ? u.color_scheme : undefined,
      emailVerified: u.email_verified === true,
    };
  }

  async listServers(): Promise<ServerWithRole[]> {
    const result = await this.call('GET', '/servers');
    if (!Array.isArray(result.servers)) {
      return [];
    }
    const out: ServerWithRole[] = [];
    for (const raw of result.servers) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        continue;
      }
      const r = raw as Record<string, unknown>;
      if (typeof r.id !== 'string' || typeof r.name !== 'string') {
        continue;
      }
      out.push(r as unknown as ServerWithRole);
    }
    return out;
  }

  async wsTicket(): Promise<string> {
    const ticket = text((await this.call('POST', '/auth/ws-ticket')).ticket);
    if (!/^[A-Za-z0-9._-]+$/.test(ticket) || ticket.length > 4096) {
      throw new Error('Invalid WebSocket ticket');
    }
    return ticket;
  }
}
