/**
 * Server channel hydration, E2EE send/edit/delete orchestration, and drawer
 * data loading for server text channels.
 */
import {
  ApiError,
  type Attachment,
  type ConcordApi,
  type DmEncrypted,
} from '../core/ConcordApi';
import {
  decryptAttachment,
  downloadAttachment,
} from '../ConcordCrypto';
import type { MobileWebSocketClient } from '../core/MobileWebSocketClient';
import { e2eeService } from '../e2ee/e2eeService';
import { useChannelStore } from '../stores/channelStore';
import { useChatStore } from '../stores/chatStore';
import { useMemberStore } from '../stores/memberStore';
import type { MessageWithStatus } from '../types/chat';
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

function attachmentExtension(mime: string): string {
  const base = mime.split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/gif':
      return 'gif';
    case 'image/webp':
      return 'webp';
    case 'video/mp4':
      return 'mp4';
    case 'video/quicktime':
      return 'mov';
    case 'video/webm':
      return 'webm';
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/mp4':
      return 'm4a';
    case 'application/pdf':
      return 'pdf';
    case 'text/plain':
      return 'txt';
    case 'text/markdown':
      return 'md';
    default:
      return 'bin';
  }
}

export async function openChannelAttachment(
  api: ConcordApi,
  channelId: string,
  attachment: Attachment,
  maxBytes: number,
): Promise<{ uri: string; size: number }> {
  const { url, headers } = await api.attachmentRequest(attachment.id);
  const file = await downloadAttachment(url, headers, maxBytes);
  const version =
    typeof file.keyVersion === 'number' &&
    Number.isSafeInteger(file.keyVersion) &&
    file.keyVersion >= 1
      ? file.keyVersion
      : undefined;
  const key = version
    ? await e2eeService.getChannelKeyByVersion(channelId, version)
    : await e2eeService.getChannelKey(channelId);
  return decryptAttachment(
    file.id,
    key,
    attachmentExtension(attachment.mimeType || file.mimeType || ''),
  );
}

function toAttachmentFileType(
  raw: string,
): 'photo' | 'animated' | 'video' | 'audio' | 'file' {
  switch (raw) {
    case 'photo':
    case 'animated':
    case 'video':
    case 'audio':
    case 'file':
      return raw;
    default:
      return 'file';
  }
}

async function decryptChannelRow(
  channelId: string,
  row: DmEncrypted,
): Promise<MessageWithStatus> {
  const mappedAttachments = row.attachments?.length
    ? row.attachments.map(a => ({
        id: a.id,
        file_type: toAttachmentFileType(a.fileType),
        mime_type: a.mimeType,
        file_size: a.fileSize,
      }))
    : undefined;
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
    ...(mappedAttachments ? { attachments: mappedAttachments } : {}),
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

export async function hydrateChannelMessages(
  api: ConcordApi,
  channelId: string,
  options?: { before?: string; limit?: number },
): Promise<{ hasOlder: boolean; oldestRawId?: string }> {
  const epoch = e2eeService.captureTeardownEpoch();
  const page = await api.listChannelMessagesPage(channelId, {
    before: options?.before,
    limit: options?.limit ?? CHANNEL_HISTORY_PAGE_SIZE,
  });
  const decrypted = await Promise.all(
    page.messages.map(m => decryptChannelRow(channelId, m)),
  );
  if (e2eeService.wasTornDownSince(epoch)) {
    return { hasOlder: false, oldestRawId: undefined };
  }
  if (options?.before) {
    useChatStore.getState().prependMessages(channelId, decrypted);
  } else {
    useChatStore.getState().setMessages(channelId, decrypted);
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
