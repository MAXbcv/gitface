import { useEffect, useState } from 'react';
import { Image, Platform, View, type ImageProps } from 'react-native';

interface ProtectedImageProps {
  uri: string;
  token: string | null;
  style?: ImageProps['style'];
  resizeMode?: ImageProps['resizeMode'];
  accessibilityLabel?: string;
}

export function ProtectedImage({
  uri,
  token,
  style,
  resizeMode = 'cover',
  accessibilityLabel,
}: ProtectedImageProps) {
  const [webUri, setWebUri] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    let cancelled = false;
    let objectUrl: string | null = null;
    setWebUri(null);
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;

    fetch(uri, { headers })
      .then((response) => {
        if (!response.ok) throw new Error('Image indisponible');
        return response.blob();
      })
      .then((blob) => {
        const nextUrl = URL.createObjectURL(blob);
        if (cancelled) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        objectUrl = nextUrl;
        setWebUri(nextUrl);
      })
      .catch(() => {
        if (!cancelled) setWebUri(null);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [uri, token]);

  if (Platform.OS === 'web') {
    return webUri ? (
      <Image source={{ uri: webUri }} style={style} resizeMode={resizeMode} accessibilityLabel={accessibilityLabel} />
    ) : (
      <View style={style} />
    );
  }

  return (
    <Image
      source={{ uri, headers: token ? { Authorization: `Bearer ${token}` } : undefined }}
      style={style}
      resizeMode={resizeMode}
      accessibilityLabel={accessibilityLabel}
    />
  );
}
