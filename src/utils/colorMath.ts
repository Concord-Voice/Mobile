/* eslint-disable no-bitwise -- 24-bit hex RGB channel extraction */
/**
 * Pure color math helpers for identity accent derivation (no DOM / CSS).
 * Ported from Desktop desktop/src/renderer/utils/ui/colorUtils.ts.
 */
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHex(value: string): boolean {
  return HEX_RE.test(value);
}

function hexToRgb(hex: string): [number, number, number] {
  if (!isValidHex(hex)) {
    throw new Error('Invalid hex color');
  }
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function linearChannel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (
    0.2126 * linearChannel(r) +
    0.7152 * linearChannel(g) +
    0.0722 * linearChannel(b)
  );
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickReadableTextColor(backgroundHex: string): string {
  return contrastRatio(backgroundHex, '#ffffff') >= 4.5
    ? '#ffffff'
    : '#0d0821';
}

export function deriveBrandPair(
  primary: string,
  _secondary: string,
): { fill: string; text: string } {
  const fill = isValidHex(primary) ? primary : '#fa709a';
  return { fill, text: pickReadableTextColor(fill) };
}

export const LIGHT_NEUTRAL_BACKDROP = '#f0f2f5';
export const DARK_NEUTRAL_BACKDROP = '#1a1d24';

export type NeutralBackdrop =
  | typeof LIGHT_NEUTRAL_BACKDROP
  | typeof DARK_NEUTRAL_BACKDROP;

export interface ImageBackdropRgb {
  r: number;
  g: number;
  b: number;
}

function channelToHex(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(value)));
  return clamped.toString(16).padStart(2, '0');
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`;
}

/**
 * Picks a WCAG-contrasting neutral backdrop (`#f0f2f5` or `#1a1d24`) for an
 * image that contains transparent pixels. Returns `null` for opaque images or
 * fully transparent samples with no foreground color.
 */
export function pickContrastingNeutralBackdrop(
  avgRgb: ImageBackdropRgb | null,
  hasTransparency: boolean,
): NeutralBackdrop | null {
  if (!hasTransparency || !avgRgb) {
    return null;
  }
  const avgHex = rgbToHex(avgRgb.r, avgRgb.g, avgRgb.b);
  return contrastRatio(avgHex, LIGHT_NEUTRAL_BACKDROP) >=
    contrastRatio(avgHex, DARK_NEUTRAL_BACKDROP)
    ? LIGHT_NEUTRAL_BACKDROP
    : DARK_NEUTRAL_BACKDROP;
}

/**
 * Samples an un-premultiplied RGBA pixel buffer and picks a contrasting neutral
 * backdrop if any pixel is transparent (`alpha < 245`).
 */
export function analyzeRgbaBuffer(bytes: Uint8Array): NeutralBackdrop | null {
  let hasTransparency = false;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumA = 0;
  const pixelBytes = bytes.length - (bytes.length % 4);
  for (let i = 0; i < pixelBytes; i += 4) {
    const a = bytes[i + 3];
    if (a < 245) {
      hasTransparency = true;
    }
    if (a > 16) {
      sumR += bytes[i] * a;
      sumG += bytes[i + 1] * a;
      sumB += bytes[i + 2] * a;
      sumA += a;
    }
  }
  if (!hasTransparency || sumA === 0) {
    return null;
  }
  return pickContrastingNeutralBackdrop(
    { r: sumR / sumA, g: sumG / sumA, b: sumB / sumA },
    true,
  );
}
