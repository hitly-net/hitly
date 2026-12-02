import { and, eq, gte, inArray, or, sql } from 'drizzle-orm'
import {
  AWAITING_HUMAN_APPROVAL_STATUSES,
  isWorkspaceAdmin,
  type ChannelType,
  type WorkspaceRole,
} from '@hitly/core'
import {
  approvals,
  memberships,
  projectApiKeys,
  projectChannels,
  projectMemberships,
  projects,
  users,
} from '@hitly/db/schema'
import { renderDecisionNeededEmail } from '@hitly/mail'
import { logProjectEvent } from './events'
import { sendMail } from './mail'
import { deletePushTokensByValue, listPushTokens, tokensOwnedByMultipleUsers } from './push-tokens'
import { pushCopy, sendExpoPush } from './push'
import { listVisibleProjectIds } from './rbac'
import { requireDb } from './require-db'
import { afterTenantCommit, withTenant } from './tenant'
import { decodeTenantJson } from './tenant-crypto'
import { requireVerifiedEmailGateEnabled } from './verified-gate'

const APP_URL = process.env.BETTER_AUTH_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3001'

/**
 * Present when the notification is a hand-off rather than a fresh request:
 * tells the delegate who sent the item and why. Names are display strings from
 * the users table (or the fallback address); the note was normalised by the
 * host before it got here.
 */
export type DelegationNotice = {
  byUserId: string
  byName?: string | null
  note?: string
}

export async function notifyAssignee(args: {
  workspaceId: string
  projectId: string
  approvalId: string
  assignedUserId: string | null
  channelTypes: ChannelType[]
  expiresAt?: Date | string | null
  /** Set for delegation hand-offs so the delegate sees who sent it and why. */
  delegation?: DelegationNotice
  /** Injectable for tests; production always uses the real Expo endpoint. */
  sendPush?: typeof sendExpoPush
}) {
  if (!args.assignedUserId) {
    await logProjectEvent({
      projectId: args.projectId,
      approvalId: args.approvalId,
      level: 'warn',
      type: 'notified',
      message: 'No assignee to notify',
    })
  } else {
    await notifyAssigneeEmail({
      workspaceId: args.workspaceId,
      projectId: args.projectId,
      approvalId: args.approvalId,
      assignedUserId: args.assignedUserId,
      channelTypes: args.channelTypes,
      expiresAt: args.expiresAt,
      ...(args.delegation ? { delegation: args.delegation } : {}),
    })
  }

  afterTenantCommit(() =>
    notifyPendingItemPush({
      workspaceId: args.workspaceId,
      projectId: args.projectId,
      approvalId: args.approvalId,
      assignedUserId: args.assignedUserId,
      expiresAt: args.expiresAt,
      sendPush: args.sendPush,
    }),
  )
}

/** Reviewer-safe inputs shared by the decision email and the push copy. */
type DecisionContentArgs = {
  projectName: string | null
  requestedByKey: string | null
  envelope: Record<string, unknown>
  origin: Record<string, unknown>
  expiresAt: Date | string | null
}

/**
 * Load the reviewer-facing inputs for the decision email/push. The stored
 * envelope/origin may be encrypted at rest (editions with encryptDocument),
 * so both are decoded with decodeTenantJson — the same helper every other
 * host read surface uses (work-item-page, approvals reads). The decoded
 * bags stay in this process; the renderers read only their allowlisted
 * fields, so no callback secret or encrypted payload can ride along.
 */
