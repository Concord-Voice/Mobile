/**
 * Mic FEC headroom calculation (#2153).
 * Ported from Self-Hosted packages/protocol/src/renderer/services/voice/fecHeadroom.ts.
 */
export const FEC_MAX_HEADROOM_PERCENT = 50;

export function calculateFecBitrate(
  lossPercent: number,
  tierMaxBitrate: number,
  effectiveHeadroom: boolean,
): number {
  if (!effectiveHeadroom || lossPercent <= 0) {
    return tierMaxBitrate;
  }

  let k: number;
  if (tierMaxBitrate < 64_000) {
    k = 4;
  } else if (tierMaxBitrate < 128_000) {
    k = 2.5;
  } else {
    k = 1.5;
  }
  const headroomPercent = Math.min(FEC_MAX_HEADROOM_PERCENT, lossPercent * k);
  return Math.round(tierMaxBitrate * (1 + headroomPercent / 100));
}
