'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { and, eq } from 'drizzle-orm'
import { isOpenApprovalStatus, isProjectRole } from '@hitly/core'
import {
  approvals,
  projectApiKeys,
  projectChannels,
  projectMemberships,
  projectRules,
  projects,
  users,
} from '@hitly/db/schema'
import { cancelApproval, decideApproval, parseDecisionBody, retryResume } from '@/lib/approvals'
import { getAppContext, withAppTenant } from '@/lib/context'
import { parseAnswerField } from '@/lib/answer-form-helpers'
import { guardProjectAdminChange } from '@/lib/member-guard'
import { newId } from '@/lib/ids'
import { assertCreatorVerified, insertNewProject, insertNewProjectApiKey, rotateProjectApiKeyRecord } from '@/lib/project-create'
import { parseProjectConfig, saveProjectConfig } from '@/lib/project-config'
import { saveMastraFactoryConfig } from '@/lib/mastra-factory-config'
import {
  deleteProject as deleteProjectRecord,
  mutationBlockedForProjectStatus,
  setProjectStatus,
} from '@/lib/project-lifecycle'
import { canAdminProject, canDecide, canManageWorkspace, getProjectAccess } from '@/lib/rbac'
import { clientFromHeaders } from '@/lib/request-client'
import { requireDb, requireTenantWorkspaceId } from '@/lib/tenant'
import { toTierLimitBlockedResult, type TierLimitBlockedResult } from '@/lib/tier-enforcement'
import { toGateBlockedResult, type GateBlockedResult } from '@/lib/verified-gate'
import { rotateProjectResumeSecret } from '@/lib/resume-secret'
import {
  addRegisteredCallback,
  removeRegisteredCallback,
  updateRegisteredCallback,
  type RegisteredCallbackPublic,
} from '@/lib/registered-callbacks'
import { readActiveWebhookKey, rotateProjectWebhookSecret } from '@/lib/webhook-secret'
import { logProjectEvent } from '@/lib/events'
import { headers } from 'next/headers'

function revalidateWorkItem(approvalId: string, projectId: string) {
  revalidatePath('/inbox')
  revalidatePath(`/inbox/${approvalId}`)
  revalidatePath(`/projects/${projectId}`)
  revalidatePath(`/projects/${projectId}/item/${approvalId}`)
}

function workItemReturnPath(formData: FormData, approval: { id: string; projectId: string }) {
  const value = String(formData.get('returnTo') ?? '')
  const allowed = new Set([
    `/inbox/${approval.id}`,
    `/projects/${approval.projectId}`,
    `/projects/${approval.projectId}/item/${approval.id}`,
  ])
  return allowed.has(value) ? value : `/inbox/${approval.id}`
}

function throwUnlessConflict(result: { error?: string; status?: number | string }) {
  if (result.error && result.status !== 409) throw new Error(result.error)
}

async function requireProjectAdmin(projectId: string) {
  const ctx = await getAppContext()
  const access = await getProjectAccess({
    projectId,
    userId: ctx.user.id,
    workspaceRole: ctx.role,
  })
  if (!access || access.project.workspaceId !== ctx.workspace.id || !canAdminProject(access)) {
    throw new Error('Forbidden')
  }
  const archived = mutationBlockedForProjectStatus(access.project.status)
  if (archived) throw new Error(archived.error)
  return { ...ctx, access }
}

/**
 * Result of a key create/regenerate. A gate-blocked action returns the typed
 * state instead of throwing, so the web UI renders the verify-email state
 * rather than an error page or a 500. A tier-limit refusal from the
 * chokepoint (api_keys cap) converts the same way, after the tenant
 * transaction has rolled back.
 */
export type ApiKeyActionResult = { apiKey: string } | GateBlockedResult | TierLimitBlockedResult

export async function createProject(
  formData: FormData,
): Promise<GateBlockedResult | TierLimitBlockedResult | void> {
  // The gate error must THROW OUT of withAppTenant: a normal return would
  // COMMIT the tenant transaction, so anything written before a
  // write-then-gate ordering (a mutant or a future refactor) would persist.
  // Throwing out rolls the transaction back; the typed result is produced
  // only after the transaction has been discarded.
  try {
    return await withAppTenant(async ({ user, role }) => {
      if (!canManageWorkspace(role)) {
        throw new Error('Only workspace admins can create projects')
      }
      const projectId = await insertNewProject({
        userId: user.id,
        name: formData.get('name'),
        description: formData.get('description'),
        plugin: formData.get('plugin'),
      })
      revalidatePath('/projects')
      redirect(`/projects/${projectId}/config`)
    })
  } catch (error) {
    const blocked = toGateBlockedResult(error) ?? toTierLimitBlockedResult(error)
    if (blocked) return blocked
    throw error
  }
}

