import { isWorkspaceAdmin, type WorkspaceRole } from '@hitly/core'

/**
 * Workspace selection policy (issue #250): the single answer to "which of this
 * user's workspaces does the request address".
 *
 * Before this there was no order and no rule — "my current workspace" was
 * whichever membership row came back first, so a user who owned a team
 * workspace kept landing in their empty personal space.
 *
 * Deliberately pure and free of database imports: the page context
 * (lib/context.ts), the REST session workspace (lib/api-session.ts) and
 * GET /api/v1/workspaces (lib/workspaces-route.ts) all consult it, and a test
 * that stubs the membership *query* (lib/workspace.ts) must not have to stub
 * this policy out along with it. The SQL mirror of this order lives in
 * lib/workspace.ts:MEMBERSHIP_ORDER, and the two must stay in step.
 */

/** A row of lib/workspace.ts:listUserWorkspaces. */
export type WorkspaceMembership = {
  id: string
  name: string
  slug: string
  plan: string
  role: WorkspaceRole
  /** Null until the membership is explicitly switched to. */
  lastUsedAt: Date | null
  createdAt: Date
}

const rank = (row: WorkspaceMembership) => (isWorkspaceAdmin(row.role) ? 0 : 1)
/** Missing timestamps sort last, matching `nulls last` in the SQL order. */
const usedAt = (row: WorkspaceMembership) => (row.lastUsedAt ? row.lastUsedAt.getTime() : null)
const createdAt = (row: WorkspaceMembership) => (row.createdAt ? row.createdAt.getTime() : null)

/**
 * Admin-capable (owner/admin) first, then most recently used, then the oldest
 * membership, then the workspace id (`id` here is the workspace id, as returned
 * by lib/workspace.ts:listUserWorkspaces) so the result is stable when
 * everything above ties. Same key as the SQL mirror, so both orders agree.
 */
export function compareWorkspaceMemberships(a: WorkspaceMembership, b: WorkspaceMembership): number {
  if (rank(a) !== rank(b)) return rank(a) - rank(b)
  const usedA = usedAt(a)
  const usedB = usedAt(b)
  if (usedA !== usedB) {
    if (usedA === null) return 1
    if (usedB === null) return -1
    return usedB - usedA
  }
  const createdA = createdAt(a)
  const createdB = createdAt(b)
  if (createdA !== createdB) {
    if (createdA === null) return 1
    if (createdB === null) return -1
    return createdA - createdB
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Which workspace a request addresses: the one the client asked for when the
 * user is a member of it, otherwise the first row in {@link compareWorkspaceMemberships}
 * order — never an arbitrary row. Returns null when the user belongs to nothing,
 * which is the caller's signal to bootstrap or answer with an empty list.
 *
 * Pure, so the fallback is testable without a database.
 */
export function pickCurrentWorkspace<T extends WorkspaceMembership>(
  rows: readonly T[],
  requestedId?: string | null,
): T | null {
  const requested = requestedId?.trim()
  if (requested) {
    const match = rows.find((row) => row.id === requested)
    if (match) return match
  }
  return [...rows].sort(compareWorkspaceMemberships)[0] ?? null
}
