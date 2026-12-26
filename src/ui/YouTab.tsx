/**
 * Prototype Profile / "You" tab: avatar, E2EE verified badge, status selector,
 * 4-theme switcher, message density toggle, account/security rows, and logout.
 */
import { useEffect, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSession } from '../state/session';
import { useProfileStore } from '../stores/profileStore';
import {
  MESSAGE_DENSITIES,
  THEME_NAMES,
  useUIStore,
} from '../stores/uiStore';
import type { PresenceStatus } from '../types/auth';
import { Avatar } from './components/Avatar';
import { EncryptionKeysScreen } from './EncryptionKeysScreen';
import { PrivacySafetyScreen } from './PrivacySafetyScreen';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
  THEMES,
  useTheme,
} from './theme';

const STATUS_OPTIONS: ReadonlyArray<{
  value: PresenceStatus;
  label: string;
  color: string;
}> = [
  { value: 'online', label: 'Online', color: '#1aaa55' },
  { value: 'dnd', label: 'DND', color: '#f04747' },
  { value: 'invisible', label: 'Hidden', color: '#7f7f9e' },
];

const SETTINGS_ROWS = [
  'Account',
  'Privacy & Safety',
  'Encryption Keys',
  'Notifications',
  'About Concord',
] as const;

function AppearanceSection() {
  const theme = useTheme();
  const currentTheme = useUIStore(s => s.theme);
  const setTheme = useUIStore(s => s.setTheme);
  const density = useUIStore(s => s.density);
  const setDensity = useUIStore(s => s.setDensity);

  return (
    <>
      <Text
        style={[
          bodyFontStyle(12, true),
          styles.sectionLabel,
          { color: theme.textMuted },
        ]}
      >
        THEME
      </Text>
      <View style={styles.pillRow}>
        {THEME_NAMES.map(name => {
          const t = THEMES[name];
          const active = currentTheme === name;
          return (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityLabel={`${t.label} theme`}
              accessibilityState={{ selected: active }}
              style={[
                styles.themeChip,
                {
                  backgroundColor: t.bgSecondary,
                  borderColor: active ? t.accent : theme.border,
                },
              ]}
              onPress={() => setTheme(name)}
            >
              <View style={[styles.swatch, { backgroundColor: t.accent }]} />
              <Text style={[bodyFontStyle(13, active), { color: t.text }]}>
                {t.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text
        style={[
          bodyFontStyle(12, true),
          styles.sectionLabel,
          { color: theme.textMuted },
        ]}
      >
        MESSAGE DENSITY
      </Text>
      <View style={styles.pillRow}>
        {MESSAGE_DENSITIES.map(d => {
          const active = density === d;
          const label = d === 'comfortable' ? 'Comfortable' : 'Compact';
          return (
            <Pressable
              key={d}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.densityBtn,
                {
                  backgroundColor: active ? theme.bgActive : theme.bgSecondary,
                  borderColor: active ? theme.accent : theme.border,
                },
              ]}
              onPress={() => setDensity(d)}
            >
              <Text style={[bodyFontStyle(13.5, active), { color: theme.text }]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

export function YouTab() {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const signOut = useSession(s => s.signOut);
  const lockSessionKeys = useSession(s => s.lockSessionKeys);
  const needsKeyUpgrade = useSession(s => s.needsKeyUpgrade);
  const profile = useProfileStore(s => s.profile);
  const setProfile = useProfileStore(s => s.setProfile);
  const presenceStatus = useUIStore(s => s.presenceStatus);
  const setPresenceStatus = useUIStore(s => s.setPresenceStatus);
  const [showEncryptionKeys, setShowEncryptionKeys] = useState(false);
  const [showPrivacySafety, setShowPrivacySafety] = useState(false);

  useEffect(() => {
    let live = true;
    if (!api || typeof api.getMe !== 'function') return;
    api
      .getMe()
      .then(p => {
        if (live) setProfile(p);
      })
      .catch(() => {
        // Keep graceful fallback display when offline or mocked.
      });
    return () => {
      live = false;
    };
  }, [api, setProfile]);

  if (showEncryptionKeys) {
    return <EncryptionKeysScreen onBack={() => setShowEncryptionKeys(false)} />;
  }

  if (showPrivacySafety) {
    return (
      <PrivacySafetyScreen
        onBack={() => setShowPrivacySafety(false)}
        onLockNow={() => {
          lockSessionKeys().catch(() => {});
        }}
      />
    );
  }

  const displayName = profile?.displayName ?? profile?.username ?? 'You';
  const usernameTag = profile ? `@${profile.username}` : 'Signed in';

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={[styles.banner, { backgroundColor: theme.bgTertiary }]} />
      <View style={styles.profileBody}>
        <View style={styles.avatarRow}>
          <Avatar
            name={displayName}
            size={76}
            colorScheme={profile?.colorScheme}
            imageUrl={profile?.avatarUrl}
            status={presenceStatus}
            borderColor={theme.bgPrimary}
          />
        </View>
        <Text style={[displayFontStyle(22), { color: theme.text }]}>
          {displayName}
        </Text>
        <Text style={[bodyFontStyle(13.5), { color: theme.textMuted }]}>
          {usernameTag}
        </Text>

        <View
          style={[
            styles.e2eeCard,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          <View style={styles.e2eeRow}>
            <Text style={[bodyFontStyle(13), { color: theme.textSecondary }]}>
              End-to-end encrypted ·
            </Text>
            <Text style={[bodyFontStyle(13, true), { color: theme.success }]}>
              keys stored locally
            </Text>
          </View>
        </View>

        <Text style={[bodyFontStyle(12, true), styles.sectionLabel, { color: theme.textMuted }]}>
          STATUS
        </Text>
        <View style={styles.pillRow}>
          {STATUS_OPTIONS.map(opt => {
            const active = presenceStatus === opt.value;
            return (
              <Pressable
                key={opt.value}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.statusPill,
                  {
                    backgroundColor: active ? theme.bgActive : theme.bgSecondary,
                    borderColor: active ? theme.accent : theme.border,
                  },
                ]}
                onPress={() => setPresenceStatus(opt.value)}
              >
                <View style={[styles.dot, { backgroundColor: opt.color }]} />
                <Text style={[bodyFontStyle(12.5, active), { color: theme.text }]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <AppearanceSection />

        <View
          style={[
            styles.settingsGroup,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          {SETTINGS_ROWS.map((label, idx) => {
            const isKeys = label === 'Encryption Keys';
            const isPrivacy = label === 'Privacy & Safety';
            const rowStyle = [
              styles.settingsRow,
              idx < SETTINGS_ROWS.length - 1 && {
                borderBottomColor: theme.border,
                borderBottomWidth: StyleSheet.hairlineWidth,
              },
            ];
            const inner = (
              <>
                <Text style={[bodyFontStyle(15), { color: theme.text }]}>
                  {label}
                  {isKeys && needsKeyUpgrade ? ' (Upgrade)' : ''}
                </Text>
                <Text style={[bodyFontStyle(16), { color: theme.textMuted }]}>
                  ›
                </Text>
              </>
            );
            if (isKeys) {
              return (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityLabel="Encryption Keys"
                  style={rowStyle}
                  onPress={() => setShowEncryptionKeys(true)}
                >
                  {inner}
                </Pressable>
              );
            }
            if (isPrivacy) {
              return (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityLabel="Privacy & Safety"
                  style={rowStyle}
                  onPress={() => setShowPrivacySafety(true)}
                >
                  {inner}
                </Pressable>
              );
            }
            return (
              <View key={label} style={rowStyle}>
                {inner}
              </View>
            );
          })}
        </View>

        <Pressable
          accessibilityRole="button"
          style={[styles.signOut, { borderColor: theme.danger }]}
          onPress={signOut}
        >
          <Text style={[bodyFontStyle(15.5, true), { color: theme.danger }]}>
            Log out
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 28 },
  banner: { height: 76 },
  profileBody: { paddingHorizontal: 16, gap: 6 },
  avatarRow: { marginTop: -38, marginBottom: 4 },
  e2eeCard: {
    marginTop: 10,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  e2eeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    alignItems: 'center',
  },
  sectionLabel: {
    marginTop: 16,
    marginBottom: 2,
    letterSpacing: 0.6,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  dot: { width: 9, height: 9, borderRadius: 4.5 },
  themeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1.5,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  swatch: { width: 12, height: 12, borderRadius: 6 },
  densityBtn: {
    flex: 1,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingVertical: 10,
    alignItems: 'center',
  },
  settingsGroup: {
    marginTop: 18,
    borderWidth: 1,
    borderRadius: radii.lg,
    overflow: 'hidden',
  },
  settingsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  signOut: {
    marginTop: 18,
    paddingVertical: 13,
    borderRadius: radii.md,
    borderWidth: 1,
    alignItems: 'center',
  },
});
