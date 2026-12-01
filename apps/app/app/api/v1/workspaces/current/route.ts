import { handleWorkspaceCurrentPost } from '@/lib/workspaces-route'
import { workspacesRouteDeps } from '@/lib/workspaces-route-deps'

/**
 * `POST /api/v1/workspaces/current` — select the workspace a session addresses
 * (issue #250). Body `{ workspaceId }`, response `{ currentId }`; 403 when the
 * user is not a member. Contract: docs/mobile.md.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  return handleWorkspaceCurrentPost(body, workspacesRouteDeps)
}
