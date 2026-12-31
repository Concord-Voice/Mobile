/**
 * Server channel hydration, E2EE send/edit/delete orchestration, and drawer
 * data loading for server text channels.
 */
import { decryptAttachment, downloadAttachment } from '../ConcordCrypto';
import {
  ApiError,
  type Attachment,
  type ConcordApi,
  type DmEncrypted,
} from '../core/ConcordApi';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import { extension, parseKeyVersion } from '../state/conversation';
import { useSession } from '../state/session';
import { useChannelStore } from '../stores/channelStore';
import { useChatStore } from '../stores/chatStore';
import { useMemberStore } from '../stores/memberStore';
import type { AttachmentSummary, MessageWithStatus } from '../types/chat';
import type { DeleteRefusalView } from '../utils/deleteRefusal';
import { unwrapGifEnvelope, wrapGifEnvelope } from '../utils/gifEnvelope';

export const CHANNEL_HISTORY_PAGE_SIZE = 50;

let nonceCounter = 0;

function randomNonce(): string {
  const cryptoObj = (
    globalThis as { crypto?: { getRandomValues?: (buf: Uint8Array) => Uint8Array } }
  ).crypto;
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }
  nonceCounter += 1;
  return `${Date.now().toString(16)}-${nonceCounter.toString(16)}`;
}

/**
 * Fetches channels and members on demand for a single opened server.
 * Effective permissions are loaded separately by ServerDrawer so loading/error
 * states stay single-sourced.
 */
export async function hydrateServerDrawerData(
  api: ConcordApi,
  serverId: string,
): Promise<void> {
  const tasks: Array<Promise<unknown>> = [];
  if (typeof api.listServerChannels === 'function') {
    tasks.push(
      api.listServerChannels(serverId).then(channels => {
        useChannelStore.getState().setChannels(serverId, channels);
      }),
    );
  }
  if (typeof api.listServerMembers === 'function') {
    tasks.push(
      api.listServerMembers(serverId).then(members => {
        useMemberStore.getState().setMembers(serverId, members);
      }),
    );
  }
  await Promise.allSettled(tasks);
}

const FILE_TYPES: ReadonlySet<string> = new Set<AttachmentSummary['file_type']>([
  'photo',
  'animated',
  'video',
  'audio',
  'file',
]);

/** The store's form of an attachment. A kind this app does not know is a plain file. */
function toSummary(a: Attachment): AttachmentSummary {
  return {
    id: a.id,
    file_type: FILE_TYPES.has(a.fileType)
      ? (a.fileType as AttachmentSummary['file_type'])
      : 'file',
    mime_type: a.mimeType,
    file_size: a.fileSize,
  };
}

/**
 * Downloads and decrypts a channel attachment natively (at most `maxBytes` of ciphertext),
 * under the key version the server names for the file, else the channel's current key.
 */
export async function openChannelAttachment(
  api: ConcordApi,
  channelId: string,
  attachment: Attachment,
  maxBytes: number,
): Promise<{ uri: string; size: number }> {
  const epoch = e2eeService.captureTeardownEpoch();
  const { url, headers } = await api.attachmentRequest(attachment.id);
  // Locked meanwhile: the screen no longer tracks this file, so nothing would delete it.
  const stopIfLocked = () => {
    if (e2eeService.wasTornDownSince(epoch)) throw new Error('App locked');
  };
  stopIfLocked();
  const file = await downloadAttachment(url, headers, maxBytes);
  const version = parseKeyVersion(file.keyVersion);
  const key =
    version === null
      ? await e2eeService.getChannelKey(channelId)
      : await e2eeService.getChannelKeyByVersion(channelId, version);
  stopIfLocked();
  return decryptAttachment(
    file.id,
    key,
    extension(attachment.mimeType || file.mimeType || ''),
  );
}

async function decryptChannelRow(
  channelId: string,
  row: DmEncrypted,
): Promise<MessageWithStatus> {
  const base: MessageWithStatus = {
    id: row.id,
    channel_id: channelId,
    user_id: row.userId,
    username: row.sender,
    content: '',
    key_version: row.keyVersion || 1,
    created_at: row.createdAt,
    updated_at: row.editedAt ?? row.createdAt,
    ...(row.editedAt ? { edited_at: row.editedAt } : {}),
    ...(row.replyToId ? { reply_to_id: row.replyToId } : {}),
    ...(row.pinnedAt ? { pinned_at: row.pinnedAt } : {}),
    ...(row.embedsSuppressed ? { embeds_suppressed: true } : {}),
    ...(row.attachments?.length
      ? { attachments: row.attachments.map(toSummary) }
      : {}),
  };
  try {
    const plaintext = await e2eeService.decryptForChannelWithVersion(
      channelId,
      row.content,
      row.keyVersion || 1,
    );
    const unwrapped = unwrapGifEnvelope(plaintext);
    const text = unwrapped.text.trim().length === 0 ? '' : unwrapped.text;
    return {
      ...base,
      content: text,
      ...(unwrapped.gifSlug ? { gif_slug: unwrapped.gifSlug } : {}),
    };
  } catch {
    return {
      ...base,
      content: 'Unable to decrypt message',
      decryptFailed: true,
    };
  }
}

/** Counts each channel's newest-page loads, so a slower earlier load cannot write over a later one. */
const newestLoads = new Map<string, number>();

