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
import { useFocusEffect } from 'expo-router';
import {
  api,
  ApiError,
  type AIProvider,
  type AIProviderInput,
  type McpServer,
  type Preset,
} from '@/services/api';
import { colors, radius, spacing, typography } from '@/theme';
import { Card } from '@/components/Card';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';

type ProviderType = 'anthropic' | 'openai_compatible';

interface FormState {
  nom: string;
  type: ProviderType;
  base_url: string;
  modele: string;
  api_key: string;
  actif: boolean;
  mcp_servers: McpServer[];
}

const EMPTY_FORM: FormState = {
  nom: '',
  type: 'openai_compatible',
  base_url: '',
  modele: '',
  api_key: '',
  actif: true,
  mcp_servers: [],
};

export default function ProvidersScreen() {
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<'list' | 'form'>('list');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; text: string }>>({});

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, presetList] = await Promise.all([api.listProviders(), api.getPresets()]);
      setProviders(list.data);
      setPresets(presetList.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de charger les fournisseurs');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  function openCreate(preset?: Preset) {
    setEditingId(null);
    setForm(
      preset
        ? {
            nom: preset.nom,
            type: preset.type,
            base_url: preset.base_url,
            modele: preset.modele,
            api_key: '',
            actif: true,
            mcp_servers: [],
          }
        : { ...EMPTY_FORM, mcp_servers: [] }
    );
    setMode('form');
  }

  function openEdit(provider: AIProvider) {
    setEditingId(provider.id);
    setForm({
      nom: provider.nom,
      type: provider.type,
      base_url: provider.base_url,
      modele: provider.modele,
      api_key: '',
      actif: provider.actif,
      mcp_servers: provider.mcp_servers.map((s) => ({ ...s })),
    });
    setMode('form');
  }

  async function save() {
    const payload: AIProviderInput = {
      nom: form.nom.trim(),
      type: form.type,
      base_url: form.base_url.trim(),
      modele: form.modele.trim(),
      actif: form.actif,
    };
    if (form.api_key.trim()) payload.api_key = form.api_key.trim();
    if (form.type === 'anthropic') {
      payload.mcp_servers = form.mcp_servers.filter((s) => s.url.trim());
    }

    if (!payload.nom || !payload.base_url || !payload.modele) {
      Alert.alert('Champs manquants', 'Le nom, l’URL de base et le modèle sont obligatoires.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      if (editingId) await api.updateProvider(editingId, payload);
      else await api.createProvider(payload);
      setMode('list');
      setEditingId(null);
      setForm(EMPTY_FORM);
      await load();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Enregistrement impossible';
      setError(message);
      Alert.alert('Erreur', message);
    } finally {
      setSaving(false);
    }
  }

  async function activate(provider: AIProvider) {
    setBusyId(provider.id);
    try {
      await api.updateProvider(provider.id, { actif: true });
      await load();
    } catch (err) {
      Alert.alert('Erreur', err instanceof ApiError ? err.message : 'Activation impossible');
    } finally {
      setBusyId(null);
    }
  }

  async function test(provider: AIProvider) {
    setBusyId(provider.id);
    try {
      const result = await api.testProvider(provider.id);
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: { ok: true, text: `${result.text} — ${result.latency_ms} ms` },
      }));
    } catch (err) {
      const message = err instanceof ApiError ? err.message : 'Test impossible';
      setTestResults((prev) => ({ ...prev, [provider.id]: { ok: false, text: message } }));
    } finally {
      setBusyId(null);
    }
  }

  function remove(provider: AIProvider) {
    Alert.alert('Supprimer le fournisseur', `Supprimer « ${provider.nom} » ?`, [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Supprimer',
        style: 'destructive',
        onPress: async () => {
          setBusyId(provider.id);
          try {
            await api.deleteProvider(provider.id);
            await load();
          } catch (err) {
            Alert.alert('Erreur', err instanceof ApiError ? err.message : 'Suppression impossible');
          } finally {
            setBusyId(null);
          }
        },
      },
    ]);
  }

  function updateMcp(index: number, patch: Partial<McpServer>) {
    setForm((prev) => ({
      ...prev,
      mcp_servers: prev.mcp_servers.map((s, i) => (i === index ? { ...s, ...patch } : s)),
    }));
  }

  function addMcp() {
    setForm((prev) => ({ ...prev, mcp_servers: [...prev.mcp_servers, { name: '', url: '', token: '' }] }));
  }

  function removeMcp(index: number) {
    setForm((prev) => ({ ...prev, mcp_servers: prev.mcp_servers.filter((_, i) => i !== index) }));
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </View>
    );
  }

  if (mode === 'form') {
    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Card title={editingId ? 'Modifier le fournisseur' : 'Nouveau fournisseur'}>
          <Field
            label="Nom"
            value={form.nom}
            onChangeText={(nom) => setForm((p) => ({ ...p, nom }))}
            placeholder="Gemini (gratuit)"
          />

          <Text style={styles.fieldLabel}>Type d’API</Text>
          <View style={styles.typeRow}>
            {(
              [
                { value: 'openai_compatible', label: 'OpenAI compatible', hint: 'Gemini, Groq, Mistral, OpenRouter…' },
                { value: 'anthropic', label: 'Anthropic', hint: 'Claude + serveurs MCP' },
              ] as { value: ProviderType; label: string; hint: string }[]
            ).map((option) => {
              const selected = form.type === option.value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => setForm((p) => ({ ...p, type: option.value }))}
                  style={[styles.typeOption, selected && styles.typeOptionSelected]}
                >
                  <Text style={[styles.typeLabel, selected && { color: colors.primary }]}>{option.label}</Text>
                  <Text style={styles.typeHint}>{option.hint}</Text>
                </Pressable>
              );
            })}
          </View>

          <Field
            label="URL de base"
            value={form.base_url}
            onChangeText={(base_url) => setForm((p) => ({ ...p, base_url }))}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://generativelanguage.googleapis.com/v1beta/openai"
            hint={
              form.type === 'anthropic'
                ? 'Pour Claude : https://api.anthropic.com'
                : 'L’URL se termine généralement par /v1 (ou /v1beta/openai pour Gemini).'
            }
          />
          <Field
            label="Modèle"
            value={form.modele}
            onChangeText={(modele) => setForm((p) => ({ ...p, modele }))}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="gemini-2.0-flash"
          />
          <Field
            label="Clé API"
            value={form.api_key}
            onChangeText={(api_key) => setForm((p) => ({ ...p, api_key }))}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            placeholder={editingId ? 'Laisser vide pour conserver la clé actuelle' : 'Collez la clé du fournisseur'}
            hint="Chiffrée côté serveur (AES-256-GCM). Vous pouvez aussi utiliser les clés globales de l’écran « Clés & intégrations »."
          />

          <View style={styles.toggleRow}>
            <View style={styles.toggleText}>
              <Text style={styles.toggleLabel}>Fournisseur actif</Text>
              <Text style={styles.toggleDescription}>
                Un seul fournisseur est actif à la fois : c’est lui qui rédige les descriptions.
              </Text>
            </View>
            <Switch
              value={form.actif}
              onValueChange={(actif) => setForm((p) => ({ ...p, actif }))}
              trackColor={{ false: colors.border, true: colors.primary }}
              thumbColor={colors.white}
            />
          </View>

          {form.type === 'anthropic' ? (
            <View style={styles.mcpSection}>
              <View style={styles.mcpHeader}>
                <Ionicons name="git-network-outline" size={18} color={colors.info} />
                <Text style={styles.mcpTitle}>Serveurs MCP</Text>
              </View>
              <View style={styles.mcpWarn}>
                <Ionicons name="warning-outline" size={15} color={colors.warning} />
                <Text style={styles.mcpWarnText}>
                  Réservé à Claude (type Anthropic). Le serveur MCP doit être accessible publiquement en HTTP (Streamable
                  HTTP ou SSE) : un serveur lancé en local sur votre ordinateur ne peut pas être joint. Attention, Claude
                  devient payant une fois le crédit d’essai épuisé — laissez cette section vide si vous utilisez Gemini
                  ou Groq.
                </Text>
              </View>

              {form.mcp_servers.length === 0 ? (
                <Text style={styles.mcpEmpty}>Aucun serveur MCP configuré.</Text>
              ) : null}

              {form.mcp_servers.map((server, index) => (
                <View key={`mcp-${index}`} style={styles.mcpCard}>
                  <View style={styles.mcpCardHeader}>
                    <Text style={styles.mcpCardTitle}>Serveur {index + 1}</Text>
                    <Pressable onPress={() => removeMcp(index)} hitSlop={8}>
                      <Ionicons name="trash-outline" size={17} color={colors.danger} />
                    </Pressable>
                  </View>
                  <Field
                    label="Nom"
                    value={server.name}
                    onChangeText={(name) => updateMcp(index, { name })}
                    placeholder="github"
                    autoCapitalize="none"
                  />
                  <Field
                    label="URL (HTTPS public)"
                    value={server.url}
                    onChangeText={(url) => updateMcp(index, { url })}
                    placeholder="https://mon-serveur-mcp.example.com/mcp"
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                  />
                  <Field
                    label="Token d’autorisation (optionnel)"
                    value={server.token || ''}
                    onChangeText={(token) => updateMcp(index, { token })}
                    placeholder={server.token_set ? 'Conservé si laissé tel quel' : 'Bearer token'}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                  />
                </View>
              ))}

              <Button label="Ajouter un serveur MCP" variant="secondary" onPress={addMcp} small />
            </View>
          ) : null}

          <View style={styles.formButtons}>
            <Button label={editingId ? 'Enregistrer' : 'Créer le fournisseur'} onPress={save} loading={saving} style={styles.flexButton} />
            <Button
              label="Annuler"
              variant="secondary"
              onPress={() => {
                setMode('list');
                setEditingId(null);
                setForm(EMPTY_FORM);
              }}
              style={styles.flexButton}
            />
          </View>
        </Card>
      </ScrollView>
    );
  }

  const freePresets = presets.filter((p) => p.free);
  const paidPresets = presets.filter((p) => !p.free);

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {error ? (
        <View style={styles.errorBox}>
          <Ionicons name="alert-circle-outline" size={18} color={colors.danger} />
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Card
        title="Fournisseurs configurés"
        subtitle="Un seul fournisseur actif à la fois. La clé peut venir du fournisseur ou des clés globales."
        right={
          <Pressable onPress={() => openCreate()} style={styles.addButton} hitSlop={8}>
            <Ionicons name="add" size={20} color={colors.white} />
          </Pressable>
        }
      >
        {providers.length === 0 ? (
          <Text style={styles.emptyText}>
            Aucun fournisseur. Choisissez un preset gratuit ci-dessous pour commencer en moins d’une minute.
          </Text>
        ) : null}

        {providers.map((provider) => {
          const busy = busyId === provider.id;
          const result = testResults[provider.id];
          return (
            <View key={provider.id} style={styles.providerRow}>
              <View style={styles.providerHeader}>
                <View style={styles.providerTitleWrap}>
                  <View style={styles.providerNameLine}>
                    <Text style={styles.providerName}>{provider.nom}</Text>
                    {provider.actif ? (
                      <View style={styles.activeBadge}>
                        <Text style={styles.activeBadgeText}>ACTIF</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.providerMeta}>
                    {provider.type === 'anthropic' ? 'Anthropic' : 'OpenAI compatible'} · {provider.modele}
                  </Text>
                  <Text style={styles.providerMeta}>
                    {provider.has_key ? `Clé ${provider.key_preview || '••••'}` : 'Aucune clé'}
                    {provider.type === 'anthropic' && provider.mcp_servers.length
                      ? ` · ${provider.mcp_servers.length} serveur(s) MCP`
                      : ''}
                  </Text>
                </View>
                {busy ? <ActivityIndicator color={colors.primary} /> : null}
              </View>

              <View style={styles.providerActions}>
                {!provider.actif ? (
                  <Button label="Activer" small variant="secondary" onPress={() => activate(provider)} style={styles.actionButton} />
                ) : null}
                <Button label="Tester" small variant="secondary" onPress={() => test(provider)} style={styles.actionButton} />
                <Button label="Modifier" small variant="secondary" onPress={() => openEdit(provider)} style={styles.actionButton} />
                <Pressable onPress={() => remove(provider)} style={styles.deleteButton} hitSlop={6}>
                  <Ionicons name="trash-outline" size={17} color={colors.danger} />
                </Pressable>
              </View>

              {result ? (
                <View style={[styles.testBox, { borderColor: result.ok ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)' }]}>
                  <Ionicons
                    name={result.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                    size={15}
                    color={result.ok ? colors.success : colors.danger}
                  />
                  <Text style={[styles.testText, { color: result.ok ? colors.success : colors.danger }]}>{result.text}</Text>
                </View>
              ) : null}
            </View>
          );
        })}
      </Card>

      <Card title="Démarrer gratuitement" subtitle="Aucune carte bancaire. Une clé suffit, puis activez le fournisseur.">
        {freePresets.map((preset) => (
          <Pressable
            key={preset.id}
            onPress={() => openCreate(preset)}
            style={({ pressed }) => [styles.presetRow, pressed && { opacity: 0.7 }]}
          >
            <View style={styles.presetIcon}>
              <Ionicons name="flash-outline" size={17} color={colors.success} />
            </View>
            <View style={styles.presetText}>
              <Text style={styles.presetName}>{preset.nom}</Text>
              <Text style={styles.presetDescription}>{preset.description}</Text>
              <Text style={styles.presetModel}>{preset.modele}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
          </Pressable>
        ))}
      </Card>

      <Card title="Autres fournisseurs" subtitle="Crédit d’essai puis facturation à l’usage.">
        {paidPresets.map((preset) => (
          <Pressable
            key={preset.id}
            onPress={() => openCreate(preset)}
            style={({ pressed }) => [styles.presetRow, pressed && { opacity: 0.7 }]}
          >
            <View style={[styles.presetIcon, { backgroundColor: colors.warningSoft }]}>
              <Ionicons name="card-outline" size={17} color={colors.warning} />
            </View>
            <View style={styles.presetText}>
              <Text style={styles.presetName}>
                {preset.nom}
                {preset.mcp ? ' · MCP' : ''}
              </Text>
              <Text style={styles.presetDescription}>{preset.description}</Text>
              <Text style={styles.presetModel}>{preset.modele}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.textFaint} />
          </Pressable>
        ))}
        <Button label="Créer un fournisseur manuellement" variant="ghost" onPress={() => openCreate()} />
      </Card>

      <Text style={styles.footer}>
        Astuce : Gemini et Groq sont gratuits et suffisent largement pour rédiger 2 à 3 phrases par publication.
      </Text>
    </ScrollView>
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
  addButton: {
    width: 34,
    height: 34,
    borderRadius: radius.sm,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: { ...typography.small, lineHeight: 20 },
  providerRow: { paddingVertical: spacing.md, borderTopWidth: 1, borderTopColor: colors.border },
  providerHeader: { flexDirection: 'row', alignItems: 'center' },
  providerTitleWrap: { flex: 1 },
  providerNameLine: { flexDirection: 'row', alignItems: 'center' },
  providerName: { ...typography.body, fontWeight: '700' },
  activeBadge: {
    marginLeft: spacing.sm,
    backgroundColor: colors.successSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  activeBadgeText: { fontSize: 9, fontWeight: '800', color: colors.success, letterSpacing: 0.6 },
  providerMeta: { ...typography.tiny, marginTop: 3 },
  providerActions: { flexDirection: 'row', alignItems: 'center', marginTop: spacing.sm, gap: spacing.xs },
  actionButton: { flex: 1 },
  deleteButton: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: colors.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  testBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    borderWidth: 1,
    borderRadius: radius.sm,
    padding: spacing.sm,
    marginTop: spacing.sm,
  },
  testText: { ...typography.tiny, marginLeft: 6, flex: 1, lineHeight: 15 },
  presetRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md },
  presetIcon: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.successSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  presetText: { flex: 1, marginRight: spacing.sm },
  presetName: { ...typography.body, fontWeight: '700' },
  presetDescription: { ...typography.tiny, marginTop: 2, lineHeight: 15 },
  presetModel: { ...typography.tiny, marginTop: 2, color: colors.primary, fontFamily: undefined },
  fieldLabel: { ...typography.small, fontWeight: '600', color: colors.textMuted, marginBottom: 6 },
  typeRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md },
  typeOption: {
    flex: 1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceAlt,
    padding: spacing.md,
  },
  typeOptionSelected: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  typeLabel: { fontSize: 13, fontWeight: '700', color: colors.text },
  typeHint: { ...typography.tiny, marginTop: 3, lineHeight: 14 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.sm, marginBottom: spacing.sm },
  toggleText: { flex: 1, marginRight: spacing.md },
  toggleLabel: { ...typography.body, fontWeight: '600' },
  toggleDescription: { ...typography.tiny, marginTop: 2, lineHeight: 15 },
  mcpSection: {
    marginTop: spacing.sm,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  mcpHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: spacing.sm },
  mcpTitle: { ...typography.body, fontWeight: '700', marginLeft: spacing.xs },
  mcpWarn: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: colors.warningSoft,
    borderRadius: radius.sm,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  mcpWarnText: { ...typography.tiny, color: colors.warning, marginLeft: 6, flex: 1, lineHeight: 15 },
  mcpEmpty: { ...typography.tiny, color: colors.textFaint, marginBottom: spacing.md },
  mcpCard: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  mcpCardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  mcpCardTitle: { ...typography.small, fontWeight: '700' },
  formButtons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flexButton: { flex: 1 },
  footer: { ...typography.tiny, textAlign: 'center', lineHeight: 16, marginTop: spacing.sm },
});