async function formFlag(formData: FormData, name: string): Promise<boolean | undefined> {
  // A checkbox submits nothing when unchecked (the hidden 'false' pre-value
  // covers the explicit uncheck); getAll survives the hidden+checkbox pair.
  const values = formData.getAll(name).map((value) => String(value))
  if (values.some((value) => value === 'true')) return true
  if (values.some((value) => value === 'false')) return false
  return undefined
}

export type ProjectConfigSaveState = { status: 'idle' | 'saved' | 'error'; error?: string }

export async function updateProjectConfig(
  projectId: string,
  _prev: ProjectConfigSaveState,
  formData: FormData,
): Promise<ProjectConfigSaveState> {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const parsed = parseProjectConfig({
      name: formData.get('name'),
      description: formData.get('description'),
      sla: formData.get('sla'),
      baseUrl: formData.get('baseUrl'),
      token: formData.get('token'),
      namespace: formData.get('namespace'),
      taskQueue: formData.get('taskQueue'),
      address: formData.get('address'),
      defaultAssigneeUserId: formData.get('defaultAssigneeUserId'),
      evidenceSinkType: formData.get('evidenceSinkType'),
      evidenceSinkUrl: formData.get('evidenceSinkUrl'),
      evidenceSinkAuthHeader: formData.get('evidenceSinkAuthHeader'),
      evidenceSinkHeaders: formData.get('evidenceSinkHeaders'),
      evidenceSinkMetadata: formData.get('evidenceSinkMetadata'),
      evidenceSinkS3Endpoint: formData.get('evidenceSinkS3Endpoint'),
      evidenceSinkS3Region: formData.get('evidenceSinkS3Region'),
      evidenceSinkS3Bucket: formData.get('evidenceSinkS3Bucket'),
      evidenceSinkS3AccessKeyId: formData.get('evidenceSinkS3AccessKeyId'),
      evidenceSinkS3SecretAccessKey: formData.get('evidenceSinkS3SecretAccessKey'),
      evidenceSinkS3Prefix: formData.get('evidenceSinkS3Prefix'),
      evidenceSinkS3ForcePathStyle: await formFlag(formData, 'evidenceSinkS3ForcePathStyle'),
    })
    if ('error' in parsed) return { status: 'error', error: parsed.error }
    const result = await saveProjectConfig(projectId, parsed)
    if ('error' in result) return { status: 'error', error: result.error }
    revalidatePath(`/projects/${projectId}`)
    revalidatePath(`/projects/${projectId}/config`)
    return { status: 'saved' }
  })
}

export async function saveMastraFactoryConfigAction(
  projectId: string,
  _prev: ProjectConfigSaveState,
  formData: FormData,
): Promise<ProjectConfigSaveState> {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const error = await saveMastraFactoryConfig(projectId, {
      gates: {
        plan: (await formFlag(formData, 'gatePlan')) ?? true,
        review: (await formFlag(formData, 'gateReview')) ?? true,
        ask_user: (await formFlag(formData, 'gateAskUser')) ?? true,
      },
      mergeAfterAccept: (await formFlag(formData, 'mergeAfterAccept')) ?? false,
    })
    if (error) return { status: 'error', error: error.error }
    await logProjectEvent({ projectId, type: 'config', message: 'Updated Mastra Factory gate config' })
    revalidatePath(`/projects/${projectId}/config`)
    return { status: 'saved' }
  })
}

export async function createProjectApiKey(projectId: string, formData: FormData): Promise<ApiKeyActionResult> {
  // Gate errors must throw OUT of withAppTenant so the tenant transaction
  // ROLLS BACK (a normal return commits); typed conversion happens outside.
  try {
    return await withAppTenant(async ({ user }) => {
      await requireProjectAdmin(projectId)
      const name = String(formData.get('name') ?? 'Ingest key').trim() || 'Ingest key'
      // Single server-side create path (shared with REST/MCP callers), so the
      // unverified-email gate is enforced there, not per-callsite.
      const raw = await insertNewProjectApiKey({ projectId, userId: user.id, name })
      revalidatePath(`/projects/${projectId}`)
      revalidatePath(`/projects/${projectId}/config`)
      return { apiKey: raw }
    })
  } catch (error) {
    const blocked = toGateBlockedResult(error) ?? toTierLimitBlockedResult(error)
    if (blocked) return blocked
    throw error
  }
}

