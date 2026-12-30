import { Platform, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {
  type CurrentUserProfile,
  sanitizeProfileImageUrl,
  useProfileStore,
} from '../stores/profileStore';
import { resetAllStores } from '../stores/resetAll';
import {
  MESSAGE_DENSITIES,
  type MessageDensity,
  THEME_NAMES,
  type ThemeName,
  useUIStore,
} from '../stores/uiStore';
import {
  bodyFontStyle,
  colors,
  displayFontStyle,
  FONT_BODY,
  FONT_DISPLAY,
  getTheme,
  radii,
  spacing,
  THEMES,
  useTheme,
} from '../ui/theme';

const originalPlatformOs = Platform.OS;
let mounted: ReactTestRenderer.ReactTestRenderer | null = null;

function setPlatformOs(os: 'ios' | 'android'): void {
  Object.defineProperty(Platform, 'OS', {
    value: os,
    writable: true,
    configurable: true,
  });
}

afterEach(async () => {
  await ReactTestRenderer.act(async () => {
    mounted?.unmount();
  });
  mounted = null;
  setPlatformOs(originalPlatformOs as 'ios' | 'android');
  useUIStore.getState().reset();
  useProfileStore.getState().reset();
});

describe('theme tokens and helpers', () => {
  it('defines all four themes with audited contrast tokens and concord default', () => {
    expect(Object.keys(THEMES).sort()).toEqual(
      ['concord', 'foxden', 'hacker', 'leviathan'],
    );
    for (const name of THEME_NAMES) {
      expect(THEMES[name].name).toBe(name);
      expect(THEMES[name].label.length).toBeGreaterThan(0);
    }

    expect(THEMES.foxden.linkColor).toBe('#80d8ff');
    expect(THEMES.hacker.onAccent).toBe('#000000');
    expect(colors).toBe(THEMES.concord);
    expect(spacing.md).toBe(12);
    expect(radii.pill).toBe(999);
  });

  it('resolves valid themes and falls back safely on prototype or unknown keys', () => {
    expect(getTheme('concord')).toBe(THEMES.concord);
    expect(getTheme('leviathan')).toBe(THEMES.leviathan);
    expect(getTheme('foxden')).toBe(THEMES.foxden);
    expect(getTheme('hacker')).toBe(THEMES.hacker);

    expect(getTheme('constructor' as ThemeName)).toBe(THEMES.concord);
    expect(getTheme('toString' as ThemeName)).toBe(THEMES.concord);
    expect(getTheme('unknown' as ThemeName)).toBe(THEMES.concord);
  });

  it('formats displayFontStyle and bodyFontStyle per platform', () => {
    setPlatformOs('ios');
    expect(displayFontStyle(24)).toEqual({
      fontFamily: FONT_DISPLAY,
      fontSize: 24,
    });
    expect(bodyFontStyle(14)).toEqual({
      fontFamily: FONT_BODY,
      fontSize: 14,
    });
    expect(bodyFontStyle(14, true)).toEqual({
      fontFamily: FONT_BODY,
      fontSize: 14,
      fontWeight: '700',
    });

    setPlatformOs('android');
    expect(displayFontStyle(24)).toEqual({
      fontFamily: FONT_DISPLAY,
      fontSize: 24,
      fontWeight: 'normal',
    });
    expect(bodyFontStyle(14, false)).toEqual({
      fontFamily: FONT_BODY,
      fontSize: 14,
    });
    expect(bodyFontStyle(14, true)).toEqual({
      fontSize: 14,
      fontWeight: '700',
    });
  });

  it('useTheme subscribes to active theme updates from uiStore', async () => {
    function Probe() {
      const theme = useTheme();
      return <Text>{theme.name}</Text>;
    }

    await ReactTestRenderer.act(async () => {
      mounted = ReactTestRenderer.create(<Probe />);
    });
    expect(mounted?.root.findByType(Text).props.children).toBe('concord');

    await ReactTestRenderer.act(async () => {
      useUIStore.getState().setTheme('hacker');
    });
    expect(mounted?.root.findByType(Text).props.children).toBe('hacker');
  });
});

describe('useUIStore', () => {
  it('updates valid themes and densities while rejecting invalid values', () => {
    for (const name of THEME_NAMES) {
      useUIStore.getState().setTheme(name);
      expect(useUIStore.getState().theme).toBe(name);
    }
    useUIStore.getState().setTheme('invalid-theme' as ThemeName);
    useUIStore.getState().setTheme('constructor' as ThemeName);
    expect(useUIStore.getState().theme).toBe('hacker');

    for (const density of MESSAGE_DENSITIES) {
      useUIStore.getState().setDensity(density);
      expect(useUIStore.getState().density).toBe(density);
    }
    useUIStore.getState().setDensity('ultra' as MessageDensity);
    expect(useUIStore.getState().density).toBe('compact');
  });

  it('toggles folder expansion and rejects prototype pollution keys', () => {
    const ui = useUIStore.getState();
    ui.toggleFolder('fld-1');
    expect(useUIStore.getState().expandedFolderIds).toEqual({ 'fld-1': true });

    ui.toggleFolder('fld-2');
    expect(useUIStore.getState().expandedFolderIds).toEqual({
      'fld-1': true,
      'fld-2': true,
    });

    ui.toggleFolder('fld-1');
    expect(useUIStore.getState().expandedFolderIds).toEqual({
      'fld-1': false,
      'fld-2': true,
    });

    ui.toggleFolder('__proto__');
    ui.toggleFolder('constructor');
    ui.toggleFolder('prototype');
    const expanded = useUIStore.getState().expandedFolderIds;
    expect(Object.prototype.hasOwnProperty.call(expanded, '__proto__')).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(expanded, 'constructor')).toBe(
      false,
    );
    expect(Object.prototype.hasOwnProperty.call(expanded, 'prototype')).toBe(
      false,
    );
    expect(expanded).toEqual({ 'fld-1': false, 'fld-2': true });
  });

  it('updates presenceStatus and connectionState', () => {
    useUIStore.getState().setPresenceStatus('dnd');
    useUIStore.getState().setConnectionState('offline');
    expect(useUIStore.getState().presenceStatus).toBe('dnd');
    expect(useUIStore.getState().connectionState).toBe('offline');

    useUIStore.getState().setConnectionState('reconnecting');
    expect(useUIStore.getState().connectionState).toBe('reconnecting');

    useUIStore.getState().setConnectionState('just_connected');
    expect(useUIStore.getState().connectionState).toBe('just_connected');
  });

  it('resetSessionState preserves theme and density while clearing transient shell state', () => {
    const ui = useUIStore.getState();
    ui.setTheme('foxden');
    ui.setDensity('compact');
    ui.toggleFolder('fld-1');
    ui.setPresenceStatus('invisible');
    ui.setConnectionState('offline');

    ui.resetSessionState();

    const state = useUIStore.getState();
    expect(state.theme).toBe('foxden');
    expect(state.density).toBe('compact');
    expect(state.expandedFolderIds).toEqual({});
    expect(state.presenceStatus).toBe('online');
    expect(state.connectionState).toBe('connected');

    state.reset();
    expect(useUIStore.getState().theme).toBe('concord');
    expect(useUIStore.getState().density).toBe('comfortable');
  });
});

