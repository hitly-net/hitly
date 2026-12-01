import { Pressable, Text, View, StyleSheet } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { colors } from '../../theme'
import { useSession } from '../../providers/SessionProvider'

/**
 * Workspace switcher for the Workspace screen (issue #250). Chips appear as
 * soon as the session holds two workspaces; a failed load or switch says so
 * instead of rendering nothing, which is how a missing endpoint looked like an
 * account with no workspaces at all.
 */
export function WorkspacePicker() {
  const { workspaces, workspaceId, workspacesError, setWorkspace, refreshWorkspaces } = useSession()
  const banner = workspacesError ? (
    <View style={styles.banner}>
      <Text style={styles.bannerText}>{workspacesError}</Text>
      <Pressable onPress={() => void refreshWorkspaces()} hitSlop={8}>
        <Text style={styles.retry}>Retry</Text>
      </Pressable>
    </View>
  ) : null

  if (workspaces.length < 2) {
    const current = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0]
    return (
      <>
        {banner}
        {current ? <Text style={styles.single}>{current.name}</Text> : null}
      </>
    )
  }

  return (
    <>
      {banner}
      {workspaces.map((workspace) => (
        <Pressable
          key={workspace.id}
          onPress={() => void setWorkspace(workspace.id)}
          style={[styles.chip, workspace.id === workspaceId && styles.active]}
        >
          <Text style={[styles.label, workspace.id === workspaceId && styles.activeLabel]}>{workspace.name}</Text>
        </Pressable>
      ))}
    </>
  )
}

/**
 * The workspace the current screen is showing, for use in a screen header
 * (issue #250: an inbox that never says which workspace it is reads as an empty
 * account). With two or more workspaces it is also the route to the picker, so
 * "am I in the wrong workspace?" is answerable from wherever the operator is.
 */
export function WorkspaceIdentity({ onPress }: { onPress?: () => void }) {
  const { workspaces, workspaceId } = useSession()
  const current = workspaces.find((item) => item.id === workspaceId) ?? workspaces[0]
  if (!current) return null

  const canSwitch = workspaces.length >= 2 && Boolean(onPress)
  const content = (
    <View style={styles.identityRow}>
      <Text style={styles.identity} numberOfLines={1}>
        {current.name}
      </Text>
      {canSwitch ? <Ionicons name="chevron-down" size={14} color={colors.muted} /> : null}
    </View>
  )

  if (!canSwitch) return content
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`Switch workspace, currently ${current.name}`}
    >
      {content}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  single: { fontSize: 13, color: colors.muted, marginBottom: 12 },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 10 },
  identity: { fontSize: 13, color: colors.muted, fontWeight: '600' },
  chip: {
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginRight: 8,
    marginBottom: 12,
  },
  active: { backgroundColor: colors.accent, borderColor: colors.accent },
  label: { fontSize: 13, color: colors.text },
  activeLabel: { color: colors.accentFg },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    padding: 10,
    marginBottom: 12,
  },
  bannerText: { flex: 1, fontSize: 13, color: colors.danger },
  retry: { fontSize: 13, fontWeight: '600', color: colors.text },
})
