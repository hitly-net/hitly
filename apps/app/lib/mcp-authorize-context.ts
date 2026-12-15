import { and, asc, eq, ne, sql } from 'drizzle-orm'
import { isWorkspaceAdmin } from '@hitly/core'
import { projectMemberships, projects } from '@hitly/db/schema'
import type { AuthorizeContext, CreateHttpProjectFn, CreateHttpProjectResult } from '@hitly/cloud/mcp-oauth/routes'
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

/** MCP consent creates always use the HTTP plugin (hitly#374). */
export const MCP_CONSENT_CREATE_PLUGIN = 'http' as const

const GENERIC_CREATE_ERROR = 'Could not create the project, please try again'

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

/** Leaf helper: only workspace admins/owners may create from consent. */
export function consentCreateAdminAllowed(membership: { role: string } | undefined): boolean {
  return Boolean(membership && canManageWorkspace(membership.role as 'owner' | 'admin' | 'member'))
}

/**
 * Map insertNewProject / gate failures to the create-hook result shape.
 * Unknown errors become a generic message; the detail is for the caller to log.
 */
export function mapConsentCreateError(error: unknown): {
  result: Extract<CreateHttpProjectResult, { ok: false }>
  logDetail: string
} {
  const tier = toTierLimitBlockedResult(error)
  if (tier) {
    return { result: { ok: false, reason: 'limit_reached', message: tier.message }, logDetail: tier.message }
  }
  const gate = toGateBlockedResult(error)
  if (gate) {
    return {
      result: {
        ok: false,
        reason: 'forbidden',
        message: 'Verify your email address before creating a project.',
      },
      logDetail: gate.code,
    }
  }
  if (error instanceof Error) {
    if (error.message === 'Name is required' || error.message === 'Choose a plugin') {
      return { result: { ok: false, reason: 'validation', message: error.message }, logDetail: error.message }
    }
    return { result: { ok: false, reason: 'unavailable', message: GENERIC_CREATE_ERROR }, logDetail: error.message }
  }
  return {
    result: { ok: false, reason: 'unavailable', message: GENERIC_CREATE_ERROR },
    logDetail: String(error),
  }
}

/** In-process memo for concurrent hook calls with the same idempotency key. */
const consentCreateMemo = new Map<
  string,
  { projectId: string; projectName: string; workspaceId: string; workspaceName: string; expiresAt: number }
>()

/** Test seam: clear the idempotency memo between cases. */
export function clearConsentCreateMemo() {
  consentCreateMemo.clear()
}

/**
 * Consent-screen create hook: reuses {@link insertNewProject} (name rules,
 * live-project cap, email gate, membership + email channel) under the
 * target workspace tenant. Always creates with the HTTP plugin. Honours
 * `idempotencyKey` so a double-submit returns the same project.
 */
export function createHttpProjectForConsent(): CreateHttpProjectFn {
  return async ({ userId, workspaceId, name, idempotencyKey }) => {
    const memberships = await listUserWorkspaces(userId)
    const ws = memberships.find((row) => row.id === workspaceId)
    if (!consentCreateAdminAllowed(ws)) {
      return { ok: false, reason: 'forbidden', message: 'Only workspace admins can create projects.' }
    }

    const memo = consentCreateMemo.get(idempotencyKey)
    if (memo && memo.expiresAt > Date.now() && memo.workspaceId === workspaceId) {
      return {
        ok: true,
        projectId: memo.projectId,
        projectName: memo.projectName,
        workspaceId: memo.workspaceId,
        workspaceName: memo.workspaceName,
      }
    }

    try {
      return await withTenant(workspaceId, async () => {
        const database = requireDb()
        // Serialize concurrent creates for this consent nonce inside the tenant txn.
        await database.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`hitly:mcp-consent-create:${idempotencyKey}`}, 0))`,
        )
        const again = consentCreateMemo.get(idempotencyKey)
        if (again && again.expiresAt > Date.now() && again.workspaceId === workspaceId) {
          return {
            ok: true as const,
            projectId: again.projectId,
            projectName: again.projectName,
            workspaceId: again.workspaceId,
            workspaceName: again.workspaceName,
          }
        }
        const projectId = await insertNewProject({
          userId,
          name,
          description: '',
          plugin: MCP_CONSENT_CREATE_PLUGIN,
        })
        const projectName = String(name).trim()
        const workspaceName = ws!.name
        consentCreateMemo.set(idempotencyKey, {
          projectId,
          projectName,
          workspaceId,
          workspaceName,
          expiresAt: Date.now() + 10 * 60_000,
        })
        return { ok: true as const, projectId, projectName, workspaceId, workspaceName }
      })
    } catch (error) {
      const mapped = mapConsentCreateError(error)
      console.error('[mcp-consent-create]', mapped.logDetail)
      return mapped.result
    }
  }
}
