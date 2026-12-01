/**
 * Workspace usage for the Cloud pre-downgrade warning (hitly-cloud#45).
 *
 * The Cloud overlay cannot read these numbers itself: every table here is
 * tenant-scoped (RLS) and lives on the OSS side, so the OSS route computes a
 * snapshot and hands it to `@hitly/cloud/stripe/subscription` with the request
 * context. The warning must agree with enforcement, so the four usage numbers
 * reuse the exact helpers the new-use gates call — the same count the admin is
 * warned about is the count that will refuse new work at the cap.
 *
 * Read-only, and fail-open by design: a warning is advice, never a gate, so a
 * failure here omits the warning instead of blocking the plan change.
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { CLOSED_APPROVAL_STATUSES } from '@hitly/core'
import { approvals } from '@hitly/db/schema'
import type {
  BillingUsageSnapshot,
  ClosedItemsOutsideRetentionInput,
  ClosedItemsOutsideRetentionResult,
  DowngradeUsage,
} from '@hitly/cloud/stripe/subscription'
import { DOWNGRADE_EXPORT_GRACE_DAYS } from './housekeeping/jobs'
import { requireDb, withTenant } from './tenant'
import { apiKeyCount, approvalsCreatedThisMonth, liveProjectCount, seatUnits } from './tier-enforcement'

const DAY_MS = 24 * 60 * 60 * 1000
const LOG_PREFIX = '[hitly billing]'

/**
 * Usage on the four dimensions a plan downgrade can exceed, counted the way
 * the gates count it: members plus unaccepted unexpired invites, decisions
 * created in the current calendar month, live projects, workspace-wide keys.
 */
export async function workspaceBillingUsage(workspaceId: string): Promise<DowngradeUsage> {
  return withTenant(workspaceId, async () => {
    const database = requireDb()
    // Sequential on purpose: these share one tenant transaction, and
    // concurrent queries would contend for the same pooled connection.
    const seats = await seatUnits(database, workspaceId)
    const decisionsPerMonth = await approvalsCreatedThisMonth(database, workspaceId)
    const liveProjects = await liveProjectCount(database, workspaceId)
    const apiKeys = await apiKeyCount(database, workspaceId)
    return { seats, decisionsPerMonth, liveProjects, apiKeys }
  })
}

/**
 * How many closed items the target plan's retention would purge, and when.
 *
 * Mirrors `purgeCompletedApprovals`: the downgrade starts a
 * `DOWNGRADE_EXPORT_GRACE_DAYS` export grace in which the sweep may only
 * delete items closed after the change, so nothing closed beforehand goes
 * until the first sweep past the grace. At that sweep the plain cutoff
 * (`then - retentionDays`) applies to everything, which is what is counted
 * here. `effectiveAt` is when the new plan takes effect — the end of the
 * current billing period — not when the admin clicks Confirm.
 */
export async function closedItemsOutsideRetention(
  workspaceId: string,
  input: ClosedItemsOutsideRetentionInput,
): Promise<ClosedItemsOutsideRetentionResult> {
  const purgeAfter = new Date(new Date(input.effectiveAt).getTime() + DOWNGRADE_EXPORT_GRACE_DAYS * DAY_MS)
  const cutoff = new Date(purgeAfter.getTime() - input.retentionDays * DAY_MS)
  const count = await withTenant(workspaceId, async () => {
    const database = requireDb()
    const rows = await database
      .select({ n: sql<number>`count(*)` })
      .from(approvals)
      .where(
        and(
          eq(approvals.workspaceId, workspaceId),
          inArray(approvals.status, [...CLOSED_APPROVAL_STATUSES]),
          lt(approvals.updatedAt, cutoff),
        ),
      )
    return Number(rows[0]?.n ?? 0)
  })
  return { count, purgeAfter: purgeAfter.toISOString() }
}

/**
 * The snapshot the Cloud overlay needs for a plan change, or `undefined` when
 * usage cannot be read. Losing the warning is preferable to refusing a
 * downgrade over a counting error: the caps still gate new use on their own.
 * Log lines stay value-free, like the rest of the billing seam.
 */
export type DowngradeUsageSnapshotDeps = {
  readUsage?: (workspaceId: string) => Promise<DowngradeUsage>
  countClosed?: (workspaceId: string, input: ClosedItemsOutsideRetentionInput) => Promise<ClosedItemsOutsideRetentionResult>
  log?: (line: string) => void
}

export async function downgradeUsageSnapshot(
  workspaceId: string,
  deps: DowngradeUsageSnapshotDeps = {},
): Promise<BillingUsageSnapshot | undefined> {
  const readUsage = deps.readUsage ?? workspaceBillingUsage
  const countClosed = deps.countClosed ?? closedItemsOutsideRetention
  const log = deps.log ?? ((line: string) => console.warn(line))
  let usage: DowngradeUsage
  try {
    usage = await readUsage(workspaceId)
  } catch {
    log(`${LOG_PREFIX} workspace usage unreadable; offering the plan change without warnings`)
    return undefined
  }
  return { usage, closedItemsOutsideRetention: (input) => countClosed(workspaceId, input) }
}
