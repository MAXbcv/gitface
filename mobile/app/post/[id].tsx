import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import {
  api,
  ApiError,
  getApiBaseUrl,
  getApiToken,
  type AuditEntry,
  type Post,
  type RepoImage,
} from '@/services/api';
import { colors, radius, spacing, typography } from '@/theme';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';
import { Card } from '@/components/Card';
import { ProtectedImage } from '@/components/ProtectedImage';
import { formatDateTime } from '@/utils/format';

type PostWithEvents = Post & { events: AuditEntry[] };

export default function PostDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const postId = Number(id);

  const [post, setPost] = useState<PostWithEvents | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [repoImages, setRepoImages] = useState<RepoImage[]>([]);
  const [selectedImageIds, setSelectedImageIds] = useState<number[]>([]);
  const [includeEventImage, setIncludeEventImage] = useState(false);
  const [imageBaseUrl, setImageBaseUrl] = useState('');
  const [imageToken, setImageToken] = useState<string | null>(null);
  const [imagesDirty, setImagesDirty] = useState(false);
  const [imageNotice, setImageNotice] = useState<string | null>(null);
  const [republishChoice, setRepublishChoice] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await api.getPost(postId);
      let availableImages: RepoImage[] = [];
      try {
        availableImages = (await api.listRepoImages(data.repo_source)).data;
      } catch {
        // La galerie reste indisponible tant que le backend n’a pas été mis à jour.
      }
      const [baseUrl, token] = await Promise.all([getApiBaseUrl(), getApiToken()]);
      setPost(data);
      setContent(data.contenu);
      setDirty(false);
      setRepoImages(availableImages);
      setSelectedImageIds((data.images || []).map((image) => image.id));
      setIncludeEventImage(data.include_event_image ?? Boolean(data.image_url));
      setImageBaseUrl(baseUrl);
      setImageToken(token);
      setImagesDirty(false);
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
      if (successMessage) showMessage('Succès', successMessage);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Action impossible';
      setError(message);
      showMessage('Erreur', message);
    } finally {
      setBusy(null);
    }
  }

  function confirm(title: string, message: string, onConfirm: () => void) {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (window.confirm(`${title}\n\n${message}`)) onConfirm();
      return;
    }

    Alert.alert(title, message, [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Confirmer', style: 'destructive', onPress: onConfirm },
    ]);
  }

  async function saveImages() {
    if (!post) return;
    await api.setPostImages(post.id, selectedImageIds, includeEventImage);
    setImagesDirty(false);
  }

  async function importImagesForPost() {
    if (!post) return;
    const currentCount = selectedImageIds.length + Number(includeEventImage && Boolean(post.image_url));
    const selectionLimit = Math.min(10 - currentCount, 10);
    if (selectionLimit <= 0) {
      setError('Cette publication contient déjà 10 images.');
      return;
    }

    const pickerResult = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit,
      quality: 1,
    });
    if (pickerResult.canceled || !pickerResult.assets.length) return;

    setBusy('upload-images');
    setError(null);
    setImageNotice(null);
    const uploaded: RepoImage[] = [];
    try {
      for (const [index, asset] of pickerResult.assets.entries()) {
        const longestEdge = Math.max(asset.width, asset.height);
        const manipulator = ImageManipulator.ImageManipulator.manipulate(asset.uri);
        if (longestEdge > 2400) {
          if (asset.width >= asset.height) manipulator.resize({ width: 2400 });
          else manipulator.resize({ height: 2400 });
        }
        const rendered = await manipulator.renderAsync();
        const compressed = await rendered.saveAsync({
          compress: 0.88,
          format: ImageManipulator.SaveFormat.JPEG,
        });
        const stem = (asset.fileName || `image-${Date.now()}-${index + 1}`).replace(/\.[^.]+$/, '');
        uploaded.push(await api.uploadRepoImage(post.repo_source, compressed.uri, `${stem}.jpg`));
      }

      const nextIds = [...selectedImageIds, ...uploaded.map((image) => image.id)];
      await api.setPostImages(post.id, nextIds, includeEventImage);
      setRepoImages((current) => [...uploaded, ...current]);
      setSelectedImageIds(nextIds);
      setImagesDirty(false);
      setImageNotice(`${uploaded.length} image${uploaded.length > 1 ? 's' : ''} ajoutée${uploaded.length > 1 ? 's' : ''} à cette publication.`);
      await load();
    } catch (err) {
      if (uploaded.length) {
        setRepoImages((current) => [...uploaded, ...current]);
        setSelectedImageIds((current) => [...current, ...uploaded.map((image) => image.id)]);
        setImagesDirty(true);
      }
      setError(err instanceof ApiError ? err.message : 'Impossible d’importer ces images.');
    } finally {
      setBusy(null);
    }
  }

  async function publishWithSelectedImages(action: 'approve' | 'retry') {
    if (imagesDirty) await saveImages();
    if (action === 'approve') return api.approvePost(post!.id);
    return api.retryPost(post!.id);
  }

  async function republish(mode: 'new' | 'replace') {
    if (!post) return;
    if (imagesDirty) await saveImages();
    await api.republishPost(post.id, mode);
    setRepublishChoice(false);
  }

  function toggleRepoImage(imageId: number) {
    const selected = selectedImageIds.includes(imageId);
    if (!selected && selectedImageIds.length + Number(includeEventImage && Boolean(post?.image_url)) >= 10) {
      setError('Un post Facebook peut contenir au maximum 10 images.');
      return;
    }
    setSelectedImageIds((current) =>
      selected ? current.filter((id) => id !== imageId) : [...current, imageId]
    );
    setImagesDirty(true);
  }

  function toggleEventImage() {
    if (
      !includeEventImage &&
      selectedImageIds.length >= 10
    ) {
      setError('Un post Facebook peut contenir au maximum 10 images.');
      return;
    }
    setIncludeEventImage((current) => !current);
    setImagesDirty(true);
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

  const isPublished = post.statut === 'published';
  const editable = ['pending', 'pending_approval', 'failed', 'published'].includes(post.statut);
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

      <Card
        title="Images de la publication"
        subtitle={`${selectedImageIds.length + Number(includeEventImage && Boolean(post.image_url))} / 10 images sélectionnées`}
      >
        {editable ? (
          <Button
            label="Ajouter des images depuis l’appareil"
            icon={<Ionicons name="images-outline" size={18} color={colors.white} />}
            loading={busy === 'upload-images'}
            onPress={importImagesForPost}
            style={styles.action}
          />
        ) : (
          <Text style={styles.noImages}>
            Les images ne peuvent pas être modifiées au statut « {post.statut} ».
          </Text>
        )}
        {imageNotice ? <Text style={styles.imageNotice}>{imageNotice}</Text> : null}
        {post.image_url ? (
          <Pressable
            onPress={toggleEventImage}
            disabled={!editable}
            style={styles.imageChoice}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: includeEventImage }}
          >
            <Image
              source={{ uri: post.image_url }}
              accessibilityLabel="Capture détectée dans le dépôt GitHub"
              resizeMode="cover"
              style={styles.choiceImage}
            />
            <View style={styles.imageChoiceText}>
              <Text style={styles.imageTitle}>Image détectée sur GitHub</Text>
              <Text style={styles.imageMeta}>Capture ou image publique trouvée dans le dépôt</Text>
            </View>
            <Ionicons
              name={includeEventImage ? 'checkmark-circle' : 'ellipse-outline'}
              size={22}
              color={includeEventImage ? colors.primary : colors.textMuted}
            />
          </Pressable>
        ) : null}

        {repoImages.map((image) => {
          const selected = selectedImageIds.includes(image.id);
          return (
            <Pressable
              key={image.id}
              onPress={() => toggleRepoImage(image.id)}
              disabled={!editable}
              style={styles.imageChoice}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected }}
            >
              <ProtectedImage
                uri={`${imageBaseUrl}/api/repos/${encodeURIComponent(post.repo_source)}/images/${image.id}/content`}
                token={imageToken}
                accessibilityLabel={image.file_name}
                resizeMode="cover"
                style={styles.choiceImage}
              />
              <View style={styles.imageChoiceText}>
                <Text style={styles.imageTitle} numberOfLines={1}>{image.file_name}</Text>
                <Text style={styles.imageMeta}>{(image.file_size / 1024 / 1024).toFixed(1)} Mo</Text>
              </View>
              <Ionicons
                name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                size={22}
                color={selected ? colors.primary : colors.textMuted}
              />
            </Pressable>
          );
        })}

        {!post.image_url && !repoImages.length ? (
          <Text style={styles.noImages}>Aucune image n’est encore associée à cette publication.</Text>
        ) : null}
        {editable && imagesDirty ? (
          <Button
            label="Enregistrer les images choisies"
            variant="secondary"
            loading={busy === 'images'}
            onPress={() => run('images', saveImages, 'Images enregistrées')}
          />
        ) : null}
      </Card>

      <Card title="Actions">
        {isPublished ? (
          republishChoice ? (
            <View style={styles.republishBox}>
              <Text style={styles.republishHint}>
                Comment republier cette publication sur Facebook ?
              </Text>
              <Button
                label="Créer une nouvelle publication"
                variant="primary"
                icon={<Ionicons name="add-circle-outline" size={18} color={colors.white} />}
                loading={busy === 'republish-new'}
                onPress={() =>
                  confirm(
                    'Nouvelle publication',
                    'Une nouvelle publication sera créée sur Facebook. L’ancienne restera en ligne.',
                    () => run('republish-new', () => republish('new'), 'Nouvelle publication créée')
                  )
                }
                style={styles.action}
              />
              <Button
                label="Remplacer l’ancienne publication"
                variant="danger"
                icon={<Ionicons name="swap-horizontal-outline" size={18} color={colors.danger} />}
                loading={busy === 'republish-replace'}
                onPress={() =>
                  confirm(
                    'Remplacer la publication',
                    'L’ancienne publication Facebook sera supprimée, puis remplacée par une nouvelle.',
                    () => run('republish-replace', () => republish('replace'), 'Publication remplacée')
                  )
                }
                style={styles.action}
              />
              <Button
                label="Annuler"
                variant="secondary"
                onPress={() => setRepublishChoice(false)}
                style={styles.action}
              />
            </View>
          ) : (
            <Button
              label="Republier sur Facebook"
              variant="primary"
              icon={<Ionicons name="repeat-outline" size={18} color={colors.white} />}
              onPress={() => setRepublishChoice(true)}
              style={styles.action}
            />
          )
        ) : null}

        {canApprove ? (
          <Button
            label="Approuver et publier"
            variant="success"
            icon={<Ionicons name="checkmark-circle-outline" size={18} color={colors.success} />}
            loading={busy === 'approve'}
            onPress={() =>
              confirm('Approuver la publication', 'Le post sera publié immédiatement sur la Page Facebook.', () =>
                run('approve', () => publishWithSelectedImages('approve'), 'Publication approuvée')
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
                run('retry', () => publishWithSelectedImages('retry'), 'Publication relancée')
              )
            }
            style={styles.action}
          />
        ) : null}

        {!isPublished ? (
          <Button
            label="Régénérer la description IA"
            variant="secondary"
            icon={<Ionicons name="sparkles-outline" size={18} color={colors.text} />}
            loading={busy === 'regen'}
            onPress={() => run('regen', () => api.regeneratePost(post.id), 'Description régénérée')}
            style={styles.action}
          />
        ) : null}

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

function showMessage(title: string, message: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.alert(`${title}\n\n${message}`);
    return;
  }

  Alert.alert(title, message);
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
  imageChoice: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  choiceImage: { width: 58, height: 58, borderRadius: radius.sm, backgroundColor: colors.surfaceAlt },
  imageChoiceText: { flex: 1, marginHorizontal: spacing.md },
  imageTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
  imageMeta: { ...typography.tiny, marginTop: 3 },
  noImages: { ...typography.small, color: colors.textMuted, paddingVertical: spacing.sm },
  imageNotice: { color: colors.success, fontSize: 13, marginBottom: spacing.sm },
  republishBox: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  republishHint: { ...typography.small, color: colors.text, fontWeight: '600', marginBottom: spacing.sm },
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
