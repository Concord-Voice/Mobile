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

function rgbLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * linearChannel(r) +
    0.7152 * linearChannel(g) +
    0.0722 * linearChannel(b)
  );
}

export function relativeLuminance(hex: string): number {
  return rgbLuminance(...hexToRgb(hex));
}

export function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickReadableTextColor(backgroundHex: string): string {
  return contrastRatio(backgroundHex, '#ffffff') >= 4.5 ? '#ffffff' : '#0d0821';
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
  typeof LIGHT_NEUTRAL_BACKDROP | typeof DARK_NEUTRAL_BACKDROP;

const MIN_TRANSPARENT_SHARE = 0.1;
/** Above this share of hard-to-see artwork on both neutrals, a backdrop would only move the problem. */
const MAX_LOW_CONTRAST_SHARE = 0.25;
/** WCAG 2.1 SC 1.4.11, non-text contrast. */
const MIN_GRAPHIC_CONTRAST = 3;

/**
 * Picks the neutral backdrop on which less of the artwork falls below 3:1, from
 * straight RGBA bytes. Pixels are scored one by one: averaging first would turn a
 * black-and-white logo into mid-grey and hide half of it. Returns `null` when the
 * image should keep the surface it already sits on. Same rule as Desktop's
 * `analyzeRgbaForNeutralBackdrop`.
 */
export function analyzeRgbaBuffer(bytes: Uint8Array): NeutralBackdrop | null {
  const pixelCount = Math.floor(bytes.length / 4);
  const light = {
    luminance: relativeLuminance(LIGHT_NEUTRAL_BACKDROP),
    failing: 0,
    total: 0,
  };
  const dark = {
    luminance: relativeLuminance(DARK_NEUTRAL_BACKDROP),
    failing: 0,
    total: 0,
  };
  let transparent = 0;
  let visible = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const alpha = bytes[i + 3];
    if (alpha < 245) transparent += 1;
    if (alpha <= 16) continue;
    visible += alpha;
    const luminance = rgbLuminance(bytes[i], bytes[i + 1], bytes[i + 2]);
    for (const side of [light, dark]) {
      const ratio =
        (Math.max(luminance, side.luminance) + 0.05) /
        (Math.min(luminance, side.luminance) + 0.05);
      side.total += ratio * alpha;
      if (ratio < MIN_GRAPHIC_CONTRAST) side.failing += alpha;
    }
  }
  if (visible === 0 || transparent < pixelCount * MIN_TRANSPARENT_SHARE) {
    return null;
  }
  if (
    Math.min(light.failing, dark.failing) >
    visible * MAX_LOW_CONTRAST_SHARE
  ) {
    return null;
  }
  const lightWins =
    light.failing === dark.failing
      ? light.total >= dark.total
      : light.failing < dark.failing;
  return lightWins ? LIGHT_NEUTRAL_BACKDROP : DARK_NEUTRAL_BACKDROP;
}
