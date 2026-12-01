/**
 * The single predicate deciding when tier checks are skipped entirely
 * (hitly-net/hitly#233).
 *
 * Self-hosted is unlimited BY DESIGN: on the OSS edition — for every
 * workspace — and on any edition for a workspace on the self-hosted plan,
 * every tier/quota check answers allowed/unlimited WITHOUT the
 * `tier_limits` / `tier_entitlements` tables ever being read. An OSS
 * install therefore never depends on seeded rows or on a healthy tier
 * table: missing, emptied or unreachable tier data must never refuse a
 * self-hosted action, log a tier denial, or surface an upgrade affordance.
 *
 * Everything else keeps the fail-closed doctrine: Cloud deployments
 * (`edition.id === 'cloud'`) on solo|pro|team|enterprise — and Cloud
 * workspaces with garbage plan strings — are refused exactly as before by
 * limit() / can().
 *
 * `edition` is the established edition seam: the `@hitly/cloud` stub ships
 * the OSS edition ({ id: 'oss' }); the Cloud overlay in hitly-cloud sets
 * `id: 'cloud'`. Plan-name comparison is delegated to @hitly/core's
 * `isUnlimitedPlan` (array `.includes`) — the tier guard test forbids
 * plan-name comparisons in app sources.
 */
import { edition } from '@hitly/cloud'
import { isUnlimitedPlan } from '@hitly/core'

/** True when this workspace must pass every tier/quota check unconditionally. */
export function tiersAreUnlimited(workspace: { plan: string }): boolean {
  return edition.id === 'oss' || isUnlimitedPlan(workspace.plan)
}
