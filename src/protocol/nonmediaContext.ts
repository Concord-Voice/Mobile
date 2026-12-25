/**
 * Closed, positional non-media E2EE context grammar (ADR-0051).
 * Ported from Desktop desktop/src/renderer/utils/crypto/nonmediaContext.ts.
 * Uses pure-TS UTF-8 and base64 helpers for React Native Hermes portability.
 */
import { base64ToBytes } from '../utils/base64url';
import { utf8Decode, utf8Encode } from '../utils/utf8';

type Context<Tag extends string, Fields extends readonly unknown[]> = Readonly<{
  tag: Tag;
  fields: Fields;
}>;

type Scope = 'channel' | 'dm';
type BlobPurpose =
  | 'preferences'
  | 'saved_gifs'
  | 'friend_organization'
  | 'presence_overrides';
type AccountKeyPurpose = 'account-rsa-oaep4096-pss-sha256';
type RecoveryPurpose = 'user-account-recovery-key';

export type NonmediaContext =
  | Context<
      'message-v1',
      readonly [string, Scope, string, string, string, number, 'message-body']
    >
  | Context<'blob-v1', readonly [string, string, BlobPurpose, 1]>
  | Context<
      'account-ek-wrap-v1',
      readonly [string, string, AccountKeyPurpose, number, number]
    >
  | Context<
      'recovery-wrap-v1',
      readonly [string, string, AccountKeyPurpose, RecoveryPurpose, number, number]
    >
  | Context<
      'recovery-prefs-wrap-v1',
      readonly [
        string,
        string,
        'preferences-aes256-gcm',
        RecoveryPurpose,
        number,
        number,
      ]
    >
  | Context<
      'attachment-v4',
      readonly [
        string,
        Scope,
        string,
        string,
        string,
        number,
        string,
        0,
        number,
        number,
        8388608,
      ]
    >
  | Context<
      'channel-key-capsule-v1',
      readonly [string, Scope, string, number, string, number, string, string]
    >;

const INVALID_CONTEXT = 'Invalid non-media context';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_RE.test(value);
const isScope = (value: unknown): value is Scope =>
  value === 'channel' || value === 'dm';
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 1;

const boundedBase64 = (value: unknown, length: number): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    return base64ToBytes(value).length === length;
  } catch {
    return false;
  }
};

function validFields(tag: string, fields: readonly unknown[]): boolean {
  switch (tag) {
    case 'message-v1':
      return (
        fields.length === 7 &&
        isUuid(fields[0]) &&
        isScope(fields[1]) &&
        isUuid(fields[2]) &&
        isUuid(fields[3]) &&
        isUuid(fields[4]) &&
        positive(fields[5]) &&
        fields[6] === 'message-body'
      );
    case 'blob-v1':
      return (
        fields.length === 4 &&
        isUuid(fields[0]) &&
        isUuid(fields[1]) &&
        (fields[2] === 'preferences' ||
          fields[2] === 'saved_gifs' ||
          fields[2] === 'friend_organization' ||
          fields[2] === 'presence_overrides') &&
        fields[3] === 1
      );
    case 'account-ek-wrap-v1':
      return (
        fields.length === 5 &&
        isUuid(fields[0]) &&
        isUuid(fields[1]) &&
        fields[2] === 'account-rsa-oaep4096-pss-sha256' &&
        positive(fields[3]) &&
        positive(fields[4])
      );
    case 'recovery-wrap-v1':
      return (
        fields.length === 6 &&
        isUuid(fields[0]) &&
        isUuid(fields[1]) &&
        fields[2] === 'account-rsa-oaep4096-pss-sha256' &&
        fields[3] === 'user-account-recovery-key' &&
        positive(fields[4]) &&
        positive(fields[5])
      );
    case 'recovery-prefs-wrap-v1':
      return (
        fields.length === 6 &&
        isUuid(fields[0]) &&
        isUuid(fields[1]) &&
        fields[2] === 'preferences-aes256-gcm' &&
        fields[3] === 'user-account-recovery-key' &&
        positive(fields[4]) &&
        positive(fields[5])
      );
    case 'attachment-v4':
      return (
        fields.length === 11 &&
        isUuid(fields[0]) &&
        isScope(fields[1]) &&
        isUuid(fields[2]) &&
        isUuid(fields[3]) &&
        isUuid(fields[4]) &&
        positive(fields[5]) &&
        boundedBase64(fields[6], 16) &&
        fields[7] === 0 &&
        Number.isSafeInteger(fields[9]) &&
        Number(fields[9]) >= 1 &&
        Number(fields[9]) <= 10000 &&
        Number.isSafeInteger(fields[8]) &&
        Number(fields[8]) >= 0 &&
        Number(fields[8]) < Number(fields[9]) &&
        fields[10] === 8388608
      );
    case 'channel-key-capsule-v1':
      return (
        fields.length === 8 &&
        isUuid(fields[0]) &&
        isScope(fields[1]) &&
        isUuid(fields[2]) &&
        positive(fields[3]) &&
        isUuid(fields[4]) &&
        positive(fields[5]) &&
        isUuid(fields[6]) &&
        boundedBase64(fields[7], 48)
      );
    default:
      return false;
  }
}

export function encodeNonmediaContext(context: NonmediaContext): Uint8Array {
  if (!context || !validFields(context.tag, context.fields)) {
    throw new Error(INVALID_CONTEXT);
  }
  const bytes = utf8Encode(
    JSON.stringify(['concord-e2ee-context', 1, context.tag, ...context.fields]),
  );
  if (bytes.length > 4096) {
    throw new Error(INVALID_CONTEXT);
  }
  return bytes;
}

export function parseNonmediaContext(bytes: Uint8Array): NonmediaContext {
  if (!(bytes instanceof Uint8Array) || bytes.length > 4096) {
    throw new Error(INVALID_CONTEXT);
  }
  try {
    const raw = utf8Decode(bytes);
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed[0] !== 'concord-e2ee-context' ||
      parsed[1] !== 1 ||
      typeof parsed[2] !== 'string'
    ) {
      throw new Error('shape');
    }
    const context = {
      tag: parsed[2],
      fields: parsed.slice(3),
    } as unknown as NonmediaContext;
    const canonical = encodeNonmediaContext(context);
    if (
      canonical.length !== bytes.length ||
      canonical.some((value, index) => value !== bytes[index])
    ) {
      throw new Error('canonical');
    }
    return context;
  } catch {
    throw new Error(INVALID_CONTEXT);
  }
}