async function requireProjectApiKey(projectId: string, keyId: string) {
  const database = requireDb()
  const rows = await database
    .select({ id: projectApiKeys.id })
    .from(projectApiKeys)
    .where(and(eq(projectApiKeys.id, keyId), eq(projectApiKeys.projectId, projectId), eq(projectApiKeys.workspaceId, requireTenantWorkspaceId())))
    .limit(1)
  if (!rows[0]) throw new Error('Key not found')
  return database
}

export async function deleteProjectApiKey(projectId: string, keyId: string) {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const database = await requireProjectApiKey(projectId, keyId)
    await database.delete(projectApiKeys).where(and(eq(projectApiKeys.id, keyId), eq(projectApiKeys.workspaceId, requireTenantWorkspaceId())))
    revalidatePath(`/projects/${projectId}`)
    revalidatePath(`/projects/${projectId}/config`)
  })
}

export async function regenerateProjectApiKey(projectId: string, keyId: string): Promise<ApiKeyActionResult> {
  // Gate errors must throw OUT of withAppTenant so the tenant transaction
  // ROLLS BACK: a refused regenerate can never leave a rotated stored key.
  try {
    return await withAppTenant(async ({ user }) => {
      await requireProjectAdmin(projectId)
      // Single server-side regenerate path, gated exactly like a create.
      const raw = await rotateProjectApiKeyRecord({ projectId, keyId, userId: user.id })
      revalidatePath(`/projects/${projectId}`)
      revalidatePath(`/projects/${projectId}/config`)
      return { apiKey: raw }
    })
  } catch (error) {
    const blocked = toGateBlockedResult(error)
    if (blocked) return blocked
    throw error
  }
}

export async function regenerateProjectResumeSecret(projectId: string): Promise<GateBlockedResult | string> {
  // Same rollback contract as the other gated actions: the gate error throws
  // OUT of withAppTenant (transaction discarded), and the typed result is
  // produced only outside it.
  try {
    return await withAppTenant(async ({ user }) => {
      await requireProjectAdmin(projectId)
      const result = await rotateProjectResumeSecret({ projectId, actorUserId: user.id })
      if ('error' in result) throw new Error(result.error)
      await logProjectEvent({
        projectId,
        type: 'config',
        message: 'Rotated resume secret',
      })
      revalidatePath(`/projects/${projectId}`)
      revalidatePath(`/projects/${projectId}/config`)
      return result.resumeSecret
    })
  } catch (error) {
    const blocked = toGateBlockedResult(error)
    if (blocked) return blocked
    throw error
  }
}

/**
 * Registered callbacks (issue #222) — Project settings → Callbacks.
 *
 * The secret is write-only in every direction: these actions accept it, the
 * registry stores it in the project credentials, and the only thing that ever
 * comes back is the public projection (fingerprint, no secret). Validation
 * failures come back as `{ error }` so the panel can render them inline
 * instead of tripping an error boundary; gate blocks keep the typed result.
 */
export type ProjectCallbackActionResult =
  | { ok: true; callback: RegisteredCallbackPublic }
  | { error: string }
  | GateBlockedResult

async function projectCallbackMutation(
  projectId: string,
  mutate: () => Promise<{ error: string } | { ok: true; callback: RegisteredCallbackPublic }>,
): Promise<ProjectCallbackActionResult> {
  try {
    return await withAppTenant(async () => {
      await requireProjectAdmin(projectId)
      const result = await mutate()
      if ('error' in result) return { error: result.error }
      revalidatePath(`/projects/${projectId}/callbacks`)
      return { ok: true as const, callback: result.callback }
    })
  } catch (error) {
    return toGateBlockedResult(error) ?? { error: error instanceof Error ? error.message : 'Failed' }
  }
}

export async function addProjectCallback(
  projectId: string,
  input: { url: string; authMode: string; secret: string },
): Promise<ProjectCallbackActionResult> {
  return projectCallbackMutation(projectId, async () => {
    const result = await addRegisteredCallback(projectId, input)
    if ('error' in result) return { error: result.error }
    return { ok: true, callback: result.callback }
  })
}

