/**
 * Control-plane client for the mobile app, carried over from the #663 probe.
 * Holds tokens in memory; key material never passes through here.
 * Not yet covered: WebAuthn MFA. The session store persists what `saved()` returns.
 */

import { INVALID_KEY, type Attester } from '../ConcordAttest';
import {
  type AuthText,
  type KeyHandle,
  nativeErrorCode,
} from '../ConcordCrypto';
import {
  ACCOUNT_AUTH_ENDPOINTS,
  type ApiErrorDetails,
  type BeginPrimaryEmailChangeResponse,
  BeginPrimaryEmailChangeResponseSchema,
  type ConfirmPrimaryEmailChangeResponse,
  ConfirmPrimaryEmailChangeResponseSchema,
  type ContinuationTokenPair,
  extractApiErrorDetails,
  type ForgotPasswordSendCodeResponse,
  ForgotPasswordSendCodeResponseSchema,
  isAccountInRecoveryBody,
  type SecondaryMFACredential,
  type SendSecondaryMFARequest,
  type SendSecondaryMFAResponse,
  SendSecondaryMFAResponseSchema,
} from './accountAuthContracts';
import type {
  ForgotPasswordResetRequestBody,
  PasswordChangeRequestBody,
} from '../e2ee/passwordChange';
import type { KeyFields } from '../e2ee/splitCredential';
import type {
  DMConversation,
  DMLastMessage,
  DMParticipant,
} from '../stores/dmStore';
import type { Friend, FriendRequest } from '../stores/friendStore';
import type { ServerMember } from '../stores/memberStore';
import {
  type CurrentUserProfile,
  sanitizeProfileImageUrl,
} from '../stores/profileStore';
import type { MemberRoleInfo, ServerTag, ServerWithRole } from '../types/server';
import type {
  Channel,
  CustomEmojiReaction,
  ReactionSummary,
  ReactionUser,
} from '../types/chat';
import {
  type DeleteRefusalView,
  toDeleteRefusalView,
} from '../utils/deleteRefusal';
import { parseEffectivePermissions } from '../utils/permissions';
import { utf8ByteLength, utf8DecodeLossy } from '../utils/utf8';
import { confirmed, type RegistrationConsent } from './registration';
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
  const rawLastMessage =
    typeof r.last_message === 'object' &&
    r.last_message !== null &&
    !Array.isArray(r.last_message)
      ? (r.last_message as Record<string, unknown>)
      : null;
  return {
    id: text(r.id),
    isGroup: r.is_group === true,
    isPersonal: r.is_personal === true,
    name: typeof r.name === 'string' && r.name.length > 0 ? r.name : null,
    iconUrl: sanitizeProfileImageUrl(optionalString(r.icon_url), origin),
    createdBy: optionalString(r.created_by),
    participants,
    lastMessage: parseDmLastMessage(r.last_message),
    lastActivity:
      typeof rawLastMessage?.created_at === 'string'
        ? rawLastMessage.created_at
        : undefined,
    lastMessageDeferred: r.last_message_deferred === true,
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

/** True when version `a` ("major.minor.patch") is older than `b`. */
function olderThan(a: string, b: string): boolean {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  const at = left.findIndex((part, i) => part !== right[i]);
  return at >= 0 && left[at] < right[at];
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
  /** The right password of a legacy account: src/e2ee/splitSignIn.ts moves it, then signs in. */
  | { kind: 'upgrade'; offer: unknown }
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
      /** Checked where it is used (src/e2ee/splitCredential.ts). */
      credential?: unknown;
      publicKey?: string;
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
  /** Every name that signs in to this account, and its id. */
  names: string[];
};

/** A stored DM, still encrypted. Server-authored rows (call and expiration events) are left out. */
export type DmEncrypted = {
  id: string;
  userId: string;
  sender: string;
  content: string;
  keyVersion: number;
  createdAt: string;
  editedAt?: string;
  replyToId?: string;
  pinnedAt?: string;
  embedsSuppressed?: boolean;
  attachments: Attachment[];
  reactions?: ReactionSummary[];
  reactionsNextCursor?: string | null;
};

export type DmHistoryPage = {
  messages: DmEncrypted[];
  /** Number of raw server rows returned before filtering server-authored entries. */
  rawCount: number;
  /** ID of the oldest raw server row (newest-first raw page tail), used as the next `before` cursor. */
  oldestRawId?: string;
};

export type ReactionPage = {
  reactions: ReactionSummary[];
  nextCursor: string | null;
};

export type ReactionUsersPage = {
  users: ReactionUser[];
  nextCursor: string | null;
};

export type ToggleReactionResult = {
  action: 'added' | 'removed';
  reaction?: ReactionSummary;
};

/** A GIF's proxied URL and size. Load it through `mediaSource()`: the proxy needs the session. */
export type Gif = { uri: string; width?: number; height?: number };

export type KlipyGifItem = Gif & {
  slug: string;
  title: string;
  /** The rendition that `gif()` returns for this slug. */
  full?: Gif;
};

type KlipyRendition = { url?: unknown; width?: number; height?: number };
type KlipyItem = {
  slug?: unknown;
  title?: unknown;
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

/** Capability flags that are safe to request before an authenticated call. */
export type CollectionCapabilities = {
  collectionPagesV1: boolean;
};

/** A complete DM list together with the ordering contract that produced it. */
export type DmConversationSnapshot = {
  conversations: DMConversation[];
  serverOrdered: boolean;
};

export type DmPagePrompt = { answer: (proceed: boolean) => void };
export class DmRefreshCancelled extends Error {}
export class DmScopeChanged extends Error {}

function parseReactionsField(
  raw: unknown,
): { reactions?: ReactionSummary[] } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) {
    throw new TypeError('Invalid message reactions');
  }
  return { reactions: raw.map(parseReactionSummary) };
}

function parseDmEncryptedRow(m: Record<string, unknown>): DmEncrypted {
  const editedAt = optionalString(m.edited_at);
  const replyToId = optionalString(m.reply_to_id);
  const pinnedAt = optionalString(m.pinned_at);
  return {
    id: text(m.id),
    userId: text(m.user_id),
    sender:
      typeof m.display_name === 'string' && m.display_name
        ? m.display_name
        : text(m.username),
    content: text(m.content),
    // Unlabelled (or garbled) rows predate epochs: 0 means the current key, as on desktop.
    keyVersion:
      Number.isSafeInteger(m.key_version) && (m.key_version as number) >= 1
        ? (m.key_version as number)
        : 0,
    createdAt: text(m.created_at),
    ...(editedAt ? { editedAt } : {}),
    ...(replyToId ? { replyToId } : {}),
    ...(pinnedAt ? { pinnedAt } : {}),
    ...(m.embeds_suppressed === true ? { embedsSuppressed: true } : {}),
    attachments: attachments(m.attachments),
    ...parseReactionsField(m.reactions),
    ...(m.reactions_next_cursor === undefined
      ? {}
      : {
          reactionsNextCursor: parseReactionCursor(m.reactions_next_cursor),
        }),
  };
}

function extractKlipyList(result: Record<string, unknown>): unknown[] {
  // KLIPY nests the list differently by endpoint; desktop accepts the same shapes.
  const data = result.data as
    | { data?: unknown; result?: unknown }
    | unknown[]
    | undefined;
  const list = Array.isArray(data)
    ? data
    : (data?.data ?? data?.result ?? result.result);
  return Array.isArray(list) ? list : [];
}

function parseKlipyGif(raw: unknown, base: string): KlipyGifItem | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const item = raw as KlipyItem;
  const slug = typeof item.slug === 'string' ? item.slug : '';
  if (!GIF_SLUG.test(slug)) return null;
  const file = item.file;
  const gif =
    file?.sm?.gif ??
    file?.md?.gif ??
    file?.hd?.gif ??
    file?.gif ??
    item.preview?.gif;
  if (typeof gif?.url !== 'string' || !gif.url.startsWith('https://')) {
    return null;
  }
  return {
    slug,
    title: typeof item.title === 'string' ? item.title : '',
    full: parseKlipySingleGif(raw, base) ?? undefined,
    uri: `${base}/klipy/media?url=${encodeURIComponent(gif.url)}`,
    width: Number.isFinite(gif.width) ? gif.width : undefined,
    height: Number.isFinite(gif.height) ? gif.height : undefined,
  };
}

