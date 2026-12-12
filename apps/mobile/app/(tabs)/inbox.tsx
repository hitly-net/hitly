import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, View, StyleSheet } from 'react-native'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import Ionicons from '@expo/vector-icons/Ionicons'
import { colors } from '../../src/theme'
import { useSession } from '../../src/providers/SessionProvider'
import { InboxScopeTabs } from '../../src/components/inbox/InboxScopeTabs'
import { InboxSearch } from '../../src/components/inbox/InboxSearch'
import { InboxFilterButton } from '../../src/components/inbox/InboxFilterButton'
import { InboxFilterSheet } from '../../src/components/inbox/InboxFilterSheet'
import { WorkItemList } from '../../src/components/inbox/WorkItemList'
import { ScreenTitle } from '../../src/components/nav/ScreenTitle'
import { inboxFilterKey, useListFilters } from '../../src/use-list-filters'
import {
  inboxFilterControlLabel,
  inboxFilterLabel,
  isStaleInboxProjectFilter,
  resolveInboxProjectFilter,
} from '../../src/inbox-project-filter'
import { inboxScopeFromParam } from '../../src/inbox-scope-param'
import { useAttention } from '../../src/providers/AttentionProvider'
import { appendInboxItems, fetchInboxPage } from '../../src/inbox-pages'
import { createInboxRefreshGate } from '../../src/inbox-refresh'
import type { ProjectRow, WorkItemRow } from '../../src/types'

