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

export type AttachmentScope =
  | { kind: 'dm'; id: string }
  | { kind: 'channel'; id: string };

export type AttachmentFileType = 'image' | 'video' | 'audio' | 'file';

export function classifyAttachmentFileType(
  mimeType: string,
): AttachmentFileType {
  const base = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base.startsWith('image/')) return 'image';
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
