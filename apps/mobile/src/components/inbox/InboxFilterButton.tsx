import { Pressable, Text, View, StyleSheet } from 'react-native'
import Ionicons from '@expo/vector-icons/Ionicons'
import { colors } from '../../theme'

/**
 * The inbox header control (issue #352): it names the active
 * `"Workspace · Project"` scope and opens the filter sheet, so workspace and
 * project selection live on the inbox itself rather than behind Settings.
 */
export function InboxFilterButton({
  label,
  accessibilityLabel,
  filtered,
  onPress,
}: {
  label: string
  accessibilityLabel: string
  /** True when a single project is narrowing the list — the control says so. */
  filtered: boolean
  onPress: () => void
}) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.hit, pressed && styles.pressed]}
    >
      <Ionicons name="funnel-outline" size={14} color={filtered ? colors.accent : colors.muted} />
      <Text style={[styles.label, filtered && styles.labelFiltered]} numberOfLines={1}>
        {label}
      </Text>
      <Ionicons name="chevron-down" size={14} color={colors.muted} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  hit: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: '100%',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginBottom: 10,
    alignSelf: 'flex-start',
  },
  pressed: { opacity: 0.7 },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted, flexShrink: 1 },
  labelFiltered: { color: colors.accent },
})
