import { Modal, Pressable, Text, View, StyleSheet } from 'react-native'
import { useRouter } from 'expo-router'
import { colors } from '../../theme'
import { accountLabel } from '../../accounts'
import { useSession } from '../../providers/SessionProvider'

/**
 * A deep link or push for an account that is signed in on this device but
 * not the active one asks the user which way to go — the switch is optional
 * and never automatic (hitly#209). Cancel keeps the current account, does
 * not open the link, and shows no error.
 */
export function AccountSwitchSheet() {
  const { switchRequest, acceptSwitch, cancelSwitch } = useSession()
  const router = useRouter()
  if (!switchRequest) return null
  const { candidates } = switchRequest

  const switchTo = async (accountId: string) => {
    const link = await acceptSwitch(accountId)
    if (link) router.push(`/inbox/${link.approvalId}`)
  }

  return (
    <Modal transparent visible animationType="fade" onRequestClose={cancelSwitch}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          {candidates.length === 1 ? (
            <SwitchPrompt account={candidates[0]} onSwitch={switchTo} />
          ) : (
            <>
              <Text style={styles.title}>Switch account</Text>
              <Text style={styles.body}>
                This approval could be for several of your signed-in accounts. Which one?
              </Text>
              {candidates.map((account) => {
                const label = accountLabel(account)
                return (
                  <Pressable key={account.id} onPress={() => void switchTo(account.id)} style={styles.button}>
                    <Text style={styles.label}>
                      Switch to {label.title} ({label.subtitle})
                    </Text>
                  </Pressable>
                )
              })}
            </>
          )}
          <Pressable onPress={cancelSwitch} style={styles.cancel}>
            <Text style={styles.cancelLabel}>Cancel</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  )
}

function SwitchPrompt({ account, onSwitch }: { account: Parameters<typeof accountLabel>[0]; onSwitch: (id: string) => void }) {
  const label = accountLabel(account)
  return (
    <>
      <Text style={styles.title}>Switch account</Text>
      <Text style={styles.body}>
        This approval is for {label.title} ({label.subtitle}). Switch to that account?
      </Text>
      <Pressable onPress={() => onSwitch(account.id)} style={styles.button}>
        <Text style={styles.label}>Switch</Text>
      </Pressable>
    </>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: colors.card, borderRadius: 12, padding: 20 },
  title: { fontSize: 18, fontWeight: '600', color: colors.text },
  body: { marginTop: 8, fontSize: 14, color: colors.muted, lineHeight: 20 },
  button: { marginTop: 16, backgroundColor: colors.accent, borderRadius: 8, paddingVertical: 12 },
  label: { textAlign: 'center', color: colors.accentFg, fontWeight: '600' },
  cancel: { marginTop: 8, borderRadius: 8, paddingVertical: 12, borderWidth: 1, borderColor: colors.border },
  cancelLabel: { textAlign: 'center', color: colors.text, fontWeight: '600' },
})
