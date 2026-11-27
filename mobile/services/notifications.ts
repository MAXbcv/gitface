import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import { api } from './api';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

export interface PushRegistration {
  ok: boolean;
  token?: string;
  reason?: string;
}

/**
 * Demande la permission, récupère le token natif (FCM sur Android, APNs sur
 * iOS) et l'enregistre auprès du backend. Le backend envoie ensuite les
 * notifications via Firebase Cloud Messaging (gratuit).
 */
export async function registerForPushNotifications(): Promise<PushRegistration> {
  if (Platform.OS === 'web') {
    return { ok: false, reason: 'Les notifications push ne sont pas disponibles sur le web.' };
  }

  if (!Device.isDevice) {
    return { ok: false, reason: 'Les notifications push nécessitent un appareil physique.' };
  }

  const existing = await Notifications.getPermissionsAsync();
  let status = existing.status;
  if (status !== 'granted') {
    const requested = await Notifications.requestPermissionsAsync();
    status = requested.status;
  }
  if (status !== 'granted') {
    return { ok: false, reason: 'Permission de notification refusée.' };
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', {
      name: 'Publications',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#3b82f6',
    });
  }

  try {
    const devicePushToken = await Notifications.getDevicePushTokenAsync();
    const token = String(devicePushToken.data);
    await api.registerDevice(token, Platform.OS, Device.modelName || undefined);
    return { ok: true, token };
  } catch (err) {
    return {
      ok: false,
      reason:
        (err as Error).message ||
        'Impossible d’obtenir le token FCM. Vérifiez que google-services.json est configuré pour Android.',
    };
  }
}

export function addNotificationResponseListener(
  handler: (postId: number | null) => void
): () => void {
  const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
    const data = response.notification.request.content.data as { postId?: number | string };
    const postId = data?.postId !== undefined ? Number(data.postId) : null;
    handler(Number.isFinite(postId as number) ? (postId as number) : null);
  });
  return () => subscription.remove();
}
