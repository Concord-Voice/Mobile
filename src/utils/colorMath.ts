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
