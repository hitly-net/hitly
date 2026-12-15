import { NextResponse } from 'next/server'
import { withApiTenant } from '@/lib/api-session'
import { requireApiProject } from '@/lib/api-project'
import { insertNewProjectApiKey } from '@/lib/project-create'
import { mutationBlockedForProjectStatus } from '@/lib/project-lifecycle'
import {
  isUnacceptableProvisionedName,
  readProvisioningBody,
  provisioningError,
  workspaceMatches,
} from '@/lib/project-provisioning-route'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  try {
    return await withApiTenant(async (tenant) => {
      if (!workspaceMatches(request, tenant.workspace.id)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const ctx = await requireApiProject(id)
      if (!ctx.ok) return ctx.error
      if (!ctx.canAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      const archived = mutationBlockedForProjectStatus(ctx.access.project.status)
      if (archived) {
        return NextResponse.json({ error: archived.error, code: archived.code }, { status: archived.status })
      }
      const body = await readProvisioningBody(request)
      if (body instanceof NextResponse) return body
      if (body.name !== undefined) {
        if (typeof body.name !== 'string' || isUnacceptableProvisionedName(body.name)) {
          return NextResponse.json({ error: 'Invalid name' }, { status: 400 })
        }
      }
      const apiKey = await insertNewProjectApiKey({ projectId: id, userId: ctx.session.user.id, name: body.name })
      return NextResponse.json({ apiKey }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
    })
  } catch (error) {
    return provisioningError(error)
  }
}
