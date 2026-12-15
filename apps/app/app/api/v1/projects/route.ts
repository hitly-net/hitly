import { NextResponse } from 'next/server'
import { inArray, asc } from 'drizzle-orm'
import { projects } from '@hitly/db/schema'
import { isListedPluginId } from '@hitly/core'
import { withApiTenant } from '@/lib/api-session'
import { canAdminProject, canManageWorkspace, getProjectAccess, listVisibleProjectIds } from '@/lib/rbac'
import { requireDb } from '@/lib/tenant'
import { insertNewProject } from '@/lib/project-create'
import {
  isUnacceptableProvisionedName,
  containsNulByte,
  readProvisioningBody,
  provisioningError,
  workspaceMatches,
} from '@/lib/project-provisioning-route'

export async function GET() {
  return withApiTenant(async (ctx) => {
    const ids = await listVisibleProjectIds({
      workspaceId: ctx.workspace.id,
      userId: ctx.session.user.id,
      workspaceRole: ctx.role,
    })
    if (ids.length === 0) return NextResponse.json({ projects: [] })

    const list = await requireDb()
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        plugin: projects.plugin,
        status: projects.status,
      })
      .from(projects)
      .where(inArray(projects.id, ids))
      .orderBy(asc(projects.name))

    const detailed = await Promise.all(
      list.map(async (project) => {
        const access = await getProjectAccess({
          projectId: project.id,
          userId: ctx.session.user.id,
          workspaceRole: ctx.role,
        })
        return { ...project, canAdmin: canAdminProject(access) }
      }),
    )

    return NextResponse.json({ projects: detailed })
  })
}

export async function POST(request: Request) {
  try {
    return await withApiTenant(async (ctx) => {
      if (!workspaceMatches(request, ctx.workspace.id) || !canManageWorkspace(ctx.role)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      const body = await readProvisioningBody(request)
      if (body instanceof NextResponse) return body
      const { name, description, plugin } = body
      if (typeof name !== 'string' || !name.trim()) {
        return NextResponse.json({ error: 'Name is required' }, { status: 400 })
      }
      if (isUnacceptableProvisionedName(name)) {
        return NextResponse.json({ error: 'Invalid name' }, { status: 400 })
      }
      if (typeof plugin !== 'string' || !isListedPluginId(plugin)) {
        return NextResponse.json({ error: 'Choose a plugin' }, { status: 400 })
      }
      if (description !== undefined && (typeof description !== 'string' || containsNulByte(description))) {
        return NextResponse.json({ error: 'Invalid description' }, { status: 400 })
      }
      const id = await insertNewProject({ userId: ctx.session.user.id, name, description, plugin })
      return NextResponse.json({ id }, { status: 201 })
    })
  } catch (error) {
    // Convert gate failures only after the tenant transaction rolls back.
    return provisioningError(error)
  }
}