async function loadDecisionContentArgs(args: {
  workspaceId: string
  projectId: string
  approvalId: string
  expiresAtOverride?: Date | string | null
}): Promise<DecisionContentArgs> {
  const database = requireDb()
  const rows = await database
    .select({
      envelope: approvals.envelope,
      origin: approvals.origin,
      expiresAt: approvals.expiresAt,
      requesterKeyId: approvals.requesterKeyId,
    })
    .from(approvals)
    .where(eq(approvals.id, args.approvalId))
    .limit(1)
  const row = rows[0]
  const envelope = (await decodeTenantJson(args.workspaceId, row?.envelope)) as Record<string, unknown>
  const origin = (await decodeTenantJson(args.workspaceId, row?.origin)) as Record<string, unknown>
  const projectName = await projectNameFor(args.projectId, args.workspaceId)
  let requestedByKey: string | null = null
  if (row?.requesterKeyId) {
    const keyRows = await database
      .select({ name: projectApiKeys.name })
      .from(projectApiKeys)
      .where(eq(projectApiKeys.id, row.requesterKeyId))
      .limit(1)
    requestedByKey = keyRows[0]?.name ?? null
  }
  const envelopeExpiry = typeof envelope.expiresAt === 'string' ? envelope.expiresAt : null
  return {
    projectName,
    requestedByKey,
    envelope,
    origin,
    expiresAt: args.expiresAtOverride ?? row?.expiresAt ?? envelopeExpiry,
  }
}

/**
 * Branded decision-needed email. Content is built by the shared renderer,
 * which reads ONLY an allowlist of human-facing fields from the stored
 * envelope/origin (headline prompt, agent/workflow names, deadline): raw
 * callback secrets (cb_auth_token), resume handles, payload secrets and raw
 * tool names are never read, so they cannot reach the email. The email links
 * to the inbox page; it carries no tokens of its own.
 */
async function notifyAssigneeEmail(args: {
  workspaceId: string
  projectId: string
  approvalId: string
  assignedUserId: string
  channelTypes: ChannelType[]
  expiresAt?: Date | string | null
  delegation?: DelegationNotice
}) {
  const database = requireDb()
  const userRows = await database.select().from(users).where(eq(users.id, args.assignedUserId)).limit(1)
  const assignee = userRows[0]
  if (!assignee) return

  // GA gate: an unverified address gets no work-item notifications while the
  // flag is on. Account-security mail (verification, reset) does not go
  // through this function and is unaffected.
  if (!assignee.emailVerified && requireVerifiedEmailGateEnabled()) {
    await logProjectEvent({
      projectId: args.projectId,
      approvalId: args.approvalId,
      level: 'info',
      type: 'notified',
      message: 'Email skipped (email not verified)',
    })
    return
  }

  const enabled = await database
    .select()
    .from(projectChannels)
    .where(and(eq(projectChannels.projectId, args.projectId), eq(projectChannels.enabled, true)))

  const wanted = new Set(args.channelTypes)
  const channels = enabled.filter((channel) => wanted.has(channel.type))
  if (channels.length === 0) return

  let message: Awaited<ReturnType<typeof renderDecisionNeededEmail>> | null = null
  try {
    const content = await loadDecisionContentArgs(args)
    message = await renderDecisionNeededEmail({
      appUrl: APP_URL,
      approvalId: args.approvalId,
      greetingName: assignee.name,
      projectName: content.projectName,
      envelope: content.envelope,
      origin: content.origin,
      requestedByKey: content.requestedByKey,
      expiresAt: content.expiresAt,
      ...(args.delegation
        ? {
            delegation: {
              delegatedByName: args.delegation.byName ?? null,
              note: args.delegation.note ?? null,
            },
          }
        : {}),
    })
  } catch (error) {
    await logProjectEvent({
      projectId: args.projectId,
      approvalId: args.approvalId,
      level: 'error',
      type: 'notified',
      message: error instanceof Error ? error.message : 'Email build failed',
    })
    return
  }
  if (!message) return

  for (const channel of channels) {
    if (channel.type !== 'email') {
      await logProjectEvent({
        projectId: args.projectId,
        approvalId: args.approvalId,
        level: 'info',
        type: 'notified',
        message: `${channel.type} channel is not implemented yet`,
        payload: { channelId: channel.id },
      })
      continue
    }
    try {
      const result = await sendMail({ to: assignee.email, ...message })
      await logProjectEvent({
        projectId: args.projectId,
        approvalId: args.approvalId,
        type: 'notified',
        message: result.delivered ? `Emailed ${assignee.email}` : `Email skipped (${result.reason})`,
        payload: { to: assignee.email, delivered: result.delivered },
      })
    } catch (error) {
      await logProjectEvent({
        projectId: args.projectId,
        approvalId: args.approvalId,
        level: 'error',
        type: 'notified',
        message: error instanceof Error ? error.message : 'Email failed',
      })
    }
  }
}

