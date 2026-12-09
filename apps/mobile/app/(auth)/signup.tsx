import { useState } from 'react'
import { Pressable, Text, TextInput, View, StyleSheet } from 'react-native'
import { useRouter } from 'expo-router'
import { colors } from '../../src/theme'
import { useSession } from '../../src/providers/SessionProvider'

export default function SignupScreen() {
  const { instance, signupEnabled, signUp, consumePendingLink } = useSession()
  const router = useRouter()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [ageConfirmed, setAgeConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  if (!signupEnabled) {
    return (
      <View style={styles.screen}>
        <Text style={styles.title}>Account creation disabled</Text>
        <Text style={styles.sub}>{instance?.label ?? 'HITLy'}</Text>
        <Text style={styles.message}>
          This instance does not allow public account creation. Contact the administrator for access.
        </Text>
        <Pressable style={styles.primary} onPress={() => router.replace('/(auth)/login')}>
          <Text style={styles.primaryLabel}>Back to login</Text>
        </Pressable>
      </View>
    )
  }

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Create account</Text>
      <Text style={styles.sub}>{instance?.label ?? 'HITLy'}</Text>
      <TextInput value={name} onChangeText={setName} placeholder="Name" placeholderTextColor={colors.muted} style={styles.input} />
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
        placeholder="Password (8+ characters)"
        placeholderTextColor={colors.muted}
        style={styles.input}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: ageConfirmed }}
        style={styles.ageRow}
        onPress={() => setAgeConfirmed((v) => !v)}
      >
        <Text style={styles.ageBox}>{ageConfirmed ? '☑' : '☐'}</Text>
        <Text style={styles.ageLabel}>I confirm I am 13 or over.</Text>
      </Pressable>
      {!ageConfirmed ? (
        <Text style={styles.notice}>
          You must be 13 or over — or the age the law where you live requires — to create an account.
        </Text>
      ) : null}
      <Pressable
        disabled={pending || !ageConfirmed}
        style={[styles.primary, !ageConfirmed && styles.primaryDisabled]}
        onPress={async () => {
          setPending(true)
          setError(null)
          try {
            await signUp(name, email, password, ageConfirmed)
            const pendingLink = await consumePendingLink()
            if (pendingLink) router.replace(`/inbox/${pendingLink.approvalId}`)
            else router.replace('/(tabs)')
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Sign up failed')
          } finally {
            setPending(false)
          }
        }}
      >
        <Text style={styles.primaryLabel}>{pending ? 'Creating…' : 'Create account'}</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: colors.bg },
  title: { fontSize: 24, fontWeight: '700', color: colors.text },
  sub: { marginTop: 8, marginBottom: 24, fontSize: 15, color: colors.muted },
  message: { marginBottom: 24, fontSize: 15, color: colors.text, lineHeight: 22 },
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
  ageRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  ageBox: { fontSize: 20, color: colors.text, marginRight: 8 },
  ageLabel: { fontSize: 15, color: colors.text },
  notice: { marginBottom: 16, fontSize: 13, color: colors.muted, lineHeight: 19 },
  primary: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 14 },
  primaryDisabled: { opacity: 0.5 },
  primaryLabel: { textAlign: 'center', color: colors.accentFg, fontWeight: '600' },
})
