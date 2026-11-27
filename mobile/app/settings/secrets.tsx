import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { api, ApiError, type SecretStatus } from '@/services/api';
import { colors, radius, spacing, typography } from '@/theme';
import { Card } from '@/components/Card';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';

/**
 * Groupes affichés dans l'écran. L'ordre suit la logique « gratuit d'abord » :
 * Gemini et Groq suffisent pour faire tourner l'app sans jamais payer.
 */
const GROUPS: { title: string; subtitle: string; keys: string[]; icon: keyof typeof Ionicons.glyphMap }[] = [
  {
    title: 'Facebook',
    subtitle: 'Nécessaire pour publier réellement sur votre Page.',
    icon: 'logo-facebook',
    keys: ['fb_page_id', 'fb_page_access_token'],
  },
  {
    title: 'IA gratuite (recommandé)',
    subtitle: 'Aucune carte bancaire. Gemini et Groq offrent un quota quotidien généreux.',
    icon: 'sparkles-outline',
    keys: ['gemini_api_key', 'groq_api_key', 'openrouter_api_key'],
  },
  {
    title: 'IA payante (optionnel)',
    subtitle: 'Crédit d’essai puis facturation à l’usage. Utile seulement pour Claude + MCP.',
    icon: 'card-outline',
    keys: ['mistral_api_key', 'anthropic_api_key', 'openai_api_key'],
  },
];

const HINTS: Record<string, string> = {
  fb_page_id: 'Identifiant numérique de la Page (Meta Business Suite → À propos).',
  fb_page_access_token: 'Token de Page à longue durée (Graph API Explorer → /me/accounts).',
  gemini_api_key: 'aistudio.google.com/apikey — gratuit, aucune carte requise.',
  groq_api_key: 'console.groq.com/keys — gratuit, très rapide.',
  openrouter_api_key: 'openrouter.ai/keys — modèles suffixés « :free ».',
  mistral_api_key: 'console.mistral.ai — offre gratuite limitée (La Plateforme).',
  anthropic_api_key: 'console.anthropic.com — crédit d’essai puis payant.',
  openai_api_key: 'platform.openai.com — crédit d’essai puis payant.',
};

const SECRET_HINTS: Record<string, string> = {
  fb_page_id: 'Ex. 102938475610293',
  fb_page_access_token: 'EAAG…',
  gemini_api_key: 'AIza…',
  groq_api_key: 'gsk_…',
  openrouter_api_key: 'sk-or-v1-…',
  mistral_api_key: '…',
  anthropic_api_key: 'sk-ant-…',
  openai_api_key: 'sk-…',
};

