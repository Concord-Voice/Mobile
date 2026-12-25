/**
 * Per-message character limit helpers (#3857).
 * Ported from Desktop desktop/src/renderer/utils/messaging/messageCharLimit.ts.
 */
export const DOS_PROTECTION_LIMIT = 1_048_576;

const COUNTER_ANNOUNCE_BANDS: ReadonlyArray<
  readonly [ratio: number, text: (limit: number) => string]
> = [
  [
    1,
    limit =>
      `Message at the ${limit}-character limit. Longer messages send as a .md attachment.`,
  ],
  [0.9, limit => `Approaching the ${limit}-character limit.`],
  [0.75, limit => `Message has reached 75% of the ${limit}-character limit.`],
];

const COUNTER_VISIBLE_RATIO = 0.75;
const COUNTER_WARN_RATIO = 0.95;

export type CounterLevel = 'normal' | 'warn' | 'error';

export function isCounterVisible(charCount: number, limit: number): boolean {
  return charCount >= Math.floor(limit * COUNTER_VISIBLE_RATIO);
}

export function getCounterLevel(
  charCount: number,
  limit: number,
): CounterLevel {
  if (charCount > limit) {
    return 'error';
  }
  if (charCount >= Math.floor(limit * COUNTER_WARN_RATIO)) {
    return 'warn';
  }
  return 'normal';
}

export function getCounterAnnouncement(
  charCount: number,
  limit: number,
): string {
  const band = COUNTER_ANNOUNCE_BANDS.find(
    ([ratio]) => charCount >= Math.floor(limit * ratio),
  );
  return band ? band[1](limit) : '';
}

export interface EditVerdict {
  trimmed: string;
  length: number;
  overLimit: boolean;
  canSave: boolean;
}

export function evaluateEdit(
  draft: string,
  original: string,
  limit: number,
): EditVerdict {
  const trimmed = draft.trim();
  const length = trimmed.length;
  const overLimit = length > limit;
  return {
    trimmed,
    length,
    overLimit,
    canSave:
      length > 0 && draft !== original && trimmed !== original && !overLimit,
  };
}

export function getOverLimitReason(limit: number): string {
  return `This message is over your ${limit.toLocaleString('en-US')}-character limit. Shorten it to save.`;
}
