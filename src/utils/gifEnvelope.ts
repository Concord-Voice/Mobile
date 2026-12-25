/**
 * E2EE GIF envelope helpers.
 * Ported from Desktop desktop/src/renderer/utils/messaging/gifEnvelope.ts.
 */
export interface GifEnvelope {
  text: string;
  gifSlug?: string;
}

export function unwrapGifEnvelope(plaintext: string): GifEnvelope {
  if (!plaintext.startsWith('{')) {
    return { text: plaintext };
  }
  try {
    const parsed: unknown = JSON.parse(plaintext);
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as { gif_slug?: unknown }).gif_slug === 'string'
    ) {
      const record = parsed as { text?: unknown; gif_slug: string };
      return {
        text: typeof record.text === 'string' ? record.text : '',
        gifSlug: record.gif_slug,
      };
    }
  } catch {
    // Plain text that starts with '{'.
  }
  return { text: plaintext };
}

export function wrapGifEnvelope(text: string, gifSlug: string): string {
  return JSON.stringify({ text: text.trim() ? text : ' ', gif_slug: gifSlug });
}
