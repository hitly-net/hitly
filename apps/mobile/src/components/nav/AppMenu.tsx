import { Modal, Pressable, Text, View, StyleSheet } from 'react-native'
import { usePathname, useRouter, type Href } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { colors } from '../../theme'
import { accountLabel } from '../../accounts'
import { useSession } from '../../providers/SessionProvider'
import { useMenu } from '../../providers/MenuProvider'
import { HitlyBrandTile, HitlyWordmark } from '../brand/HitlyBrand'

const ITEMS = [
  { href: '/', label: 'Home' },
  { href: '/inbox', label: 'Inbox' },
  { href: '/workspace', label: 'Workspace' },
  { href: '/projects', label: 'Projects' },
  { href: '/settings', label: 'Config' },
] as const

function isActive(pathname: string, href: string) {
  if (href === '/') return pathname === '/' || pathname === '/index' || pathname === '/(tabs)' || pathname === '/(tabs)/index'
  if (href === '/projects') return pathname === '/projects' || pathname.startsWith('/projects/')
  return pathname === href || pathname.startsWith(`${href}/`)
}

export function AppMenu() {
  const { open, hide } = useMenu()
  const { user, workspaces, workspaceId, token, accounts, activeAccountId, switchAccount, removeAccount } = useSession()
  const router = useRouter()
  const pathname = usePathname()
  const current = workspaces.find((item) => item.id === workspaceId)

  if (!token) return null

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={hide}>
      <View style={styles.wrap}>
        <SafeAreaView style={styles.panel} edges={['top', 'bottom', 'left']}>
          <View style={styles.brand}>
            <HitlyBrandTile size={48} />
            <HitlyWordmark size={20} />
          </View>
          {ITEMS.map((item) => {
            const active = isActive(pathname, item.href)
            return (
              <Pressable
                key={item.href}
                onPress={() => {
                  hide()
                  router.push(item.href as Href)
                }}
                style={[styles.item, active && styles.itemActive]}
              >
                <Text style={[styles.itemLabel, active && styles.itemLabelActive]}>{item.label}</Text>
              </Pressable>
            )
          })}
          <View style={styles.footer}>
            {accounts.length > 1 ? (
              <View style={styles.accounts}>
                {accounts.map((account) => {
                  const label = accountLabel(account)
                  const active = account.id === activeAccountId
                  return (
                    <View key={account.id} style={styles.accountRow}>
                      <Pressable
                        style={styles.accountMain}
                        onPress={() => {
                          if (active) return
                          hide()
                          void switchAccount(account.id)
                        }}
                      >
                        <Text style={[styles.accountLabel, active && styles.accountLabelActive]}>
                          {active ? '✓ ' : ''}
                          {label.title}
                        </Text>
                        <Text style={styles.meta}>{label.subtitle}</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => void removeAccount(account.id)}
                        accessibilityLabel={`Sign out ${label.title}`}
                      >
                        <Text style={styles.signOut}>Sign out</Text>
                      </Pressable>
                    </View>
                  )
                })}
              </View>
            ) : null}
            {current ? <Text style={styles.meta}>{current.name}</Text> : null}
            {user && accounts.length <= 1 ? <Text style={styles.meta}>{user.email}</Text> : null}
            <Pressable
              style={styles.addAccount}
              onPress={() => {
                hide()
                router.push('/(auth)?mode=add' as Href)
              }}
            >
              <Text style={styles.addAccountLabel}>Add account</Text>
            </Pressable>
          </View>
        </SafeAreaView>
        <Pressable style={styles.backdrop} onPress={hide} accessibilityLabel="Close menu" />
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  wrap: { flex: 1, flexDirection: 'row' },
  panel: { width: 280, height: '100%', backgroundColor: colors.card, paddingHorizontal: 16, paddingTop: 8 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 20, marginTop: 8 },
  item: { borderRadius: 8, paddingVertical: 12, paddingHorizontal: 10, marginBottom: 4 },
  itemActive: { backgroundColor: colors.bg },
  itemLabel: { fontSize: 16, color: colors.text },
  itemLabelActive: { fontWeight: '600' },
  footer: { marginTop: 'auto', paddingVertical: 16, gap: 4 },
  meta: { fontSize: 13, color: colors.muted },
  accounts: { gap: 10, marginBottom: 12 },
  accountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  accountMain: { flex: 1 },
  accountLabel: { fontSize: 14, color: colors.text },
  accountLabelActive: { fontWeight: '600' },
  signOut: { fontSize: 12, color: colors.danger },
  addAccount: { marginTop: 8, paddingVertical: 8 },
  addAccountLabel: { fontSize: 14, color: colors.text, fontWeight: '600' },
})
