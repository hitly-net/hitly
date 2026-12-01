import { FlatList, Pressable, RefreshControl, ScrollView, Text, View, StyleSheet } from 'react-native'
import type { WorkItemRow } from '../../types'
import { colors } from '../../theme'
import { WorkItemRowView } from './WorkItemRow'

export function WorkItemList({
  items,
  onOpen,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  refreshing = false,
  onRefresh,
  emptyMessage,
  error,
  onRetry,
}: {
  items: WorkItemRow[]
  onOpen: (id: string) => void
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
  refreshing?: boolean
  onRefresh?: () => void
  /** Shown instead of "No work items." when an empty list is meaningful (e.g. the Open filter). */
  emptyMessage?: string
  /** Why the last load failed. Shown as a banner; the list keeps whatever it already had. */
  error?: string | null
  onRetry?: () => void
}) {
  const refreshControl = onRefresh ? (
    <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.text} />
  ) : undefined
  const banner = error ? (
    <View style={styles.banner}>
      <Text style={styles.bannerText}>{error}</Text>
      {onRetry ? (
        <Pressable onPress={onRetry} hitSlop={8} accessibilityRole="button" accessibilityLabel="Retry">
          <Text style={styles.retry}>Retry</Text>
        </Pressable>
      ) : null}
    </View>
  ) : null

  if (items.length === 0) {
    return (
      <ScrollView contentContainerStyle={styles.emptyWrap} refreshControl={refreshControl}>
        {/* A failed load is not an empty inbox: show why, not a confident "nothing here". */}
        {banner ?? <Text style={styles.empty}>{emptyMessage ?? 'No work items.'}</Text>}
      </ScrollView>
    )
  }
  return (
    <FlatList
      data={items}
      keyExtractor={(item) => item.id}
      renderItem={({ item }) => <WorkItemRowView item={item} onPress={() => onOpen(item.id)} />}
      onEndReached={hasMore && !loadingMore && !refreshing ? onLoadMore : undefined}
      onEndReachedThreshold={0.4}
      refreshControl={refreshControl}
      ListHeaderComponent={banner}
      ListFooterComponent={
        hasMore ? (
          <Pressable onPress={onLoadMore} disabled={loadingMore || refreshing} style={styles.more}>
            <Text style={styles.moreText}>{loadingMore ? 'Loading…' : 'More items — load more'}</Text>
          </Pressable>
        ) : null
      }
    />
  )
}

const styles = StyleSheet.create({
  emptyWrap: { flexGrow: 1, justifyContent: 'center' },
  empty: { marginTop: 24, color: colors.muted, textAlign: 'center' },
  more: { paddingVertical: 16, alignItems: 'center' },
  moreText: { color: colors.muted, fontSize: 14 },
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
