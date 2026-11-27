import React from 'react';
import { StyleSheet, Text, TextInput, TextInputProps, View } from 'react-native';
import { colors, radius, spacing, typography } from '@/theme';

interface FieldProps extends TextInputProps {
  label?: string;
  hint?: string;
  error?: string | null;
  right?: React.ReactNode;
}

export function Field({ label, hint, error, right, style, multiline, ...props }: FieldProps) {
  return (
    <View style={styles.wrapper}>
      {label ? <Text style={styles.label}>{label}</Text> : null}
      <View style={[styles.inputRow, multiline && styles.inputRowMultiline, error ? styles.inputError : null]}>
        <TextInput
          {...props}
          multiline={multiline}
          placeholderTextColor={colors.textFaint}
          style={[styles.input, multiline && styles.multiline, style]}
        />
        {right ? <View style={styles.right}>{right}</View> : null}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { marginBottom: spacing.md },
  label: { ...typography.small, fontWeight: '600', color: colors.textMuted, marginBottom: 6 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
  },
  inputRowMultiline: { alignItems: 'flex-start', paddingVertical: spacing.sm },
  inputError: { borderColor: colors.danger },
  input: { flex: 1, color: colors.text, fontSize: 15, paddingVertical: 12, minHeight: 46 },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  right: { marginLeft: spacing.sm },
  hint: { ...typography.tiny, marginTop: 5, color: colors.textFaint },
  error: { ...typography.tiny, marginTop: 5, color: colors.danger },
});
