/**
 * Coordinates native-picked attachment encryption and chunked upload using
 * existing `uploadAttachmentChunked` and `e2eeService` epoch fencing.
 */
import type { PickedAttachment } from '../ConcordCrypto';
import type { ConcordApi } from '../core/ConcordApi';
import {
  uploadAttachmentChunked,
  type UploadedAttachment,
} from '../e2ee/attachmentUploadSession';
import { e2eeService } from '../e2ee/e2eeService';
import type { AttachmentSummary } from '../types/chat';

export type AttachmentScope =
  | { kind: 'dm'; id: string }
  | { kind: 'channel'; id: string };

export type AttachmentFileType = AttachmentSummary['file_type'];

/** Desktop's photo types. Any other image goes as a file: receivers may not be able to draw it. */
const PHOTO_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/bmp',
  'image/tiff',
]);
const ANIMATED_TYPES = new Set(['image/gif', 'image/apng']);

/** The server's own kinds; it stores any other label as a plain file. */
export function classifyAttachmentFileType(
  mimeType: string,
): AttachmentFileType {
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (ANIMATED_TYPES.has(base)) return 'animated';
  if (PHOTO_TYPES.has(base)) return 'photo';
  if (base.startsWith('video/')) return 'video';
  if (base.startsWith('audio/')) return 'audio';
  return 'file';
}

export async function uploadPickedAttachment(
  api: ConcordApi,
  scope: AttachmentScope,
  picked: PickedAttachment,
  signal: AbortSignal,
  onProgress: (committed: number, total: number) => void,
): Promise<UploadedAttachment> {
  const keyGuard = e2eeService.createChannelOperationGuard(scope.id);
  const { channelKey, keyVersion } = await e2eeService.getChannelKeyMaterial(
    scope.id,
  );
  const mimeType = picked.mimeType.trim() || 'application/octet-stream';
  const fileType = classifyAttachmentFileType(mimeType);
  const target =
    scope.kind === 'dm'
      ? { conversationId: scope.id }
      : { channelId: scope.id };
  return uploadAttachmentChunked(
    api,
    picked.uri,
    channelKey,
    {
      ...target,
      keyVersion,
      fileType,
      mimeType,
      envelopeVersion: 3,
    },
    signal,
    {
      onChunkCommitted: onProgress,
      assertKeyCurrent: keyGuard.assertCurrent,
    },
  );
}