export default function SecretsScreen() {
  const [items, setItems] = useState<SecretStatus[]>([]);
  const [ready, setReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const result = await api.getSecrets();
      setItems(result.data);
      setReady(result.ready);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger les clés');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  function startEdit(key: string) {
    setEditing(key);
    setDraft('');
  }

  async function save(key: string) {
    const value = draft.trim();
    if (!value) {
      Alert.alert('Valeur vide', 'Saisissez une clé avant d’enregistrer.');
      return;
    }
    setBusyKey(key);
    setError(null);
    try {
      await api.saveSecret(key, value);
      setEditing(null);
      setDraft('');
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Enregistrement impossible';
      setError(message);
      Alert.alert('Erreur', message);
    } finally {
      setBusyKey(null);
    }
  }

  function remove(key: string, label: string) {
    Alert.alert('Supprimer la clé', `Supprimer « ${label} » ? L’intégration concernée cessera de fonctionner.`, [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: async () => {
          setBusyKey(key);
          try {
            await api.deleteSecret(key);
            await load();
          } catch (err) {
            Alert.alert('Erreur', err instanceof ApiError ? err.message : 'Suppression impossible');
          } finally {
            setBusyKey(null);
          }
        },
      },
    ]);
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  const byKey = new Map(items.map((item) => [item.key, item]));

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.intro}>
        <Ionicons name="lock-closed-outline" size={16} color={colors.info} />
        <Text style={styles.introText}>
          Les clés sont chiffrées côté serveur (AES-256-GCM) et ne sont jamais renvoyées en clair à l’application.
        </Text>
      </View>

      {!ready ? (
        <View style={styles.warnBox}>
          <Ionicons name="warning-outline" size={18} color={colors.warning} />
          <Text style={styles.warnText}>
            Le serveur n’a pas de SETTINGS_ENCRYPTION_KEY configurée : l’enregistrement de clés est désactivé. Ajoutez
            cette variable (64 caractères hexadécimaux) dans les réglages Render, puis redémarrez le service.
          </Text>
        </View>
      ) : null}

      {error ? (
        <View style={styles.errorBox}>
          <Ionicons name="alert-circle-outline" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {GROUPS.map((group) => {
        const groupItems = group.keys.map((key) => byKey.get(key)).filter(Boolean) as SecretStatus[];
        if (!groupItems.length) return null;
        return (
          <Card key={group.title} title={group.title} subtitle={group.subtitle}>
            {groupItems.map((item, index) => {
              const isEditing = editing === item.key;
              const busy = busyKey === item.key;
              return (
                <View key={item.key} style={[styles.row, index > 0 && styles.rowDivider]}>
                  <View style={styles.rowHeader}>
                    <View style={styles.rowTitleWrap}>
                      <Text style={styles.rowTitle}>{item.label}</Text>
                      <View style={styles.statusLine}>
                        <View
                          style={[
                            styles.dot,
                            { backgroundColor: item.configured ? colors.success : colors.textFaint },
                          ]}
                        />
                        <Text style={styles.statusText}>
                          {item.configured ? `Configurée · ${item.preview || '••••'}` : 'Non configurée'}
                        </Text>
                      </View>
                    </View>
                    <View style={styles.rowActions}>
                      <Pressable
                        onPress={() => (isEditing ? setEditing(null) : startEdit(item.key))}
                        style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.6 }]}
                        hitSlop={8}
                      >
                        <Ionicons
                          name={isEditing ? 'close' : item.configured ? 'create-outline' : 'add'}
                          size={18}
                          color={colors.primary}
                        />
                      </Pressable>
                      {item.configured ? (
                        <Pressable
                          onPress={() => remove(item.key, item.label)}
                          style={({ pressed }) => [styles.iconButton, pressed && { opacity: 0.6 }]}
                          hitSlop={8}
                        >
                          <Ionicons name="trash-outline" size={17} color={colors.danger} />
                        </Pressable>
                      ) : null}
                    </View>
                  </View>

                  {isEditing ? (
                    <View style={styles.editZone}>
                      <Field
                        value={draft}
                        onChangeText={setDraft}
                        placeholder={SECRET_HINTS[item.key] || 'Valeur de la clé'}
                        autoCapitalize="none"
                        autoCorrect={false}
                        secureTextEntry
                        hint={HINTS[item.key]}
                      />
                      <View style={styles.editButtons}>
                        <Button
                          label="Enregistrer"
                          onPress={() => save(item.key)}
                          loading={busy}
                          disabled={!ready}
                          small
                          style={styles.flexButton}
                        />
                        <Button
                          label="Annuler"
                          variant="secondary"
                          onPress={() => {
                            setEditing(null);
                            setDraft('');
                          }}
                          small
                          style={styles.flexButton}
                        />
                      </View>
                    </View>
                  ) : (
                    <Text style={styles.hint}>{HINTS[item.key]}</Text>
                  )}
                </View>
              );
            })}
          </Card>
        );
      })}

      <Card title="Comment obtenir ces clés ?">
        <Text style={styles.helpText}>
          Pour Facebook, créez une application sur developers.facebook.com, ajoutez le produit « Facebook Login » puis
          récupérez un token de Page via l’explorateur Graph API. Pour l’IA, le plus simple et le plus économique reste
          Google Gemini : la clé se crée en deux clics sur Google AI Studio, sans carte bancaire.
        </Text>
        <Text style={styles.helpText}>
          Une fois une clé gratuite enregistrée, ouvrez « Fournisseurs IA » et activez le fournisseur correspondant :
          c’est lui qui rédigera les descriptions de vos publications.
        </Text>
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  center: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  intro: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.infoSoft,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  introText: { ...typography.tiny, color: colors.info, marginLeft: spacing.sm, flex: 1, lineHeight: 16 },
  warnBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.warningSoft,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  warnText: { ...typography.tiny, color: colors.warning, marginLeft: spacing.sm, flex: 1, lineHeight: 16 },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.dangerSoft,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  errorText: { color: colors.danger, fontSize: 13, marginLeft: spacing.sm, flex: 1 },
  row: { paddingVertical: spacing.md },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowHeader: { flexDirection: 'row', alignItems: 'flex-start' },
  rowTitleWrap: { flex: 1, marginRight: spacing.sm },
  rowTitle: { ...typography.body, fontWeight: '600' },
  statusLine: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  dot: { width: 7, height: 7, borderRadius: 4, marginRight: 6 },
  statusText: { ...typography.tiny, color: colors.textMuted },
  rowActions: { flexDirection: 'row', alignItems: 'center' },
  iconButton: {
    width: 34,
    height: 34,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.xs,
  },
  hint: { ...typography.tiny, color: colors.textFaint, marginTop: 6, lineHeight: 15 },
  editZone: { marginTop: spacing.md },
  editButtons: { flexDirection: 'row', gap: spacing.sm },
  flexButton: { flex: 1 },
  helpText: { ...typography.small, lineHeight: 20, marginBottom: spacing.sm },
});
