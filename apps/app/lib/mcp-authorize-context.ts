import { and, asc, eq, ne } from 'drizzle-orm'
import { isWorkspaceAdmin } from '@hitly/core'
import { projectMemberships, projects } from '@hitly/db/schema'
import type { AuthorizeContext, CreateHttpProjectFn } from '@hitly/cloud/mcp-oauth/routes'
import { listUserWorkspaces } from './workspace'
import { pickCurrentWorkspace } from './workspace-selection'
import { requireDb, withTenant } from './tenant'
import { insertNewProject } from './project-create'
import { canManageWorkspace } from './rbac'
import {
  gateLiveProject,
  liveProjectCount,
  planOfWorkspace,
  toTierLimitBlockedResult,
} from './tier-enforcement'
import { toGateBlockedResult } from './verified-gate'

/**
 * Projects an operator may grant to a marketplace agent. Consent is an
 * admin act, so a project qualifies when the user administers its workspace
 * or holds the project-admin role; archived projects never qualify. Queries
 * run under the workspace tenant context (RLS pins project tables).
 *
 * The consent screen (hitly#374) only offers HTTP-plugin projects for the
 * grant itself; `plugin` is included so the cloud authorize handler can
 * filter and refuse non-HTTP picks. `createTarget` is the current workspace
 * when the operator may create an HTTP project there inline.
 */
export async function buildAuthorizeContext(
  userId: string,
  requestedWorkspaceId?: string | null,
): Promise<AuthorizeContext> {
  const workspaces = await listUserWorkspaces(userId)
  const grants: AuthorizeContext['projects'] = []
  for (const ws of workspaces) {
    const rows = await withTenant(ws.id, async () => {
      const database = requireDb()
      if (isWorkspaceAdmin(ws.role)) {
        return database
          .select({ projectId: projects.id, projectName: projects.name, plugin: projects.plugin })
          .from(projects)
          .where(and(eq(projects.workspaceId, ws.id), ne(projects.status, 'archived')))
          .orderBy(asc(projects.name))
      }
      return database
        .select({ projectId: projects.id, projectName: projects.name, plugin: projects.plugin })
        .from(projects)
        .innerJoin(projectMemberships, eq(projectMemberships.projectId, projects.id))
        .where(
          and(
            eq(projects.workspaceId, ws.id),
            ne(projects.status, 'archived'),
            eq(projectMemberships.userId, userId),
            eq(projectMemberships.role, 'admin'),
          ),
        )
        .orderBy(asc(projects.name))
    })
    for (const row of rows) {
      grants.push({
        workspaceId: ws.id,
        workspaceName: ws.name,
        projectId: row.projectId,
        projectName: row.projectName,
        plugin: row.plugin,
      })
    }
  }

  const current = pickCurrentWorkspace(workspaces, requestedWorkspaceId ?? null)
  let createTarget: AuthorizeContext['createTarget'] = null
  if (current && canManageWorkspace(current.role)) {
    const liveProjectLimitReached = await withTenant(current.id, async () => {
      const database = requireDb()
      const plan = await planOfWorkspace(database, current.id)
      const gate = await gateLiveProject({ plan: plan ?? '' }, await liveProjectCount(database, current.id))
      return !gate.allowed
    })
    createTarget = {
      workspaceId: current.id,
      workspaceName: current.name,
      liveProjectLimitReached,
    }
  }

  return { userId, projects: grants, createTarget }
}

/**
 * Consent-screen create hook: reuses {@link insertNewProject} (name rules,
 * live-project cap, email gate, membership + email channel) under the
 * target workspace tenant. Always creates with the HTTP plugin.
 */
export function createHttpProjectForConsent(): CreateHttpProjectFn {
  return async ({ userId, workspaceId, name }) => {
    const memberships = await listUserWorkspaces(userId)
    const ws = memberships.find((row) => row.id === workspaceId)
    if (!ws || !canManageWorkspace(ws.role)) {
      return { ok: false, reason: 'forbidden', message: 'Only workspace admins can create projects.' }
    }
    try {
      const projectId = await withTenant(workspaceId, async () =>
        insertNewProject({
          userId,
          name,
          description: '',
          plugin: 'http',
        }),
      )
      return {
        ok: true,
        projectId,
        projectName: String(name).trim(),
        workspaceId,
        workspaceName: ws.name,
      }
    } catch (error) {
      const tier = toTierLimitBlockedResult(error)
      if (tier) {
        return { ok: false, reason: 'limit_reached', message: tier.message }
      }
      const gate = toGateBlockedResult(error)
      if (gate) {
        return {
          ok: false,
          reason: 'forbidden',
          message: 'Verify your email address before creating a project.',
        }
      }
      const message = error instanceof Error ? error.message : 'Could not create the project.'
      return { ok: false, reason: 'validation', message }
    }
  }
}