export async function rotateProjectCallbackSecret(
  projectId: string,
  id: string,
  secret: string,
): Promise<ProjectCallbackActionResult> {
  return projectCallbackMutation(projectId, async () => {
    const result = await updateRegisteredCallback(projectId, id, { secret })
    if ('error' in result) return { error: result.error }
    return { ok: true, callback: result.callback }
  })
}

export async function removeProjectCallback(
  projectId: string,
  id: string,
): Promise<{ ok: true } | { error: string } | GateBlockedResult> {
  try {
    return await withAppTenant(async () => {
      await requireProjectAdmin(projectId)
      const result = await removeRegisteredCallback(projectId, id)
      if ('error' in result) return { error: result.error }
      revalidatePath(`/projects/${projectId}/callbacks`)
      return { ok: true as const }
    })
  } catch (error) {
    return toGateBlockedResult(error) ?? { error: error instanceof Error ? error.message : 'Failed' }
  }
}

export type WebhookSecretRotateResult = {
  keyId: string
  webhookSecret: string
  overlapUntil: number
  retainedKeys: number
}

export async function regenerateProjectWebhookSecret(
  projectId: string,
): Promise<GateBlockedResult | WebhookSecretRotateResult> {
  // Same rollback contract as the resume-secret rotation: the gate error
  // throws OUT of withAppTenant (transaction discarded, stored keys
  // untouched), and the typed result is produced only outside it.
  try {
    return await withAppTenant(async ({ user }) => {
      await requireProjectAdmin(projectId)
      const result = await rotateProjectWebhookSecret({ projectId, actorUserId: user.id })
      if ('error' in result) throw new Error(result.error)
      // Audit the rotation, never the secret value.
      await logProjectEvent({ projectId, type: 'config', message: 'Rotated webhook signing secret' })
      revalidatePath(`/projects/${projectId}`)
      revalidatePath(`/projects/${projectId}/config`)
      return result
    })
  } catch (error) {
    const blocked = toGateBlockedResult(error)
    if (blocked) return blocked
    throw error
  }
}

export type WebhookSecretRevealResult = { keyId: string; webhookSecret: string } | { error: 'no_active_key' }

export async function revealProjectWebhookSecret(
  projectId: string,
): Promise<GateBlockedResult | WebhookSecretRevealResult> {
  // Reveal READS, does not write; it still passes the admin check and the
  // verified-email gate — a credential exfiltration path is as privileged as
  // a mutation path. Every successful reveal writes an audit row.
  try {
    return await withAppTenant(async ({ user }) => {
      await requireProjectAdmin(projectId)
      await assertCreatorVerified(user.id)
      const rows = await requireDb()
        .select({ workspaceId: projects.workspaceId, credentials: projects.credentials })
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.workspaceId, requireTenantWorkspaceId())))
        .limit(1)
      const project = rows[0]
      if (!project) return { error: 'no_active_key' as const }
      const active = await readActiveWebhookKey({ workspaceId: project.workspaceId, credentials: project.credentials as Record<string, unknown> })
      if (!active) return { error: 'no_active_key' as const }
      await logProjectEvent({ projectId, type: 'config', message: 'Revealed webhook signing secret' })
      return { keyId: active.keyId, webhookSecret: active.secret }
    })
  } catch (error) {
    const blocked = toGateBlockedResult(error)
    if (blocked) return blocked
    throw error
  }
}

export async function addProjectMember(projectId: string, formData: FormData) {
  return withAppTenant(async ({ workspace }) => {
    await requireProjectAdmin(projectId)
    const userId = String(formData.get('userId') ?? '').trim()
    const role = String(formData.get('role') ?? 'user')
    if (!userId) throw new Error('Choose a person')
    if (!isProjectRole(role)) throw new Error('Invalid role')
    const database = requireDb()
    const existing = await database
      .select({ id: projectMemberships.id })
      .from(projectMemberships)
      .where(and(eq(projectMemberships.projectId, projectId), eq(projectMemberships.userId, userId), eq(projectMemberships.workspaceId, workspace.id)))
      .limit(1)
    if (existing.length > 0) throw new Error('Already on this project')
    await database.insert(projectMemberships).values({
      id: newId('pm').slice(0, 36),
      workspaceId: workspace.id,
      projectId,
      userId,
      role,
    })
    revalidatePath(`/projects/${projectId}/people`)
  })
}

