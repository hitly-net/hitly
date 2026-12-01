import { handleWorkspacesGet } from '@/lib/workspaces-route'
import { workspacesRouteDeps } from '@/lib/workspaces-route-deps'

/**
 * `GET /api/v1/workspaces` — the workspace list and current pick for this
 * session (issue #250). Contract: docs/mobile.md.
 *
 * Deliberately not wrapped in `withApiTenant`: the question is about the user,
 * not about a workspace, and a user with no workspace must get an empty list
 * rather than the 404 that left the mobile picker blank.
 */
export async function GET() {
  return handleWorkspacesGet(workspacesRouteDeps)
}
