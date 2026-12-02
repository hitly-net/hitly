import { and, desc, eq } from 'drizzle-orm'
import {
  isOpenApprovalStatus,
  isWorkspaceAdmin,
  mustOpenItems,
  resolveReasonRequired,
  type AllowedActions,
  type AnswerSchema,
  type ApprovalEnvelope,
  type EditReasonConfig,
  type EditableFieldSpec,
  type OriginRef,
  type PluginId,
  type WorkspaceRole,
} from '@hitly/core'
import { approvals, decisionRecords, projectMemberships, users } from '@hitly/db/schema'
import { editedArgsFromPayload, omitEditedArgs } from './edited-args'
import { approvalHasExpired, effectiveApprovalStatus } from './approval-expiry'
import { settleExpiredApproval } from './approvals'
import { loadOpenedContextRefs } from './context-opens'
import { loadDelegations, type WorkItemDelegation } from './delegations'
import { loadEvidenceReceiptForDisplay } from './evidence'
import { canDecide, getProjectAccess } from './rbac'
import { redactApprovalForReviewer, type OriginField } from './reviewer-approval'
import { requireDb, withTenant } from './tenant'
import { decodeTenantJson } from './tenant-crypto'
import { planOfWorkspace, retentionAgeDays, tierUsageFor, type TierUsage } from './tier-enforcement'

export type WorkItemPerson = {
  userId: string
  name: string | null
  email: string
  role: string
}

export type WorkItemDecisionView = {
  id: string
  decision: string
  payload: unknown
  resumeError: string | null
  resumeResponse: unknown
  actorUserId: string | null
  createdAt: Date
}

export type WorkItemPageDto = {
  id: string
  status: string
  actionName: string
  plugin: PluginId
  projectId: string
  assignedUserId: string | null
  envelope: ApprovalEnvelope
  origin: OriginRef
  originFields: OriginField[]
  originalArgs: Record<string, unknown>
  /**
   * Fields the redacted detail carries that the create-once original-request
   * payload does NOT contain (the stored envelope covers everything else).
   * Rendered in the collapsed "Raw stored view" inside the original-request
   * panel; redacted the same way (redactApprovalForReviewer + UI re-redact).
   */
  rawStoredView: Record<string, unknown>
  decisions: WorkItemDecisionView[]
  latestDecision: WorkItemDecisionView | undefined
  editedArgs: Record<string, unknown> | null
  originResponseJson: unknown
  canAct: boolean
  canCancel: boolean
  canRetry: boolean
  /** Retention limit/usage for the retry action (null when retry is not offered). */
  retention: TierUsage | null
  expired: boolean
  canDelegate: boolean
  allowed: AllowedActions
  showEditControl: boolean
  editableFields: Record<string, EditableFieldSpec> | undefined
  editReasonConfig: EditReasonConfig | undefined
  respondAllowed: boolean
  /**
   * Typed answer schema for ask_user asks. When present (and respond is
   * allowed) the answer form renders the matching widget instead of the
   * legacy free-text "Response" box; the submitted answer is validated
   * against the STORED envelope schema, not this copy.
   */
  answerSchema: AnswerSchema | undefined
  reasonRequired: string[]
  gateItems: Array<{ ref: string; label: string; url?: string; opened: boolean }>
  project: {
    id: string
    name: string
    plugin: PluginId
    description: string | null
    defaultSlaMinutes: string
  }
  assigned: { id: string; name: string | null; email: string } | undefined
  defaultAssignee: WorkItemPerson | undefined
  people: WorkItemPerson[]
  delegateTargets: WorkItemPerson[]
  /** Hand-offs of this item, oldest first (project audit log). */
  delegations: WorkItemDelegation[]
  evidenceStoreUri: string | undefined
  returnTo: string
}

/** Props that cross the RSC server/client boundary from the work-item page. */
export function workItemClientFlightProps(page: WorkItemPageDto) {
  return {
    approvalId: page.id,
    originalArgs: page.originalArgs,
    editableFields: page.editableFields,
    editReasonConfig: page.editReasonConfig,
    allowed: { ...page.allowed, edit: page.showEditControl },
    respondAllowed: page.respondAllowed,
    answerSchema: page.answerSchema,
    reasonRequired: page.reasonRequired,
    gateItems: page.gateItems,
    contextMarkdown: page.envelope.contextMarkdown,
    externalUrls: page.envelope.externalUrls,
    attachments: page.envelope.attachments,
    canAct: page.canAct,
    editedArgs: page.editedArgs,
    returnTo: page.returnTo,
  }
}

