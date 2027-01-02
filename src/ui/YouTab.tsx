/**
 * Prototype Profile / "You" tab: banner, avatar, E2EE verified badge, status selector,
 * settings navigation (including Appearance, Privacy & Safety, Encryption Keys), and logout.
 */
import { useEffect, useState } from 'react';
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useActivePostRecoveryCooldown } from '../hooks/useActivePostRecoveryCooldown';
import { useSession } from '../state/session';
import { useProfileStore } from '../stores/profileStore';
import { useUIStore } from '../stores/uiStore';
import type { PresenceStatus } from '../types/auth';
import { AccountSettingsScreen } from './AccountSettingsScreen';
import { AppearanceScreen } from './AppearanceScreen';
import { Avatar } from './components/Avatar';
import { Icon } from './components/Icon';
import { PostRecoveryCooldownBanner } from './components/PostRecoveryCooldownBanner';
import { useIdentityImageSource } from './components/useIdentityImageSource';
import { EncryptionKeysScreen } from './EncryptionKeysScreen';
import { PrivacySafetyScreen } from './PrivacySafetyScreen';
import { SecuritySettingsScreen } from './SecuritySettingsScreen';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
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
  'Security',
  'Appearance',
  'Privacy & Safety',
  'Encryption Keys',
  'Notifications',
  'About Concord',
] as const;

type SettingsRowLabel = (typeof SETTINGS_ROWS)[number];

export function YouTab() {
  const theme = useTheme();
  const api = useSession(s => s.api);
  const signOut = useSession(s => s.signOut);
  const lockSessionKeys = useSession(s => s.lockSessionKeys);
  const profile = useProfileStore(s => s.profile);
  const setProfile = useProfileStore(s => s.setProfile);
  const presenceStatus = useUIStore(s => s.presenceStatus);
  const setPresenceStatus = useUIStore(s => s.setPresenceStatus);
  const cooldown = useActivePostRecoveryCooldown();
  const [showAccount, setShowAccount] = useState(false);
  const [showSecurity, setShowSecurity] = useState(false);
  const [showAppearance, setShowAppearance] = useState(false);
  const [showEncryptionKeys, setShowEncryptionKeys] = useState(false);
  const [showPrivacySafety, setShowPrivacySafety] = useState(false);
  const [bannerFailedUri, setBannerFailedUri] = useState<string | null>(null);
  const bannerSource = useIdentityImageSource(
    profile?.headerImageUrl,
    api?.apiOrigin,
  );
  const activeBanner =
    bannerSource && bannerSource.uri !== bannerFailedUri
      ? bannerSource
      : undefined;

  useEffect(() => {
    let live = true;
    if (!api || typeof api.getMe !== 'function') return;
    api
      .getMe()
      .then(p => {
        if (!live) return;
        setProfile(p);
        useSession.getState().applyProfileRecoveryMetadata(api, p);
      })
      .catch(() => {
        // Keep graceful fallback display when offline or mocked.
      });
    return () => {
      live = false;
    };
  }, [api, setProfile]);

  if (showAccount) {
    return <AccountSettingsScreen onBack={() => setShowAccount(false)} />;
  }

  if (showSecurity) {
    return <SecuritySettingsScreen onBack={() => setShowSecurity(false)} />;
  }

  if (showAppearance) {
    return <AppearanceScreen onBack={() => setShowAppearance(false)} />;
  }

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
      <View style={[styles.banner, { backgroundColor: theme.bgTertiary }]}>
        {activeBanner ? (
          <Image
            accessibilityLabel={`${displayName} profile banner`}
            source={activeBanner}
            resizeMode="cover"
            onError={() => setBannerFailedUri(activeBanner.uri)}
            style={styles.bannerImage}
          />
        ) : null}
      </View>
      <View style={styles.profileBody}>
        <View style={styles.avatarRow}>
          <Avatar
            name={displayName}
            size={76}
            colorScheme={profile?.colorScheme}
            imageUrl={profile?.avatarUrl}
            serverBase={api?.apiOrigin}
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

        <Text
          style={[
            bodyFontStyle(12, true),
            styles.sectionLabel,
            { color: theme.textMuted },
          ]}
        >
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

        {cooldown.active ? (
          <View style={styles.cooldownWrap}>
            <PostRecoveryCooldownBanner
              compact
              cooldownUntil={cooldown.cooldownUntil}
            />
          </View>
        ) : null}

        <View
          style={[
            styles.settingsGroup,
            { backgroundColor: theme.bgSecondary, borderColor: theme.border },
          ]}
        >
          {SETTINGS_ROWS.map((label, idx) => {
            const rowHandlers: Partial<Record<SettingsRowLabel, () => void>> = {
              Account: () => setShowAccount(true),
              Security: () => setShowSecurity(true),
              Appearance: () => setShowAppearance(true),
              'Encryption Keys': () => setShowEncryptionKeys(true),
              'Privacy & Safety': () => setShowPrivacySafety(true),
            };
            const onPress = rowHandlers[label];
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
                </Text>
                <Icon name="chevron-right" size={18} color={theme.textMuted} />
              </>
            );
            if (onPress) {
              return (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  style={rowStyle}
                  onPress={onPress}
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
  banner: { height: 112, overflow: 'hidden' },
  bannerImage: { width: '100%', height: '100%' },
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
  cooldownWrap: {
    marginTop: 14,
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
