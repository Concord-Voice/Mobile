/**
 * Initiation-time message snapshot & local native E2EE decryption (#243).
 *
 * Fetches a bounded window of recent messages at the moment the user taps
 * Report, decrypts them locally via `e2eeService` / `ConcordCrypto` (never
 * exporting or transmitting any key), computes each message's canonical
 * `msg-digest/v1` SHA-256 digest, and freezes the snapshot in memory so
 * subsequent edits or deletions cannot race with evidence selection.
 */
import { sha256Base64 } from '../../ConcordCrypto';
import type { ConcordApi } from '../../core/ConcordApi';
import { e2eeService } from '../../e2ee/e2eeService';
import { base64ToBytes } from '../../utils/base64url';
import {
  computeMessageDigest,
  formatCreatedAtUtc,
  MAX_MESSAGE_DIGESTS,
  type MessageEvidenceInput,
} from './canonicalReport';

const DEFAULT_SNAPSHOT_LIMIT = 25;

interface RawWireMessage {
  id?: string;
  user_id?: string;
  username?: string;
  display_name?: string;
  content?: string;
  created_at?: string;
  key_version?: number;
  message_type?: string;
}

export interface SnapshottedMessage {
  readonly messageId: string;
  readonly authorId: string;
  readonly authorLabel: string;
  readonly createdAt: string;
  readonly keyVersion: number;
  readonly plaintext: string;
  readonly sha256: string;
}

export interface CaptureSnapshotParams {
  api: ConcordApi;
  contextType: 'channel' | 'dm';
  contextId: string;
  initialMessageId?: string;
  limit?: number;
  signal?: AbortSignal;
}

export type CaptureSnapshotResult =
  | {
      ok: true;
      items: ReadonlyArray<SnapshottedMessage>;
      skippedCount: number;
      preselectedIds: ReadonlyArray<string>;
      initialMessageMissing: boolean;
    }
  | {
      ok: false;
      code: 'reporting_unsupported' | 'unavailable';
      message: string;
    };

export async function sha256HexText(utf8Text: string): Promise<string> {
  const b64 = await sha256Base64(utf8Text);
  const bytes = base64ToBytes(b64);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return DEFAULT_SNAPSHOT_LIMIT;
  }
  return Math.max(1, Math.min(MAX_MESSAGE_DIGESTS, Math.floor(limit)));
}

function buildSnapshotPath(
  contextType: 'channel' | 'dm',
  contextId: string,
  limit: number,
): string {
  const base =
    contextType === 'dm'
      ? `/dm/conversations/${encodeURIComponent(contextId)}/messages`
      : `/channels/${encodeURIComponent(contextId)}/messages`;
  return `${base}?limit=${limit}`;
}

async function decryptWireMessage(
  contextId: string,
  msg: RawWireMessage,
): Promise<string> {
  if (typeof msg.content !== 'string' || msg.content.length === 0) {
    throw new Error('empty ciphertext');
  }
  // Gate on `if (msg.key_version)`, NEVER `> 1` (epoch 1 is a labelled epoch).
  if (msg.key_version) {
    return e2eeService.decryptForChannelWithVersion(
      contextId,
      msg.content,
      msg.key_version,
    );
  }
  return e2eeService.decryptForChannel(contextId, msg.content);
}

function authorLabelFor(msg: RawWireMessage): string {
  if (typeof msg.display_name === 'string' && msg.display_name.trim().length > 0) {
    return msg.display_name.trim();
  }
  if (typeof msg.username === 'string' && msg.username.trim().length > 0) {
    return msg.username.trim();
  }
  return typeof msg.user_id === 'string' ? msg.user_id.slice(0, 8) : 'Unknown';
}