function parseKlipySingleGif(raw: unknown, base: string): Gif | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const item = raw as KlipyItem;
  const file = item.file;
  const gif =
    file?.hd?.gif ??
    file?.md?.gif ??
    file?.sm?.gif ??
    file?.gif ??
    item.preview?.gif;
  if (typeof gif?.url !== 'string' || !gif.url.startsWith('https://')) {
    return null;
  }
  return {
    uri: `${base}/klipy/media?url=${encodeURIComponent(gif.url)}`,
    width: Number.isFinite(gif.width) ? gif.width : undefined,
    height: Number.isFinite(gif.height) ? gif.height : undefined,
  };
}

function clampPerPage(perPage: number): number {
  if (!Number.isFinite(perPage)) return 20;
  return Math.max(1, Math.min(50, Math.floor(perPage)));
}

const INVITE_CODE_RE = /^[A-Za-z0-9_-]{4,64}$/;

/** Extracts a validated invite code from a raw code or `https://.../invite/<code>` URL. */
export function extractInviteCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (INVITE_CODE_RE.test(trimmed)) {
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') {
    return null;
  }
  const marker = '/invite/';
  const idx = parsed.pathname.lastIndexOf(marker);
  if (idx === -1) return null;
  const code = parsed.pathname.slice(idx + marker.length).split('/')[0] ?? '';
  return INVITE_CODE_RE.test(code) ? code : null;
}

function parseChannelRow(raw: unknown, fallbackServerId: string): Channel | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.name !== 'string') {
    return null;
  }
  const type = r.type === 'voice' || r.type === 'bulletin' ? r.type : 'text';
  return {
    id: r.id,
    server_id: typeof r.server_id === 'string' ? r.server_id : fallbackServerId,
    name: r.name,
    type,
    position: typeof r.position === 'number' && Number.isFinite(r.position) ? r.position : 0,
    group_id: optionalString(r.group_id) ?? null,
    linked_voice_channel_id: optionalString(r.linked_voice_channel_id) ?? null,
    description: optionalString(r.description),
    created_at: typeof r.created_at === 'string' ? r.created_at : '',
    updated_at: typeof r.updated_at === 'string' ? r.updated_at : '',
  };
}

function parseMemberRoleRow(item: unknown): MemberRoleInfo | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    return null;
  }
  const r = item as Record<string, unknown>;
  const roleId = optionalString(r.role_id) ?? optionalString(r.id);
  const roleName = optionalString(r.role_name) ?? optionalString(r.name);
  if (!roleId || !roleName) {
    return null;
  }
  const roleColor = optionalString(r.role_color) ?? optionalString(r.color);
  const roleEmoji = optionalString(r.role_emoji) ?? optionalString(r.emoji);
  const position =
    typeof r.position === 'number' && Number.isFinite(r.position)
      ? r.position
      : 0;
  return {
    role_id: roleId,
    role_name: roleName,
    ...(roleColor ? { role_color: roleColor } : {}),
    ...(roleEmoji ? { role_emoji: roleEmoji } : {}),
    position,
    ...(typeof r.display_separately === 'boolean'
      ? { display_separately: r.display_separately }
      : {}),
  };
}

function parseMemberRoles(raw: unknown): MemberRoleInfo[] {
  if (!Array.isArray(raw)) return [];
  const roles: MemberRoleInfo[] = [];
  for (const item of raw) {
    const parsed = parseMemberRoleRow(item);
    if (parsed) roles.push(parsed);
  }
  return roles;
}

function parseServerMemberRow(raw: unknown, origin: string): ServerMember | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const r = raw as Record<string, unknown>;
  const userId = optionalString(r.user_id) ?? optionalString(r.id);
  const username = optionalString(r.username);
  if (!userId || !username) return null;
  const statusRaw = r.status;
  const status: ServerMember['status'] =
    statusRaw === 'online' || statusRaw === 'dnd' ? statusRaw : 'offline';
  return {
    userId,
    username,
    displayName: optionalString(r.display_name),
    avatarUrl: sanitizeProfileImageUrl(optionalString(r.avatar_url), origin),
    colorScheme: optionalString(r.color_scheme),
    serverTag: (r.server_tag as ServerTag | null | undefined) ?? undefined,
    status,
    roles: parseMemberRoles(r.roles),
  };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly serverTime?: number,
    readonly retryAfter: string | null = null,
    readonly details?: ApiErrorDetails,
  ) {
    // Status and error code only: response bodies may echo user data.
    const suffix = code ? ` ${code}` : '';
    super(`Concord API ${status}${suffix}`);
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const CREDENTIAL_ROUTE =
  /^\/auth\/(login|register|mfa\/|recovery\/|refresh|logout|credential-)/;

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

type KlipyCategory = { name: string; query: string; uri: string };

function parseKlipyCategory(item: unknown, base: string): KlipyCategory | null {
  if (typeof item !== 'object' || item === null) return null;
  const r = item as Record<string, unknown>;
  const name = optionalString(r.category);
  const query = optionalString(r.query);
  const preview = optionalString(r.preview_url);
  if (!name || !query || !preview?.startsWith('https://')) return null;
  return {
    name,
    query,
    uri: `${base}/klipy/media?url=${encodeURIComponent(preview)}`,
  };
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

function accountNames(user: Record<string, unknown>): string[] {
  return [user.id, user.email, user.username].filter(
    (name): name is string => typeof name === 'string' && name !== '',
  );
}

function parseReactionUser(value: unknown): ReactionUser {
  const reactionUser = record(value);
  return {
    user_id: text(reactionUser.user_id),
    username: text(reactionUser.username),
    display_name: optionalString(reactionUser.display_name),
  };
}

function parseCustomEmoji(value: unknown): CustomEmojiReaction | undefined {
  if (value === undefined) return undefined;
  const custom = record(value);
  if (custom.id !== undefined && typeof custom.id !== 'string')
    throw new Error('Invalid reaction custom emoji');
  if (custom.name !== undefined && typeof custom.name !== 'string')
    throw new Error('Invalid reaction custom emoji');
  if (
    custom.is_animated !== undefined &&
    typeof custom.is_animated !== 'boolean'
  )
    throw new Error('Invalid reaction custom emoji');
  return custom as CustomEmojiReaction;
}

function parseReactionSummary(value: unknown): ReactionSummary {
  const summary = record(value);
  if (
    typeof summary.count !== 'number' ||
    !Number.isSafeInteger(summary.count) ||
    summary.count < 0 ||
    typeof summary.me !== 'boolean'
  ) {
    throw new Error('Invalid reaction summary');
  }
  let users: ReactionUser[] | undefined;
  if (summary.users !== undefined) {
    if (!Array.isArray(summary.users)) {
      throw new TypeError('Invalid reaction users');
    }
    users = summary.users.map(parseReactionUser);
  }
  return {
    emoji: text(summary.emoji),
    count: summary.count,
    me: summary.me,
    users,
    custom_emoji: parseCustomEmoji(summary.custom_emoji),
  };
}

function parseReactionCursor(value: unknown): string | null {
  if (value === null) return null;
  const cursor = text(value);
  if (cursor.trim() !== cursor) throw new TypeError('Invalid reaction cursor');
  return cursor;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Reflect.apply(Object.prototype.hasOwnProperty, value, [key]);
}

const MAX_WS_TICKET_ERROR_BYTES = 65_536;

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

type BoundedStreamReader = {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
};

async function readStreamBounded64K(
  reader: BoundedStreamReader,
): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_WS_TICKET_ERROR_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return utf8DecodeLossy(concatChunks(chunks, total));
}

async function readJsonBounded64K(response: Response): Promise<unknown> {
  try {
    const body = (
      response as unknown as {
        body?: { getReader?: () => BoundedStreamReader } | null;
      }
    ).body;
    if (typeof body?.getReader === 'function') {
      const textBody = await readStreamBounded64K(body.getReader());
      return textBody === null ? null : (JSON.parse(textBody) as unknown);
    }
    if (typeof response.text === 'function') {
      const textBody = await response.text();
      if (utf8ByteLength(textBody) > MAX_WS_TICKET_ERROR_BYTES) return null;
      return JSON.parse(textBody) as unknown;
    }
    if (typeof response.json === 'function') {
      return (await response.json()) as unknown;
    }
    return null;
  } catch {
    return null;
  }
}

function parseJson(
  response: Response,
  invalidMessage: string,
): Promise<unknown> {
  return response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) {
      throw new TypeError(invalidMessage);
    }
    throw error;
  });
}

