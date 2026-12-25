/**
 * Redact caught errors for safe logging (strips control and bidi characters).
 * Ported from Desktop desktop/src/renderer/utils/runtime/redactError.ts.
 */
const LINE_FORGING = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;

export function errorMessage(err: unknown): string {
  return err instanceof Error
    ? String(err.message).replace(LINE_FORGING, ' ')
    : 'unknown_error';
}

export function errorName(err: unknown): string {
  return err instanceof Error
    ? String(err.name).replace(LINE_FORGING, ' ')
    : 'unknown';
}