describe('sanitizeProfileImageUrl, useProfileStore, and resetAllStores', () => {
  it('allows https and same-origin relative URLs while rejecting unsafe inputs', () => {
    expect(
      sanitizeProfileImageUrl('  https://cdn.example.test/avatar.png  '),
    ).toBe('https://cdn.example.test/avatar.png');
    expect(
      sanitizeProfileImageUrl(
        '/api/v1/media/avatar.png',
        'https://chat.example.test',
      ),
    ).toBe('https://chat.example.test/api/v1/media/avatar.png');

    expect(sanitizeProfileImageUrl('/api/v1/media/avatar.png')).toBeUndefined();
    expect(
      sanitizeProfileImageUrl(
        '//evil.example.test/a.png',
        'https://chat.example.test',
      ),
    ).toBeUndefined();
    expect(
      sanitizeProfileImageUrl('http://cdn.example.test/a.png'),
    ).toBeUndefined();
    expect(sanitizeProfileImageUrl('java' + 'script:alert(1)')).toBeUndefined();
    expect(
      sanitizeProfileImageUrl('data:image/png;base64,AAAA'),
    ).toBe('data:image/png;base64,AAAA');
    expect(
      sanitizeProfileImageUrl('data:image/svg+xml;base64,AAAA'),
    ).toBeUndefined();
    expect(
      sanitizeProfileImageUrl('https://user:pass@cdn.example.test/a.png'),
    ).toBeUndefined();
    expect(
      sanitizeProfileImageUrl('https://user@cdn.example.test/a.png'),
    ).toBeUndefined();
    expect(sanitizeProfileImageUrl(null)).toBeUndefined();
    expect(sanitizeProfileImageUrl(undefined)).toBeUndefined();
    expect(sanitizeProfileImageUrl('   ')).toBeUndefined();
    expect(sanitizeProfileImageUrl('not a url')).toBeUndefined();
  });

  it('manages profileStore state and clears via resetAllStores while preserving UI prefs', () => {
    const profile: CurrentUserProfile = {
      id: 'u-1',
      email: 'alice@example.test',
      username: 'alice',
      displayName: 'Alice',
      avatarUrl: 'https://cdn.example.test/a.png',
      headerImageUrl: 'https://cdn.example.test/h.png',
      colorScheme: 'leviathan',
      emailVerified: true,
    };

    useProfileStore.getState().setLoading(true);
    useProfileStore.getState().setError('network error');
    expect(useProfileStore.getState().loading).toBe(true);
    expect(useProfileStore.getState().error).toBe('network error');

    useProfileStore.getState().setProfile(profile);
    expect(useProfileStore.getState().profile).toEqual(profile);
    expect(useProfileStore.getState().error).toBeNull();

    useUIStore.getState().setTheme('leviathan');
    useUIStore.getState().setDensity('compact');
    useUIStore.getState().toggleFolder('fld-9');
    useUIStore.getState().setPresenceStatus('dnd');
    useUIStore.getState().setConnectionState('offline');

    resetAllStores();

    expect(useProfileStore.getState().profile).toBeNull();
    expect(useProfileStore.getState().loading).toBe(false);
    expect(useProfileStore.getState().error).toBeNull();

    expect(useUIStore.getState().theme).toBe('leviathan');
    expect(useUIStore.getState().density).toBe('compact');
    expect(useUIStore.getState().expandedFolderIds).toEqual({});
    expect(useUIStore.getState().presenceStatus).toBe('online');
    expect(useUIStore.getState().connectionState).toBe('connected');
  });
});