export async function updateProjectMemberRole(projectId: string, membershipId: string, formData: FormData) {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const role = String(formData.get('role') ?? '')
    if (!isProjectRole(role)) throw new Error('Invalid role')
    const database = requireDb()
    // Also verifies the membership belongs to this project in this workspace.
    await guardProjectAdminChange({ projectId, membershipId, newRole: role, database })
    await database
      .update(projectMemberships)
      .set({ role })
      .where(
        and(
          eq(projectMemberships.id, membershipId),
          eq(projectMemberships.projectId, projectId),
          eq(projectMemberships.workspaceId, requireTenantWorkspaceId()),
        ),
      )
    revalidatePath(`/projects/${projectId}/people`)
  })
}

export async function removeProjectMember(projectId: string, membershipId: string) {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const database = requireDb()
    // Refuse to take the project to zero admins (also covers removing
    // yourself as the last admin); verifies project/workspace scope.
    await guardProjectAdminChange({ projectId, membershipId, database })
    await database
      .delete(projectMemberships)
      .where(
        and(
          eq(projectMemberships.id, membershipId),
          eq(projectMemberships.projectId, projectId),
          eq(projectMemberships.workspaceId, requireTenantWorkspaceId()),
        ),
      )
    revalidatePath(`/projects/${projectId}/people`)
  })
}

export async function createProjectRule(projectId: string, formData: FormData) {
  return withAppTenant(async ({ workspace }) => {
    await requireProjectAdmin(projectId)
    const name = String(formData.get('name') ?? '').trim()
    const actionName = String(formData.get('actionName') ?? '').trim()
    const workflowId = String(formData.get('workflowId') ?? '').trim()
    const slaMinutes = Number(formData.get('slaMinutes') ?? '')
    const priority = Number(formData.get('priority') ?? 100)
    if (!name) throw new Error('Name is required')
    const database = requireDb()
    await database.insert(projectRules).values({
      id: newId('rul').slice(0, 36),
      workspaceId: workspace.id,
      projectId,
      name,
      priority: Number.isFinite(priority) ? priority : 100,
      match: {
        ...(actionName ? { actionName } : {}),
        ...(workflowId ? { workflowId } : {}),
      },
      actions: {
        ...(Number.isFinite(slaMinutes) && slaMinutes > 0 ? { slaMinutes } : {}),
        channelTypes: ['email'],
      },
      enabled: true,
    })
    revalidatePath(`/projects/${projectId}/rules`)
  })
}

export async function deleteProjectRule(projectId: string, ruleId: string) {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const database = requireDb()
    await database
      .delete(projectRules)
      .where(
        and(
          eq(projectRules.id, ruleId),
          eq(projectRules.projectId, projectId),
          eq(projectRules.workspaceId, requireTenantWorkspaceId()),
        ),
      )
    revalidatePath(`/projects/${projectId}/rules`)
  })
}

export async function toggleProjectChannel(projectId: string, channelId: string, enabled: boolean) {
  return withAppTenant(async () => {
    await requireProjectAdmin(projectId)
    const database = requireDb()
    await database
      .update(projectChannels)
      .set({ enabled, updatedAt: new Date() })
      .where(
        and(
          eq(projectChannels.id, channelId),
          eq(projectChannels.projectId, projectId),
          eq(projectChannels.workspaceId, requireTenantWorkspaceId()),
        ),
      )
    revalidatePath(`/projects/${projectId}/channels`)
  })
}

export async function retryWorkItem(approvalId: string) {
  return withAppTenant(async ({ user, role, workspace }) => {
    const database = requireDb()
    const approvalRows = await database
      .select()
      .from(approvals)
      .where(and(eq(approvals.id, approvalId), eq(approvals.workspaceId, workspace.id)))
      .limit(1)
    const approval = approvalRows[0]
    if (!approval) throw new Error('Not found')
    const access = await getProjectAccess({
      projectId: approval.projectId,
      userId: user.id,
      workspaceRole: role,
    })
    if (!canDecide(access)) throw new Error('You cannot retry this work item')
    const archivedRetry = mutationBlockedForProjectStatus(access?.project.status ?? 'live')
    if (archivedRetry) throw new Error(archivedRetry.error)
    const result = await retryResume({ approvalId, workspaceId: workspace.id })
    // A tier refusal (retention-bound retry) rides the same ?error= display
    // path as other retry failures, so the reviewer sees the human message.
    if (result.error && (result.status === 500 || result.status === 400 || result.status === 402)) {
      const returnPath = `/inbox/${approvalId}`
      const errorParam = encodeURIComponent(result.error)
      redirect(`${returnPath}?error=${errorParam}`)
    }
    throwUnlessConflict(result)
    revalidateWorkItem(approvalId, approval.projectId)
  })
}