export default function InboxListScreen() {
  const { client, workspaceId, workspaces, setWorkspace, workspacesError, refreshWorkspaces } = useSession()
  const { screenEpoch, refresh } = useAttention()
  const router = useRouter()
  const { scope, setScope, q, setQ, projectId, setProjectId, resetProjectOnHydrate, ready } = useListFilters(
    workspaceId ? inboxFilterKey(workspaceId) : null,
  )
  const { scope: scopeParam } = useLocalSearchParams<{ scope?: string | string[] }>()
  // A card on the home screen may deep-link the inbox with an explicit scope
  // (e.g. the Failed resume card lands on All, since failed_resume rows are
  // not in the default open list). Applied only once the persisted filters
  // have hydrated, so it wins over storage but a later manual tab change -
  // or an app background/restore of this already-mounted screen - keeps the
  // operator's choice.
  useEffect(() => {
    if (!ready) return
    const wanted = inboxScopeFromParam(scopeParam)
    if (wanted) setScope(wanted)
  }, [ready, scopeParam, setScope])
  const [items, setItems] = useState<WorkItemRow[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const gateRef = useRef(createInboxRefreshGate())

  // The header filter (issue #352): the project list doubles as the
  // validation set for the persisted project, so the screen loads it on focus
  // (same pattern as the Projects screen). `null` = not loaded yet.
  const [projects, setProjects] = useState<ProjectRow[] | null>(null)
  const [projectsError, setProjectsError] = useState<string | null>(null)
  const [projectsLoading, setProjectsLoading] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)

  const loadProjects = useCallback(async () => {
    if (!client) return
    setProjectsLoading(true)
    try {
      const data = await client.projects()
      setProjects(data.projects)
      setProjectsError(null)
    } catch (err) {
      // Stay unfiltered (All projects) rather than sending a projectId we
      // cannot validate; the sheet surfaces the failure with a Retry.
      setProjects(null)
      setProjectsError(err instanceof Error ? err.message : 'Could not load projects')
    } finally {
      setProjectsLoading(false)
    }
  }, [client])

  useFocusEffect(
    useCallback(() => {
      void loadProjects()
    }, [loadProjects, screenEpoch]),
  )

  // A workspace switch makes the previous workspace's project list - and its
  // validation set - meaningless; drop it so the new one hydrates clean.
  useEffect(() => {
    setProjects(null)
    setProjectsError(null)
  }, [workspaceId])

  // What the list actually filters on: the stored project only once the
  // loaded list confirms it still exists (deleted project → All projects).
  const effectiveProjectId = resolveInboxProjectFilter(projectId, projects)
  const activeProject = effectiveProjectId ? projects?.find((project) => project.id === effectiveProjectId) : undefined
  const activeWorkspace = workspaces.find((workspace) => workspace.id === workspaceId) ?? workspaces[0]

  // Persist the All-projects fallback when the stored project has disappeared,
  // so a deleted project does not re-resolve on every launch.
  useEffect(() => {
    if (ready && isStaleInboxProjectFilter(projectId, projects)) setProjectId(undefined)
  }, [ready, projectId, projects, setProjectId])

  // With a persisted project filter, wait for the project list that validates
  // it: fetching unfiltered first would flash the wrong (un-narrowed) list.
  // No stored filter → no added latency. A derived boolean (review on #356):
  // depending on the list identity instead would re-key refreshFromStart when
  // the list arrives and fetch the inbox twice per focus.
  const awaitingProjects = Boolean(projectId) && projects === null && !projectsError

  const refreshFromStart = useCallback(async () => {
    if (!client || !ready || awaitingProjects) return
    try {
      await gateRef.current.refresh(
        () => fetchInboxPage(client.inbox, { scope, q: q.trim() || undefined, projectId: effectiveProjectId }),
        {
          setRefreshing,
          applyPage: (page) => {
            setItems(page.items)
            setNextCursor(page.nextCursor)
          },
        },
      )
      setError(null)
      void refresh()
    } catch (err) {
      // Keep whatever is on screen and say what failed: clearing the list made a
      // server error look like an empty inbox (issue #250).
      setError(err instanceof Error ? err.message : 'Could not load your inbox')
    }
  }, [awaitingProjects, client, effectiveProjectId, q, ready, refresh, scope])

  const loadMore = useCallback(async () => {
    if (!client || !ready || !nextCursor || loadingMore || refreshing || gateRef.current.busy) return
    setLoadingMore(true)
    try {
      const data = await fetchInboxPage(client.inbox, { scope, q: q.trim() || undefined, projectId: effectiveProjectId }, nextCursor)
      setItems((prev) => appendInboxItems(prev, data.items))
      setNextCursor(data.nextCursor)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load more items')
    } finally {
      setLoadingMore(false)
    }
  }, [client, effectiveProjectId, loadingMore, nextCursor, q, ready, refreshing, scope])

  useFocusEffect(
    useCallback(() => {
      void refreshFromStart()
    }, [refreshFromStart, screenEpoch]),
  )

  const selectProject = useCallback(
    (id: string | undefined) => {
      setProjectId(id)
      setFilterOpen(false)
    },
    [setProjectId],
  )

  const selectWorkspace = useCallback(
    (id: string) => {
      if (id === workspaceId) return
      // Switching workspace lands on All projects (issue #352): the flag is
      // consumed after the new workspace's filters hydrate, so a project
      // stored for that workspace cannot resurrect underneath the switch.
      resetProjectOnHydrate()
      void setWorkspace(id)
    },
    [resetProjectOnHydrate, setWorkspace, workspaceId],
  )

  return (
    <View style={styles.screen}>
      <View style={styles.head}>
        <View style={styles.headTitle}>
          <ScreenTitle>Inbox</ScreenTitle>
          {/* Which workspace and project this list is — and the way to change
              both, on the inbox itself (issue #352: no Settings detour;
              issue #250: an inbox that never named its workspace looked like
              an account with nothing in it). */}
          {activeWorkspace ? (
            <InboxFilterButton
              label={inboxFilterLabel(activeWorkspace.name, activeProject?.name)}
              accessibilityLabel={inboxFilterControlLabel(activeWorkspace.name, activeProject?.name)}
              filtered={Boolean(effectiveProjectId)}
              onPress={() => setFilterOpen(true)}
            />
          ) : null}
        </View>
        <Pressable
          onPress={() => void refreshFromStart()}
          disabled={refreshing}
          accessibilityRole="button"
          accessibilityLabel="Refresh inbox"
          style={styles.refreshHit}
        >
          {refreshing ? (
            <ActivityIndicator color={colors.text} />
          ) : (
            <Ionicons name="refresh" size={22} color={colors.text} />
          )}
        </Pressable>
      </View>
      <InboxScopeTabs value={scope} onChange={setScope} />
      <InboxSearch value={q} onChange={setQ} />
      <WorkItemList
        items={items}
        onOpen={(id) => router.push(`/inbox/${id}`)}
        hasMore={Boolean(nextCursor)}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
        refreshing={refreshing}
        onRefresh={() => void refreshFromStart()}
        emptyMessage={scope === 'open' ? 'Nothing pending.' : undefined}
        error={error}
        onRetry={() => void refreshFromStart()}
      />
      <InboxFilterSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        workspaces={workspaces}
        activeWorkspaceId={workspaceId}
        onSelectWorkspace={selectWorkspace}
        workspacesError={workspacesError}
        onRetryWorkspaces={() => void refreshWorkspaces()}
        projects={projects}
        projectsError={projectsError}
        projectsLoading={projectsLoading}
        onRetryProjects={() => void loadProjects()}
        activeProjectId={effectiveProjectId}
        onSelectProject={selectProject}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, backgroundColor: colors.bg },
  head: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  headTitle: { flex: 1, marginRight: 8 },
  refreshHit: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -6 },
})
