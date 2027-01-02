/**
 * Shared themed TextInput for Settings › Account and Settings › Security forms.
 */
import { StyleSheet, TextInput, type TextInputProps } from 'react-native';
import { radii, useTheme } from '../theme';

export interface AccountFormInputProps extends TextInputProps {
  readonly label: string;
}

export function AccountFormInput({
  label,
  style,
  ...rest
}: Readonly<AccountFormInputProps>) {
  const theme = useTheme();
  return (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor={theme.textMuted}
      autoCapitalize="none"
      autoCorrect={false}
      style={[
        styles.input,
        {
          color: theme.text,
          backgroundColor: theme.bgTertiary,
          borderColor: theme.border,
        },
        style,
      ]}
      {...rest}
    />
  );
}

const styles = StyleSheet.create({
  input: {
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
});
