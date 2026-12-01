/**
 * The self-hosted skip (hitly-net/hitly#233), Cloud-edition half: a
 * workspace on the self-hosted plan passes EVERY tier check — allowed /
 * unlimited — with no read of tier_limits or tier_entitlements, even when
 * the database is entirely missing. The contrast case (same missing data,
 * a Cloud plan) proves the skip is the only thing granting access: solo
 * still fails closed, so deleting the short-circuit fails this file.
 *
 * Modules under test load lazily AFTER ./tier-cloud-edition registers the
 * Cloud-edition mock — module mocking only affects later loads.
 */
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { ENTITLEMENT_FEATURES, TIER_LIMIT_KEYS } from '@hitly/core'
import { useCloudEdition } from './tier-cloud-edition'

// Misconfigured-server state: db is null, EVERY table-backed read denies.
delete process.env.DATABASE_URL

let tiersAreUnlimited: (workspace: { plan: string }) => boolean
let limit: (workspace: { plan: string }, key: string) => Promise<{ status: string; value?: number | null; reason?: string }>
let checkQuota: (
  workspace: { plan: string },
  key: string,
  usage: number,
) => Promise<{ allowed: boolean; limit: number | null; reason?: string }>
let can: (workspace: { plan: string }, feature: string) => Promise<boolean>
let getEntitlementsForWorkspace: (workspace: { plan: string }) => Promise<Record<string, boolean>>

before(async () => {
  await useCloudEdition()
  ;({ tiersAreUnlimited } = await import('./tier-unlimited'))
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

describe('predicate', () => {
  it('the self-hosted plan is unlimited on the Cloud edition too', () => {
    assert.equal(tiersAreUnlimited({ plan: 'self-hosted' }), true)
    assert.equal(tiersAreUnlimited({ plan: 'solo' }), false)
    assert.equal(tiersAreUnlimited({ plan: 'nonsense' }), false)
  })
})

describe('limits: self-hosted is unlimited with no tier data at all', () => {
  it('every key reads unlimited, zero log lines', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const key of TIER_LIMIT_KEYS) {
        const read = await limit({ plan: 'self-hosted' }, key)
        assert.deepEqual(read, { status: 'ok', value: null }, key)
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, `unlimited path must not log: ${lines.join('\n')}`)
  })

  it('checkQuota never refuses, at any usage', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const key of TIER_LIMIT_KEYS) {
        const check = await checkQuota({ plan: 'self-hosted' }, key, Number.MAX_SAFE_INTEGER)
        assert.equal(check.allowed, true, key)
        assert.equal(check.limit, null, key)
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, lines.join('\n'))
  })

  it('an unknown key still denies (a coding error, not tier data)', async () => {
    const { lines, restore } = captureWarnings()
    try {
      const read = await limit({ plan: 'self-hosted' }, 'seats_per_plan')
      assert.deepEqual(read, { status: 'denied', reason: 'unknown_key' })
      assert.equal(lines.length, 1, lines.join('\n'))
      assert.match(lines[0], /\[hitly tier limits\] unknown_key; blocked "seats_per_plan" for plan/)
    } finally {
      restore()
    }
  })
})

describe('entitlements: self-hosted has every feature with no tier data', () => {
  it('can() allows every registered feature, zero log lines', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const feature of ENTITLEMENT_FEATURES) {
        assert.equal(await can({ plan: 'self-hosted' }, feature), true, feature)
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, `unlimited path must not log: ${lines.join('\n')}`)
  })

  it('an unknown feature still denies', async () => {
    const { lines, restore } = captureWarnings()
    try {
      assert.equal(await can({ plan: 'self-hosted' }, 'free_limbo'), false)
      assert.equal(lines.length, 1, lines.join('\n'))
      assert.match(lines[0], /unknown feature "free_limbo"; denied/)
    } finally {
      restore()
    }
  })

  it('getEntitlementsForWorkspace reports all-true', async () => {
    const { lines, restore } = captureWarnings()
    let entitlements: Record<string, boolean> = {}
    try {
      entitlements = await getEntitlementsForWorkspace({ plan: 'self-hosted' })
    } finally {
      restore()
    }
    assert.deepEqual(Object.keys(entitlements).sort(), [...ENTITLEMENT_FEATURES].sort())
    for (const feature of ENTITLEMENT_FEATURES) assert.equal(entitlements[feature], true, feature)
    assert.equal(lines.length, 0, lines.join('\n'))
  })
})

describe('contrast: Cloud plans stay fail-closed on the same missing data', () => {
  it('solo denies because the table cannot be read', async () => {
    const { lines, restore } = captureWarnings()
    try {
      const read = await limit({ plan: 'solo' }, 'seats')
      assert.deepEqual(read, { status: 'denied', reason: 'database_unavailable' })
      assert.equal(await can({ plan: 'solo' }, 'mfa'), false)
    } finally {
      restore()
    }
    assert.ok(lines.length >= 2, lines.join('\n'))
  })
})
