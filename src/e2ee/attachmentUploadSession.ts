/**
 * Streaming chunked attachment upload session coordinator.
 * Mirrors Desktop desktop/src/renderer/services/messaging/attachmentUploadSession.ts
 * while keeping all plaintext and ciphertext bytes strictly native.
 */

import {
  disposeAttachmentUpload,
  encryptAttachmentChunk,
  prepareAttachmentUpload,
  resetAttachmentUpload,
  uploadAttachmentChunk,
  type AttachmentEnvelopeVersion,
  type KeyHandle,
  type PreparedAttachmentUpload,
} from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';

const SESSION_PATH = '/media/upload/attachment/session';
const SESSION_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_COMMIT_ATTEMPTS = 3;
const MAX_SESSION_RESTARTS = 1;
const DEFAULT_MAX_PLAINTEXT_BYTES = 256 * 1024 * 1024;

export type UploadSessionTarget =
  | { channelId: string; conversationId?: never }
  | { conversationId: string; channelId?: never };

export type UploadSessionContext = UploadSessionTarget & {
  keyVersion: number;
  fileType: string;
  mimeType: string;
  envelopeVersion: AttachmentEnvelopeVersion;
  maxPlaintextBytes?: number;
};

export interface UploadSessionCallbacks {
  onChunkCommitted(index: number, total: number): void;
  onSessionOpened?(sessionId: string): void;
  onSessionClosed?(sessionId: string): void;
  assertKeyCurrent(): void;
}

export interface UploadedAttachment {
  file_id: string;
  storage_key: string;
  file_type: string;
  file_size: number;
}

export class UploadAbortedError extends Error {
  constructor() {
    super('Upload aborted');
    this.name = 'UploadAbortedError';
  }
}

type PhaseOutcome = { kind: 'ok' } | { kind: 'expired' };

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new UploadAbortedError();
}

function targetBodyField(ctx: UploadSessionContext): Record<string, string> {
  return ctx.conversationId === undefined
    ? { channel_id: ctx.channelId }
    : { conversation_id: ctx.conversationId };
}

function extractMissingIndices(data: unknown, total: number): number[] {
  const missing = (data as { missing?: unknown } | null)?.missing;
  if (!Array.isArray(missing) || missing.length === 0 || missing.length > total) {
    throw new Error('Server reported the upload incomplete with invalid missing parts');
  }
  const unique = new Set<number>();
  for (const n of missing) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0 || n >= total) {
      throw new Error('Server named missing parts that are not valid chunk indices');
    }
    unique.add(n);
  }
  return [...unique];
}

function parseUploadedAttachment(data: unknown): UploadedAttachment {
  const row = data as Partial<UploadedAttachment> | null;
  if (
    !row ||
    typeof row.file_id !== 'string' ||
    row.file_id.length === 0 ||
    typeof row.storage_key !== 'string' ||
    row.storage_key.length === 0 ||
    typeof row.file_type !== 'string' ||
    typeof row.file_size !== 'number' ||
    !Number.isSafeInteger(row.file_size) ||
    row.file_size < 0
  ) {
    throw new Error('Server returned an invalid uploaded attachment response');
  }
  return {
    file_id: row.file_id,
    storage_key: row.storage_key,
    file_type: row.file_type,
    file_size: row.file_size,
  };
}

async function openServerSession(
  api: ConcordApi,
  prepared: PreparedAttachmentUpload,
  ctx: UploadSessionContext,
  signal: AbortSignal,
): Promise<string> {
  const res = await api.e2eeRawRequest(
    'POST',
    SESSION_PATH,
    {
      ...targetBodyField(ctx),
      key_version: ctx.keyVersion,
      file_type: ctx.fileType,
      mime_type: ctx.mimeType,
      chunk_size: prepared.chunkSize,
      envelope_version: prepared.envelopeVersion,
      total_chunks: prepared.totalChunks,
      declared_ciphertext_bytes: prepared.ciphertextBytes,
    },
    { signal },
  );
  if (!res.ok) {
    throw new Error(`Could not start the upload (${res.status})`);
  }
  const sessionId = (res.data as { session_id?: unknown } | null)?.session_id;
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    throw new Error('The server did not return a usable upload session id');
  }
  return sessionId;
}

async function cancelServerSession(
  api: ConcordApi,
  sessionId: string,
): Promise<boolean> {
  try {
    const res = await api.e2eeRawRequest('DELETE', `${SESSION_PATH}/${sessionId}`);
    return res.ok;
  } catch {
    return false;
  }
}

