import { NextResponse } from 'next/server'
import { compareWorkspaceMemberships, pickCurrentWorkspace, type WorkspaceMembership } from './workspace-selection'

/**
 * Handler core for /api/v1/workspaces and /api/v1/workspaces/current
 * (issue #250).
 *
 * Kept separate from the Next route modules (pattern:
 * lib/registered-callbacks-route.ts) so the membership check, the status
 * mapping and the documented response shapes are unit-testable without a
 * session or a database; the route modules supply the real dependencies.
 *
 * These two handlers are the only workspace endpoints that do NOT run inside
 * `withApiTenant`: they answer "which workspaces does this session belong to",
 * which is a question about the user, not about a workspace. A user with no
 * memberships gets an empty list rather than the `Not found` 404 that
 * `withApiTenant` returns — that 404 is what left the mobile app with no
 * picker and no way to choose a workspace.
 */

/** What the API exposes about a membership: never more than the documented fields. */
export type WorkspaceListItem = Pick<WorkspaceMembership, 'id' | 'name' | 'slug' | 'plan' | 'role'>

export type WorkspacesSessionCheck =
  | { ok: true; session: { user: { id: string } } }
  | { ok: false; error: NextResponse }

export interface WorkspacesRouteDeps {
  /** requireApiSession: 401 (or 503 when the database is missing) otherwise. */
  requireSession: () => Promise<WorkspacesSessionCheck>
  /** listUserWorkspaces: every workspace the user is a member of. */
  listMemberships: (userId: string) => Promise<WorkspaceMembership[]>
  /** The workspace this request asked for, from `x-hitly-workspace-id` or the cookie. */
  requestedWorkspaceId: () => Promise<string | null>
  /** Mirror the selection into the web cookie so both surfaces agree. */
  setWorkspaceCookie: (workspaceId: string) => Promise<void> | void
  /** Record recency for the fallback pick. Failure must not fail the switch. */
  touchUsed: (userId: string, workspaceId: string) => Promise<void>
}

function toListItem(row: WorkspaceMembership): WorkspaceListItem {
  return { id: row.id, name: row.name, slug: row.slug, plan: row.plan, role: row.role }
}

export async function handleWorkspacesGet(deps: WorkspacesRouteDeps): Promise<NextResponse> {
  const auth = await deps.requireSession()
  if (!auth.ok) return auth.error

  const rows = await deps.listMemberships(auth.session.user.id)
  // The real `listMemberships` already orders these; sorting again here keeps the
  // response order a property of this handler rather than of whatever deps it is
  // given.
  const ordered = [...rows].sort(compareWorkspaceMemberships)
  const current = pickCurrentWorkspace(rows, await deps.requestedWorkspaceId())
  return NextResponse.json({
    workspaces: ordered.map(toListItem),
    currentId: current?.id ?? null,
  })
}

export async function handleWorkspaceCurrentPost(
  body: Record<string, unknown>,
  deps: WorkspacesRouteDeps,
): Promise<NextResponse> {
  const auth = await deps.requireSession()
  if (!auth.ok) return auth.error

  const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : ''
  if (!workspaceId) return NextResponse.json({ error: 'workspaceId is required' }, { status: 400 })

  const rows = await deps.listMemberships(auth.session.user.id)
  if (!rows.some((row) => row.id === workspaceId)) {
    return NextResponse.json({ error: 'Not a member of that workspace' }, { status: 403 })
  }

  await deps.setWorkspaceCookie(workspaceId)
  try {
    await deps.touchUsed(auth.session.user.id, workspaceId)
  } catch (error) {
    // Recency only tunes the fallback pick; the cookie and the client's own
    // stored id already carry the selection, so never fail the switch over it.
    console.error('[hitly workspace]', error instanceof Error ? error.message : error)
  }
  return NextResponse.json({ currentId: workspaceId })
}