export async function cancelWorkItem(approvalId: string) {
  return withAppTenant(async ({ user, role, workspace }) => {
    const database = requireDb()
    const approvalRows = await database
      .select()
      .from(approvals)
      .where(and(eq(approvals.id, approvalId), eq(approvals.workspaceId, workspace.id)))
      .limit(1)
    const approval = approvalRows[0]
    if (!approval) throw new Error('Not found')
    const access = await getProjectAccess({
      projectId: approval.projectId,
      userId: user.id,
      workspaceRole: role,
    })
    if (!canDecide(access)) throw new Error('You cannot cancel this work item')
    const archivedCancel = mutationBlockedForProjectStatus(access?.project.status ?? 'live')
    if (archivedCancel) throw new Error(archivedCancel.error)
    const result = await cancelApproval({ approvalId, actorUserId: user.id, workspaceId: workspace.id })
    throwUnlessConflict(result)
    revalidateWorkItem(approvalId, approval.projectId)
  })
}

export async function delegateWorkItem(approvalId: string, formData: FormData) {
  return withAppTenant(async ({ user, role, workspace }) => {
    const userId = String(formData.get('userId') ?? '').trim()
    if (!userId) throw new Error('Choose a person')

    const database = requireDb()
    const approvalRows = await database
      .select()
      .from(approvals)
      .where(and(eq(approvals.id, approvalId), eq(approvals.workspaceId, workspace.id)))
      .limit(1)
    const approval = approvalRows[0]
    if (!approval) throw new Error('Not found')
    if (!isOpenApprovalStatus(approval.status)) {
      throw new Error('Only open work items can be delegated')
    }

    const access = await getProjectAccess({
      projectId: approval.projectId,
      userId: user.id,
      workspaceRole: role,
    })
    if (!canDecide(access)) throw new Error('You cannot delegate this work item')
    const archivedDelegate = mutationBlockedForProjectStatus(access?.project.status ?? 'live')
    if (archivedDelegate) throw new Error(archivedDelegate.error)
    if (userId === approval.assignedUserId) throw new Error('Already assigned to that person')

    const memberRows = await database
      .select()
      .from(projectMemberships)
      .where(and(eq(projectMemberships.projectId, approval.projectId), eq(projectMemberships.userId, userId), eq(projectMemberships.workspaceId, workspace.id)))
      .limit(1)
    const member = memberRows[0]
    if (!member || member.role === 'reader') {
      throw new Error('That person cannot decide this work item')
    }

    await database.update(approvals).set({ assignedUserId: userId, updatedAt: new Date() }).where(and(eq(approvals.id, approval.id), eq(approvals.workspaceId, workspace.id)))

    const { logProjectEvent } = await import('@/lib/events')
    const { notifyAssignee } = await import('@/lib/notify')
    const assigneeRows = await database.select().from(users).where(eq(users.id, userId)).limit(1)
    const assignee = assigneeRows[0]
    await logProjectEvent({
      projectId: approval.projectId,
      approvalId: approval.id,
      type: 'delegated',
      message: `Delegated to ${assignee?.name ?? assignee?.email ?? userId}`,
      payload: { fromUserId: approval.assignedUserId, toUserId: userId, byUserId: user.id },
    })
    await notifyAssignee({
      workspaceId: workspace.id,
      projectId: approval.projectId,
      approvalId: approval.id,
      assignedUserId: userId,
      channelTypes: ['email'],
    })

    revalidateWorkItem(approvalId, approval.projectId)
  })
}