/**
 * Inbox-visible reviewers who can decide, plus the assignee when they can
 * see the project. Readers are skipped unless they are the assignee.
 */
export async function listPendingPushRecipientIds(args: {
  workspaceId: string
  projectId: string
  assignedUserId: string | null
}): Promise<string[]> {
  const database = requireDb()
  const adminRows = await database
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, args.workspaceId), inArray(memberships.role, ['owner', 'admin'])))
  const reviewerRows = await database
    .select({ userId: projectMemberships.userId })
    .from(projectMemberships)
    .where(
      and(
        eq(projectMemberships.projectId, args.projectId),
        eq(projectMemberships.workspaceId, args.workspaceId),
        inArray(projectMemberships.role, ['admin', 'user']),
      ),
    )
  const ids = new Set<string>([...adminRows.map((row) => row.userId), ...reviewerRows.map((row) => row.userId)])
  if (args.assignedUserId && (await userCanSeeProject(args.assignedUserId, args.workspaceId, args.projectId))) {
    ids.add(args.assignedUserId)
  }
  return [...ids]
}

async function userCanSeeProject(userId: string, workspaceId: string, projectId: string) {
  const database = requireDb()
  const memberRows = await database
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
    .limit(1)
  const membership = memberRows[0]
  if (!membership) return false
  if (isWorkspaceAdmin(membership.role)) return true
  const projectRows = await database
    .select({ id: projectMemberships.id })
    .from(projectMemberships)
    .where(
      and(
        eq(projectMemberships.projectId, projectId),
        eq(projectMemberships.userId, userId),
        eq(projectMemberships.workspaceId, workspaceId),
      ),
    )
    .limit(1)
  return Boolean(projectRows[0])
}

async function projectNameFor(projectId: string, workspaceId: string) {
  const database = requireDb()
  const rows = await database
    .select({ name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.workspaceId, workspaceId)))
    .limit(1)
  return rows[0]?.name ?? null
}

async function workspaceRoleFor(userId: string, workspaceId: string): Promise<WorkspaceRole | null> {
  const database = requireDb()
  const rows = await database
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
    .limit(1)
  return rows[0]?.role ?? null
}

/** Same pending count as inbox summary, without the expiry settle (push must stay non-blocking). */
async function pendingBadgeCount(args: { workspaceId: string; userId: string; workspaceRole: WorkspaceRole }) {
  const projectIds = await listVisibleProjectIds(args)
  if (projectIds.length === 0) return 0
  const nowDate = new Date()
  const database = requireDb()
  const pendingRows = await database
    .select({ count: sql<number>`count(*)` })
    .from(approvals)
    .where(
      and(
        inArray(approvals.projectId, projectIds),
        eq(approvals.workspaceId, args.workspaceId),
        inArray(approvals.status, [...AWAITING_HUMAN_APPROVAL_STATUSES]),
        or(sql`${approvals.expiresAt} is null`, gte(approvals.expiresAt, nowDate)),
      ),
    )
  return Number(pendingRows[0]?.count ?? 0)
}

