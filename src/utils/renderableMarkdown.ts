/**
 * Safe inline Markdown validation (size cap + strict UTF-8 + control-char rejection).
 * Ported from Desktop desktop/src/renderer/utils/messaging/renderableMarkdown.ts.
 */
import { utf8Decode } from './utf8';

export const MAX_RENDERABLE_MD_BYTES = 262_144; // 256 KiB

// Reject ASCII control chars except whitespace (\t = 0x09, \n = 0x0A, \r = 0x0D).
// eslint-disable-next-line no-control-regex -- intentionally rejects ASCII control characters
const CONTROL_CHAR_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export function isRenderableMarkdown(decrypted: Uint8Array): boolean {
  if (decrypted.byteLength > MAX_RENDERABLE_MD_BYTES) {
    return false;
  }
  try {
    const text = utf8Decode(decrypted);
    return !CONTROL_CHAR_REGEX.test(text);
  } catch {
    return false;
  }
}
