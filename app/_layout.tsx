import { Stack } from 'expo-router';

/** Keep the established app UI as the index screen; routes can grow phase by phase. */
export default function RootLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
