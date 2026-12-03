import { Pressable, Text, View, StyleSheet } from 'react-native'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { colors } from '../../src/theme'
import { useSession } from '../../src/providers/SessionProvider'
import { HitlyBrandTile, HitlyWordmark } from '../../src/components/brand/HitlyBrand'

export default function InstanceGate() {
  const router = useRouter()
  const { chooseCloud } = useSession()
  // "Add account" reuses the whole sign-in chain (hitly#209); the mode rides
  // along as a query param so the auth layout doesn't bounce signed-in users.
  const adding = useLocalSearchParams<{ mode?: string }>().mode === 'add'
  const modeParam = adding ? '?mode=add' : ''

  return (
    <View style={styles.screen}>
      <View style={styles.mark}>
        <HitlyBrandTile size={96} />
      </View>
      <Text style={styles.sub}>{adding ? 'Add an account on Cloud or a hosted instance.' : 'Sign in to Cloud or a hosted instance.'}</Text>
      <Pressable
        style={styles.primary}
        onPress={async () => {
          await chooseCloud()
          router.push(`/(auth)/login${modeParam}`)
        }}
      >
        <View style={styles.primaryLabel}>
          <HitlyWordmark size={16} color={colors.accentFg} />
          <Text style={styles.primaryLabelText}> Cloud</Text>
        </View>
      </Pressable>
      <Pressable style={styles.secondary} onPress={() => router.push(`/(auth)/hosted${modeParam}`)}>
        <Text style={styles.secondaryLabel}>Hosted instance</Text>
      </Pressable>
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
  mark: { alignItems: 'center', marginBottom: 16 },
  sub: { marginBottom: 32, fontSize: 15, color: colors.muted, textAlign: 'center' },
  primary: { backgroundColor: colors.accent, borderRadius: 10, paddingVertical: 14, marginBottom: 12 },
  primaryLabel: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center' },
  primaryLabelText: { color: colors.accentFg, fontWeight: '600', fontSize: 16 },
  secondary: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingVertical: 14 },
  secondaryLabel: { textAlign: 'center', color: colors.text, fontWeight: '600' },
  cancel: { marginTop: 12, paddingVertical: 10 },
  cancelLabel: { textAlign: 'center', color: colors.muted, fontWeight: '600' },
})
