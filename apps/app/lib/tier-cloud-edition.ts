/**
 * Test-only edition seam (hitly-net/hitly#233).
 *
 * In this repository `@hitly/cloud` resolves to the OSS edition stub
 * (`{ id: 'oss' }`), and `tiersAreUnlimited()` therefore short-circuits
 * every tier check to allowed — correct production behavior for OSS, but
 * it means the fail-closed doctrine can only be pinned under the Cloud
 * edition (what the hitly-cloud overlay actually ships).
 *
 * Import this module FIRST in a test file (before `./auth`, `./tier-limits`,
 * `./tier-entitlements` or anything else whose import graph reaches
 * `@hitly/cloud`) to load the tier helpers as the Cloud deployment sees
 * them. The mock registers during this module's own evaluation, and module
 * imports evaluate in statement order, so nothing downstream can cache the
 * real stub first. The mock only replaces `@hitly/cloud` for modules loaded
 * after it — which, by the ordering rule, is all of them.
 *
 * The mock replaces the whole `@hitly/cloud` namespace — `namedExports`
 * does not merge with the real module — so the stub's other exports are
 * reconstructed above to match what the app imports (today only `edition`
 * is consumed by the modules under test). The OSS-side unlimited behavior
 * is covered by tier-unlimited.test.ts / tier-unlimited.oss.test.ts under
 * the unmocked stub.
 */
import { mock } from 'node:test'
import { entitlementsForPlan, OSS_NAV_ITEMS } from '@hitly/core'

mock.module('@hitly/cloud', {
  namedExports: {
    edition: {
      id: 'cloud',
      entitlementsFor(workspace: { plan: string }) {
        return entitlementsForPlan(workspace.plan)
      },
      navItems: OSS_NAV_ITEMS,
      billing: {
        async hasActivePaidSubscription(_workspaceId: string): Promise<boolean> {
          return false
        },
        async getPlanChangedAt(_workspaceId: string): Promise<Date | null> {
          return null
        },
      },
      // The Cloud overlay's tenant hook (packages/cloud/src/tenant.ts in
      // hitly-cloud): tenant.ts refuses Cloud transactions without it, so
      // the mock must provide it. The test DB role bypasses RLS anyway;
      // this keeps the transaction contract identical to the overlay's.
      async applyTenantContext(tx: object, workspaceId: string) {
        const client = (
          tx as { session?: { client?: { query?: (sql: string, params: unknown[]) => Promise<unknown> } } }
        ).session?.client
        if (!client?.query) throw new Error('Tenant transaction is missing a Postgres client')
        await client.query('SELECT set_config($1, $2, true)', ['app.workspace_id', workspaceId])
      },
    },
  },
})

/**
 * Historical seam: files that call it from a `before()` hook keep working
 * (the mock is already registered by the import). Cheap no-op kept so the
 * intent reads explicitly at the top of Cloud-edition suites.
 */
export async function useCloudEdition(): Promise<void> {}
