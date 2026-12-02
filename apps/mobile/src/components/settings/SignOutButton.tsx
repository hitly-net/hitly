import { Pressable, Text, StyleSheet } from 'react-native'
import { useRouter } from 'expo-router'
import { colors } from '../../theme'
import { useSession } from '../../providers/SessionProvider'

export function SignOutButton() {
  const { signOut, accounts } = useSession()
  const router = useRouter()
  return (
    <Pressable
      onPress={async () => {
        // signOut removes only the active account (hitly#209); when others
        // remain the app stays signed in as the next account, so only the
        // last sign-out navigates to the auth screens.
        const lastAccount = accounts.length <= 1
        await signOut()
        if (lastAccount) router.replace('/(auth)')
      }}
      style={styles.btn}
    >
      <Text style={styles.label}>Sign out</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  btn: { paddingVertical: 12 },
  label: { fontSize: 15, color: colors.danger, fontWeight: '600' },
})
