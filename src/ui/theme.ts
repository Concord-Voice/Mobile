/**
 * 4-Theme design system ported from the approved mobile design prototype
 * (`Hosted` b54509398:prototypes/mobile-client/Concord Voice Mobile.dc.html)
 * with WCAG-audited contrast tokens.
 *
 * Preserves the backward-compatible `colors` export (Concord dark scheme)
 * for legacy screens and tests.
 */
import { Platform, type TextStyle } from 'react-native';
import { type ThemeName, useUIStore } from '../stores/uiStore';

export type { ThemeName, MessageDensity } from '../stores/uiStore';

export interface ThemeTokens {
  readonly name: ThemeName;
  readonly label: string;
  readonly bgPrimary: string;
  readonly bgSecondary: string;
  readonly bgTertiary: string;
  readonly bgHover: string;
  readonly bgActive: string;
  readonly border: string;
  readonly text: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly textTertiary: string;
  readonly accent: string;
  readonly accentSecondary: string;
  readonly accentHover: string;
  readonly linkColor: string;
  readonly onBrand: string;
  readonly onAccent: string;
  readonly success: string;
  readonly danger: string;
  readonly statusConnected: string;
  readonly statusConnecting: string;
  readonly statusDisconnected: string;
}

export const THEMES: Readonly<Record<ThemeName, ThemeTokens>> = {
  concord: {
    name: 'concord',
    label: 'Concord',
    bgPrimary: '#0d0821',
    bgSecondary: '#151028',
    bgTertiary: '#1d1630',
    bgHover: '#1a1230',
    bgActive: '#241e38',
    border: '#2a2440',
    text: '#ffffff',
    textSecondary: '#b8b8c8',
    textMuted: '#7f7f9e',
    textTertiary: '#5f5f7e',
    accent: '#fa709a',
    accentSecondary: '#ffe13f',
    accentHover: '#ff8bb0',
    linkColor: '#fa709a',
    onBrand: '#0d0821',
    onAccent: '#0d0821',
    success: '#43b581',
    danger: '#f04747',
    statusConnected: '#1aaa55',
    statusConnecting: '#e6b432',
    statusDisconnected: '#fa6464',
  },
  leviathan: {
    name: 'leviathan',
    label: 'Leviathan',
    bgPrimary: '#020c14',
    bgSecondary: '#061420',
    bgTertiary: '#0c1e2e',
    bgHover: '#0e2438',
    bgActive: '#142e44',
    border: '#122a3e',
    text: '#c8dce8',
    textSecondary: '#7aa0bc',
    textMuted: '#3e6880',
    textTertiary: '#2a4e66',
    accent: '#0ea5e9',
    accentSecondary: '#06b6d4',
    accentHover: '#38bdf8',
    linkColor: '#38bdf8',
    onBrand: '#020c14',
    onAccent: '#020c14',
    success: '#2dd4bf',
    danger: '#f43f5e',
    statusConnected: '#1aaa55',
    statusConnecting: '#e6b432',
    statusDisconnected: '#fa6464',
  },
  foxden: {
    name: 'foxden',
    label: 'Fox Den',
    bgPrimary: '#3d1e00',
    bgSecondary: '#4a2600',
    bgTertiary: '#5a3200',
    bgHover: '#6a3c08',
    bgActive: '#7a4810',
    border: '#6b3f10',
    text: '#ffe0b2',
    textSecondary: '#ffcc80',
    textMuted: '#c47a30',
    textTertiary: '#9a5a1e',
    accent: '#ff6d00',
    accentSecondary: '#ff9100',
    accentHover: '#ff8a24',
    // Audited WCAG contrast on Fox Den dark surfaces.
    linkColor: '#80d8ff',
    onBrand: '#261200',
    onAccent: '#261200',
    success: '#8bc34a',
    danger: '#ef5350',
    statusConnected: '#1aaa55',
    statusConnecting: '#e6b432',
    statusDisconnected: '#fa6464',
  },
  hacker: {
    name: 'hacker',
    label: 'Hacker',
    bgPrimary: '#000000',
    bgSecondary: '#080808',
    bgTertiary: '#111111',
    bgHover: '#181818',
    bgActive: '#202020',
    border: '#0a2a0a',
    text: '#00ff41',
    textSecondary: '#00cc33',
    textMuted: '#00801f',
    textTertiary: '#005818',
    accent: '#00ff41',
    accentSecondary: '#00ee38',
    accentHover: '#44ff77',
    linkColor: '#44ff77',
    onBrand: '#000000',
    onAccent: '#000000',
    success: '#00ff41',
    danger: '#ff2020',
    statusConnected: '#1aaa55',
    statusConnecting: '#e6b432',
    statusDisconnected: '#fa6464',
  },
};

/** Backward-compatible Concord dark tokens. */
export const colors = THEMES.concord;

/**
 * Bundled OTF font names verified from the binary `name` tables:
 * - Droidiga.otf: PostScript & Family both "Droidiga"
 * - SourceSans.otf: PostScript "SourceSansPro-Regular" (iOS), filename "SourceSans" (Android)
 *
 * Droidiga's stylized glyphs occupy lowercase slots; render Title Case, never ALL-CAPS.
 */
export const FONT_DISPLAY = 'Droidiga';
export const FONT_BODY = Platform.select({
  ios: 'SourceSansPro-Regular',
  android: 'SourceSans',
  default: 'SourceSans',
});

/** Display heading style — avoids bold fontWeight on Android single-weight OTFs. */
export function displayFontStyle(fontSize: number): TextStyle {
  return Platform.OS === 'android'
    ? { fontFamily: FONT_DISPLAY, fontSize, fontWeight: 'normal' }
    : { fontFamily: FONT_DISPLAY, fontSize };
}

/** Body text style — uses system bold on Android to avoid single-weight OTF fallback. */
export function bodyFontStyle(fontSize: number, bold = false): TextStyle {
  if (Platform.OS === 'android' && bold) {
    return { fontSize, fontWeight: '700' };
  }
  return bold
    ? { fontFamily: FONT_BODY, fontSize, fontWeight: '700' }
    : { fontFamily: FONT_BODY, fontSize };
}

export function getTheme(name: ThemeName): ThemeTokens {
  return Object.prototype.hasOwnProperty.call(THEMES, name)
    ? THEMES[name]
    : THEMES.concord;
}

export function useTheme(): ThemeTokens {
  const themeName = useUIStore(s => s.theme);
  return getTheme(themeName);
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radii = {
  sm: 8,
  md: 12,
  lg: 14,
  xl: 18,
  pill: 999,
} as const;
