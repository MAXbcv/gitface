import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  api,
  ApiError,
  getApiBaseUrl,
  getApiToken,
  setApiBaseUrl,
  setApiToken,
  type Health,
  type SettingsResponse,
} from '@/services/api';
import { colors, radius, spacing, typography } from '@/theme';
import { Card } from '@/components/Card';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';
import { registerForPushNotifications } from '@/services/notifications';

export default function SettingsScreen() {
  const router = useRouter();
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [baseUrl, setBaseUrl] = useState('');
  const [token, setToken] = useState('');
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [pushBusy, setPushBusy] = useState(false);

  const [templatePush, setTemplatePush] = useState('');
  const [templateRelease, setTemplateRelease] = useState('');
  const [tone, setTone] = useState('');
  const [language, setLanguage] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('3');

  const load = useCallback(async () => {
    setError(null);
    try {
      const [data, h, url, savedToken] = await Promise.all([
        api.getSettings(),
        api.health().catch(() => null),
        getApiBaseUrl(),
        getApiToken(),
      ]);
      setSettings(data);
      setHealth(h);
      setBaseUrl(url);
      setToken(savedToken || '');
      setTemplatePush(data.data.template_push);
      setTemplateRelease(data.data.template_release);
      setTone(data.data.ai_tone);
      setLanguage(data.data.ai_language);
      setMaxAttempts(data.data.max_attempts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger les réglages');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  async function update(patch: Record<string, string | boolean | number>) {
    setSaving(true);
    setError(null);
    try {
      await api.updateSettings(patch);
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Enregistrement impossible';
      setError(message);
      Alert.alert('Erreur', message);
    } finally {
      setSaving(false);
    }
  }

  async function saveConnection() {
    setSaving(true);
    setError(null);
    try {
      await setApiBaseUrl(baseUrl.trim() || null);
      await setApiToken(token.trim() || null);
      const h = await api.health();
      setHealth(h);
      Alert.alert('Connexion OK', `Serveur ${h.version} · base ${h.database.kind}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Connexion impossible');
    } finally {
      setSaving(false);
    }
  }

  async function enablePush() {
    setPushBusy(true);
    setPushStatus(null);
    const result = await registerForPushNotifications();
    setPushStatus(result.ok ? `Appareil enregistré (${result.token?.slice(0, 12)}…)` : result.reason || 'Échec');
    setPushBusy(false);
  }

  async function checkFacebook() {
    setSaving(true);
    try {
      const result = await api.facebookCheck();
      Alert.alert(
        result.ok ? 'Facebook OK' : 'Facebook',
        result.ok
          ? `Page accessible${result.mocked ? ' (mode mock)' : ''}${result.page ? ` : ${result.page}` : ''}`
          : result.error || 'Vérification impossible'
      );
    } catch (err) {
      Alert.alert('Facebook', err instanceof ApiError ? err.message : 'Vérification impossible');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  const data = settings?.data;
  const meta = settings?.meta;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {error ? (
        <View style={styles.errorBox}>
          <Ionicons name="warning-outline" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Card
        title="Connexion au serveur"
        subtitle={health ? `v${health.version} · ${health.database.kind} · ${health.env}` : undefined}
      >
        <Field label="Adresse du backend" value={baseUrl} onChangeText={setBaseUrl} autoCapitalize="none" keyboardType="url" />
        <Field
          label="Token API"
          value={token}
          onChangeText={setToken}
          autoCapitalize="none"
          secureTextEntry
          placeholder="APP_API_SECRET"
        />
        <Button label="Tester et enregistrer" onPress={saveConnection} loading={saving} />
        {health ? (
          <Text style={styles.healthLine}>
            Facebook : {health.integrations.facebook} · FCM : {health.integrations.fcm} · Signature GitHub :{' '}
            {health.integrations.github_signature ? 'active' : 'inactive'}
          </Text>
        ) : null}
      </Card>

      <Card title="Intégrations">
        <MenuRow
          icon="key-outline"
          label="Clés & intégrations"
          description="Facebook, Gemini, Groq, OpenRouter…"
          onPress={() => router.push('/settings/secrets')}
        />
        <MenuRow
          icon="sparkles-outline"
          label="Fournisseurs IA"
          description={meta?.ai_provider ? `${meta.ai_provider.nom} · ${meta.ai_provider.modele}` : 'Aucun fournisseur actif'}
          onPress={() => router.push('/settings/providers')}
        />
        <Button
          label="Vérifier l’accès à la Page Facebook"
          variant="secondary"
          onPress={checkFacebook}
          loading={saving}
          style={{ marginTop: spacing.sm }}
        />
      </Card>

      <Card title="Publication">
        <ToggleRow
          label="Publier automatiquement"
          description="Si désactivé, chaque post reste en attente de validation."
          value={data?.auto_publish === '1'}
          onChange={(value) => update({ auto_publish: value })}
        />
        <ToggleRow
          label="Générer la description par IA"
          description="Remplace le gabarit par un texte rédigé par le fournisseur IA actif."
          value={data?.ai_enabled === '1'}
          onChange={(value) => update({ ai_enabled: value })}
        />
        <ToggleRow
          label="Demander une validation avant publication"
          description="Recommandé : permet de relire la description IA depuis l’app."
          value={data?.ai_require_approval === '1'}
          onChange={(value) => update({ ai_require_approval: value })}
        />
        <Field
          label="Tentatives maximales de publication"
          value={maxAttempts}
          onChangeText={setMaxAttempts}
          keyboardType="number-pad"
          onEndEditing={() => {
            const n = Number.parseInt(maxAttempts, 10);
            if (Number.isFinite(n) && n >= 1) update({ max_attempts: n });
          }}
        />
      </Card>

      <Card title="Ton de l’IA">
        <Field
          label="Ton"
          value={tone}
          onChangeText={setTone}
          onEndEditing={() => update({ ai_tone: tone })}
          placeholder="enthousiaste mais professionnel"
        />
        <Field
          label="Langue"
          value={language}
          onChangeText={setLanguage}
          onEndEditing={() => update({ ai_language: language })}
          placeholder="français"
        />
      </Card>

      <Card title="Gabarits de secours" subtitle="Utilisés si l’IA est désactivée ou échoue.">
        <Field label="Gabarit push" value={templatePush} onChangeText={setTemplatePush} multiline />
        <Field label="Gabarit release" value={templateRelease} onChangeText={setTemplateRelease} multiline />
        <Button
          label="Enregistrer les gabarits"
          variant="secondary"
          loading={saving}
          onPress={() => update({ template_push: templatePush, template_release: templateRelease })}
        />
        <Text style={styles.vars}>
          Variables : {'{{repo}} {{branch}} {{pusher}} {{commit_summary}} {{commit_count}} {{url}} {{release}} {{release_notes}}'}
        </Text>
      </Card>

      <Card title="Notifications">
        <Text style={styles.smallText}>
          Recevez une alerte à chaque publication, échec ou description à valider. Les notifications passent par Firebase
          Cloud Messaging (gratuit).
        </Text>
        <Button
          label="Activer les notifications sur cet appareil"
          onPress={enablePush}
          loading={pushBusy}
          style={{ marginTop: spacing.md }}
        />
        {pushStatus ? <Text style={styles.pushStatus}>{pushStatus}</Text> : null}
      </Card>

      <Text style={styles.footer}>AutoPublisher v2.0 · tout reste gratuit par défaut (SQLite, Gemini/Groq, FCM).</Text>
    </ScrollView>
  );
}

function ToggleRow({
  label,
  description,
  value,
  onChange,
}: {
  label: string;
  description?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={styles.toggleRow}>
      <View style={styles.toggleText}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {description ? <Text style={styles.toggleDescription}>{description}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.border, true: colors.primary }}
        thumbColor={colors.white}
      />
    </View>
  );
}

function MenuRow({
  icon,
  label,
  description,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  description?: string;
  onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.menuRow, pressed && { opacity: 0.7 }]}>
      <View style={styles.menuIcon}>
        <Ionicons name={icon} size={18} color={colors.primary} />
      </View>
      <View style={styles.menuText}>
        <Text style={styles.menuLabel}>{label}</Text>
        {description ? <Text style={styles.menuDescription}>{description}</Text> : null}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { padding: spacing.lg, paddingBottom: spacing.xxl },
  center: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.dangerSoft,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  errorText: { color: colors.danger, fontSize: 13, marginLeft: spacing.sm, flex: 1 },
  healthLine: { ...typography.tiny, marginTop: spacing.md, lineHeight: 16 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm },
  toggleText: { flex: 1, marginRight: spacing.md },
  toggleLabel: { ...typography.body, fontWeight: '600' },
  toggleDescription: { ...typography.tiny, marginTop: 2, lineHeight: 15 },
  menuRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md },
  menuIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  menuText: { flex: 1 },
  menuLabel: { ...typography.body, fontWeight: '700' },
  menuDescription: { ...typography.tiny, marginTop: 2 },
  vars: { ...typography.tiny, marginTop: spacing.sm, lineHeight: 16 },
  smallText: { ...typography.small, lineHeight: 20 },
  pushStatus: { ...typography.tiny, marginTop: spacing.sm, color: colors.info },
  footer: { ...typography.tiny, textAlign: 'center', marginTop: spacing.md, lineHeight: 16 },
});