function parseCollectionCapabilities(value: unknown): CollectionCapabilities {
  const result = record(value);
  const rawFeatures = result.features;
  if (
    rawFeatures !== undefined &&
    (typeof rawFeatures !== 'object' ||
      rawFeatures === null ||
      Array.isArray(rawFeatures))
  ) {
    throw new TypeError('Invalid collection capabilities response');
  }
  const features =
    rawFeatures === undefined ? {} : (rawFeatures as Record<string, unknown>);
  const flag = features.collectionPagesV1;
  if (flag !== undefined && typeof flag !== 'boolean') {
    throw new TypeError('Invalid collection capabilities response');
  }
  return { collectionPagesV1: flag === true };
}

function capabilityResponse(
  response: Response,
  parsed: unknown,
): CollectionCapabilities {
  if (!response.ok) {
    const body = parsed as { code?: unknown } | null;
    throw new ApiError(
      response.status,
      typeof body?.code === 'string' ? body.code : undefined,
    );
  }
  return parseCollectionCapabilities(parsed);
}

function attachAbortSignal(
  signal: AbortSignal | undefined,
  abort: AbortController,
): () => void {
  if (!signal) return () => {};
  const onAbort = () => abort.abort();
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return () => signal.removeEventListener('abort', onAbort);
}

class InvalidContinuationPageError extends Error {}

type DmConversationPage = {
  conversations: unknown[];
  nextCursor: string | null;
};

function collectionRetryDelayMs(retryAfter: string | null): number {
  const defaultDelayMs = 1_000;
  if (retryAfter === null) return defaultDelayMs;
  const numericDelay = Number(retryAfter);
  if (Number.isFinite(numericDelay) && numericDelay >= 0) {
    return Math.ceil(numericDelay * 1_000);
  }
  const parsedDate = Date.parse(retryAfter);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return defaultDelayMs;
}

function collectionPageQuery(cursor: string | null): string {
  return cursor === null
    ? '?page=v1'
    : `?page=v1&cursor=${encodeURIComponent(cursor)}`;
}

function parseOpaqueCursor(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim() !== value
  ) {
    throw new TypeError(`Invalid ${label} cursor`);
  }
  return value;
}

// Four default pages cover the measured 151-row walk. The server can
// shorten a page for bytes, so charge pages even when they contain few rows.
const DM_PAGE_BURST = 4;
const DM_PAGE_MAX_ITEMS = 100;
const DM_PAGE_MAX_BYTES = 256 * 1024;

function parseDmConversationPage(
  result: Record<string, unknown>,
): DmConversationPage {
  if (
    !Array.isArray(result.conversations) ||
    !hasOwn(result, 'next_cursor') ||
    result.conversations.length > DM_PAGE_MAX_ITEMS ||
    (result.conversations.length === 0 && result.next_cursor !== null) ||
    utf8ByteLength(JSON.stringify(result)) > DM_PAGE_MAX_BYTES
  ) {
    throw new TypeError('Invalid DM conversations page');
  }
  return {
    conversations: result.conversations,
    nextCursor: parseOpaqueCursor(result.next_cursor, 'DM conversations'),
  };
}

