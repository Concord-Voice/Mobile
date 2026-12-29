/**
 * Structured DM preview formatter ported from Desktop
 * (`desktop/src/renderer/utils/messaging/messagePreview.ts`).
 */
import type { CallEventPayload } from '../types/chat';
import { unwrapGifEnvelope } from './gifEnvelope';

export interface PreviewAttachment {
  readonly file_type?: string | null;
  readonly mime_type?: string | null;
}

export interface MessagePreviewOptions {
  readonly content?: string | null;
  readonly gifSlug?: string | null;
  readonly attachmentType?: string | null;
  readonly attachmentMime?: string | null;
  readonly attachments?: readonly PreviewAttachment[] | null;
  readonly callEventPayload?: CallEventPayload;
  readonly currentUserId?: string;
  readonly fallback?: string;
}

export interface MediaLabel {
  readonly phrase: string;
  readonly suffix: string;
}

export interface PreviewDescriptor {
  readonly kind: 'call' | 'text' | 'gif' | 'attachment' | 'empty';
  readonly text?: string;
  readonly phrase?: string;
  readonly suffix?: string;
}

const PHOTO: MediaLabel = { phrase: 'a Photo', suffix: 'Photo' };
const GIF: MediaLabel = { phrase: 'a GIF', suffix: 'GIF' };
const VIDEO: MediaLabel = { phrase: 'a Video', suffix: 'Video' };
const AUDIO: MediaLabel = { phrase: 'an Audio file', suffix: 'Audio' };
const DOC: MediaLabel = { phrase: 'a Doc', suffix: 'Doc' };
const FILE: MediaLabel = { phrase: 'a File', suffix: 'File' };

const DOC_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/rtf',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'text/plain',
  'text/csv',
  'text/markdown',
]);

const BIDI_FORMAT_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const SENDER_NAME_BUDGET = 16;

function genericCallLabel(payload: CallEventPayload): string {
  switch (payload.status) {
    case 'completed':
      return 'Voice call';
    case 'missed':
      return 'Missed voice call';
    case 'declined':
      return 'Voice call declined';
    case 'canceled':
      return 'Voice call canceled';
    case 'failed':
      return 'Voice call failed';
    default:
      return 'Voice call failed';
  }
}

export function formatCallEventPreview(
  payload: CallEventPayload,
  currentUserId?: string,
): string {
  const callerUserId = payload.caller_user_id;
  if (!callerUserId || !currentUserId) return genericCallLabel(payload);

  if (payload.status === 'completed') {
    return callerUserId === currentUserId
      ? 'Outbound call answered'
      : 'Inbound call answered';
  }
  if (payload.status === 'missed') {
    return callerUserId === currentUserId
      ? 'Outbound call — no answer'
      : 'Inbound call missed';
  }
  return genericCallLabel(payload);
}

function docFromMime(mime: string | null | undefined): boolean {
  if (!mime) return false;
  return DOC_MIME_TYPES.has(mime.split(';')[0].trim().toLowerCase());
}

function classifyMedia(
  fileType: string | null | undefined,
  mime: string | null | undefined,
): MediaLabel | null {
  const t = fileType?.trim().toLowerCase();
  if (!t) return null;

  if (t === 'photo') return PHOTO;
  if (t === 'animated') return GIF;
  if (t === 'video') return VIDEO;
  if (t === 'audio') return AUDIO;
  if (t === 'file') return docFromMime(mime) ? DOC : FILE;

  if (t === 'image/gif') return GIF;
  if (t.startsWith('image/')) return PHOTO;
  if (t.startsWith('video/')) return VIDEO;
  if (t.startsWith('audio/')) return AUDIO;
  if (t.startsWith('application/') || t.startsWith('text/')) {
    return docFromMime(t) ? DOC : FILE;
  }
  return FILE;
}

function splitGraphemes(text: string): string[] {
  const IntlObj = globalThis.Intl as unknown as {
    Segmenter?: new (
      locale?: string,
      options?: { granularity: 'grapheme' },
    ) => { segment(input: string): Iterable<{ segment: string }> };
  };
  if (typeof IntlObj?.Segmenter === 'function') {
    const segmenter = new IntlObj.Segmenter(undefined, {
      granularity: 'grapheme',
    });
    return Array.from(segmenter.segment(text), s => s.segment);
  }
  return Array.from(text);
}

export function truncateSenderName(
  name: string,
  budget: number = SENDER_NAME_BUDGET,
): string {
  if (budget <= 0) return '';
  const safe = name.replace(BIDI_FORMAT_CHARS, '');
  const graphemes = splitGraphemes(safe);
  if (graphemes.length <= budget) return safe;
  return `${graphemes.slice(0, budget).join('')}…`;
}

export function describeMessagePreview(
  options: MessagePreviewOptions,
): PreviewDescriptor {
  if (options.callEventPayload) {
    return {
      kind: 'call',
      text: formatCallEventPreview(
        options.callEventPayload,
        options.currentUserId,
      ),
    };
  }

  const { text, gifSlug: envelopeGifSlug } = unwrapGifEnvelope(
    options.content ?? '',
  );
  const first = options.attachments?.[0];
  const media =
    classifyMedia(options.attachmentType, options.attachmentMime) ??
    classifyMedia(first?.file_type, first?.mime_type);
  const isGif = Boolean(options.gifSlug || envelopeGifSlug);

  if (text.trim()) {
    const tag = media ?? (isGif ? GIF : null);
    return { kind: 'text', text, phrase: tag?.phrase, suffix: tag?.suffix };
  }
  if (isGif) return { kind: 'gif', phrase: GIF.phrase, suffix: GIF.suffix };
  if (media) {
    return { kind: 'attachment', phrase: media.phrase, suffix: media.suffix };
  }
  return { kind: 'empty' };
}

function unreachableKind(_kind: never, fallback: string): string {
  return fallback;
}

export function formatMessagePreview(options: MessagePreviewOptions): string {
  const described = describeMessagePreview(options);
  switch (described.kind) {
    case 'call':
    case 'text':
      return described.text ?? '';
    case 'gif':
    case 'attachment':
      return described.suffix ?? '';
    case 'empty':
      return options.fallback ?? '';
    default:
      return unreachableKind(described.kind, options.fallback ?? '');
  }
}
