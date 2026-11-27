import React, { useEffect } from 'react';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { colors } from '@/theme';
import { addNotificationResponseListener } from '@/services/notifications';

export default function RootLayout() {
  const router = useRouter();

  useEffect(() => {
    const unsubscribe = addNotificationResponseListener((postId) => {
      if (postId) router.push(`/post/${postId}`);
    });
    return unsubscribe;
  }, [router]);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: colors.bg },
            headerTintColor: colors.text,
            headerTitleStyle: { fontWeight: '700' },
            headerShadowVisible: false,
            contentStyle: { backgroundColor: colors.bg },
          }}
        >
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="post/[id]" options={{ title: 'Publication' }} />
          <Stack.Screen name="settings" options={{ title: 'Réglages' }} />
          <Stack.Screen name="settings/secrets" options={{ title: 'Clés & intégrations' }} />
          <Stack.Screen name="settings/providers" options={{ title: 'Fournisseurs IA' }} />
        </Stack>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
