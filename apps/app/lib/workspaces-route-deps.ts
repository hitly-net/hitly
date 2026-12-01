import { cookies, headers } from 'next/headers'
import { requireApiSession, WORKSPACE_HEADER } from './api-session'
import { WORKSPACE_COOKIE } from './context'
import { listUserWorkspaces, touchWorkspaceUsed } from './workspace'
import type { WorkspacesRouteDeps } from './workspaces-route'

/**
 * The real dependencies for the /api/v1/workspaces handlers, kept out of
 * lib/workspaces-route.ts so the handler core stays loadable (and testable)
 * without Next's request scope or a database.
 */
export const workspacesRouteDeps: WorkspacesRouteDeps = {
  requireSession: async () => requireApiSession(),
  listMemberships: (userId) => listUserWorkspaces(userId),
  requestedWorkspaceId: async () => {
    const fromHeader = (await headers()).get(WORKSPACE_HEADER)?.trim()
    if (fromHeader) return fromHeader
    return (await cookies()).get(WORKSPACE_COOKIE)?.value ?? null
  },
  // The same cookie the web switcher (actions/workspace.ts) writes, so a
  // browser and the mobile app cannot disagree about where a session points.
  setWorkspaceCookie: async (workspaceId) => {
    ;(await cookies()).set(WORKSPACE_COOKIE, workspaceId, { path: '/', sameSite: 'lax' })
  },
  touchUsed: (userId, workspaceId) => touchWorkspaceUsed(userId, workspaceId),
}
