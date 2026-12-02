import { Redirect, Stack, useLocalSearchParams } from 'expo-router'
import { useSession } from '../../src/providers/SessionProvider'

export default function AuthLayout() {
  const { ready, token } = useSession()
  // "Add account" is entered while already signed in (hitly#209), so the
  // group must not bounce signed-in users back to the app.
  const { mode } = useLocalSearchParams<{ mode?: string }>()
  if (!ready) return null
  if (token && mode !== 'add') return <Redirect href="/(tabs)" />
  return <Stack screenOptions={{ headerShown: false }} />
}
