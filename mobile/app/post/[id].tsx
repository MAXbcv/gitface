import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { api, ApiError, type AuditEntry, type Post } from '@/services/api';
import { colors, radius, spacing, typography } from '@/theme';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';
import { Card } from '@/components/Card';
import { formatDateTime } from '@/utils/format';

type PostWithEvents = Post & { events: AuditEntry[] };

export default function PostDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const postId = Number(id);
  const navigation = useNavigation();

  const [post, setPost] = useState<PostWithEvents | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await api.getPost(postId);
      setPost(data);
      setContent(data.contenu);
      setDirty(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Erreur de chargement');
    } finally {
      setLoading(false);
    }
  }, [postId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function run(action: string, fn: () => Promise<unknown>, successMessage?: string) {
    setBusy(action);
    setError(null);
    try {
      await fn();
      await load();
      if (successMessage) Alert.alert('Succès', successMessage);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Action impossible';
      setError(message);
      Alert.alert('Erreur', message);
    } finally {
      setBusy(null);
    }
  }

  function confirm(title: string, message: string, onConfirm: () => void) {
    Alert.alert(title, message, [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Confirmer', style: 'destructive', onPress: onConfirm },
    ]);
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  if (!post) {
    return (
      <View style={styles.center}>
        <Ionicons name="alert-circle-outline" size={36} color={colors.danger} />
        <Text style={styles.errorTitle}>Publication introuvable</Text>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
      </View>
    );
  }

  const editable = ['pending', 'pending_approval', 'failed'].includes(post.statut);
  const canApprove = ['pending', 'pending_approval', 'failed'].includes(post.statut);
  const canRetry = ['failed', 'pending', 'pending_approval'].includes(post.statut);
  const canCancel = ['pending', 'pending_approval', 'failed'].includes(post.statut);

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text style={styles.repo}>{post.repo_source}</Text>
          <Text style={styles.meta}>
            {post.event_type === 'release' ? 'Release' : post.event_type === 'manual' ? 'Manuel' : 'Push'}
            {post.event_ref ? ` · ${post.event_ref}` : ''}
          </Text>
        </View>
        <StatusBadge status={post.statut} />
      </View>

      {error ? (
        <View style={styles.errorBox}>
          <Ionicons name="warning-outline" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {post.statut === 'pending_approval' ? (
        <View style={styles.approvalBox}>
          <Ionicons name="sparkles" size={18} color={colors.warning} />
          <Text style={styles.approvalText}>
            Description générée par IA. Relisez-la, modifiez-la si besoin, puis approuvez la publication.
          </Text>
        </View>
      ) : null}

      <Card title="Message Facebook" subtitle={`${content.length} caractères`}>
        <Field
          value={content}
          onChangeText={(value) => {
            setContent(value);
            setDirty(value !== post.contenu);
          }}
          multiline
          editable={editable}
          placeholder="Contenu du post"
        />
        {editable && dirty ? (
          <Button
            label="Enregistrer les modifications"
            variant="secondary"
            loading={busy === 'save'}
            onPress={() => run('save', () => api.updatePost(post.id, { contenu: content }), 'Contenu enregistré')}
          />
        ) : null}
      </Card>

      <Card title="Actions">
        {canApprove ? (
          <Button
            label="Approuver et publier"
            variant="success"
            icon={<Ionicons name="checkmark-circle-outline" size={18} color={colors.success} />}
            loading={busy === 'approve'}
            onPress={() =>
              confirm('Approuver la publication', 'Le post sera publié immédiatement sur la Page Facebook.', () =>
                run('approve', () => api.approvePost(post.id), 'Publication approuvée')
              )
            }
            style={styles.action}
          />
        ) : null}

        {canRetry ? (
          <Button
            label="Relancer la publication"
            variant="primary"
            icon={<Ionicons name="refresh-outline" size={18} color={colors.white} />}
            loading={busy === 'retry'}
            onPress={() =>
              confirm('Relancer la publication', 'Une nouvelle tentative de publication sera effectuée.', () =>
                run('retry', () => api.retryPost(post.id), 'Publication relancée')
              )
            }
            style={styles.action}
          />
        ) : null}

        <Button
          label="Régénérer la description IA"
          variant="secondary"
          icon={<Ionicons name="sparkles-outline" size={18} color={colors.text} />}
          loading={busy === 'regen'}
          onPress={() => run('regen', () => api.regeneratePost(post.id), 'Description régénérée')}
          style={styles.action}
        />

        {canCancel ? (
          <Button
            label="Annuler ce post"
            variant="danger"
            icon={<Ionicons name="close-circle-outline" size={18} color={colors.danger} />}
            loading={busy === 'cancel'}
            onPress={() =>
              confirm('Annuler le post', 'Le post ne sera jamais publié. Cette action est définitive.', () =>
                run('cancel', () => api.deletePost(post.id), 'Post annulé')
              )
            }
            style={styles.action}
          />
        ) : null}
      </Card>

      <Card title="Détails">
        <DetailRow label="Créé le" value={formatDateTime(post.created_at)} />
        <DetailRow label="Mis à jour" value={formatDateTime(post.updated_at)} />
        {post.published_at ? <DetailRow label="Publié le" value={formatDateTime(post.published_at)} /> : null}
        <DetailRow label="Tentatives" value={String(post.attempts)} />
        {post.ai_provider ? <DetailRow label="Fournisseur IA" value={post.ai_provider} /> : null}
        {post.ai_model ? <DetailRow label="Modèle" value={post.ai_model} /> : null}
        {post.fb_post_id ? <DetailRow label="ID Facebook" value={post.fb_post_id} /> : null}
        {post.link ? (
          <Pressable onPress={() => Linking.openURL(post.link as string)} style={styles.linkRow}>
            <Ionicons name="link-outline" size={16} color={colors.primary} />
            <Text style={styles.link} numberOfLines={1}>
              Voir sur GitHub
            </Text>
          </Pressable>
        ) : null}
      </Card>

      {post.events?.length ? (
        <Card title="Historique">
          {post.events.map((event) => (
            <View key={event.id} style={styles.event}>
              <View style={styles.eventDot} />
              <View style={styles.eventBody}>
                <Text style={styles.eventType}>{event.type}</Text>
                {event.message ? <Text style={styles.eventMessage}>{event.message}</Text> : null}
                <Text style={styles.eventDate}>{formatDateTime(event.created_at)}</Text>
              </View>
            </View>
          ))}
        </Card>
      ) : null}
    </ScrollView>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  center: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: spacing.lg },
  headerText: { flex: 1, marginRight: spacing.sm },
  repo: { ...typography.title, fontSize: 22 },
  meta: { ...typography.tiny, marginTop: 3, textTransform: 'uppercase' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.dangerSoft,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  errorText: { color: colors.danger, fontSize: 13, marginLeft: spacing.sm, flex: 1 },
  errorTitle: { ...typography.h2, marginTop: spacing.md },
  approvalBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.warningSoft,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(245,158,11,0.35)',
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  approvalText: { color: colors.warning, fontSize: 13, marginLeft: spacing.sm, flex: 1, lineHeight: 19 },
  action: { marginBottom: spacing.sm },
  detailRow: { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  detailLabel: { ...typography.small, width: 130 },
  detailValue: { ...typography.small, color: colors.text, flex: 1, fontWeight: '600' },
  linkRow: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.md },
  link: { color: colors.primary, fontSize: 13, fontWeight: '700', marginLeft: 6, flex: 1 },
  event: { flexDirection: 'row', marginBottom: spacing.md },
  eventDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary, marginTop: 6, marginRight: spacing.md },
  eventBody: { flex: 1 },
  eventType: { ...typography.small, color: colors.text, fontWeight: '700' },
  eventMessage: { ...typography.tiny, marginTop: 2, color: colors.textMuted },
  eventDate: { ...typography.tiny, marginTop: 2, color: colors.textFaint },
});