export async function hydrateChannelMessages(
  api: ConcordApi,
  channelId: string,
  options?: { before?: string; limit?: number },
): Promise<{ hasOlder: boolean; oldestRawId?: string }> {
  const epoch = e2eeService.captureTeardownEpoch();
  const newest = (newestLoads.get(channelId) ?? 0) + (options?.before ? 0 : 1);
  newestLoads.set(channelId, newest);
  const shown = () => useChatStore.getState().messagesByScope.get(channelId) ?? [];
  const known = new Set(shown().map(m => m.id));
  const page = await api.listChannelMessagesPage(channelId, {
    before: options?.before,
    limit: options?.limit ?? CHANNEL_HISTORY_PAGE_SIZE,
  });
  const decrypted = await Promise.all(
    page.messages.map(m => decryptChannelRow(channelId, m)),
  );
  if (
    e2eeService.wasTornDownSince(epoch) ||
    newestLoads.get(channelId) !== newest
  ) {
    return { hasOlder: false, oldestRawId: undefined };
  }
  if (options?.before) {
    useChatStore.getState().prependMessages(channelId, decrypted);
  } else {
    // Messages sent or received during the load are newer than this page.
    const arrived = shown().filter(m => !known.has(m.id));
    useChatStore.getState().setMessages(channelId, [...decrypted, ...arrived]);
  }
  const hasOlder =
    page.rawCount >= (options?.limit ?? CHANNEL_HISTORY_PAGE_SIZE) &&
    Boolean(page.oldestRawId) &&
    page.oldestRawId !== options?.before;
  return { hasOlder, oldestRawId: page.oldestRawId };
}

export async function sendChannelTextMessage(
  ws: MobileWebSocketClient,
  channelId: string,
  text: string,
  options?: { replyToId?: string; gifSlug?: string; attachmentIds?: string[] },
): Promise<string> {
  const hasAttachments = Boolean(options?.attachmentIds?.length);
  const bodyText = hasAttachments && !text.trim() ? ' ' : text;
  const plaintext = options?.gifSlug
    ? wrapGifEnvelope(bodyText, options.gifSlug)
    : bodyText;
  const { ciphertext, keyVersion } =
    await e2eeService.encryptForChannelWithVersion(channelId, plaintext);
  const extras: Record<string, unknown> = {};
  if (options?.replyToId) {
    extras.reply_to_id = options.replyToId;
  }
  if (hasAttachments) {
    extras.attachment_ids = options?.attachmentIds;
  }
  return ws.sendMessage(
    channelId,
    ciphertext,
    keyVersion,
    randomNonce(),
    Object.keys(extras).length > 0 ? extras : undefined,
  );
}

/**
 * Sends a channel message and, once the server has stored it, adds it to the open chat: the
 * server leaves the sender out of the broadcast, so no event brings it back.
 */
export async function sendOwnChannelMessage(
  ws: MobileWebSocketClient,
  channelId: string,
  author: { userId: string; name: string },
  text: string,
  options?: {
    replyToId?: string;
    gifSlug?: string;
    attachment?: Attachment;
    /** The server turns link previews off. Its ack does not say so. */
    embedsSuppressed?: boolean;
  },
): Promise<void> {
  const { attachment, replyToId, gifSlug } = options ?? {};
  const { api } = useSession.getState();
  const id = await sendChannelTextMessage(ws, channelId, text, {
    replyToId,
    gifSlug,
    attachmentIds: attachment ? [attachment.id] : undefined,
  });
  // Signed out while waiting: leave no plaintext behind. A lock keeps the channel's messages,
  // and the reload after it may have come before the server stored this one.
  if (useSession.getState().api !== api) return;
  const now = new Date().toISOString();
  useChatStore.getState().addMessage(channelId, {
    id,
    channel_id: channelId,
    user_id: author.userId,
    username: author.name,
    content: text,
    created_at: now,
    updated_at: now,
    ...(replyToId ? { reply_to_id: replyToId } : {}),
    ...(gifSlug ? { gif_slug: gifSlug } : {}),
    ...(attachment ? { attachments: [toSummary(attachment)] } : {}),
    ...(options?.embedsSuppressed ? { embeds_suppressed: true } : {}),
  });
}

export async function editChannelTextMessage(
  api: ConcordApi,
  channelId: string,
  messageId: string,
  newText: string,
): Promise<void> {
  const existing = useChatStore
    .getState()
    .messagesByScope.get(channelId)
    ?.find(m => m.id === messageId);
  const gifSlug = existing?.gif_slug;
  const plaintext = gifSlug ? wrapGifEnvelope(newText, gifSlug) : newText;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { ciphertext, keyVersion } =
      await e2eeService.encryptForChannelWithVersion(channelId, plaintext);
    try {
      const res = await api.editChannelMessage(
        messageId,
        ciphertext,
        keyVersion,
      );
      useChatStore.getState().updateMessage(channelId, messageId, {
        content: newText,
        key_version: keyVersion,
        edited_at: res.editedAt ?? new Date().toISOString(),
        decryptFailed: false,
      });
      return;
    } catch (error) {
      if (
        attempt === 0 &&
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'epoch_revoked'
      ) {
        e2eeService.invalidateChannelKey(channelId);
        continue;
      }
      throw error;
    }
  }
}

export async function deleteChannelTextMessage(
  api: ConcordApi,
  channelId: string,
  messageId: string,
): Promise<{ ok: true } | { ok: false; refusal: DeleteRefusalView }> {
  const result = await api.deleteChannelMessageResult(messageId);
  if (result.ok) {
    useChatStore.getState().deleteMessage(channelId, messageId);
  }
  return result;
}

export async function loadChannelPins(
  api: ConcordApi,
  channelId: string,
): Promise<MessageWithStatus[]> {
  if (typeof api.listPins !== 'function') {
    return [];
  }
  const rows = await api.listPins(channelId);
  return Promise.all(rows.map(row => decryptChannelRow(channelId, row)));
}
