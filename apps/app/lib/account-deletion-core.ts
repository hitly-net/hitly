/**
 * The execution core of account deletion, shared by the self-service handler
 * (lib/account-deletion-route.ts) and the ops delete-by-id path (issue #336).
 *
 * The self-service handler owns its guards (session, typed confirmation,
 * single-use re-auth ticket, rate limits); the ops path owns its guards in the
 * staff-guarded admin slots (staff role, step-up re-auth, audit writer).
 * Everything they share — the plan, the blocker rulings and their explicit
 * resolutions, and the one irreversible transaction — lives here, so an
 * ops-driven delete produces EXACTLY the same outcomes as a self-service one:
 * same anonymisations, same security-event rewriting, same workspace rulings,
 * same cascade.
 *
 * Blocker resolutions (ops path only; the self-service handler passes none,
 * so blockers keep refusing there):
 * - sole_owner_of_shared: transferOwnership[workspaceId] names an existing
 *   member (not the deleted user) who becomes the owner, or the workspace is
 *   deleted outright via deleteBlockedWorkspaces.
 * - A workspace this user owns that is on a live paid plan is billing-gated:
 *   a transferred workspace needs billingEnded (the plan was ended) or
 *   billingTransferred (billing moved to the new owner); a deleted workspace
 *   needs billingEnded — billingTransferred clears nothing there. A boolean
 *   is accepted only when exactly one workspace is on a live paid plan;
 *   otherwise the ruling must name the workspace ids.
 * - A co-owned paid workspace (another owner remains) stays with the other
 *   owners: the delete removes only this user's membership. It is not gated
 *   by the billing rule and needs no resolution.
 * - active_subscription on a workspace nobody else is a member of: cleared
 *   only by billingEnded.
 * Every blocker must be covered or the run refuses, listing the blockers.
 *
 * The audit callback runs inside the transaction, so the mutation and the
 * trail commit together or not at all. Ops delete requires it: an action
 * that cannot leave a trail does not run. Nothing here logs an email
 * address: failures are logged as fixed lines.
 */

import { and, count, eq, inArray, ne } from 'drizzle-orm'
import { edition } from '@hitly/cloud'
import {
  accountSecurityEvents,
  approvals,
  decisionRecords,
  evidenceReceipts,
  invites,
  memberships,
  pendingEmailChanges,
  pendingEmailVerifications,
  projectApiKeys,
  projectChannels,
  projectEvents,
  projectMemberships,
  projectRules,
  projects,
  users,
  workspaces,
  workspaceOtelEndpoints,
} from '@hitly/db/schema'
import { db } from './db'
import { newId } from './ids'
import { decodeTenantJson, encodeTenantJson } from './tenant-crypto'
import {
  anonymiseDecisionContext,
  hasActivePaidSubscriptionOwned,
  planAccountDeletion,
  securityEventHmac,
  securityEventRetentionDays,
  securityEventRetentionExpiresAt,
  shouldNotifyWorkspaceAdmin,
  truncateIpAddress,
  type AccountDeletionPlan,
  type DeletionWorkspaceInput,
} from './account-deletion-plan'
import { isSuspensionReasonCode, type UserOpsAuditSink } from './user-suspension'

type Database = NonNullable<typeof db>
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]

export const ACCOUNT_DELETION_SECURITY_EVENT = 'account_deleted'
export const ACCOUNT_DELETED_LOG = '[hitly account-deletion] account_deleted'

function rowId(prefix: string) {
  return newId(prefix).slice(0, 36)
}

/** Member count + sole-owner flag for one workspace, from the membership table. */
async function workspaceShape(
  database: Database | Tx,
  workspaceId: string,
  userId: string,
): Promise<{ memberCount: number; soleOwner: boolean }> {
  const members = await database
    .select({ value: count() })
    .from(memberships)
    .where(eq(memberships.workspaceId, workspaceId))
  const otherOwners = await database
    .select({ id: memberships.id })
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.role, 'owner'),
        ne(memberships.userId, userId),
      ),
    )
    .limit(1)
  return { memberCount: Number(members[0]?.value ?? 0), soleOwner: otherOwners.length === 0 }
}