function isSnapshotEligibleMessage(msg: unknown): msg is RawWireMessage & {
  id: string;
  user_id: string;
  created_at: string;
} {
  if (msg === null || typeof msg !== 'object') {
    return false;
  }
  const candidate = msg as RawWireMessage;
  return (
    candidate.message_type !== 'system' &&
    candidate.message_type !== 'call_event' &&
    typeof candidate.id === 'string' &&
    typeof candidate.user_id === 'string' &&
    typeof candidate.created_at === 'string'
  );
}

async function snapshotSingleMessage(
  contextId: string,
  msg: unknown,
): Promise<SnapshottedMessage | null> {
  if (!isSnapshotEligibleMessage(msg)) {
    return null;
  }
  const messageId = msg.id.toLowerCase();
  const authorId = msg.user_id.toLowerCase();
  // Never silently default a missing key_version to 1: the digest attests to the exact epoch.
  const keyVersion =
    typeof msg.key_version === 'number' &&
    Number.isSafeInteger(msg.key_version) &&
    msg.key_version > 0
      ? msg.key_version
      : null;
  if (keyVersion === null) {
    return null;
  }

  try {
    const plaintext = await decryptWireMessage(contextId, msg);
    const createdAt = formatCreatedAtUtc(msg.created_at);
    const evidence: MessageEvidenceInput = {
      message_id: messageId,
      author_id: authorId,
      created_at: createdAt,
      key_version: keyVersion,
      plaintext,
    };
    const sha256 = await computeMessageDigest(evidence, sha256HexText);
    return Object.freeze({
      messageId,
      authorId,
      authorLabel: authorLabelFor(msg),
      createdAt,
      keyVersion,
      plaintext,
      sha256,
    });
  } catch {
    return null;
  }
}

async function fetchSnapshotMessages(
  params: CaptureSnapshotParams,
  limit: number,
): Promise<{ ok: true; messages: unknown[] } | { ok: false; message: string }> {
  try {
    const res = await params.api.e2eeRawRequest(
      'GET',
      buildSnapshotPath(params.contextType, params.contextId, limit),
      undefined,
      { signal: params.signal },
    );
    if (!res.ok) {
      return {
        ok: false,
        message: `Could not load messages (HTTP ${res.status}).`,
      };
    }
    if (res.data === null || typeof res.data !== 'object') {
      return {
        ok: false,
        message: 'Could not read messages for this report.',
      };
    }
    const rawList = (res.data as { messages?: unknown }).messages;
    return {
      ok: true,
      messages: Array.isArray(rawList) ? rawList.slice(0, limit) : [],
    };
  } catch {
    return {
      ok: false,
      message: 'Could not load messages for this report.',
    };
  }
}

export async function captureInitiationSnapshot(
  params: CaptureSnapshotParams,
): Promise<CaptureSnapshotResult> {
  if (!params.api.isContentReportingSupported()) {
    return {
      ok: false,
      code: 'reporting_unsupported',
      message: 'Content reporting is not enabled on this server.',
    };
  }

  const fetched = await fetchSnapshotMessages(params, clampLimit(params.limit));
  if (!fetched.ok) {
    return { ok: false, code: 'unavailable', message: fetched.message };
  }

  const items: SnapshottedMessage[] = [];
  let skippedCount = 0;

  for (const msg of fetched.messages) {
    if (params.signal?.aborted) {
      return { ok: false, code: 'unavailable', message: 'Report cancelled.' };
    }
    const snap = await snapshotSingleMessage(params.contextId, msg);
    if (snap) {
      items.push(snap);
    } else {
      skippedCount += 1;
    }
  }

  const initialLower = params.initialMessageId?.toLowerCase();
  const hasInitial = Boolean(
    initialLower && items.some(item => item.messageId === initialLower),
  );
  const preselectedIds = hasInitial && initialLower ? [initialLower] : [];

  return {
    ok: true,
    items: Object.freeze(items),
    skippedCount,
    preselectedIds: Object.freeze(preselectedIds),
    initialMessageMissing: Boolean(initialLower && !hasInitial),
  };
}
