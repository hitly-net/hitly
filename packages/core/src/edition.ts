import type { EntitlementFeature } from './tier-entitlements.ts'
import { PRICING_LIMITS } from './pricing.ts'

export const WORKSPACE_PLANS = ['self-hosted', 'solo', 'pro', 'team', 'enterprise'] as const
export type WorkspacePlan = (typeof WORKSPACE_PLANS)[number]

export const CLOUD_PLANS = ['solo', 'pro', 'team', 'enterprise'] as const
export type CloudPlan = (typeof CLOUD_PLANS)[number]

export const HOUSEKEEPING_SCHEDULES = ['hourly', 'daily', 'weekly'] as const
export type HousekeepingSchedule = (typeof HOUSEKEEPING_SCHEDULES)[number]

/** Closed inbox items (decided / expired / cancelled) older than this are deleted. */
export const COMPLETED_RETENTION_DAYS: Record<CloudPlan, number> = {
  // The published pricing config (packages/core/src/pricing.ts) is the single
  // source for every paid-plan window; the `!` is justified because
  // pricing.test.ts pins all four as numbers. Enterprise carries the
  // PM-approved 1000-day window in PRICING_LIMITS itself (custom only via
  // contract later; there is deliberately no never-purge tier for completed
  // items) — no separate literal here.
  solo: PRICING_LIMITS.solo.retentionDays!,
  pro: PRICING_LIMITS.pro.retentionDays!,
  team: PRICING_LIMITS.team.retentionDays!,
  enterprise: PRICING_LIMITS.enterprise.retentionDays!,
}

export function isCloudPlan(plan: string): plan is CloudPlan {
  return (CLOUD_PLANS as readonly string[]).includes(plan)
}

/**
 * Workspace plans that carry no tier caps and no feature gating: the
 * self-hosted plan is unlimited by product rule, on any edition. The tier
 * read helpers (`limit()`, `can()` in apps/app/lib) short-circuit to
 * allowed/unlimited for these plans WITHOUT reading the `tier_limits` /
 * `tier_entitlements` tables, so self-hosted never depends on seed rows or
 * a healthy tier table. The OSS edition is unlimited for every workspace
 * (see `tiersAreUnlimited` in apps/app/lib/tier-unlimited.ts).
 */
export const UNLIMITED_PLANS = ['self-hosted'] as const
export type UnlimitedPlan = (typeof UNLIMITED_PLANS)[number]

/** Array-`.includes` lookup: the guard test forbids literal plan-name comparisons. */
export function isUnlimitedPlan(plan: string): plan is UnlimitedPlan {
  return (UNLIMITED_PLANS as readonly string[]).includes(plan)
}

/** `null` means keep completed items forever (self-hosted / unknown plan). */
export function completedRetentionDaysForPlan(plan: string): number | null {
  return isCloudPlan(plan) ? COMPLETED_RETENTION_DAYS[plan] : null
}

/**
 * Numeric quotas per edition. Boolean feature gating does not live here:
 * every feature check goes through `can(workspace, feature)`
 * (apps/app/lib/tier-entitlements.ts) reading the `tier_entitlements` DB
 * table, so plans never need a code change to gain or lose a feature.
 */
export interface Entitlements {
  /** null means unlimited */
  maxApprovalsPerMonth: number | null
  /** null means unlimited */
  maxMembers: number | null
  auditRetentionDays: number
  /** null means keep completed inbox items forever */
  completedRetentionDays: number | null
}

export interface EditionNavItem {
  href: string
  label: string
  /** Gated by the tier entitlements map; hidden unless can(workspace, feature). */
  feature?: EntitlementFeature
}

/**
 * Billing seam. The OSS edition ships a stub (never a paid plan, no plan
 * history); the Cloud overlay implements it against its own billing tables.
 * The app-side wrapper fails closed against DESTRUCTIVE use: a throw from
 * the hook is treated like "subscription exists" (workspace deletion is
 * refused) and "plan just changed" (retention sweeps keep data longer).
 */
export interface EditionBilling {
  /**
   * True while the workspace has a live paid subscription (statuses active,
   * trialing, past_due or unpaid — including cancel-at-period-end, which is
   * still live until the period ends). Used by destructive flows (e.g.
   * workspace deletion) to answer 409 `active_subscription`.
   */
  hasActivePaidSubscription(workspaceId: string): Promise<boolean>
  /**
   * When the effective plan last changed (e.g. a downgrade), or null when
   * unknown. Retention sweeps never delete items closed after this instant,
   * so a downgrade cannot immediately destroy data kept by the richer plan.
   */
  getPlanChangedAt(workspaceId: string): Promise<Date | null>
}

export type TenantDocument = Record<string, unknown>

export type ResolvedProjectApiKey = {
  key: {
    id: string
    projectId: string
    workspaceId: string
    name: string
    hashedKey: string
    prefix: string
  }
  project: {
    id: string
    workspaceId: string
    name: string
    plugin: string
    credentials: TenantDocument
    defaultAssigneeUserId: string | null
    defaultSlaMinutes: string
  }
}

export interface HitlyEdition {
  id: EditionId
  entitlementsFor(workspace: { plan: string }): Entitlements
  navItems: EditionNavItem[]
  /** Cloud: `SET LOCAL app.workspace_id` on the tenant transaction. OSS omits this. */
  applyTenantContext?(tx: object, workspaceId: string): Promise<void>
  encryptDocument?(workspaceId: string, value: TenantDocument): Promise<TenantDocument>
  decryptDocument?(workspaceId: string, value: TenantDocument): Promise<TenantDocument>
  onWorkspaceCreated?(workspaceId: string): Promise<void>
  resolveProjectApiKey?(hashedKey: string): Promise<ResolvedProjectApiKey | null>
  /**
   * Cloud: verify an OAuth access token presented as a bearer credential
   * (delegated MCP access, e.g. the Grok marketplace connector) and resolve
   * it to the same shape as a project API key. The token itself is the
   * credential — no recoverable secret is stored. OSS omits this.
   */
  resolveDelegatedToken?(rawToken: string): Promise<ResolvedProjectApiKey | null>
  /**
   * Enterprise dedicated-DB seam. Waitlist always returns null (shared Postgres).
   * When a tenant pays for isolation, Cloud returns that workspace's connection string.
   */
  resolveDatabaseUrl?(workspace: { id: string; plan: string }): string | null
  /** Billing seam. OSS provides a never-paid stub; Cloud overrides it. */
  billing?: EditionBilling
}

export type EditionId = 'oss' | 'cloud'

export const OSS_NAV_ITEMS: EditionNavItem[] = [
  { href: '/', label: 'Home' },
  { href: '/inbox', label: 'Inbox' },
  { href: '/projects', label: 'Projects' },
  { href: '/audit', label: 'Audit' },
]

export const OSS_ENTITLEMENTS: Entitlements = {
  maxApprovalsPerMonth: null,
  maxMembers: null,
  auditRetentionDays: 3650,
  completedRetentionDays: null,
}

export function entitlementsForPlan(plan: string): Entitlements {
  return {
    ...OSS_ENTITLEMENTS,
    completedRetentionDays: completedRetentionDaysForPlan(plan),
  }
}