export async function decideWorkItem(approvalId: string, formData: FormData) {
  return withAppTenant(async ({ user, role, workspace }) => {
    const database = requireDb()
    const approvalRows = await database
      .select()
      .from(approvals)
      .where(and(eq(approvals.id, approvalId), eq(approvals.workspaceId, workspace.id)))
      .limit(1)
    const approval = approvalRows[0]
    if (!approval) throw new Error('Not found')
    const access = await getProjectAccess({
      projectId: approval.projectId,
      userId: user.id,
      workspaceRole: role,
    })
    if (!canDecide(access)) throw new Error('You cannot decide this work item')
    const archivedDecide = mutationBlockedForProjectStatus(access?.project.status ?? 'live')
    if (archivedDecide) throw new Error(archivedDecide.error)
    const decision = String(formData.get('decision') ?? '')
    const response = String(formData.get('response') ?? '').trim()
    // Typed ask_user answer (JSON written by the widget): refused on malformed
    // JSON rather than dropped (spec 7); the host re-validates against the
    // stored schema in decideApproval.
    const parsedAnswer = parseAnswerField(formData.get('answer') as string | null)
    if (!parsedAnswer.ok) throw new Error(parsedAnswer.error)
    // Trim only for the emptiness check: the reviewer's typed reason is stored and
    // forwarded verbatim so the audit trail shows exactly what was typed.
    const reason = String(formData.get('reason') ?? '')
    const editReason = String(formData.get('editReason') ?? '').trim()
    const editReasonText = String(formData.get('editReasonText') ?? '').trim()
    const editedRaw = String(formData.get('editedArgs') ?? '').trim()
    let editedArgs: Record<string, unknown> | undefined
    if (editedRaw) {
      editedArgs = JSON.parse(editedRaw) as Record<string, unknown>
    }
    const payload = parseDecisionBody({
      decision,
      response: response || undefined,
      reason: reason.trim() ? reason : undefined,
      editedArgs,
      editReason: editReason || undefined,
      editReasonText: editReasonText || undefined,
      ...(parsedAnswer.answer !== undefined ? { answer: parsedAnswer.answer } : {}),
    })
    if (!payload) throw new Error('Invalid decision')
    // Evidence `client`: the web server action is, by definition, a cookie session.
    const client = clientFromHeaders(await headers())
    const result = await decideApproval({ approvalId, actorUserId: user.id, payload, workspaceId: workspace.id, client })
    if (result.error && (result.status === 500 || result.status === 400)) {
      const returnPath = workItemReturnPath(formData, approval)
      const errorParam = encodeURIComponent(result.error)
      redirect(`${returnPath}?error=${errorParam}`)
    }
    throwUnlessConflict(result)
    revalidateWorkItem(approvalId, approval.projectId)
    redirect(workItemReturnPath(formData, approval))
  })
}

export type ProjectLifecycleState = { ok: true } | { ok: false; error: string }

async function runLifecycle(
  projectId: string,
  status: 'live' | 'paused' | 'archived',
): Promise<ProjectLifecycleState> {
  return withAppTenant(async ({ role, workspace }) => {
    if (!canManageWorkspace(role)) {
      return { ok: false as const, error: 'Only workspace admins can change project status' }
    }
    const result = await setProjectStatus({
      projectId,
      status,
      workspaceRole: role,
      workspace: { id: workspace.id, plan: workspace.plan },
    })
    if (!result.ok) return { ok: false as const, error: result.error }
    revalidatePath('/projects')
    revalidatePath('/inbox')
    revalidatePath(`/projects/${projectId}`)
    revalidatePath(`/projects/${projectId}/config`)
    return { ok: true as const }
  })
}

export async function pauseProject(projectId: string): Promise<ProjectLifecycleState> {
  return runLifecycle(projectId, 'paused')
}

export async function resumeProject(projectId: string): Promise<ProjectLifecycleState> {
  return runLifecycle(projectId, 'live')
}

export async function archiveProject(projectId: string): Promise<ProjectLifecycleState> {
  return runLifecycle(projectId, 'archived')
}

export async function unarchiveProject(projectId: string): Promise<ProjectLifecycleState> {
  return runLifecycle(projectId, 'live')
}

export async function deleteProject(projectId: string, formData: FormData): Promise<ProjectLifecycleState> {
  return withAppTenant(async ({ role, workspace }) => {
    if (!canManageWorkspace(role)) {
      return { ok: false as const, error: 'Only workspace admins can delete projects' }
    }
    const confirmName = String(formData.get('confirmName') ?? '')
    const result = await deleteProjectRecord({
      projectId,
      workspaceRole: role,
      workspace: { id: workspace.id, plan: workspace.plan },
      confirmName,
    })
    if (!result.ok) return { ok: false as const, error: result.error }
    revalidatePath('/projects')
    revalidatePath('/inbox')
    redirect('/projects')
  })
}