/**
 * Serialised inbox-detail payload: redacted DTO + client flight props + the
 * HTML surfaces (Origin, args, raw stored view, origin response). Grep this
 * string for canaries; dropping redactApprovalForReviewer in loadWorkItemPage must go red.
 */
export function serializeWorkItemPage(page: WorkItemPageDto): string {
  return JSON.stringify({
    dto: page,
    clientFlight: workItemClientFlightProps(page),
    originHtml: page.originFields.map((row) => `<dt>${row.label}</dt><dd>${row.value}</dd>`).join(''),
    argsHtml: JSON.stringify(page.originalArgs, null, 2),
    rawStoredViewHtml: JSON.stringify(page.rawStoredView, null, 2),
    decisionHtml: page.originResponseJson == null ? '' : JSON.stringify(page.originResponseJson, null, 2),
  })
}

function asArgs(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * Server loader for /inbox/:id and /projects/:id/item/:itemId.
 * Returns only a redacted reviewer DTO — never the raw approval row.
 */
export async function loadWorkItemPage(args: {
  approvalId: string
  projectId?: string
  userId: string
  workspaceId: string
  workspaceRole: WorkspaceRole
}): Promise<{ ok: false } | ({ ok: true } & WorkItemPageDto)> {
  return withTenant(args.workspaceId, async () => {
    const database = requireDb()
    const rows = await database
      .select()
      .from(approvals)
      .where(and(eq(approvals.id, args.approvalId), eq(approvals.workspaceId, args.workspaceId)))
      .limit(1)
    const approvalRow = rows[0]
    if (!approvalRow) return { ok: false as const }
    if (args.projectId && approvalRow.projectId !== args.projectId) return { ok: false as const }

    const access = await getProjectAccess({
      projectId: approvalRow.projectId,
      userId: args.userId,
      workspaceRole: args.workspaceRole,
    })
    if (!access) return { ok: false as const }
    if (access.project.status === 'archived' && !isWorkspaceAdmin(args.workspaceRole)) return { ok: false as const }

    const envelope = (await decodeTenantJson(args.workspaceId, approvalRow.envelope)) as unknown as ApprovalEnvelope
    const origin = (await decodeTenantJson(args.workspaceId, approvalRow.origin)) as unknown as OriginRef

    const people = await database
      .select({
        userId: users.id,
        name: users.name,
        email: users.email,
        role: projectMemberships.role,
      })
      .from(projectMemberships)
      .innerJoin(users, eq(projectMemberships.userId, users.id))
      .where(
        and(eq(projectMemberships.projectId, approvalRow.projectId), eq(projectMemberships.workspaceId, args.workspaceId)),
      )

    const assignedRows = approvalRow.assignedUserId
      ? await database
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(eq(users.id, approvalRow.assignedUserId))
          .limit(1)
      : []
    const assigned = assignedRows[0]
    const defaultAssignee = people.find((person) => person.userId === access.project.defaultAssigneeUserId)

    const decisionRows = await database
      .select({
        id: decisionRecords.id,
        decision: decisionRecords.decision,
        payload: decisionRecords.payload,
        resumeError: decisionRecords.resumeError,
        resumeResponse: decisionRecords.resumeResponse,
        actorUserId: decisionRecords.actorUserId,
        createdAt: decisionRecords.createdAt,
      })
      .from(decisionRecords)
      .where(and(eq(decisionRecords.approvalId, approvalRow.id), eq(decisionRecords.workspaceId, args.workspaceId)))
      .orderBy(desc(decisionRecords.createdAt))

    const decodedDecisions = await Promise.all(
      decisionRows.map(async (row) => ({
        ...row,
        payload: await decodeTenantJson(args.workspaceId, row.payload),
        resumeResponse: row.resumeResponse
          ? await decodeTenantJson(args.workspaceId, row.resumeResponse)
          : row.resumeResponse,
      })),
    )

    await settleExpiredApproval(approvalRow, args.workspaceId)
    const redacted = redactApprovalForReviewer({ envelope, origin, decisions: decodedDecisions })
    const latestDecision = redacted.decisions[0]
    const editedArgs = latestDecision ? editedArgsFromPayload(latestDecision.payload) : null
    const originalArgs = asArgs(redacted.envelope.action?.args)
    // Everything the old "Full JSON" panel showed that the create-once
    // original-request payload does not: the redacted origin reference (a
    // separate stored column, so never in the envelope record) and the
    // effective metadata bag (envelope.metadata, or the resumeHandle metadata
    // fallback for items ingested before metadata was first-class — the
    // resumeHandle itself is redacted in the original-request view).
    const rawStoredView: Record<string, unknown> = {
      origin: redacted.origin,
      metadata: redacted.envelope.metadata,
    }

    const evidenceReceipt = await loadEvidenceReceiptForDisplay(approvalRow.id, args.workspaceId)
    const evidenceStoreUri =
      evidenceReceipt &&
      (evidenceReceipt.storeUri.startsWith('http://') || evidenceReceipt.storeUri.startsWith('https://'))
        ? evidenceReceipt.storeUri
        : undefined

    const allowed = redacted.envelope.allowedActions
    const hasEditableFields = Boolean(
      redacted.envelope.editableFields && Object.keys(redacted.envelope.editableFields).length > 0,
    )
    const showEditControl = Boolean(allowed.edit && hasEditableFields)
    const archived = access.project.status === 'archived'
    const canAct = canDecide(access) && isOpenApprovalStatus(approvalRow.status) && !archived
    const expired = approvalHasExpired(approvalRow)
    const reasonRequired = resolveReasonRequired(redacted.envelope)
    const gatedItems = canAct && !expired ? mustOpenItems(redacted.envelope) : []
    const openedRefs =
      gatedItems.length > 0
        ? await loadOpenedContextRefs({
            approvalId: approvalRow.id,
            workspaceId: args.workspaceId,
            actorUserId: args.userId,
          })
        : []
    const gateItems = gatedItems.map((item) => ({
      ref: item.ref,
      label: item.label,
      url: item.url,
      opened: openedRefs.includes(item.ref),
    }))
    const canCancel = canDecide(access) && isOpenApprovalStatus(approvalRow.status) && !expired && !archived
    // A reviewer cannot delegate to themselves (handing yourself your own item is a
    // no-op) nor to whoever already holds it; readers cannot receive it at all.
    const delegateTargets = people.filter(
      (person) => person.role !== 'reader' && person.userId !== approvalRow.assignedUserId && person.userId !== args.userId,
    )
    const canDelegate = canAct && !expired && people.length > 1 && delegateTargets.length > 0
    const delegations = await loadDelegations({ approvalId: approvalRow.id, workspaceId: args.workspaceId })
    const inProject = Boolean(args.projectId)
    const returnTo = inProject
      ? `/projects/${approvalRow.projectId}/item/${approvalRow.id}`
      : `/inbox/${approvalRow.id}`

    const project = access.project
    // Retention limit/usage shown next to the retry action (the capped
    // action lives here): item age vs the plan's completed-item retention.
    const canRetryNow = approvalRow.status === 'failed_resume' && Boolean(canDecide(access)) && !archived
    const retentionUsage: TierUsage | null = canRetryNow
      ? await tierUsageFor(
          { plan: (await planOfWorkspace(requireDb(), args.workspaceId)) ?? '' },
          'completed_retention_days',
          retentionAgeDays(approvalRow.createdAt),
        )
      : null
    return {
      ok: true as const,
      id: approvalRow.id,
      status: effectiveApprovalStatus(approvalRow),
      actionName: approvalRow.actionName,
      plugin: approvalRow.plugin as PluginId,
      projectId: approvalRow.projectId,
      assignedUserId: approvalRow.assignedUserId,
      envelope: redacted.envelope,
      origin: redacted.origin,
      originFields: redacted.originFields,
      originalArgs,
      rawStoredView,
      decisions: redacted.decisions,
      latestDecision,
      editedArgs,
      originResponseJson: latestDecision
        ? (latestDecision.resumeResponse ?? omitEditedArgs(latestDecision.payload))
        : undefined,
      canAct,
      canCancel,
      canRetry: approvalRow.status === 'failed_resume' && Boolean(canDecide(access)) && !archived,
      retention: retentionUsage,
      expired,
      canDelegate,
      allowed,
      showEditControl,
      editableFields: showEditControl ? redacted.envelope.editableFields : undefined,
      editReasonConfig: redacted.envelope.editReason,
      respondAllowed: allowed.respond,
      answerSchema: redacted.envelope.answerSchema,
      reasonRequired,
      gateItems,
      project: {
        id: project.id,
        name: project.name,
        plugin: project.plugin as PluginId,
        description: project.description,
        defaultSlaMinutes: project.defaultSlaMinutes,
      },
      assigned,
      defaultAssignee,
      people,
      delegateTargets,
      delegations,
      evidenceStoreUri,
      returnTo,
    }
  })
}
