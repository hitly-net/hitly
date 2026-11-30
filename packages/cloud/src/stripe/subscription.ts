import { billingUnavailable } from './unavailable'

/**
 * Downgrade-warning contract (hitly-cloud#45).
 *
 * The usage numbers behind the pre-downgrade warning live in tenant-scoped
 * tables, which only the OSS app may read (RLS context, tenant helpers). So
 * the OSS route computes a snapshot and hands it to the Cloud overlay with
 * the request context; the overlay compares it against the target plan's caps
 * and renders the warning. Self-hosted never has a billing overlay, so the
 * stub keeps these types for the shared route contract only.
 *
 * These types are duplicated in the Cloud overlay (packages/cloud/src/stripe/
 * context.ts) rather than imported from a shared package, because each repo
 * resolves `@hitly/core` from a different revision. Keep the two copies
 * structurally identical.
 */

/** Current usage on the four capped dimensions a downgrade can exceed. */
export type DowngradeUsage = {
  seats: number
  decisionsPerMonth: number
  liveProjects: number
  apiKeys: number
}

/** How many closed items the target plan's retention would purge, and when. */
export type ClosedItemsOutsideRetentionInput = {
  /** Days the TARGET plan keeps closed items. Never called for unlimited plans. */
  retentionDays: number
  /** ISO date the downgrade takes effect (end of the current billing period). */
  effectiveAt: string
}

export type ClosedItemsOutsideRetentionResult = {
  /** Items housekeeping deletes at its first sweep once the export grace ends. */
  count: number
  /** ISO date of that first eligible sweep (effective date + export grace). */
  purgeAfter: string
}

/** Tenant usage the Cloud overlay cannot read for itself. */
export type BillingUsageSnapshot = {
  usage?: DowngradeUsage
  closedItemsOutsideRetention?: (
    input: ClosedItemsOutsideRetentionInput,
  ) => Promise<ClosedItemsOutsideRetentionResult>
}

export type StripeWorkspaceContext = {
  workspaceId: string
  stripeCustomerId?: string | null
  stripeSubscriptionId?: string | null
  /** Attached by the OSS route on plan-change POSTs; absent on GET. */
  billingUsage?: BillingUsageSnapshot
}

export async function GET(_request?: Request, _ctx?: StripeWorkspaceContext) {
  return billingUnavailable()
}

export async function POST(_request?: Request, _ctx?: StripeWorkspaceContext) {
  return billingUnavailable()
}
