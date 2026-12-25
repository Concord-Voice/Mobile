/**
 * Static preset color scheme registry (15 presets including the 4 prototype themes).
 * Ported from Desktop desktop/src/renderer/utils/ui/schemeColors.ts (RN-compatible,
 * zero DOM / CSSProperties dependencies).
 */
import { deriveBrandPair, isValidHex } from './colorMath';

export interface SchemeAccentColors {
  accentPrimary: string;
  accentSecondary: string;
  fill: string;
  text: string;
}

export const PROTOTYPE_THEME_NAMES = [
  'concord',
  'leviathan',
  'foxden',
  'hacker',
] as const;

export type PrototypeThemeName = (typeof PROTOTYPE_THEME_NAMES)[number];

export const SCHEME_ACCENTS: Readonly<
  Record<string, readonly [primary: string, secondary: string]>
> = {
  concord: ['#fa709a', '#ffe13f'],
  morky: ['#e63946', '#ff6b35'],
  bardic: ['#c471ed', '#f64f8e'],
  hacker: ['#00ff41', '#00ee38'],
  foxden: ['#ff6d00', '#ff9100'],
  spooky: ['#ff6a00', '#8b20aa'],
  leviathan: ['#0ea5e9', '#06b6d4'],
  grassynill: ['#6b8e23', '#8b7355'],
  cottoncandy: ['#ff6ea8', '#40c8ff'],
  driftwood: ['#c8a46c', '#a07848'],
  eclipse: ['#cc0000', '#880000'],
  midnightsky: ['#6d8cff', '#a78bfa'],
  agency: ['#e0004e', '#017fa4'],
  defacto: ['#58a6ff', '#79c0ff'],
  pride: ['#ff4d9e', '#3b9eff'],
};

const PRESET_COLORS: Record<string, SchemeAccentColors> = Object.create(null);
for (const [name, [p, s]] of Object.entries(SCHEME_ACCENTS)) {
  const { fill, text } = deriveBrandPair(p, s);
  PRESET_COLORS[name] = { accentPrimary: p, accentSecondary: s, fill, text };
}

export function resolvePresetColors(
  scheme: string | null | undefined,
): SchemeAccentColors {
  if (!scheme) {
    return PRESET_COLORS.concord;
  }
  return PRESET_COLORS[scheme.toLowerCase()] ?? PRESET_COLORS.concord;
}

function parseJsonColorScheme(raw: string): SchemeAccentColors | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as {
      scheme?: unknown;
      accent_primary?: unknown;
      accent_secondary?: unknown;
    };
    if (
      typeof rec.accent_primary === 'string' &&
      isValidHex(rec.accent_primary)
    ) {
      const secondary =
        typeof rec.accent_secondary === 'string' &&
        isValidHex(rec.accent_secondary)
          ? rec.accent_secondary
          : rec.accent_primary;
      const { fill, text } = deriveBrandPair(rec.accent_primary, secondary);
      return {
        accentPrimary: rec.accent_primary,
        accentSecondary: secondary,
        fill,
        text,
      };
    }
    if (typeof rec.scheme === 'string') {
      return resolvePresetColors(rec.scheme);
    }
  } catch {
    // Fall back to default Concord preset.
  }
  return null;
}

export function resolveUserColors(
  colorScheme: string | null | undefined,
): SchemeAccentColors {
  if (!colorScheme) {
    return PRESET_COLORS.concord;
  }
  const direct = PRESET_COLORS[colorScheme.toLowerCase()];
  if (direct) {
    return direct;
  }
  if (colorScheme.startsWith('{')) {
    return parseJsonColorScheme(colorScheme) ?? PRESET_COLORS.concord;
  }
  return PRESET_COLORS.concord;
}

export function identityInitialStyle(
  colors: Pick<SchemeAccentColors, 'fill' | 'text'> | null | undefined,
): { backgroundColor: string; color: string } | undefined {
  return colors
    ? { backgroundColor: colors.fill, color: colors.text }
    : undefined;
}
