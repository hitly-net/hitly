import { Redirect } from 'expo-router'
import { useSession } from '../src/providers/SessionProvider'

export default function Index() {
  const { ready, instance, token } = useSession()
  if (!ready) return null
  // The host an earlier build left in storage is a choice, not a session: with
  // no active token the reviewer picks Cloud or a hosted instance again, so a
  // remembered host can never pin sign-in to a server (hitly#276).
  if (!token || !instance) return <Redirect href="/(auth)" />
  return <Redirect href="/(tabs)" />
}
