import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { api, ApiError, getApiBaseUrl, getApiToken, setApiBaseUrl, setApiToken, type Health, type Post } from '@/services/api';
import { API_URL } from '@/constants/config';
import { colors, radius, spacing, typography } from '@/theme';
import { PostCard } from '@/components/PostCard';
import { EmptyState } from '@/components/EmptyState';
import { Button } from '@/components/Button';
import { Field } from '@/components/Field';

const FILTERS: { key: string | undefined; label: string }[] = [
  { key: undefined, label: 'Tout' },
  { key: 'pending_approval', label: 'À valider' },
  { key: 'published', label: 'Publiés' },
  { key: 'failed', label: 'Échecs' },
];

export default function HomeScreen() {
  const router = useRouter();
  const [booting, setBooting] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [baseUrl, setBaseUrl] = useState(API_URL);
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);

  const [posts, setPosts] = useState<Post[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [filter, setFilter] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (status?: string) => {
      setError(null);
      setLoading(true);
      try {
        const [list, h] = await Promise.all([api.listPosts({ status, limit: 100 }), api.health().catch(() => null)]);
        setPosts(list.data);
        if (h) setHealth(h);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Erreur de chargement');
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    (async () => {
      const [savedToken, savedUrl] = await Promise.all([getApiToken(), getApiBaseUrl()]);
      setBaseUrl(savedUrl);
      if (savedToken) {
        setToken(savedToken);
        setConfigured(true);
        await load(filter);
      }
      setBooting(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (configured) load(filter);
      return undefined;
    }, [configured, filter, load])
  );

  async function connect() {
    setConnectError(null);
    if (!token.trim()) {
      setConnectError('Renseignez le token API (APP_API_SECRET du serveur).');
      return;
    }
    setConnecting(true);
    try {
      await setApiBaseUrl(baseUrl.trim() || null);
      await setApiToken(token.trim());
      await api.health();
      setConfigured(true);
      await load(filter);
    } catch (err) {
      await setApiToken(null);
      setConnectError(err instanceof ApiError ? err.message : 'Connexion impossible');
    } finally {
      setConnecting(false);
    }
  }

  async function refresh() {
    setRefreshing(true);
    await load(filter);
    setRefreshing(false);
  }

  if (booting) {
    return (
      <SafeAreaView style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
      </SafeAreaView>
    );
  }

  if (!configured) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.onboarding}>
          <View style={styles.logo}>
            <Ionicons name="paper-plane" size={30} color={colors.white} />
          </View>
          <Text style={styles.onboardTitle}>AutoPublisher</Text>
          <Text style={styles.onboardText}>
            Connectez l’application à votre backend pour suivre et valider les publications GitHub → Facebook.
          </Text>

          <Field
            label="Adresse du serveur"
            value={baseUrl}
            onChangeText={setBaseUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://mon-service.onrender.com"
          />
          <Field
            label="Token API"
            value={token}
            onChangeText={setToken}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            placeholder="APP_API_SECRET"
            error={connectError}
            hint="Le token est stocké dans le stockage sécurisé de l’appareil."
          />
          <Button label="Se connecter" onPress={connect} loading={connecting} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top']}>
      <FlatList
        data={posts}
        keyExtractor={(item) => String(item.id)}
        renderItem={({ item }) => <PostCard post={item} />}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} />
        }
        ListHeaderComponent={
          <View>
            <View style={styles.header}>
              <View style={styles.headerText}>
                <Text style={styles.title}>Publications</Text>
                <Text style={styles.subtitle}>
                  {health
                    ? `${health.database.kind} · FB ${health.integrations.facebook} · IA ${health.integrations.ai}`
                    : 'Serveur connecté'}
                </Text>
              </View>
              <Pressable
                onPress={() => router.push('/settings')}
                style={styles.gear}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Réglages"
              >
                <Ionicons name="settings-outline" size={22} color={colors.text} />
              </Pressable>
            </View>

            <View style={styles.filters}>
              {FILTERS.map((f) => {
                const active = filter === f.key;
                return (
                  <Pressable
                    key={f.label}
                    onPress={() => {
                      setFilter(f.key);
                      load(f.key);
                    }}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{f.label}</Text>
                  </Pressable>
                );
              })}
            </View>

            {error ? (
              <View style={styles.errorBox}>
                <Ionicons name="cloud-offline-outline" size={18} color={colors.danger} />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {loading && !refreshing ? <ActivityIndicator color={colors.primary} style={{ marginVertical: 20 }} /> : null}
          </View>
        }
        ListEmptyComponent={
          loading ? null : (
            <EmptyState
              icon="rocket-outline"
              title="Aucune publication"
              message="Les posts apparaîtront ici dès qu’un push ou une release GitHub sera reçu par le webhook."
            />
          )
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxl },
  header: { flexDirection: 'row', alignItems: 'center', paddingTop: spacing.md, marginBottom: spacing.lg },
  headerText: { flex: 1 },
  title: { ...typography.title },
  subtitle: { ...typography.tiny, marginTop: 3, textTransform: 'uppercase' },
  gear: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filters: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    marginRight: spacing.sm,
    marginBottom: spacing.sm,
  },
  chipActive: { backgroundColor: colors.primarySoft, borderColor: colors.primary },
  chipText: { fontSize: 13, color: colors.textMuted, fontWeight: '600' },
  chipTextActive: { color: colors.primary },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.dangerSoft,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  errorText: { color: colors.danger, fontSize: 13, marginLeft: spacing.sm, flex: 1 },
  onboarding: { flex: 1, justifyContent: 'center', paddingHorizontal: spacing.xl },
  logo: {
    width: 64,
    height: 64,
    borderRadius: 20,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    marginBottom: spacing.lg,
  },
  onboardTitle: { ...typography.title, textAlign: 'center', marginBottom: spacing.sm },
  onboardText: { ...typography.small, textAlign: 'center', lineHeight: 21, marginBottom: spacing.xl },
});
