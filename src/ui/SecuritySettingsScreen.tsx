/**
 * Settings › Security screen: post-recovery cooldown banner and toggle between
 * password change and in-session forgot-password reset.
 */
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useActivePostRecoveryCooldown } from '../hooks/useActivePostRecoveryCooldown';
import { ForgotPasswordInSessionFlow } from './components/ForgotPasswordInSessionFlow';
import { Icon } from './components/Icon';
import { PasswordChangeSection } from './components/PasswordChangeSection';
import { PostRecoveryCooldownBanner } from './components/PostRecoveryCooldownBanner';
import { bodyFontStyle, displayFontStyle, useTheme } from './theme';

export interface SecuritySettingsScreenProps {
  readonly onBack: () => void;
}

export function SecuritySettingsScreen({
  onBack,
}: Readonly<SecuritySettingsScreenProps>) {
  const theme = useTheme();
  const cooldown = useActivePostRecoveryCooldown();
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={onBack}
          hitSlop={10}
          style={styles.backBtn}
        >
          <Icon name="chevron-left" size={20} color={theme.accent} />
          <Text style={[bodyFontStyle(15, true), { color: theme.accent }]}>
            Back
          </Text>
        </Pressable>
        <Text style={[displayFontStyle(20), { color: theme.text }]}>
          Security
        </Text>
      </View>

      <View style={styles.body}>
        {cooldown.active ? (
          <PostRecoveryCooldownBanner cooldownUntil={cooldown.cooldownUntil} />
        ) : null}

        {showForgotPassword ? (
          <ForgotPasswordInSessionFlow
            onCancel={() => setShowForgotPassword(false)}
            onComplete={() => setShowForgotPassword(false)}
          />
        ) : (
          <PasswordChangeSection
            onOpenForgotPassword={() => setShowForgotPassword(true)}
          />
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 32 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  body: {
    padding: 16,
    gap: 14,
  },
});
