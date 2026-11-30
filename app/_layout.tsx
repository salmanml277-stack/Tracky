import { Stack } from 'expo-router';
import { Analytics } from '@vercel/analytics/react';

/** Keep the established app UI as the index screen; routes can grow phase by phase. */
export default function RootLayout() {
  return (
    <>
      <Stack screenOptions={{ headerShown: false }} />
      <Analytics />
    </>
  );
}
