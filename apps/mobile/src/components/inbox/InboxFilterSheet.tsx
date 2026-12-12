import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View, StyleSheet } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { colors } from '../../theme'
import { ALL_PROJECTS_LABEL } from '../../inbox-project-filter'
import type { ProjectRow, WorkspaceRow } from '../../types'

/**
 * Bottom sheet for the inbox header filter (issue #352): pick the workspace,
 * then narrow to one project or All projects — without leaving the inbox.
 * Only workspaces and projects the session already holds are listed, so the
 * sheet can never offer a scope the server would refuse.
 */
export function InboxFilterSheet({
  visible,
  onClose,
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  workspacesError,
  onRetryWorkspaces,
  projects,
  projectsError,
  projectsLoading,
  onRetryProjects,
  activeProjectId,
  onSelectProject,
}: {
  visible: boolean
  onClose: () => void
  workspaces: WorkspaceRow[]
  activeWorkspaceId: string | null
  onSelectWorkspace: (id: string) => void
  workspacesError: string | null
  onRetryWorkspaces: () => void
  projects: ProjectRow[] | null
  projectsError: string | null
  projectsLoading: boolean
  onRetryProjects: () => void
  activeProjectId: string | undefined
  onSelectProject: (id: string | undefined) => void
}) {
  return (
    <Modal transparent visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {/* Tap outside the card to dismiss, like the other sheets. */}
        <Pressable style={styles.tapCatcher} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close filter" />
        <View style={styles.card}>
          <View style={styles.handle} />
          <ScrollView>
            <Text style={styles.section}>Workspace</Text>
            {workspacesError ? (
              // A failed workspace load or switch must say so here, not just
              // in the settings picker's banner (issue #352 review).
              <View style={styles.errorRow}>
                <Text style={styles.errorText}>{workspacesError}</Text>
                <Pressable onPress={onRetryWorkspaces} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry loading workspaces">
                  <Text style={styles.retry}>Retry</Text>
                </Pressable>
              </View>
            ) : null}
            {workspaces.map((workspace) => (
              <OptionRow
                key={workspace.id}
                label={workspace.name}
                selected={workspace.id === activeWorkspaceId}
                accessibilityLabel={`Workspace ${workspace.name}${workspace.id === activeWorkspaceId ? ', selected' : ''}`}
                onPress={() => onSelectWorkspace(workspace.id)}
              />
            ))}

            <Text style={styles.section}>Project</Text>
            <OptionRow
              label={ALL_PROJECTS_LABEL}
              selected={!activeProjectId}
              accessibilityLabel={`Project ${ALL_PROJECTS_LABEL}${activeProjectId ? '' : ', selected'}`}
              onPress={() => onSelectProject(undefined)}
            />
            {projectsLoading ? <ActivityIndicator style={styles.loader} /> : null}
            {projectsError ? (
              <View style={styles.errorRow}>
                <Text style={styles.errorText}>{projectsError}</Text>
                <Pressable onPress={onRetryProjects} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry loading projects">
                  <Text style={styles.retry}>Retry</Text>
                </Pressable>
              </View>
            ) : null}
            {projects?.map((project) => (
              <OptionRow
                key={project.id}
                label={project.name}
                selected={project.id === activeProjectId}
                accessibilityLabel={`Project ${project.name}${project.id === activeProjectId ? ', selected' : ''}`}
                onPress={() => onSelectProject(project.id)}
              />
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

function OptionRow({
  label,
  selected,
  accessibilityLabel,
  onPress,
}: {
  label: string
  selected: boolean
  accessibilityLabel: string
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Text style={[styles.rowLabel, selected && styles.rowLabelSelected]} numberOfLines={1}>
        {label}
      </Text>
      {selected ? <Ionicons name="checkmark" size={18} color={colors.accent} /> : null}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  tapCatcher: { flex: 1 },
  card: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 24,
    maxHeight: '70%',
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    marginBottom: 8,
  },
  section: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    color: colors.muted,
    marginTop: 12,
    marginBottom: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  pressed: { opacity: 0.7 },
  rowLabel: { fontSize: 15, color: colors.text, flexShrink: 1 },
  rowLabelSelected: { fontWeight: '600' },
  loader: { marginVertical: 12 },
  errorRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 12 },
  errorText: { flex: 1, fontSize: 13, color: colors.danger },
  retry: { fontSize: 13, fontWeight: '600', color: colors.text },
})