export async function notifyPendingItemPush(args: {
  workspaceId: string
  projectId: string
  approvalId: string
  assignedUserId: string | null
  expiresAt?: Date | string | null
  /** Injectable for tests; production always uses the real Expo endpoint. */
  sendPush?: typeof sendExpoPush
}) {
  return withTenant(args.workspaceId, async () => {
    let recipientIds = await listPendingPushRecipientIds(args)
    if (recipientIds.length === 0) return

    // GA gate: unverified addresses get no push while the flag is on.
    if (requireVerifiedEmailGateEnabled()) {
      const verifiedRows = await requireDb()
        .select({ id: users.id, emailVerified: users.emailVerified })
        .from(users)
        .where(inArray(users.id, recipientIds))
      const verified = new Set(
        verifiedRows.filter((row) => row.emailVerified).map((row) => row.id),
      )
      recipientIds = recipientIds.filter((id) => verified.has(id))
      if (recipientIds.length === 0) return
    }
    const sendPush = args.sendPush ?? sendExpoPush

    // Titles reuse the branded-email wording helper (question / decision
    // summary, never the raw tool name) on DECODED envelope/origin. A copy
    // failure must never block delivery, so fall back to the generic copy.
    let copy: { title: string; body: string }
    try {
      const content = await loadDecisionContentArgs(args)
      copy = pushCopy(content)
    } catch (error) {
      await logProjectEvent({
        projectId: args.projectId,
        approvalId: args.approvalId,
        level: 'warn',
        type: 'notified',
        message: `Push copy failed, using generic: ${error instanceof Error ? error.message : String(error)}`,
      })
      copy = {
        title: 'HITLy: a decision is waiting for you',
        body: 'A work item is waiting for you.',
      }
    }
    // Recipient labels for multi-account device titles (hitly#209).
    const recipientLabels = new Map(
      (await requireDb()
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.id, recipientIds)))
        .map((row) => [row.id, row.name?.trim() || row.email] as const),
    )

    let delivered = 0
    let total = 0
    for (const userId of recipientIds) {
      const devices = await listPushTokens(userId)
      if (devices.length === 0) continue
      const role = await workspaceRoleFor(userId, args.workspaceId)
      if (!role) continue
      const badge = await pendingBadgeCount({
        workspaceId: args.workspaceId,
        userId,
        workspaceRole: role,
      })
      const data = {
        type: 'approval',
        itemId: args.approvalId,
        approvalId: args.approvalId,
        instanceUrl: APP_URL,
        // Lets the app route the tap to the right signed-in account (#209).
        userId,
      }
      // On a device signed into several accounts, the recipient must be able
      // to tell whose approval this is before opening it: label the title
      // with the recipient's name (or email) for those shared tokens only.
      const shared = await tokensOwnedByMultipleUsers(devices.map((device) => device.token))
      const label = recipientLabels.get(userId) ?? ''
      const groups = [
        {
          tokens: devices.filter((device) => !shared.has(device.token)).map((device) => device.token),
          title: copy.title,
        },
        {
          tokens: devices.filter((device) => shared.has(device.token)).map((device) => device.token),
          title: label ? `${label}: ${copy.title}` : copy.title,
        },
      ].filter((group) => group.tokens.length > 0)
      try {
        for (const group of groups) {
          const result = await sendPush({
            tokens: group.tokens,
            title: group.title,
            body: copy.body,
            badge,
            data,
          })
          total += result.tickets.length
          delivered += result.tickets.filter((ticket) => ticket.delivered).length
          if (result.staleTokens.length > 0) {
            await deletePushTokensByValue(result.staleTokens)
          }
        }
      } catch (error) {
        await logProjectEvent({
          projectId: args.projectId,
          approvalId: args.approvalId,
          level: 'error',
          type: 'notified',
          message: error instanceof Error ? error.message : 'Push failed',
          payload: { channel: 'push' },
        })
      }
    }

    if (total > 0) {
      await logProjectEvent({
        projectId: args.projectId,
        approvalId: args.approvalId,
        type: 'notified',
        message: `Pushed ${delivered}/${total} device(s)`,
        payload: { channel: 'push', delivered, total },
      })
    }
  })
}
