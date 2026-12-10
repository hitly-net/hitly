import { useCallback, useEffect, useRef, useState } from 'react'
import { getItem, setItem } from './storage'
import { isInboxScope, type InboxScope } from './components/inbox/InboxScopeTabs.types'
import { parseInboxProjectId } from './inbox-project-filter'

export type ListFilters = {
  scope: InboxScope
  q: string
  /** Project narrowing chosen in the inbox header (issue #352). Absent = All projects. */
  projectId?: string
}

export function inboxFilterKey(workspaceId: string) {
  return `hitly.inbox-filters.${workspaceId}`
}

export function projectItemsFilterKey(projectId: string) {
  return `hitly.project-items-filters.${projectId}`
}

/**
 * Drop a workspace's persisted project filter (keep scope/q). Used when a
 * deep link switches workspaces (issue #352): the switch must land on All
 * projects, and clearing the record before the switch lets the inbox's
 * hydrate pick that up whether or not the screen is already mounted.
 */
export async function clearInboxFilterProject(workspaceId: string): Promise<void> {
  const key = inboxFilterKey(workspaceId)
  try {
    const raw = await getItem(key)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!('projectId' in parsed)) return
    delete parsed.projectId
    await setItem(key, JSON.stringify(parsed))
  } catch {
    // Best effort: an unreadable record already hydrates to defaults (All projects).
  }
}

function parseFilters(raw: string | null): ListFilters | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { scope?: string; q?: string; projectId?: unknown }
    const projectId = parseInboxProjectId(parsed.projectId)
    return {
      scope: isInboxScope(parsed.scope) ? parsed.scope : 'open',
      q: typeof parsed.q === 'string' ? parsed.q : '',
      ...(projectId ? { projectId } : {}),
    }
  } catch {
    return null
  }
}

export function useListFilters(storageKey: string | null) {
  const [scope, setScope] = useState<InboxScope>('open')
  const [q, setQ] = useState('')
  const [projectId, setProjectId] = useState<string | undefined>(undefined)
  const [ready, setReady] = useState(false)
  // Set when a workspace switch must land on All projects (issue #352): the
  // switch changes the storage key, and the new workspace's stored filters
  // hydrate asynchronously — clearing `projectId` straight away would be
  // clobbered by that hydrate. Consumed inside the hydrate instead.
  const resetProjectOnHydrateRef = useRef(false)

  const resetProjectOnHydrate = useCallback(() => {
    resetProjectOnHydrateRef.current = true
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!storageKey) {
      setReady(true)
      return
    }
    setReady(false)
    void getItem(storageKey).then((raw) => {
      if (cancelled) return
      const parsed = parseFilters(raw)
      if (parsed) {
        setScope(parsed.scope)
        setQ(parsed.q)
        setProjectId(parsed.projectId)
      } else {
        setScope('open')
        setQ('')
        setProjectId(undefined)
      }
      if (resetProjectOnHydrateRef.current) {
        resetProjectOnHydrateRef.current = false
        setProjectId(undefined)
      }
      setReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [storageKey])

  useEffect(() => {
    if (!ready || !storageKey) return
    void setItem(storageKey, JSON.stringify({ scope, q, ...(projectId ? { projectId } : {}) }))
  }, [ready, storageKey, scope, q, projectId])

  return { scope, setScope, q, setQ, projectId, setProjectId, resetProjectOnHydrate, ready }
}
