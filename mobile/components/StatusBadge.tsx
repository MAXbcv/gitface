import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, radius, spacing } from '@/theme';
import type { PostStatus } from '@/services/api';

const MAP: Record<PostStatus, { label: string; color: string; bg: string; dot: string }> = {
  pending: { label: 'En attente', color: colors.info, bg: colors.infoSoft, dot: '⏱' },
  pending_approval: { label: 'À valider', color: colors.warning, bg: colors.warningSoft, dot: '⏳' },
  publishing: { label: 'Publication…', color: colors.primary, bg: colors.primarySoft, dot: '↗' },
  published: { label: 'Publié', color: colors.success, bg: colors.successSoft, dot: '✓' },
  failed: { label: 'Échec', color: colors.danger, bg: colors.dangerSoft, dot: '!' },
  cancelled: { label: 'Annulé', color: colors.textFaint, bg: 'rgba(100,116,139,0.14)', dot: '×' },
};

export function StatusBadge({ status }: { status: PostStatus }) {
  const config = MAP[status] || MAP.pending;
  return (
    <View style={[styles.badge, { backgroundColor: config.bg, borderColor: config.color }]}>
      <Text style={[styles.dot, { color: config.color }]}>{config.dot}</Text>
      <Text style={[styles.label, { color: config.color }]}>{config.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 3,
  },
  dot: { fontSize: 11, fontWeight: '800', marginRight: 5 },
  label: { fontSize: 11, fontWeight: '700', letterSpacing: 0.2 },
});