/** The deleting user's workspaces, measured, in the shape the planner wants. */
export async function collectWorkspaceInputs(
  database: Database | Tx,
  userId: string,
): Promise<DeletionWorkspaceInput[]> {
  const rows = await database
    .select({
      id: workspaces.id,
      name: workspaces.name,
      plan: workspaces.plan,
      role: memberships.role,
      stripeSubscriptionId: workspaces.stripeSubscriptionId,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id))
    .where(eq(memberships.userId, userId))
  const inputs: DeletionWorkspaceInput[] = []
  for (const row of rows) {
    const shape = await workspaceShape(database, row.id, userId)
    inputs.push({
      id: row.id,
      name: row.name,
      role: row.role,
      memberCount: shape.memberCount,
      soleOwner: shape.soleOwner,
      plan: row.plan,
      stripeSubscriptionId: row.stripeSubscriptionId,
    })
  }
  return inputs
}

/** Admins (owner/admin, excluding the deleting user) of the surviving workspaces. */
async function apiKeyReviewRecipients(
  database: Database | Tx,
  keptWorkspaceIds: string[],
  deletingUserId: string,
): Promise<Array<{ email: string; workspaceName: string }>> {
  if (keptWorkspaceIds.length === 0) return []
  const rows = await database
    .select({
      email: users.email,
      workspaceName: workspaces.name,
      workspaceId: memberships.workspaceId,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .innerJoin(workspaces, eq(memberships.workspaceId, workspaces.id))
    .where(and(inArray(memberships.workspaceId, keptWorkspaceIds), ne(memberships.userId, deletingUserId)))
  const seen = new Set<string>()
  const recipients: Array<{ email: string; workspaceName: string }> = []
  for (const row of rows) {
    if (!shouldNotifyWorkspaceAdmin(row.role)) continue
    const key = `${row.workspaceId}:${row.email.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    recipients.push({ email: row.email, workspaceName: row.workspaceName })
  }
  return recipients
}

/** Tenant tables of a workspace, deleted explicitly (RLS-safe) before its row. */
async function deleteWorkspaceContents(tx: Tx, workspaceId: string) {
  await tx.delete(decisionRecords).where(eq(decisionRecords.workspaceId, workspaceId))
  await tx.delete(evidenceReceipts).where(eq(evidenceReceipts.workspaceId, workspaceId))
  await tx.delete(projectEvents).where(eq(projectEvents.workspaceId, workspaceId))
  await tx.delete(approvals).where(eq(approvals.workspaceId, workspaceId))
  await tx.delete(projectChannels).where(eq(projectChannels.workspaceId, workspaceId))
  await tx.delete(projectRules).where(eq(projectRules.workspaceId, workspaceId))
  await tx.delete(projectApiKeys).where(eq(projectApiKeys.workspaceId, workspaceId))
  await tx.delete(projectMemberships).where(eq(projectMemberships.workspaceId, workspaceId))
  await tx.delete(workspaceOtelEndpoints).where(eq(workspaceOtelEndpoints.workspaceId, workspaceId))
  await tx.delete(projects).where(eq(projects.workspaceId, workspaceId))
  await tx.delete(workspaces).where(eq(workspaces.id, workspaceId))
}

/**
 * Anonymise the deleting user's decision records in the workspaces that
 * survive. `payload` (the reviewer's comment text) is never touched; the
 * tenant-encrypted decide-time context is decoded, stripped of identity and
 * device, re-encoded, and `actor_user_id` is cleared so every reader shows the
 * fixed "Deleted user" label.
 */
async function anonymiseDecisionRecords(tx: Tx, userId: string, keptWorkspaceIds: string[]) {
  if (keptWorkspaceIds.length === 0) return
  const rows = await tx
    .select({ id: decisionRecords.id, workspaceId: decisionRecords.workspaceId, client: decisionRecords.client })
    .from(decisionRecords)
    .where(
      and(
        eq(decisionRecords.actorUserId, userId),
        keptWorkspaceIds.length === 1
          ? eq(decisionRecords.workspaceId, keptWorkspaceIds[0]!)
          : inArray(decisionRecords.workspaceId, keptWorkspaceIds),
      ),
    )
  for (const row of rows) {
    const redacted = row.client
      ? await encodeTenantJson(
          row.workspaceId,
          anonymiseDecisionContext(
            (await decodeTenantJson(row.workspaceId, row.client as never)) as Record<string, unknown>,
          ) as never,
        )
      : null
    await tx
      .update(decisionRecords)
      .set({ actorUserId: null, client: redacted as never })
      .where(eq(decisionRecords.id, row.id))
  }
}

// ---------------------------------------------------------------------------
// Blocker resolutions (ops path)
// ---------------------------------------------------------------------------

/**
 * The explicit, audited answers the ops path may give to the blockers the
 * self-service flow can only refuse. Nothing is implied: every blocker must
 * be covered by one of these, and a resolution that names no actual blocker
 * is rejected as a typo rather than silently ignored.
 */
export type DeletionResolutions = {
  /** workspaceId -> userId of an existing member to hand ownership to. */
  transferOwnership?: Record<string, string>
  /** true covers every blocked workspace, or pass the blocked workspace ids. */
  deleteBlockedWorkspaces?: boolean | string[]
  /**
   * Explicit ruling that the paid plan was ended before this delete. A
   * boolean is accepted only when exactly one workspace is on a live paid
   * plan; otherwise pass the workspace ids this ruling covers.
   */
  billingEnded?: boolean | string[]
  /**
   * Explicit ruling that billing for the workspace was moved to the new
   * owner. Valid only for a workspace whose ownership is being transferred
   * in the same run — it clears nothing on a workspace being deleted. Same
   * boolean/list rules as billingEnded.
   */
  billingTransferred?: boolean | string[]
}

type ResolvedBuckets = {
  deletableIds: string[]
  keptIds: string[]
  transfers: Array<{ workspaceId: string; newOwnerId: string }>
}

function coversBlockedWorkspace(resolutions: DeletionResolutions, workspaceId: string): boolean {
  const value = resolutions.deleteBlockedWorkspaces
  if (value === true) return true
  return Array.isArray(value) && value.includes(workspaceId)
}

/**
 * Re-bucket the blocked workspaces under the given resolutions. Returns the
 * additions to the deletable/kept lists plus the ownership transfers to apply
 * in the transaction — or refuses (blocked / invalid_resolution).
 */
async function resolveBlockedWorkspaces(
  database: Database,
  userId: string,
  plan: AccountDeletionPlan,
  inputs: DeletionWorkspaceInput[],
  resolutions: DeletionResolutions | undefined,
): Promise<{ ok: true } & ResolvedBuckets | { ok: false; kind: 'blocked' } | { ok: false; kind: 'invalid_resolution'; message: string }> {
  const buckets: ResolvedBuckets = { deletableIds: [], keptIds: [], transfers: [] }
  if (!plan.hasBlocker) return { ok: true, ...buckets }
  if (!resolutions) return { ok: false, kind: 'blocked' }

  const blockedById = new Map(plan.blockedWorkspaces.map((w) => [w.id, w]))
  const inputById = new Map(inputs.map((w) => [w.id, w]))
  const transferTargets = resolutions.transferOwnership ?? {}

  // A resolution must name a real blocker; a stale or mistyped id is a
  // mistake in the ops request, not a no-op.
  for (const id of Object.keys(transferTargets)) {
    if (!blockedById.has(id)) {
      return { ok: false, kind: 'invalid_resolution', message: `transferOwnership names "${id}", which is not a blocked workspace` }
    }
  }
  if (Array.isArray(resolutions.deleteBlockedWorkspaces)) {
    for (const id of resolutions.deleteBlockedWorkspaces) {
      if (!blockedById.has(id)) {
        return { ok: false, kind: 'invalid_resolution', message: `deleteBlockedWorkspaces names "${id}", which is not a blocked workspace` }
      }
    }
  }

  // Billing rulings cover only workspaces that need one: a live paid plan
  // this user alone owns (sole member, or sole owner of a shared workspace).
  // A co-owned paid workspace stays with its other owners and is not gated.
  const paidIds = new Set(
    inputs
      .filter((w) => hasActivePaidSubscriptionOwned(w) && (w.memberCount <= 1 || w.soleOwner))
      .map((w) => w.id),
  )
  if (Array.isArray(resolutions.billingEnded)) {
    for (const id of resolutions.billingEnded) {
      if (!paidIds.has(id)) {
        return { ok: false, kind: 'invalid_resolution', message: `billingEnded names "${id}", which this user does not own on a live paid plan` }
      }
    }
  }
  if (Array.isArray(resolutions.billingTransferred)) {
    for (const id of resolutions.billingTransferred) {
      if (transferTargets[id] === undefined) {
        return { ok: false, kind: 'invalid_resolution', message: `billingTransferred names "${id}", which is not being transferred` }
      }
      if (!paidIds.has(id)) {
        return { ok: false, kind: 'invalid_resolution', message: `billingTransferred names "${id}", which this user does not own on a live paid plan` }
      }
    }
  }
  // A blanket boolean is only unambiguous when exactly one workspace is on
  // a live paid plan; with several, the ruling must name the ids it covers.
  const singlePaid = paidIds.size === 1
  const rulingCovers = (key: 'billingEnded' | 'billingTransferred', workspaceId: string): boolean => {
    const value = resolutions[key]
    if (value === true) return singlePaid
    return Array.isArray(value) && value.includes(workspaceId)
  }
  const billingEndedCovers = (workspaceId: string) => rulingCovers('billingEnded', workspaceId)
  const billingTransferredCovers = (workspaceId: string) => rulingCovers('billingTransferred', workspaceId)

  for (const blocked of plan.blockedWorkspaces) {
    if (blocked.reason === 'sole_owner_of_shared') {
      const newOwnerId = transferTargets[blocked.id]
      if (newOwnerId !== undefined) {
        if (newOwnerId === userId) {
          return { ok: false, kind: 'invalid_resolution', message: 'ownership cannot be transferred to the user being deleted' }
        }
        const memberRows = await database
          .select({ id: memberships.id })
          .from(memberships)
          .where(and(eq(memberships.workspaceId, blocked.id), eq(memberships.userId, newOwnerId)))
          .limit(1)
        if (!memberRows[0]) {
          return { ok: false, kind: 'invalid_resolution', message: `transferOwnership target for workspace "${blocked.id}" is not a member of it` }
        }
        buckets.transfers.push({ workspaceId: blocked.id, newOwnerId })
        buckets.keptIds.push(blocked.id)
        // The transfer moves the workspace but not the invoice: a live-paid
        // transfer still needs its own billing ruling.
        if (paidIds.has(blocked.id) && !billingEndedCovers(blocked.id) && !billingTransferredCovers(blocked.id)) {
          return { ok: false, kind: 'blocked' }
        }
      } else if (coversBlockedWorkspace(resolutions, blocked.id)) {
        buckets.deletableIds.push(blocked.id)
        // A deleted workspace's bill must be explicitly ended; a transfer
        // ruling clears nothing here, so the run comes back blocked.
        if (paidIds.has(blocked.id) && !billingEndedCovers(blocked.id)) {
          return { ok: false, kind: 'blocked' }
        }
      } else {
        return { ok: false, kind: 'blocked' }
      }
      continue
    }

    // active_subscription, co-owned: another owner remains, so the workspace
    // and its plan stay with them — the delete removes only this user's
    // membership. It is not billing-gated and needs no resolution; a ruling
    // spent on it is a mistake in the request, refused rather than ignored.
    const input = inputById.get(blocked.id)
    if (input && input.memberCount > 1) {
      if (transferTargets[blocked.id] !== undefined) {
        return { ok: false, kind: 'invalid_resolution', message: `transferOwnership names "${blocked.id}", a workspace its other owners keep` }
      }
      if (Array.isArray(resolutions.deleteBlockedWorkspaces) && resolutions.deleteBlockedWorkspaces.includes(blocked.id)) {
        return { ok: false, kind: 'invalid_resolution', message: `deleteBlockedWorkspaces names "${blocked.id}", a workspace its other owners keep` }
      }
      if (billingTransferredCovers(blocked.id)) {
        return { ok: false, kind: 'invalid_resolution', message: `billingTransferred names "${blocked.id}", which is not being transferred` }
      }
      buckets.keptIds.push(blocked.id)
      continue
    }

    // active_subscription, nobody else is a member: the workspace goes with
    // the account, but only under an explicit billing-ended ruling.
    if (transferTargets[blocked.id] !== undefined) {
      return { ok: false, kind: 'invalid_resolution', message: `transferOwnership names "${blocked.id}", which has no other member to hand it to` }
    }
    if (billingEndedCovers(blocked.id)) buckets.deletableIds.push(blocked.id)
    else return { ok: false, kind: 'blocked' }
  }
  return { ok: true, ...buckets }
}

// ---------------------------------------------------------------------------
// The shared irreversible execution
// ---------------------------------------------------------------------------

export interface ExecuteDeletionDeps {
  database?: Database
  /** Must come from resolveSecurityEventHmacKey: the caller refuses without it. */
  hmacKey: string
  now?: () => number
  log?: (line: string) => void
  /** Raw client address of whoever triggered the deletion (truncated before storage). */
  ipAddress?: string | null
  /** Ops path only: the audited answers to the blockers. */
  resolutions?: DeletionResolutions
  /** Runs inside the deletion transaction (audit row lands with the mutation). */
  audit?: (tx: Tx) => Promise<void>
}

export type ExecuteDeletionResult =
  | {
      ok: true
      plan: AccountDeletionPlan
      email: string
      recipients: Array<{ email: string; workspaceName: string }>
    }
  | { ok: false; kind: 'not_found' }
  | { ok: false; kind: 'blocked'; plan: AccountDeletionPlan }
  | { ok: false; kind: 'invalid_resolution'; message: string }
  | { ok: false; kind: 'failed' }

/**
 * Execute the deletion of one account. Assumes the caller has already
 * authorised the action (self-service re-auth ticket, or staff guard + step-up
 * ticket on the ops path) and holds a security-event HMAC key.
 *
 * Idempotent-ish: a missing user answers { kind: 'not_found' } — the
 * self-service handler maps that to its alreadyDeleted reply, the ops handler
 * to a 404. Blockers answer { kind: 'blocked' } unless `resolutions` covers
 * every one of them. Everything destructive happens inside ONE transaction,
 * the `audit` callback included.
 */
export async function executeAccountDeletion(
  userId: string,
  deps: ExecuteDeletionDeps,
): Promise<ExecuteDeletionResult> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  const now = deps.now ?? Date.now
  const database = deps.database ?? db
  if (!database) {
    log('[hitly account-deletion] Database is not configured')
    return { ok: false, kind: 'failed' }
  }

  try {
    const accountRows = await database
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
    const account = accountRows[0]
    if (!account) return { ok: false, kind: 'not_found' }
    const email = account.email

    const inputs = await collectWorkspaceInputs(database, userId)
    const plan: AccountDeletionPlan = planAccountDeletion(inputs)

    const deletableIds = plan.deletableWorkspaces.map((workspace) => workspace.id)
    const keptIds = plan.keptWorkspaces.map((workspace) => workspace.id)
    let transfers: Array<{ workspaceId: string; newOwnerId: string }> = []
    if (plan.hasBlocker) {
      const resolved = await resolveBlockedWorkspaces(database, userId, plan, inputs, deps.resolutions)
      if (!resolved.ok) {
        if (resolved.kind === 'invalid_resolution') {
          log(`[hitly account-deletion] Deletion resolution rejected: ${resolved.message}`)
        }
        return resolved.kind === 'blocked' ? { ok: false, kind: 'blocked', plan } : resolved
      }
      deletableIds.push(...resolved.deletableIds)
      keptIds.push(...resolved.keptIds)
      transfers = resolved.transfers
    }

    const recipients = await apiKeyReviewRecipients(database, keptIds, userId)
    const truncatedIp = truncateIpAddress(deps.ipAddress ?? null)
    const userIdHmac = securityEventHmac(deps.hmacKey, userId)
    const emailHmac = securityEventHmac(deps.hmacKey, email)
    const retentionExpiresAt = securityEventRetentionExpiresAt(securityEventRetentionDays(process.env), now())

    await database.transaction(async (tx) => {
      // 1. Surviving decision records lose the reviewer's identity and device.
      await anonymiseDecisionRecords(tx, userId, keptIds)

      // 2. Security events outlive the account, anonymised, for the retention
      //    window. They must be rewritten while the user row still exists.
      await tx
        .update(accountSecurityEvents)
        .set({
          userId: null,
          userIdHmac,
          emailHmac,
          ipTruncated: truncatedIp,
          retentionExpiresAt,
        })
        .where(eq(accountSecurityEvents.userId, userId))
      // The deletion itself is recorded as an already-anonymised event, so the
      // audit trail proves WHEN the account went away without keeping a PII
      // reference to it.
      await tx.insert(accountSecurityEvents).values({
        id: rowId('sec'),
        userId: null,
        type: ACCOUNT_DELETION_SECURITY_EVENT,
        userIdHmac,
        emailHmac,
        ipTruncated: truncatedIp,
        retentionExpiresAt,
        createdAt: new Date(now()),
      })

      // 3. Pending email-change / verification tokens, and any pending invite
      //    addressed to this address.
      await tx.delete(pendingEmailChanges).where(eq(pendingEmailChanges.userId, userId))
      await tx.delete(pendingEmailVerifications).where(eq(pendingEmailVerifications.userId, userId))
      await tx.delete(invites).where(eq(invites.email, email))

      // 3b. Ops ownership transfers: the named member becomes owner before the
      //     deleting user's membership rows go. The target was validated as an
      //     existing member above; the re-check here guards the gap in between.
      for (const transfer of transfers) {
        if (edition.applyTenantContext) await edition.applyTenantContext(tx, transfer.workspaceId)
        const updated = await tx
          .update(memberships)
          .set({ role: 'owner' })
          .where(and(eq(memberships.workspaceId, transfer.workspaceId), eq(memberships.userId, transfer.newOwnerId)))
          .returning({ id: memberships.id })
        if (!updated[0]) throw new Error('deletion_transfer_target_lost')
      }

      // 4. Workspaces that go with the account (sole member, or an ops-ruled
      //    delete of a blocked workspace) and everything inside them.
      for (const workspaceId of deletableIds) {
        if (edition.applyTenantContext) await edition.applyTenantContext(tx, workspaceId)
        await deleteWorkspaceContents(tx, workspaceId)
      }
      // Anything left in a surviving workspace is the membership row, which the
      // user cascade also removes; delete it explicitly so the tenant context
      // covers it in the Cloud edition.
      for (const workspaceId of keptIds) {
        if (edition.applyTenantContext) await edition.applyTenantContext(tx, workspaceId)
        await tx.delete(memberships).where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, userId)))
      }

      // 5. The account. Cascades take sessions, accounts, MFA, passkeys,
      //    devices, push tokens and any remaining membership rows.
      await tx.delete(users).where(eq(users.id, userId))

      // 6. The ops audit row, inside the same transaction as the mutation.
      if (deps.audit) await deps.audit(tx)
    })

    log(`${ACCOUNT_DELETED_LOG} user=${userId}`)
    return { ok: true, plan, email, recipients }
  } catch (error) {
    log(`[hitly account-deletion] Could not delete the account: ${error instanceof Error ? error.name : 'error'}`)
    return { ok: false, kind: 'failed' }
  }
}

// ---------------------------------------------------------------------------
// Ops delete-by-id (issue #336)
// ---------------------------------------------------------------------------

export interface OpsDeleteDeps {
  database?: Database
  /** The staff actor; validated by the slot's guard, never taken from the body. */
  actorUserId: string
  /** Policy code required on every ops action, recorded in the audit detail. */
  reasonCode: string
  resolutions?: DeletionResolutions
  hmacKey: string
  now?: () => number
  log?: (line: string) => void
  ipAddress?: string | null
  /** Required at the type level and at runtime: no trail, no delete. */
  audit: UserOpsAuditSink
}

export type OpsDeleteResult =
  | {
      ok: true
      plan: AccountDeletionPlan
      email: string
      recipients: Array<{ email: string; workspaceName: string }>
    }
  | { ok: false; error: 'not_found' | 'self_action' | 'invalid_reason' | 'failed' }
  | { ok: false; error: 'blocked'; blockedWorkspaces: AccountDeletionPlan['blockedWorkspaces'] }
  | { ok: false; error: 'invalid_resolution'; message: string }

const USER_DELETED_LOG = '[hitly user-ops] user_deleted'

/**
 * Delete a user by id, triggered by ops. Runs the same single transaction as
 * the self-service flow (same plan, same rulings, same anonymisations), plus:
 * - a policy reason code, recorded with the resolutions in the audit entry;
 * - the staff actor may not delete their own account;
 * - blockers may only be cleared by explicit, validated resolutions, and the
 *   resolutions land in the audit trail;
 * - the user.delete audit row is written inside the transaction.
 *
 * The confirmation email and API-key review notices are the CALLER's job after
 * commit, exactly as in the self-service handler (deps for them live there).
 */
export async function deleteUserByIdForOps(
  targetUserId: string,
  deps: OpsDeleteDeps,
): Promise<OpsDeleteResult> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  if (!isSuspensionReasonCode(deps.reasonCode)) return { ok: false, error: 'invalid_reason' }
  if (!deps.actorUserId || deps.actorUserId === targetUserId) return { ok: false, error: 'self_action' }
  // No trail, no action: the delete must never run without its audit writer.
  const audit = deps.audit
  if (!audit) return { ok: false, error: 'failed' }

  const result = await executeAccountDeletion(targetUserId, {
    database: deps.database,
    hmacKey: deps.hmacKey,
    now: deps.now,
    log,
    ipAddress: deps.ipAddress,
    // The ops path always runs in the resolutions world: a co-owned paid
    // workspace needs no ruling to stay with its other owners.
    resolutions: deps.resolutions ?? {},
    audit: async (tx) => {
      await audit(tx, {
        actorUserId: deps.actorUserId,
        action: 'user.delete',
        targetType: 'user',
        targetId: targetUserId,
        detail: {
          reasonCode: deps.reasonCode,
          resolutions: deps.resolutions ?? {},
        },
        ipAddress: deps.ipAddress ?? null,
      })
    },
  })

  if (result.ok) {
    log(`${USER_DELETED_LOG} user=${targetUserId} actor=${deps.actorUserId}`)
    return { ok: true, plan: result.plan, email: result.email, recipients: result.recipients }
  }
  if (result.kind === 'not_found') return { ok: false, error: 'not_found' }
  if (result.kind === 'blocked') return { ok: false, error: 'blocked', blockedWorkspaces: result.plan.blockedWorkspaces }
  if (result.kind === 'invalid_resolution') return { ok: false, error: 'invalid_resolution', message: result.message }
  return { ok: false, error: 'failed' }
}
