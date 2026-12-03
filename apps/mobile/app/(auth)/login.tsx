import { useState } from 'react'
import { Pressable, Text, TextInput, View, StyleSheet } from 'react-native'
import { Link, useRouter, useLocalSearchParams } from 'expo-router'
import { colors } from '../../src/theme'
import { useSession } from '../../src/providers/SessionProvider'

export default function LoginScreen() {
  const { instance, signupEnabled, signIn, consumePendingLink } = useSession()
  const router = useRouter()
  // "Add account" mode (hitly#209): same sign-in, entered from the menu
  // while another account is active. Other accounts are left untouched.
  const adding = useLocalSearchParams<{ mode?: string }>().mode === 'add'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>{adding ? 'Add account' : 'Sign in'}</Text>
      <Text style={styles.sub}>{instance?.label ?? 'HITLy'}</Text>
      <TextInput
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        placeholder="Email"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      <TextInput
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        placeholder="Password"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable
        disabled={pending}
        style={styles.primary}
        onPress={async () => {
          setPending(true)
          setError(null)
          try {
            await signIn(email, password)
            if (adding) {
              router.replace('/(tabs)')
              return
            }
            const pendingLink = await consumePendingLink()
            if (pendingLink) router.replace(`/inbox/${pendingLink.approvalId}`)
            else router.replace('/(tabs)')
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Sign in failed')
          } finally {
            setPending(false)
          }
        }}
      >
        <Text style={styles.primaryLabel}>{pending ? 'Signing in…' : adding ? 'Add account' : 'Sign in'}</Text>
      </Pressable>
      {signupEnabled && !adding ? (
        <Link href="/(auth)/signup" style={styles.link}>
          Create an account
        </Link>
      ) : null}

      {/* Deep links (push, approval links) land here on whatever host storage
          remembers, so signing in must never be a dead end on the wrong server.
          In add-account mode Cancel already leaves this screen. (hitly#276) */}
      {!adding ? (
        <Link href="/(auth)" style={styles.link}>
          Use a different server
        </Link>
      ) : null}

      {adding ? (
        <Pressable style={styles.cancel} onPress={() => router.replace('/(tabs)')}>
          <Text style={styles.cancelLabel}>Cancel</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: colors.bg },
  title: { fontSize: 24, fontWeight: '700', color: colors.text },
  sub: { marginTop: 8, marginBottom: 24, fontSize: 15, color: colors.muted },
  input: {
    height: 44,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    color: colors.text,
    marginBottom: 12,
  },
  error: { marginBottom: 8, color: colors.danger, fontSize: 13 },
  primary: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 14 },
  primaryLabel: { textAlign: 'center', color: colors.accentFg, fontWeight: '600' },
  link: { marginTop: 16, textAlign: 'center', color: colors.text },
  cancel: { marginTop: 12, paddingVertical: 10 },
  cancelLabel: { textAlign: 'center', color: colors.muted, fontWeight: '600' },
})
