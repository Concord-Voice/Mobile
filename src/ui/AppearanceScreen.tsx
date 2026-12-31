/**
 * Settings › Appearance screen matching Desktop: Theme switcher and Message Density.
 */
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  MESSAGE_DENSITIES,
  THEME_NAMES,
  useUIStore,
} from '../stores/uiStore';
import { Icon } from './components/Icon';
import {
  bodyFontStyle,
  displayFontStyle,
  radii,
  THEMES,
  useTheme,
} from './theme';

export interface AppearanceScreenProps {
  onBack: () => void;
}

export function AppearanceScreen({ onBack }: Readonly<AppearanceScreenProps>) {
  const theme = useTheme();
  const currentTheme = useUIStore(s => s.theme);
  const setTheme = useUIStore(s => s.setTheme);
  const density = useUIStore(s => s.density);
  const setDensity = useUIStore(s => s.setDensity);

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
          Appearance
        </Text>
      </View>

      <View style={styles.body}>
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
                    backgroundColor: active
                      ? theme.bgActive
                      : theme.bgSecondary,
                    borderColor: active ? theme.accent : theme.border,
                  },
                ]}
                onPress={() => setDensity(d)}
              >
                <Text
                  style={[bodyFontStyle(13.5, active), { color: theme.text }]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 28 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  body: {
    paddingHorizontal: 16,
    gap: 8,
  },
  sectionLabel: {
    marginTop: 18,
    marginBottom: 4,
    letterSpacing: 0.6,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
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
});