async function putOneChunk(
  api: ConcordApi,
  sessionId: string,
  uploadId: KeyHandle,
  channelKey: KeyHandle,
  index: number,
  signal: AbortSignal,
  assertKeyCurrent: () => void,
): Promise<{ status: number }> {
  const part = await encryptAttachmentChunk(uploadId, index, channelKey);
  throwIfAborted(signal);
  assertKeyCurrent();
  const headers = await api.attachmentUploadHeaders();
  throwIfAborted(signal);
  assertKeyCurrent();
  const url = `${api.apiBase}${SESSION_PATH}/${sessionId}/chunk/${index}`;
  const res = await uploadAttachmentChunk(uploadId, part.partId, url, headers);
  return { status: res.status };
}

async function sendAllChunks(
  api: ConcordApi,
  sessionId: string,
  prepared: PreparedAttachmentUpload,
  channelKey: KeyHandle,
  signal: AbortSignal,
  cb: UploadSessionCallbacks,
): Promise<PhaseOutcome> {
  for (let i = 0; i < prepared.totalChunks; i++) {
    throwIfAborted(signal);
    const res = await putOneChunk(
      api,
      sessionId,
      prepared.uploadId,
      channelKey,
      i,
      signal,
      cb.assertKeyCurrent,
    );
    if (res.status === 410) return { kind: 'expired' };
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Chunk ${i} failed (${res.status})`);
    }
    cb.onChunkCommitted(i, prepared.totalChunks);
    throwIfAborted(signal);
  }
  return { kind: 'ok' };
}

async function commitWithRepair(
  api: ConcordApi,
  sessionId: string,
  prepared: PreparedAttachmentUpload,
  channelKey: KeyHandle,
  signal: AbortSignal,
  assertKeyCurrent: () => void,
): Promise<{ kind: 'done'; attachment: UploadedAttachment } | PhaseOutcome> {
  for (let attempt = 0; attempt < MAX_COMMIT_ATTEMPTS; attempt++) {
    throwIfAborted(signal);
    const res = await api.e2eeRawRequest(
      'POST',
      `${SESSION_PATH}/${sessionId}/commit`,
      undefined,
      { signal },
    );
    if (res.ok) {
      return { kind: 'done', attachment: parseUploadedAttachment(res.data) };
    }
    if (res.status === 410) return { kind: 'expired' };
    if (res.status !== 409) {
      throw new Error(`Could not finish the upload (${res.status})`);
    }
    const missing = extractMissingIndices(res.data, prepared.totalChunks);
    for (const index of missing) {
      throwIfAborted(signal);
      const put = await putOneChunk(
        api,
        sessionId,
        prepared.uploadId,
        channelKey,
        index,
        signal,
        assertKeyCurrent,
      );
      if (put.status === 410) return { kind: 'expired' };
      if (put.status < 200 || put.status >= 300) {
        throw new Error(`Chunk ${index} failed on retry (${put.status})`);
      }
    }
  }
  throw new Error('The upload could not be completed after several attempts');
}

export async function uploadAttachmentChunked(
  api: ConcordApi,
  sourceUri: string,
  channelKey: KeyHandle,
  ctx: UploadSessionContext,
  signal: AbortSignal,
  cb: UploadSessionCallbacks,
): Promise<UploadedAttachment> {
  const prepared = await prepareAttachmentUpload(
    sourceUri,
    ctx.envelopeVersion,
    ctx.maxPlaintextBytes ?? DEFAULT_MAX_PLAINTEXT_BYTES,
  );
  try {
    for (let restart = 0; ; restart++) {
      throwIfAborted(signal);
      const sessionId = await openServerSession(api, prepared, ctx, signal);
      cb.onSessionOpened?.(sessionId);
      try {
        const sent = await sendAllChunks(api, sessionId, prepared, channelKey, signal, cb);
        if (sent.kind === 'ok') {
          const committed = await commitWithRepair(
            api,
            sessionId,
            prepared,
            channelKey,
            signal,
            cb.assertKeyCurrent,
          );
          if (committed.kind === 'done') {
            cb.onSessionClosed?.(sessionId);
            return committed.attachment;
          }
        }
        cb.onSessionClosed?.(sessionId);
        if (restart >= MAX_SESSION_RESTARTS) {
          throw new Error('The upload session kept expiring; please try again');
        }
        await resetAttachmentUpload(prepared.uploadId);
      } catch (err) {
        if (await cancelServerSession(api, sessionId)) {
          cb.onSessionClosed?.(sessionId);
        }
        throw err;
      }
    }
  } finally {
    await disposeAttachmentUpload(prepared.uploadId).catch(() => {});
  }
}
