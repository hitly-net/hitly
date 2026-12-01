/**
 * LIVE Postgres, own throwaway database: the self-hosted / OSS skip
 * (hitly-net/hitly#233) against a real pool, with the tier tables made
 * unusable two ways — emptied (every read would be missing_row) and then
 * renamed away (any read would be a query error). On the OSS edition — the
 * default here, no ./tier-cloud-edition import — every limit reads
 * unlimited and every feature is allowed with ZERO logs, which proves the
 * tables are never touched: if anything still consulted them, the second
 * scenario would deny with database_unavailable and the first with
 * missing_row. Delete the short-circuit in limit()/can() and this file
 * fails on both scenarios, which is the mutation proof the issue asks for.
 *
 * A seeded Cloud-plan control (solo) is NOT asserted here — with the OSS
 * edition nothing gates regardless of plan; the Cloud-edition fail-closed
 * behaviour on the same broken tables is pinned in the two *.dberror.live
 * files, which run under the Cloud-edition mock.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import path from 'node:path'
import pg from 'pg'
import { ENTITLEMENT_FEATURES, TIER_LIMIT_KEYS } from '@hitly/core'

const BASE_URL = process.env.DATABASE_URL ?? ['postgres://***:***@localhost:5432/', 'hitly'].join('')
const REPO_ROOT = path.join(__dirname, '../../..')
const DB = 'hitly_tier_unlimited'

function urlWithDatabase(url: string, database: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${database}`
  return parsed.toString()
}

const TARGET_URL = urlWithDatabase(BASE_URL, DB)

let client: pg.Client
let limit: (workspace: { plan: string }, key: string) => Promise<{ status: string; value?: number | null; reason?: string }>
let checkQuota: (
  workspace: { plan: string },
  key: string,
  usage: number,
) => Promise<{ allowed: boolean; limit: number | null; reason?: string }>
let can: (workspace: { plan: string }, feature: string) => Promise<boolean>
let getEntitlementsForWorkspace: (workspace: { plan: string }) => Promise<Record<string, boolean>>

function captureWarnings(): { lines: string[]; restore: () => void } {
  const lines: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  }
  return { lines, restore: () => (console.warn = original) }
}

before(async () => {
  const admin = new pg.Client({ connectionString: BASE_URL })
  await admin.connect()
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`)
  await admin.query(`CREATE DATABASE ${DB}`)
  await admin.end()

  execFileSync('yarn', ['workspace', '@hitly/db', 'db:migrate'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATABASE_URL: TARGET_URL },
    stdio: 'pipe',
    timeout: 120_000,
  })

  // Cache OFF: every call must actually try the database, so any accidental
  // read of the broken tables surfaces as a denial.
  process.env.HITLY_TIER_LIMITS_TTL_MS = '0'
  process.env.HITLY_TIER_ENTITLEMENTS_TTL_MS = '0'
  process.env.DATABASE_URL = TARGET_URL
  ;({ limit, checkQuota } = await import('./tier-limits'))
  ;({ can, getEntitlementsForWorkspace } = await import('./tier-entitlements'))

  client = new pg.Client({ connectionString: TARGET_URL })
  await client.connect()
  await client.query('DELETE FROM tier_limits')
  await client.query('DELETE FROM tier_entitlements')
})

after(async () => {
  await client?.end().catch(() => undefined)
  try {
    const admin = new pg.Client({ connectionString: BASE_URL })
    await admin.connect()
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`)
    await admin.end()
  } catch {
    // best effort
  }
})

describe('OSS with the tier tables emptied', () => {
  it('every limit reads unlimited, every feature allows, zero logs', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const key of TIER_LIMIT_KEYS) {
        for (const plan of ['self-hosted', 'solo']) {
          assert.deepEqual(await limit({ plan }, key), { status: 'ok', value: null }, `${plan}/${key}`)
          const check = await checkQuota({ plan }, key, Number.MAX_SAFE_INTEGER)
          assert.equal(check.allowed, true, `${plan}/${key}`)
        }
      }
      for (const feature of ENTITLEMENT_FEATURES) {
        for (const plan of ['self-hosted', 'solo']) {
          assert.equal(await can({ plan }, feature), true, `${plan}/${feature}`)
        }
      }
      const entitlements = await getEntitlementsForWorkspace({ plan: 'solo' })
      for (const feature of ENTITLEMENT_FEATURES) assert.equal(entitlements[feature], true, feature)
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, `the tier tables were consulted: ${lines.join('\n')}`)
  })
})

describe('OSS with the tier tables gone entirely', () => {
  before(async () => {
    await client.query('ALTER TABLE tier_limits RENAME TO tier_limits_hidden')
    await client.query('ALTER TABLE tier_entitlements RENAME TO tier_entitlements_hidden')
  })

  after(async () => {
    await client.query('ALTER TABLE tier_limits_hidden RENAME TO tier_limits')
    await client.query('ALTER TABLE tier_entitlements_hidden RENAME TO tier_entitlements')
  })

  it('limits and features still pass — the tables are never read', async () => {
    const { lines, restore } = captureWarnings()
    try {
      for (const key of TIER_LIMIT_KEYS) {
        assert.deepEqual(await limit({ plan: 'self-hosted' }, key), { status: 'ok', value: null }, key)
      }
      for (const feature of ENTITLEMENT_FEATURES) {
        assert.equal(await can({ plan: 'self-hosted' }, feature), true, feature)
      }
    } finally {
      restore()
    }
    assert.equal(lines.length, 0, `the tier tables were consulted: ${lines.join('\n')}`)
  })
})