function isInvalidPage(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 400 &&
    error.code === 'invalid_page'
  );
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
    ((accessToken: string, authGeneration: number) => void) | null = null;
  /** Called when any endpoint returns HTTP 403 account_in_recovery. */
  onAccountInRecovery:
    ((apiBase: string, portalUrl: string | null) => void) | null = null;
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
  private collectionRequestGeneration = 0;
  private showDmPagePrompt?: (prompt: DmPagePrompt | null) => void;
  private cancelDmPagePrompt?: () => void;
  private collectionCapabilities: {
    authGeneration: number;
    requestGeneration: number;
    value: CollectionCapabilities;
  } | null = null;
  private contentReportingCapability: {
    authGeneration: number;
    supported: boolean;
  } | null = null;
  private collectionCapabilitiesRequest: {
    authGeneration: number;
    requestGeneration: number;
    promise: Promise<CollectionCapabilities>;
  } | null = null;
  private dmConversationSnapshot: {
    authGeneration: number;
    requestGeneration: number;
    promise: Promise<DmConversationSnapshot>;
  } | null = null;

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

  /** Reconnects and account changes retire in-flight collection reads. */
  get collectionGeneration(): number {
    return this.collectionRequestGeneration;
  }

  private advanceAuthGeneration(): void {
    this._authGeneration += 1;
    this.invalidateCollectionCapabilities();
  }

  /**
   * Forget in-memory collection negotiation after a reconnect. The capability
   * endpoint is public, so this never changes or clears the current session.
   */
  invalidateCollectionCapabilities(): void {
    this.collectionRequestGeneration += 1;
    this.cancelDmPagePrompt?.();
    this.collectionCapabilities = null;
    this.collectionCapabilitiesRequest = null;
    this.dmConversationSnapshot = null;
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
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const retry: RequestRetryState = { refreshed: false, attested: false };
    for (;;) {
      try {
        return await this.request(method, path, body, {}, signal);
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
      const parsed =
        path === '/auth/ws-ticket' && response.status === 403
          ? await readJsonBounded64K(response)
          : await response.json().catch((error: unknown) => {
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

  private maybeTriggerAccountInRecovery(
    status: number,
    body: unknown,
  ): ApiErrorDetails | undefined {
    const details = extractApiErrorDetails(body);
    if (status === 403 && isAccountInRecoveryBody(body)) {
      this.onAccountInRecovery?.(this.base, details?.portal_url ?? null);
    }
    return details;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const { response, parsed } = await this.fetchRawWithTimeout(
      method,
      path,
      body,
      signal,
      extraHeaders,
    );
    if (!response.ok) {
      const errBody = parsed as {
        code?: unknown;
        error?: unknown;
        error_code?: unknown;
        server_time?: unknown;
      } | null;
      // Some auth refusals, service invites among them, use `error_code`.
      const rawCode = errBody?.code ?? errBody?.error_code;
      let code = typeof rawCode === 'string' ? rawCode : undefined;
      // This refresh refusal puts its code in `error`, which is otherwise free text.
      if (errBody?.error === 'mfa_upgrade_required') code ??= errBody.error;
      const serverTime =
        typeof errBody?.server_time === 'number' &&
        Number.isSafeInteger(errBody.server_time)
          ? errBody.server_time
          : undefined;
      const details = this.maybeTriggerAccountInRecovery(
        response.status,
        parsed,
      );
      throw new ApiError(
        response.status,
        code,
        serverTime,
        response.headers?.get?.('Retry-After') ?? null,
        details,
      );
    }
    return record(parsed);
  }

  private async publicCapabilitiesRequest(
    signal?: AbortSignal,
  ): Promise<CollectionCapabilities> {
    const authGeneration = this._authGeneration;
    const abort = new AbortController();
    const detachAbort = attachAbortSignal(signal, abort);
    const timer = setTimeout(() => abort.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchImpl(
        `${this.base}/server/capabilities`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          credentials: 'omit',
          signal: abort.signal,
        },
      );
      // Old servers can return an empty or HTML 404.
      if (response.status === 404) {
        if (this._authGeneration === authGeneration) {
          this.contentReportingCapability = {
            authGeneration,
            supported: false,
          };
        }
        return { collectionPagesV1: false };
      }
      const parsed = await parseJson(
        response,
        'Invalid collection capabilities response',
      );
      const capabilities = capabilityResponse(response, parsed);
      const rawFeatures = (parsed as { features?: Record<string, unknown> })
        ?.features;
      if (this._authGeneration === authGeneration) {
        this.contentReportingCapability = {
          authGeneration,
          supported: rawFeatures?.contentReportingSupported === true,
        };
      }
      return capabilities;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (this._authGeneration === authGeneration) {
        this.contentReportingCapability = {
          authGeneration,
          supported: false,
        };
      }
      if (abort.signal.aborted) {
        throw new Error('Concord API request timed out');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      detachAbort();
    }
  }

  /**
   * Reads the public, same-origin collection capability without machine,
   * session, bearer, attestation, or client identity headers.
   */
  async getCollectionCapabilities(
    signal?: AbortSignal,
  ): Promise<CollectionCapabilities> {
    const authGeneration = this._authGeneration;
    const requestGeneration = this.collectionRequestGeneration;
    const cached = this.collectionCapabilities;
    if (
      cached?.authGeneration === authGeneration &&
      cached.requestGeneration === requestGeneration
    ) {
      return cached.value;
    }
    if (signal) {
      const value = await this.publicCapabilitiesRequest(signal);
      if (
        this._authGeneration !== authGeneration ||
        this.collectionRequestGeneration !== requestGeneration
      ) {
        throw new Error('Collection capability scope changed');
      }
      this.collectionCapabilities = {
        authGeneration,
        requestGeneration,
        value,
      };
      return value;
    }
    const pending = this.collectionCapabilitiesRequest;
    if (
      pending?.authGeneration === authGeneration &&
      pending.requestGeneration === requestGeneration
    ) {
      return pending.promise;
    }
    const promise = this.publicCapabilitiesRequest()
      .then(value => {
        if (
          this._authGeneration !== authGeneration ||
          this.collectionRequestGeneration !== requestGeneration
        ) {
          throw new Error('Collection capability scope changed');
        }
        this.collectionCapabilities = {
          authGeneration,
          requestGeneration,
          value,
        };
        return value;
      })
      .finally(() => {
        if (this.collectionCapabilitiesRequest?.promise === promise) {
          this.collectionCapabilitiesRequest = null;
        }
      });
    this.collectionCapabilitiesRequest = {
      authGeneration,
      requestGeneration,
      promise,
    };
    return promise;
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
      this.maybeTriggerAccountInRecovery(response.status, parsed);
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
      await this.recoverRequest(
        new ApiError(response.status, code),
        path,
        refreshOn401,
        retry,
      );
    }
  }

  /**
   * Returns true only when `/server/capabilities` explicitly advertised
   * `features.contentReportingSupported === true` for the current auth generation.
   */
  isContentReportingSupported(): boolean {
    return (
      this.contentReportingCapability?.authGeneration === this._authGeneration &&
      this.contentReportingCapability.supported === true
    );
  }

  /**
   * Fetches `/server/capabilities` (coalesced with collection discovery) and
   * returns whether `features.contentReportingSupported === true`. Fails closed
   * to `false` on HTTP error, malformed response, or network failure.
   */
  async refreshReportingCapability(signal?: AbortSignal): Promise<boolean> {
    try {
      await this.getCollectionCapabilities(signal);
      return this.isContentReportingSupported();
    } catch {
      return false;
    }
  }

  private async sendMultipartOnce(
    path: string,
    formData: FormData,
    signal?: AbortSignal,
  ): Promise<{ response: Response; parsed: unknown }> {
    const headers = await this.headers({ Accept: 'application/json' });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.requestTimeoutMs);
    const detachAbort = attachAbortSignal(signal, abort);
    try {
      const response = await this.fetchImpl(`${this.base}${path}`, {
        method: 'POST',
        headers,
        body: formData,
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
      if (abort.signal.aborted) {
        throw new Error('Concord API request timed out');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      detachAbort();
    }
  }

  /**
   * Authenticated multipart/form-data request helper (e.g. screenshot uploads)
   * with single 401 refresh and attestation retry. Leaves `Content-Type` unset
   * so fetch/React Native emits the multipart boundary.
   */
  async e2eeRawMultipartRequest(
    path: string,
    formData: FormData,
    options?: { signal?: AbortSignal },
  ): Promise<RawApiResponse> {
    const retry: RequestRetryState = { refreshed: false, attested: false };
    for (;;) {
      const { response, parsed } = await this.sendMultipartOnce(
        path,
        formData,
        options?.signal,
      );
      if (response.ok) {
        return {
          status: response.status,
          ok: true,
          retryAfter: response.headers.get('Retry-After'),
          data: parsed,
        };
      }
      this.maybeTriggerAccountInRecovery(response.status, parsed);
      const errBody = parsed as { code?: unknown } | null;
      const code = typeof errBody?.code === 'string' ? errBody.code : undefined;
      const canRecover =
        this.session !== null &&
        !CREDENTIAL_ROUTE.test(path) &&
        ((response.status === 401 && !retry.refreshed) ||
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
      await this.recoverRequest(
        new ApiError(response.status, code),
        path,
        true,
        retry,
      );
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
      this.advanceAuthGeneration();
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

  /** Atomically swaps in-memory access and refresh tokens from a continuation pair. */
  adoptContinuationTokens(pair: ContinuationTokenPair): void {
    if (!this.session) {
      throw new Error('Not signed in');
    }
    this.session = {
      ...this.session,
      accessToken: pair.access_token,
      refreshToken: pair.refresh_token,
      expiresAt:
        typeof pair.expires_in === 'number' && pair.expires_in > 0
          ? Date.now() + pair.expires_in * 1000
          : this.session.expiresAt,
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

  private static readonly PROTECTED_IDENTITY_MEDIA_PATH =
    /^\/api\/v1\/media\/(?:avatars|banners|server-icons|server-banners|dm-icons)\/[0-9a-fA-F-]{36}$/;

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

  /** True when `uri` targets one of this server's authenticated identity media routes. */
  isProtectedIdentityMediaUrl(uri: string): boolean {
    if (!uri.startsWith(`${this.origin}/`)) {
      return false;
    }
    const rest = uri.slice(this.origin.length);
    if (rest.includes('?') || rest.includes('#')) {
      return false;
    }
    return ConcordApi.PROTECTED_IDENTITY_MEDIA_PATH.test(rest);
  }

  /**
   * Returns an `<Image source>` for identity media, attaching session headers
   * ONLY for this server's protected `/api/v1/media/*` routes.
   */
  async identityMediaSource(
    uri: string,
  ): Promise<{ uri: string; headers?: Record<string, string> }> {
    if (!this.isProtectedIdentityMediaUrl(uri)) {
      return { uri };
    }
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
    this.advanceAuthGeneration();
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
    this.advanceAuthGeneration();
    this.session = null;
    if (current.bindingKeyId && this.sessionBinder) {
      this.sessionBinder.deleteKey(current.bindingKeyId).catch(() => {});
    }
    this.onExpired?.();
  }

  /**
   * Synchronously clears local session tokens, retires reconnects, advances the
   * auth generation so in-flight refreshes discard their results, and drops any
   * in-memory session-binding key reference.
   */
  invalidateLocalSession(): void {
    const sessionBindingKeyId = this.session?.bindingKeyId;
    const pendingKeyId = this.pendingBindingKeyId;
    this.advanceAuthGeneration();
    this.refreshing = null;
    this.attesting = null;
    this.session = null;
    this.attestation = null;
    this.pendingBindingKeyId = null;
    this.wsReconnect.retire();
    if (this.sessionBinder) {
      if (sessionBindingKeyId) {
        this.sessionBinder.deleteKey(sessionBindingKeyId).catch(() => {});
      }
      if (pendingKeyId && pendingKeyId !== sessionBindingKeyId) {
        this.sessionBinder.deleteKey(pendingKeyId).catch(() => {});
      }
    }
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
      this.advanceAuthGeneration();
      this.session = null;
      this.attestation = null;
      if (session.bindingKeyId && this.sessionBinder) {
        await this.sessionBinder
          .deleteKey(session.bindingKeyId)
          .catch(() => {});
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
      names: accountNames(record(result.user)),
    };
  }

  /**
   * The password settings of a sign-in name, unchecked. `null` when the server is too old to
   * have them. Never sends anything that depends on the password.
   */
  async credentialSettings(
    name: Readonly<Record<string, string>>,
  ): Promise<unknown> {
    await this.requireSupportedVersion();
    try {
      return await this.request('POST', '/auth/credential-settings', name);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** The same submission may go out again: the server answers a repeat like the first. */
  submitCredentialUpgrade(
    submission: Readonly<Record<string, unknown>>,
  ): Promise<RawApiResponse> {
    return this.e2eeRawRequest('POST', '/auth/credential-upgrade', submission);
  }

  async register(
    input: RegistrationConsent & {
      email: string;
      username: string;
      auth: AuthText;
      /** Proves that a sign-up which replaces a waiting one comes from the same person. */
      pendingAuth: AuthText;
      publicKey: string;
      keyFields: KeyFields;
      serviceInviteCode?: string;
    },
  ): Promise<string> {
    if (!confirmed(input))
      throw new Error('Registration requires age and policy confirmation.');
    const result = await this.call('POST', '/auth/register', {
      email: input.email,
      username: input.username,
      password: input.auth,
      pending_auth: input.pendingAuth,
      age_confirmation: input.ageConfirmed,
      terms_accepted: input.termsAccepted,
      privacy_accepted: input.privacyAccepted,
      public_key: input.publicKey,
      ...input.keyFields,
      // JSON.stringify drops this when no code was entered.
      service_invite_code: input.serviceInviteCode,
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

  async abandonRegistration(pendingId: string): Promise<void> {
    await this.call(
      'DELETE',
      `/auth/register/${encodeURIComponent(pendingId)}`,
    );
  }

  async recoveryBegin(
    email: string,
    format: 'code' | 'token' = 'token',
  ): Promise<{ format: 'code' | 'token' }> {
    await this.requireSupportedVersion();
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
    if (typeof result.recovery_wrapped_private_key === 'string' && result.recovery_wrapped_private_key) { // pragma: allowlist secret — type check only
      verified.recoveryWrappedPrivateKey = result.recovery_wrapped_private_key;
    }
    if (
      typeof result.recovery_key_salt === 'string' &&
      result.recovery_key_salt
    ) {
      verified.recoveryKeySalt = result.recovery_key_salt;
    }
    if (
      typeof result.recovery_wrapped_prefs_key === 'string' &&
      result.recovery_wrapped_prefs_key
    ) {
      verified.recoveryWrappedPrefsKey = result.recovery_wrapped_prefs_key;
    }
    if (
      typeof result.recovery_prefs_key_salt === 'string' &&
      result.recovery_prefs_key_salt
    ) {
      verified.recoveryPrefsKeySalt = result.recovery_prefs_key_salt;
    }
    if (result.credential !== undefined) verified.credential = result.credential;
    if (typeof result.public_key === 'string' && result.public_key)
      verified.publicKey = result.public_key;
    return verified;
  }

  async verifyRecoveryMfa(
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

  /** `fields` come from `recoveredAccountFields`: the new credential and a new account key. */
  async recoveryResetAccount(
    recoveryToken: string,
    fields: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.call('POST', '/auth/recovery/reset-account', {
      recovery_token: recoveryToken,
      ...fields,
      acknowledge_data_loss: true,
    });
  }

  /** Preserves the existing RSA identity key after recovery-key or TDR v2 unwrap. */
  async recoveryResetPassword(
    recoveryToken: string,
    fields: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    await this.call('POST', '/auth/recovery/reset-password', {
      recovery_token: recoveryToken,
      ...fields,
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

  /**
   * Asks the server for this platform's minimum version at the start of every flow that
   * uses a password, and refuses when the app is older. The server's own check covers only
   * signed-in routes. Refuses too when the server gives no usable answer. An
   * answer without this platform's minimum comes from an older server.
   */
  private async requireSupportedVersion(): Promise<void> {
    const config = await this.request('GET', '/client/config');
    if (typeof config.minVersion !== 'string')
      throw new Error('Invalid client config response');
    const minimum =
      this.clientNow?.platform === 'ios'
        ? config.minVersionIos
        : config.minVersionAndroid;
    if (minimum === undefined || minimum === '') return;
    if (typeof minimum !== 'string' || !/^\d+\.\d+\.\d+$/.test(minimum))
      throw new Error('Invalid client config response');
    if (this.clientNow && olderThan(this.clientNow.version, minimum))
      throw new ApiError(403, 'CLIENT_VERSION_TOO_OLD');
  }

  /** `fields` come from `signInFields`: the name and the proofs, never the password. */
  async login(fields: Readonly<Record<string, string>>): Promise<LoginResult> {
    const bindingKeyId = await this.ensureBindingKey();
    const extra = await this.buildAuthDPoPHeader('/auth/login', bindingKeyId);
    let result: Record<string, unknown>;
    try {
      result = await this.request(
        'POST',
        '/auth/login',
        { ...fields, remember_me: true },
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
    return this.completeSignIn(result, bindingKeyId);
  }

  /** A session, or the upgrade that a legacy account needs before it can have one. */
  private completeSignIn(
    result: Record<string, unknown>,
    bindingKeyId: KeyHandle | undefined,
  ): Exclude<LoginResult, { kind: 'mfa' }> {
    if (result.credential_upgrade !== undefined)
      return { kind: 'upgrade', offer: result.credential_upgrade };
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
  ): Promise<Exclude<LoginResult, { kind: 'mfa' }>> {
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
    return this.completeSignIn(result, bindingKeyId);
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
    options?: { before?: string; limit?: number },
  ): Promise<Array<Record<string, unknown>>> {
    const capabilities = await this.getCollectionCapabilities();
    const params: string[] = [];
    if (capabilities.collectionPagesV1) {
      params.push('reaction_summary=v1');
    }
    if (options?.before) {
      params.push(`before=${encodeURIComponent(options.before)}`);
    }
    if (
      options?.limit !== undefined &&
      Number.isSafeInteger(options.limit) &&
      options.limit > 0
    ) {
      params.push(`limit=${options.limit}`);
    }
    const query = params.length > 0 ? `?${params.join('&')}` : '';
    const result = await this.call(
      'GET',
      '/dm/conversations/' +
        encodeURIComponent(conversationId) +
        '/messages' +
        query,
    );
    return Array.isArray(result.messages) ? result.messages.map(record) : [];
  }

  /** Reads a bounded page of distinct reaction symbols for a message. */
  async getMessageReactionPage(
    messageId: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<ReactionPage> {
    assertUuid(messageId, 'message id');
    const query =
      cursor === undefined
        ? '?page=v1'
        : '?page=v1&cursor=' + encodeURIComponent(cursor);
    const result = await this.readCollectionPage(
      '/messages/' + encodeURIComponent(messageId) + '/reactions' + query,
      signal,
      this._authGeneration,
      this.collectionRequestGeneration,
    );
    if (!Array.isArray(result.reactions) || !hasOwn(result, 'next_cursor')) {
      throw new Error('Invalid reaction page');
    }
    return {
      reactions: result.reactions.map(parseReactionSummary),
      nextCursor: parseReactionCursor(result.next_cursor),
    };
  }

  /** Reads one bounded page of people for exactly one selected reaction symbol. */
  async getMessageReactionUsers(
    messageId: string,
    emoji: string,
    cursor?: string,
    signal?: AbortSignal,
  ): Promise<ReactionUsersPage> {
    assertUuid(messageId, 'message id');
    if (!emoji) throw new Error('Invalid reaction emoji');
    let query = '?page=v1&view=users&emoji=' + encodeURIComponent(emoji);
    if (cursor !== undefined) query += '&cursor=' + encodeURIComponent(cursor);
    const result = await this.readCollectionPage(
      '/messages/' + encodeURIComponent(messageId) + '/reactions' + query,
      signal,
      this._authGeneration,
      this.collectionRequestGeneration,
    );
    if (!Array.isArray(result.users) || !hasOwn(result, 'next_cursor')) {
      throw new Error('Invalid reaction users page');
    }
    return {
      users: result.users.map(parseReactionUser),
      nextCursor: parseReactionCursor(result.next_cursor),
    };
  }

  /** Adds or removes one exact reaction symbol; callers serialize repeat taps. */
  async toggleMessageReaction(
    messageId: string,
    emoji: string,
  ): Promise<ToggleReactionResult> {
    assertUuid(messageId, 'message id');
    if (!emoji) throw new Error('Invalid reaction emoji');
    const result = await this.call(
      'PUT',
      '/messages/' +
        encodeURIComponent(messageId) +
        '/reactions?reaction_summary=v1',
      { emoji },
    );
    if (result.action !== 'added' && result.action !== 'removed')
      throw new Error('Invalid reaction mutation response');
    if (result.reaction === null || result.reaction === undefined) {
      return { action: result.action };
    }
    return {
      action: result.action,
      reaction: parseReactionSummary(result.reaction),
    };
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

  /** A page of a conversation (newest by default, or older than `options.before`), oldest first, plus raw pagination metadata. */
  async dmHistoryPage(
    conversationId: string,
    options?: { before?: string; limit?: number },
  ): Promise<DmHistoryPage> {
    const rows = await this.dmMessages(conversationId, options);
    const rawCount = rows.length;
    const oldestRawId =
      rawCount > 0 ? optionalString(rows[rawCount - 1]?.id) : undefined;
    const messages = rows
      // Ordinary messages are type 'user' (or untyped, as on desktop); the rest are server-authored.
      .filter(m => (m.type ?? 'user') === 'user')
      .map(m => parseDmEncryptedRow(m))
      .reverse();
    return { messages, rawCount, oldestRawId };
  }

  /** A page of a conversation (newest by default, or older than `options.before`), oldest first, ready to decrypt. */
  async dmHistory(
    conversationId: string,
    options?: { before?: string; limit?: number },
  ): Promise<DmEncrypted[]> {
    return (await this.dmHistoryPage(conversationId, options)).messages;
  }

  async editDmMessage(
    conversationId: string,
    messageId: string,
    ciphertext: string,
    keyVersion: number,
  ): Promise<{ editedAt?: string }> {
    const cid = assertUuid(conversationId, 'conversation id');
    const mid = assertUuid(messageId, 'message id');
    const result = await this.call(
      'PATCH',
      `/dm/conversations/${cid}/messages/${mid}`,
      { content: ciphertext, key_version: keyVersion },
    );
    const msg =
      typeof result.message === 'object' &&
      result.message !== null &&
      !Array.isArray(result.message)
        ? (result.message as Record<string, unknown>)
        : result;
    return { editedAt: optionalString(msg.edited_at) };
  }

  /**
   * Deletes a DM message and classifies non-2xx refusals inside the API layer
   * so raw error bodies never leak into `ApiError` or logs.
   */
  async deleteDmMessageResult(
    conversationId: string,
    messageId: string,
    stepUp?: { mfaCode?: string; stepUpToken?: string },
  ): Promise<{ ok: true } | { ok: false; refusal: DeleteRefusalView }> {
    const cid = assertUuid(conversationId, 'conversation id');
    const mid = assertUuid(messageId, 'message id');
    let body: Record<string, string> | undefined;
    if (stepUp?.stepUpToken) {
      body = { step_up_token: stepUp.stepUpToken };
    } else if (stepUp?.mfaCode) {
      body = { mfa_code: stepUp.mfaCode };
    }
    const res = await this.e2eeRawRequest(
      'DELETE',
      `/dm/conversations/${cid}/messages/${mid}`,
      body,
    );
    if (res.ok || res.status === 404) {
      return { ok: true };
    }
    return {
      ok: false,
      refusal: toDeleteRefusalView(res.status, res.data, res.retryAfter),
    };
  }

  async deleteDmMessage(
    conversationId: string,
    messageId: string,
    stepUp?: { mfaCode?: string; stepUpToken?: string },
  ): Promise<void> {
    const cid = assertUuid(conversationId, 'conversation id');
    const mid = assertUuid(messageId, 'message id');
    let body: Record<string, string> | undefined;
    if (stepUp?.stepUpToken) {
      body = { step_up_token: stepUp.stepUpToken };
    } else if (stepUp?.mfaCode) {
      body = { mfa_code: stepUp.mfaCode };
    }
    await this.call('DELETE', `/dm/conversations/${cid}/messages/${mid}`, body);
  }

  async pinMessage(
    messageId: string,
  ): Promise<{ messageId: string; pinnedAt: string }> {
    const mid = assertUuid(messageId, 'message id');
    const result = await this.call('POST', `/messages/${mid}/pin`);
    return {
      messageId: optionalString(result.message_id) ?? mid,
      pinnedAt:
        optionalString(result.pinned_at) ?? new Date().toISOString(),
    };
  }

  async unpinMessage(messageId: string): Promise<void> {
    const mid = assertUuid(messageId, 'message id');
    await this.call('DELETE', `/messages/${mid}/pin`);
  }

  async listPins(channelOrConversationId: string): Promise<DmEncrypted[]> {
    const id = assertUuid(channelOrConversationId, 'conversation id');
    let result: Record<string, unknown>;
    try {
      result = await this.call('GET', `/channels/${id}/pins`);
    } catch (error) {
      // Backend returns 404 for DMs before the first pin is created.
      if (error instanceof ApiError && error.status === 404) {
        return [];
      }
      throw error;
    }
    const raw = Array.isArray(result.pinned_messages)
      ? result.pinned_messages
      : [];
    return raw
      .filter(
        (m): m is Record<string, unknown> =>
          typeof m === 'object' && m !== null && !Array.isArray(m),
      )
      .filter(m => (m.type ?? 'user') === 'user')
      .map(m => parseDmEncryptedRow(m));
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
    const list = extractKlipyList(result);
    return parseKlipySingleGif(list[0], this.base);
  }

  async trendingGifs(perPage = 20): Promise<KlipyGifItem[]> {
    const limit = clampPerPage(perPage);
    let result: Record<string, unknown>;
    try {
      await this.fresh();
      result = await this.call(
        'GET',
        `/klipy/gifs/trending?per_page=${limit}&format_filter=gif`,
        undefined,
        false,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return [];
      throw error;
    }
    return extractKlipyList(result)
      .map(item => parseKlipyGif(item, this.base))
      .filter((g): g is KlipyGifItem => g !== null);
  }

  async searchGifs(query: string, perPage = 20): Promise<KlipyGifItem[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const limit = clampPerPage(perPage);
    let result: Record<string, unknown>;
    try {
      await this.fresh();
      result = await this.call(
        'GET',
        `/klipy/gifs/search?q=${encodeURIComponent(trimmed)}&per_page=${limit}&format_filter=gif`,
        undefined,
        false,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return [];
      throw error;
    }
    return extractKlipyList(result)
      .map(item => parseKlipyGif(item, this.base))
      .filter((g): g is KlipyGifItem => g !== null);
  }

  async gifCategories(): Promise<KlipyCategory[]> {
    let result: Record<string, unknown>;
    try {
      await this.fresh();
      result = await this.call('GET', '/klipy/gifs/categories', undefined, false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return [];
      throw error;
    }
    const data = result.data as { categories?: unknown } | undefined;
    const raw = Array.isArray(data?.categories) ? data.categories : [];
    return raw
      .map(item => parseKlipyCategory(item, this.base))
      .filter((c): c is KlipyCategory => c !== null);
  }

  /**
   * The lasting ID that KLIPY personalizes with. Null unless the user's privacy settings share
   * it, as on Desktop. Without it there is no Recent tab and shares are unattributed.
   */
  async klipyCustomerId(): Promise<string | null> {
    try {
      const { privacy } = await this.call('GET', '/users/me/privacy');
      if (record(privacy).share_personalization_with_gif_provider !== true) {
        return null;
      }
      await this.fresh();
      const result = await this.call(
        'POST',
        '/klipy/customer-id',
        undefined,
        false,
      );
      const id =
        typeof result.customer_id === 'string' ? result.customer_id : '';
      return GIF_SLUG.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  async recentGifs(customerId: string, perPage = 20): Promise<KlipyGifItem[]> {
    if (!GIF_SLUG.test(customerId)) return [];
    const limit = clampPerPage(perPage);
    let result: Record<string, unknown>;
    try {
      await this.fresh();
      result = await this.call(
        'GET',
        `/klipy/gifs/recent/${encodeURIComponent(customerId)}?page=1&per_page=${limit}&format_filter=gif`,
        undefined,
        false,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return [];
      throw error;
    }
    return extractKlipyList(result)
      .map(item => parseKlipyGif(item, this.base))
      .filter((g): g is KlipyGifItem => g !== null);
  }

  /** Fire-and-forget KLIPY share trigger; never throws. */
  async notifyGifShared(
    slug: string,
    opts?: { q?: string; customerId?: string | null },
  ): Promise<void> {
    if (!GIF_SLUG.test(slug)) return;
    try {
      await this.fresh();
      const parts: string[] = [];
      if (opts?.customerId && GIF_SLUG.test(opts.customerId)) {
        parts.push(`customer_id=${encodeURIComponent(opts.customerId)}`);
      }
      if (opts?.q?.trim()) {
        parts.push(`q=${encodeURIComponent(opts.q.trim())}`);
      }
      const qs = parts.length > 0 ? `?${parts.join('&')}` : '';
      await this.call('POST', `/klipy/gifs/share/${slug}${qs}`, undefined, false);
    } catch {
      // Best-effort share analytics trigger.
    }
  }

  async markDmRead(conversationId: string): Promise<void> {
    await this.call(
      'POST',
      `/dm/conversations/${encodeURIComponent(conversationId)}/read`,
    );
  }

  private assertCollectionScope(
    authGeneration: number,
    requestGeneration: number,
  ): void {
    if (
      this._authGeneration !== authGeneration ||
      this.collectionRequestGeneration !== requestGeneration
    ) {
      throw new DmScopeChanged('DM conversation scope changed');
    }
  }

  private async waitForCollectionRetry(
    retryAfter: string | null,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const delayMs = collectionRetryDelayMs(retryAfter);
    if (delayMs > 60_000) throw new Error('Please retry later.');
    if (signal?.aborted) throw new Error('Collection request cancelled');
    if (delayMs === 0) return;
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(new Error('DM conversation request cancelled'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async readCollectionPage(
    path: string,
    signal: AbortSignal | undefined,
    authGeneration: number,
    requestGeneration: number,
  ): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt <= 1; attempt += 1) {
      try {
        const result = await this.call('GET', path, undefined, true, signal);
        this.assertCollectionScope(authGeneration, requestGeneration);
        return result;
      } catch (error) {
        const canRetry =
          !(error instanceof ApiError) ||
          error.status === 429 ||
          error.status >= 500;
        this.assertCollectionScope(authGeneration, requestGeneration);
        if (signal?.aborted || !canRetry || attempt === 1) throw error;
        await this.waitForCollectionRetry(
          error instanceof ApiError ? error.retryAfter : null,
          signal,
        );
        this.assertCollectionScope(authGeneration, requestGeneration);
      }
    }
    throw new Error('Collection page retry exhausted');
  }

  private async readLegacyDmConversationSnapshot(
    signal: AbortSignal | undefined,
    authGeneration: number,
    requestGeneration: number,
  ): Promise<DmConversationSnapshot> {
    const result = await this.readCollectionPage(
      '/dm/conversations',
      signal,
      authGeneration,
      requestGeneration,
    );
    if (!Array.isArray(result.conversations)) {
      throw new TypeError('Invalid DM conversations response');
    }
    return {
      conversations: result.conversations.map(item =>
        parseDmConversation(item, this.origin),
      ),
      serverOrdered: false,
    };
  }

  private async readDmConversationPage(
    cursor: string | null,
    signal: AbortSignal | undefined,
    authGeneration: number,
    requestGeneration: number,
  ): Promise<DmConversationPage> {
    try {
      const result = await this.readCollectionPage(
        `/dm/conversations${collectionPageQuery(cursor)}`,
        signal,
        authGeneration,
        requestGeneration,
      );
      return parseDmConversationPage(result);
    } catch (error) {
      if (cursor !== null && isInvalidPage(error)) {
        throw new InvalidContinuationPageError();
      }
      throw error;
    }
  }

  /** The messages tab owns the choice. A background refresh cannot grant it. */
  setDmPagePrompt(show: (prompt: DmPagePrompt | null) => void): () => void {
    this.cancelDmPagePrompt?.();
    this.showDmPagePrompt = show;
    return () => {
      if (this.showDmPagePrompt === show) {
        this.showDmPagePrompt = undefined;
        this.cancelDmPagePrompt?.();
      }
    };
  }

  private async confirmMoreDmPages(signal?: AbortSignal): Promise<boolean> {
    const show = this.showDmPagePrompt;
    if (!show || this.cancelDmPagePrompt || signal?.aborted) return false;
    const abort = () => this.cancelDmPagePrompt?.();
    try {
      return await new Promise<boolean>(answer => {
        this.cancelDmPagePrompt = () => answer(false);
        signal?.addEventListener('abort', abort, { once: true });
        show({ answer });
      });
    } finally {
      signal?.removeEventListener('abort', abort);
      this.cancelDmPagePrompt = undefined;
      if (this.showDmPagePrompt === show) show(null);
    }
  }

  private async traverseDmConversationPages(
    readPage: (cursor: string | null) => Promise<DmConversationPage>,
  ): Promise<DmConversationSnapshot> {
    const conversations: DMConversation[] = [];
    const seenIds = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      const page = await readPage(cursor);
      for (const item of page.conversations) {
        const conversation = parseDmConversation(item, this.origin);
        if (seenIds.has(conversation.id)) {
          throw new TypeError('Duplicate DM conversation in paged response');
        }
        seenIds.add(conversation.id);
        conversations.push(conversation);
      }
      if (page.nextCursor === null) {
        return { conversations, serverOrdered: true };
      }
      if (seenCursors.has(page.nextCursor)) {
        throw new TypeError('Repeated DM conversations cursor');
      }
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  }

  private async readPagedDmConversationSnapshot(
    signal: AbortSignal | undefined,
    authGeneration: number,
    requestGeneration: number,
  ): Promise<DmConversationSnapshot> {
    // An invalid-page restart spends the same budget as the original walk.
    let remaining = DM_PAGE_BURST;
    const readPage = async (cursor: string | null) => {
      this.assertCollectionScope(authGeneration, requestGeneration);
      if (remaining === 0) {
        const proceed = await this.confirmMoreDmPages(signal);
        this.assertCollectionScope(authGeneration, requestGeneration);
        if (!proceed || signal?.aborted) throw new DmRefreshCancelled();
        remaining = DM_PAGE_BURST;
      }
      remaining -= 1;
      return this.readDmConversationPage(
        cursor,
        signal,
        authGeneration,
        requestGeneration,
      );
    };
    let restartedAfterInvalidPage = false;
    for (;;) {
      try {
        return await this.traverseDmConversationPages(readPage);
      } catch (error) {
        if (
          restartedAfterInvalidPage ||
          !(error instanceof InvalidContinuationPageError)
        ) {
          throw error;
        }
        restartedAfterInvalidPage = true;
      }
    }
  }

  private async readDmConversationSnapshot(
    signal?: AbortSignal,
  ): Promise<DmConversationSnapshot> {
    const authGeneration = this._authGeneration;
    const requestGeneration = this.collectionRequestGeneration;
    const capabilities = await this.getCollectionCapabilities(signal);
    this.assertCollectionScope(authGeneration, requestGeneration);
    if (capabilities.collectionPagesV1) {
      return this.readPagedDmConversationSnapshot(
        signal,
        authGeneration,
        requestGeneration,
      );
    }
    return this.readLegacyDmConversationSnapshot(
      signal,
      authGeneration,
      requestGeneration,
    );
  }

  /**
   * Fetches one complete conversation snapshot. Concurrent tab and reconnect
   * refreshes on the same API instance and auth lineage share this traversal.
   */
  async listDmConversationSnapshot(
    signal?: AbortSignal,
  ): Promise<DmConversationSnapshot> {
    const authGeneration = this._authGeneration;
    const requestGeneration = this.collectionRequestGeneration;
    if (signal) {
      return this.readDmConversationSnapshot(signal);
    }
    const pending = this.dmConversationSnapshot;
    if (
      pending?.authGeneration === authGeneration &&
      pending.requestGeneration === requestGeneration
    ) {
      return pending.promise;
    }
    const promise = this.readDmConversationSnapshot().finally(() => {
      if (this.dmConversationSnapshot?.promise === promise) {
        this.dmConversationSnapshot = null;
      }
    });
    this.dmConversationSnapshot = {
      authGeneration,
      requestGeneration,
      promise,
    };
    return promise;
  }

  /** The caller's DM conversations, newest activity first as the server orders them. */
  async conversations(signal?: AbortSignal): Promise<DmSummary[]> {
    const me = this.userId;
    const snapshot = await this.listDmConversationSnapshot(signal);
    return snapshot.conversations.map(c => {
      const others = c.participants
        .filter(p => p.userId !== me)
        .map(p => p.displayName || p.username);
      return {
        id: c.id,
        title: c.name || others.join(', ') || 'Notes to self',
        unreadCount: c.unreadCount,
        lastActivity: c.lastActivity || c.lastMessage?.createdAt || c.createdAt,
      };
    });
  }

  /** Rich DM conversation list for dmStore, preserving key_version and roles. */
  async listDmConversations(signal?: AbortSignal): Promise<DMConversation[]> {
    return (await this.listDmConversationSnapshot(signal)).conversations;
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
    const normalized = name === null ? null : name.trim().slice(0, 100) || null;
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
      createdAt: typeof result.created_at === 'string' ? result.created_at : '',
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
    const authProvider = optionalString(u.auth_provider);
    const hasPassword =
      typeof u.has_password === 'boolean' ? u.has_password : undefined;
    const pendingEmail =
      u.pending_email === null ? null : optionalString(u.pending_email);
    const accountInRecovery =
      typeof u.account_in_recovery === 'boolean'
        ? u.account_in_recovery
        : undefined;
    const postRecoveryCooldownUntil =
      u.post_recovery_cooldown_until === null
        ? null
        : optionalString(u.post_recovery_cooldown_until);
    return {
      id: text(u.id),
      email: typeof u.email === 'string' ? u.email : '',
      username: text(u.username),
      displayName: optionalString(u.display_name),
      bio: optionalString(u.bio),
      avatarUrl: sanitizeProfileImageUrl(
        typeof u.avatar_url === 'string' ? u.avatar_url : undefined,
        this.origin,
      ),
      // Control-plane PublicUser emits header_image_url (not banner_url).
      headerImageUrl: sanitizeProfileImageUrl(
        typeof u.header_image_url === 'string' ? u.header_image_url : undefined,
        this.origin,
      ),
      colorScheme:
        typeof u.color_scheme === 'string' ? u.color_scheme : undefined,
      emailVerified: Boolean(u.email_verified),
      ...(authProvider !== undefined ? { authProvider } : {}),
      ...(hasPassword !== undefined ? { hasPassword } : {}),
      ...(pendingEmail !== undefined ? { pendingEmail } : {}),
      ...(accountInRecovery !== undefined ? { accountInRecovery } : {}),
      ...(postRecoveryCooldownUntil !== undefined
        ? { postRecoveryCooldownUntil }
        : {}),
    };
  }

  async sendSecondaryMfaCode(
    req: SendSecondaryMFARequest,
  ): Promise<SendSecondaryMFAResponse> {
    const result = await this.call(
      'POST',
      ACCOUNT_AUTH_ENDPOINTS.sendSecondaryMfaCode,
      req,
    );
    return SendSecondaryMFAResponseSchema.parse(result);
  }

  async sendForgotPasswordEmailCode(): Promise<ForgotPasswordSendCodeResponse> {
    const result = await this.call(
      'POST',
      ACCOUNT_AUTH_ENDPOINTS.sendForgotPasswordEmailCode,
    );
    return ForgotPasswordSendCodeResponseSchema.parse(result);
  }

  async beginPrimaryEmailChange(body: {
    new_email: string;
    password?: string;
    mfa_code?: string;
    secondary_challenge_id?: string;
    secondary_mfa?: SecondaryMFACredential;
  }): Promise<BeginPrimaryEmailChangeResponse> {
    const result = await this.call(
      'POST',
      ACCOUNT_AUTH_ENDPOINTS.beginPrimaryEmailChange,
      body,
    );
    return BeginPrimaryEmailChangeResponseSchema.parse(result);
  }

  async confirmPrimaryEmailChange(body: {
    change_id: string;
    code: string;
  }): Promise<ConfirmPrimaryEmailChangeResponse> {
    const result = await this.call(
      'POST',
      ACCOUNT_AUTH_ENDPOINTS.confirmPrimaryEmailChange,
      body,
    );
    return ConfirmPrimaryEmailChangeResponseSchema.parse(result);
  }

  async changePassword(
    body: PasswordChangeRequestBody | ForgotPasswordResetRequestBody,
  ): Promise<unknown> {
    return this.call('POST', ACCOUNT_AUTH_ENDPOINTS.changePassword, body);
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

  async getServerPermissions(serverId: string): Promise<bigint> {
    const id = assertUuid(serverId, 'server id');
    const result = await this.call('GET', `/servers/${id}/permissions`);
    return parseEffectivePermissions(
      result.permissions as string | number | undefined,
    );
  }

  async getChannelPermissions(channelId: string): Promise<bigint> {
    const id = assertUuid(channelId, 'channel id');
    const result = await this.call('GET', `/channels/${id}/permissions`);
    return parseEffectivePermissions(
      result.permissions as string | number | undefined,
    );
  }

  async listServerChannels(serverId: string): Promise<Channel[]> {
    const id = assertUuid(serverId, 'server id');
    const result = await this.call('GET', `/servers/${id}/channels`);
    const list = Array.isArray(result.channels) ? result.channels : [];
    return list
      .map(item => parseChannelRow(item, id))
      .filter((ch): ch is Channel => ch !== null)
      .sort((a, b) => a.position - b.position);
  }

  async listServerMembers(serverId: string): Promise<ServerMember[]> {
    const id = assertUuid(serverId, 'server id');
    const result = await this.call('GET', `/servers/${id}/members`);
    const list = Array.isArray(result.members) ? result.members : [];
    return list
      .map(item => parseServerMemberRow(item, this.origin))
      .filter((m): m is ServerMember => m !== null);
  }

  async joinServerByInvite(codeOrUrl: string): Promise<ServerWithRole> {
    const code = extractInviteCode(codeOrUrl);
    if (!code) {
      throw new Error('Enter a valid invite code or link.');
    }
    const result = await this.call('POST', '/invites/join', { code });
    const raw =
      typeof result.server === 'object' &&
      result.server !== null &&
      !Array.isArray(result.server)
        ? (result.server as Record<string, unknown>)
        : result;
    if (typeof raw.id !== 'string' || typeof raw.name !== 'string') {
      throw new TypeError('Invalid server response from invite.');
    }
    return raw as unknown as ServerWithRole;
  }

  async listChannelMessagesPage(
    channelId: string,
    options?: { before?: string; limit?: number },
  ): Promise<DmHistoryPage> {
    const id = assertUuid(channelId, 'channel id');
    const params = new URLSearchParams();
    if (options?.before) {
      params.set('before', assertUuid(options.before, 'cursor id'));
    }
    if (options?.limit !== undefined) {
      params.set('limit', String(clampPerPage(options.limit)));
    }
    const qs = params.toString();
    const path = qs
      ? `/channels/${id}/messages?${qs}`
      : `/channels/${id}/messages`;
    const result = await this.call('GET', path);
    const rows = (Array.isArray(result.messages) ? result.messages : []).filter(
      (m): m is Record<string, unknown> =>
        typeof m === 'object' && m !== null && !Array.isArray(m),
    );
    const rawCount = rows.length;
    const oldestRawId =
      rawCount > 0 ? optionalString(rows[rawCount - 1]?.id) : undefined;
    const messages = rows
      .filter(m => (m.type ?? 'user') === 'user')
      .map(m => parseDmEncryptedRow(m))
      .reverse();
    return { messages, rawCount, oldestRawId };
  }

  async editChannelMessage(
    messageId: string,
    ciphertext: string,
    keyVersion: number,
  ): Promise<{ editedAt?: string }> {
    const mid = assertUuid(messageId, 'message id');
    const result = await this.call('PATCH', `/messages/${mid}`, {
      content: ciphertext,
      key_version: keyVersion,
    });
    const msg =
      typeof result.message === 'object' &&
      result.message !== null &&
      !Array.isArray(result.message)
        ? (result.message as Record<string, unknown>)
        : result;
    return { editedAt: optionalString(msg.edited_at) };
  }

  async deleteChannelMessageResult(
    messageId: string,
    stepUp?: { mfaCode?: string; stepUpToken?: string },
  ): Promise<{ ok: true } | { ok: false; refusal: DeleteRefusalView }> {
    const mid = assertUuid(messageId, 'message id');
    let body: Record<string, string> | undefined;
    if (stepUp?.stepUpToken) {
      body = { step_up_token: stepUp.stepUpToken };
    } else if (stepUp?.mfaCode) {
      body = { mfa_code: stepUp.mfaCode };
    }
    const res = await this.e2eeRawRequest('DELETE', `/messages/${mid}`, body);
    if (res.ok || res.status === 404) {
      return { ok: true };
    }
    return {
      ok: false,
      refusal: toDeleteRefusalView(res.status, res.data, res.retryAfter),
    };
  }

  async wsTicket(): Promise<string> {
    const ticket = text((await this.call('POST', '/auth/ws-ticket')).ticket);
    if (!/^[A-Za-z0-9._-]+$/.test(ticket) || ticket.length > 4096) {
      throw new Error('Invalid WebSocket ticket');
    }
    return ticket;
  }
}
