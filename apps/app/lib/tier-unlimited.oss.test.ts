/**
 * The self-hosted skip (hitly-net/hitly#233), OSS-edition half: on the OSS
 * build NO workspace — whatever its plan — ever hits a tier refusal, even
 * with no database at all. The edition stub is the default here (no
 * ./tier-cloud-edition import); the Cloud-edition contrast lives in
 * tier-unlimited.test.ts. Delete the short-circuit and every test here
 * fails, because with no db every table-backed read denies.
 */
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { ENTITLEMENT_FEATURES, TIER_LIMIT_KEYS } from '@hitly/core'
import { tiersAreUnlimited } from './tier-unlimited'

delete process.env.DATABASE_URL

let limit: (workspace: { plan: string }, key: string) => Promise<{ status: string; value?: number | null; reason?: string }>
let checkQuota: (
  workspace: { plan: string },
  key: string,
  usage: number,
) => Promise<{ allowed: boolean; limit: number | null; reason?: string }>
let can: (workspace: { plan: string }, feature: string) => Promise<boolean>
let getEntitlementsForWorkspace: (workspace: { plan: string }) => Promise<Record<string, boolean>>

before(async () => {
  ;({ limit, checkQuota } = await import('./tier-limits'))
  ;({ can, getEntitlementsForWorkspace } = await import('./tier-entitlements'))
})

function captureWarnings(): { lines: string[]; restore: () => void } {
  const lines: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  }
  return { lines, restore: () => (console.warn = original) }
}

// Plans an OSS deployment may legitimately hold (DB default plus anything
// an operator set while testing Cloud plans) and garbage on purpose.
const OSS_PLANS = ['self-hosted', 'solo', 'pro', 'team', 'enterprise', 'not-a-plan', '']

describe('OSS edition: the predicate never gates', () => {
  it('every plan string is unlimited, including unknown ones', () => {
    for (const plan of OSS_PLANS) assert.equal(tiersAreUnlimited({ plan }), true, plan)
  })
})

describe('OSS edition: limits are unlimited with no database', () => {
  it('limit() reads unlimited for every key, for every plan, zero logs', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const plan of OSS_PLANS) {
        for (const key of TIER_LIMIT_KEYS) {
          const read = await limit({ plan }, key)
          assert.deepEqual(read, { status: 'ok', value: null }, `${plan}/${key}`)
        }
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, `unlimited path must not log: ${lines.join('\n')}`)
  })

  it('checkQuota never refuses, at any usage, for any plan', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const plan of OSS_PLANS) {
        for (const key of TIER_LIMIT_KEYS) {
          const check = await checkQuota({ plan }, key, Number.MAX_SAFE_INTEGER)
          assert.equal(check.allowed, true, `${plan}/${key}`)
        }
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, lines.join('\n'))
  })

  it('an unknown key still denies, with the same log line as fail-closed', async () => {
    const { lines, restore } = captureWarnings()
    try {
      const read = await limit({ plan: 'self-hosted' }, 'sessions_per_workspace')
      assert.deepEqual(read, { status: 'denied', reason: 'unknown_key' })
      assert.equal(lines.length, 1, lines.join('\n'))
      assert.match(lines[0], /\[hitly tier limits\] unknown_key; blocked "sessions_per_workspace" for plan/)
    } finally {
      restore()
    }
  })
})

describe('OSS edition: entitlements allow every feature with no database', () => {
  it('can() allows every registered feature, for every plan, zero logs', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const plan of OSS_PLANS) {
        for (const feature of ENTITLEMENT_FEATURES) {
          assert.equal(await can({ plan }, feature), true, `${plan}/${feature}`)
        }
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, `unlimited path must not log: ${lines.join('\n')}`)
  })

  it('an unknown feature still denies', async () => {
    const { lines, restore } = captureWarnings()
    try {
      assert.equal(await can({ plan: 'self-hosted' }, 'workspace_impersonation'), false)
      assert.equal(lines.length, 1, lines.join('\n'))
      assert.match(lines[0], /unknown feature "workspace_impersonation"; denied/)
    } finally {
      restore()
    }
  })

  it('getEntitlementsForWorkspace reports all-true for any plan', async () => {
    const { lines, restore } = captureWarnings()
    let entitlements: Record<string, boolean> = {}
    try {
      entitlements = await getEntitlementsForWorkspace({ plan: 'solo' })
    } finally {
      restore()
    }
    assert.deepEqual(Object.keys(entitlements).sort(), [...ENTITLEMENT_FEATURES].sort())
    for (const feature of ENTITLEMENT_FEATURES) assert.equal(entitlements[feature], true, feature)
    assert.equal(lines.length, 0, lines.join('\n'))
  })
})
