import { requireApiProject } from '@/lib/api-project'
import { withApiTenant } from '@/lib/api-session'
import {
  addRegisteredCallback,
  listRegisteredCallbacks,
  removeRegisteredCallback,
  updateRegisteredCallback,
} from '@/lib/registered-callbacks'
import {
  handleCallbacksDelete,
  handleCallbacksGet,
  handleCallbacksPatch,
  handleCallbacksPost,
  type CallbacksProjectCheck,
  type CallbacksRouteDeps,
} from '@/lib/registered-callbacks-route'

/**
 * Registered callbacks (issue #222): the operator-facing surface for
 * Project settings → Callbacks. Session auth + project admin only, mirroring
 * the config route. A project API key is not a session, so it cannot reach
 * these handlers at all.
 *
 * The secret is write-only: POST/PATCH accept it, every read returns only the
 * public projection (id, url, authMode, fingerprint, timestamps).
 */

async function requireProject(projectId: string): Promise<CallbacksProjectCheck> {
  const ctx = await requireApiProject(projectId)
  if (!ctx.ok) return { ok: false, response: ctx.error }
  return { ok: true, canAdmin: ctx.canAdmin }
}

// requireApiProject hands back tenant-decrypted credentials (lib/rbac.ts), so
// the read path never touches the encrypted column directly.
const deps: CallbacksRouteDeps = {
  requireProject,
  listCallbacks: async (projectId) => {
    const ctx = await requireApiProject(projectId)
    if (!ctx.ok) return []
    return listRegisteredCallbacks(ctx.access.project.credentials as Record<string, unknown>)
  },
  addCallback: (projectId, input) => addRegisteredCallback(projectId, input),
  updateCallback: (projectId, id, patch) => updateRegisteredCallback(projectId, id, patch),
  removeCallback: (projectId, id) => removeRegisteredCallback(projectId, id),
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  return (await request.json().catch(() => ({}))) as Record<string, unknown>
}

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  return withApiTenant(async () => handleCallbacksGet(id, deps))
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const body = await readBody(request)
  return withApiTenant(async () => handleCallbacksPost(body, id, deps))
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  const body = await readBody(request)
  return withApiTenant(async () => handleCallbacksPatch(body, id, deps))
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  return withApiTenant(async () => handleCallbacksDelete(new URL(request.url).searchParams, id, deps))
}
