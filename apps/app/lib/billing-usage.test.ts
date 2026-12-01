/**
 * The snapshot the Cloud overlay reads for the pre-downgrade warning
 * (hitly-cloud#45): what it carries, and that a counting failure loses the
 * warning instead of the plan change. The counts themselves are pinned
 * against real Postgres in billing-usage.live.test.ts.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { downgradeUsageSnapshot } from './billing-usage'

const WORKSPACE = 'wsp_billing_usage'

describe('downgradeUsageSnapshot', () => {
  it('carries the usage numbers and wires the closed-item count to this workspace', async () => {
    const usage = { seats: 4, decisionsPerMonth: 120, liveProjects: 2, apiKeys: 5 }
    const seen: unknown[] = []
    const snapshot = await downgradeUsageSnapshot(WORKSPACE, {
      readUsage: async () => usage,
      countClosed: async (workspaceId, input) => {
        seen.push([workspaceId, input])
        return { count: 7, purgeAfter: '2026-12-30T00:00:00.000Z' }
      },
    })
    assert.deepEqual(snapshot?.usage, usage)
    const result = await snapshot?.closedItemsOutsideRetention?.({
      retentionDays: 30,
      effectiveAt: '2026-11-30T00:00:00.000Z',
    })
    assert.deepEqual(result, { count: 7, purgeAfter: '2026-12-30T00:00:00.000Z' })
    assert.deepEqual(seen, [
      [WORKSPACE, { retentionDays: 30, effectiveAt: '2026-11-30T00:00:00.000Z' }],
    ])
  })

  it('a failing usage read drops the snapshot so the plan change proceeds unwarned', async () => {
    const lines: string[] = []
    const snapshot = await downgradeUsageSnapshot(WORKSPACE, {
      readUsage: async () => {
        throw new Error('connection reset')
      },
      log: (line) => lines.push(line),
    })
    assert.equal(snapshot, undefined)
    assert.equal(lines.length, 1)
    // Value-free logging, like the rest of the billing seam: no workspace id,
    // no numbers from the failed query.
    assert.ok(!lines[0].includes(WORKSPACE), lines[0])
    assert.ok(!/\d/.test(lines[0]), lines[0])
  })
})
