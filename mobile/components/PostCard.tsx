import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { colors, radius, spacing, typography } from '@/theme';
import type { Post } from '@/services/api';
import { StatusBadge } from './StatusBadge';
import { formatRelative } from '@/utils/format';

export function PostCard({ post }: { post: Post }) {
  const router = useRouter();
  const preview = post.contenu.replace(/\s+/g, ' ').trim();

  return (
    <Pressable
      onPress={() => router.push(`/post/${post.id}`)}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.topRow}>
        <View style={styles.repoRow}>
          <Ionicons
            name={post.event_type === 'release' ? 'pricetag-outline' : 'git-branch-outline'}
            size={14}
            color={colors.textMuted}
          />
          <Text style={styles.repo} numberOfLines={1}>
            {post.repo_source}
          </Text>
        </View>
        <StatusBadge status={post.statut} />
      </View>

      <Text style={styles.preview} numberOfLines={3}>
        {preview}
      </Text>

      <View style={styles.metaRow}>
        <Text style={styles.meta}>{formatRelative(post.created_at)}</Text>
        {post.event_ref ? <Text style={styles.meta}>· {post.event_ref}</Text> : null}
        {post.ai_provider ? (
          <View style={styles.aiTag}>
            <Ionicons name="sparkles" size={10} color={colors.primary} />
            <Text style={styles.aiText} numberOfLines={1}>
              {post.ai_model || post.ai_provider}
            </Text>
          </View>
        ) : null}
      </View>

      {post.statut === 'failed' && post.error ? (
        <Text style={styles.error} numberOfLines={2}>
          {post.error}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    marginBottom: spacing.md,
  },
  pressed: { opacity: 0.86 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  repoRow: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: spacing.sm },
  repo: { ...typography.small, color: colors.text, fontWeight: '700', marginLeft: 6, flexShrink: 1 },
  preview: { ...typography.body, color: colors.text, lineHeight: 21 },
  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.md, flexWrap: 'wrap' },
  meta: { ...typography.tiny, marginRight: 6 },
  aiTag: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.primarySoft,
    borderRadius: radius.pill,
    paddingHorizontal: 7,
    paddingVertical: 2,
    marginLeft: 4,
    maxWidth: 180,
  },
  aiText: { fontSize: 10, color: colors.primary, fontWeight: '700', marginLeft: 3 },
  error: { ...typography.tiny, color: colors.danger, marginTop: spacing.sm },
});
