/**
 * LIVE Postgres, own throwaway database: pins what the Cloud pre-downgrade
 * warning (hitly-cloud#45) tells the admin, against the real tenant tables.
 *
 * Two promises matter here, and neither is visible from the Cloud side:
 *  1. the four usage numbers are the SAME numbers the new-use gates enforce —
 *     the warning must never say "3 of 2 seats" while the invite form accepts
 *     a third member, so the snapshot is asserted against the gate helpers
 *     themselves and against hand-counted fixtures;
 *  2. the closed-item count is what housekeeping will actually delete — the
 *     warning is produced from the retention rule `purgeCompletedApprovals`
 *     implements (closed items past the target plan's retention, once the
 *     downgrade export grace has passed), so the count and the sweep's
 *     deletion count are asserted equal on the same rows;
 *  3. that rule is exclusive at the edge: an item closed exactly `retentionDays`
 *     before the first eligible sweep is inside the plan's retention, so
 *     neither the warning counts it nor the sweep deletes it. Both sides are
 *     driven off one frozen instant so "exactly at the cutoff" is exact.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import path from 'node:path'
import pg from 'pg'

const BASE_URL = process.env.DATABASE_URL ?? ['postgres://', 'hitly:hitly@localhost:5432/', 'hitly'].join('')
const REPO_ROOT = path.join(__dirname, '../..')
const DB = 'hitly_billing_usage'
const DAY = 24 * 60 * 60 * 1000
/** Solo's enforcement value (core COMPLETED_RETENTION_DAYS) — what housekeeping uses. */
const SOLO_RETENTION_DAYS = 10

function urlWithDatabase(url: string, database: string): string {
  const parsed = new URL(url)
  parsed.pathname = `/${database}`
  return parsed.toString()
}
const TARGET_URL = urlWithDatabase(BASE_URL, DB)

let client: pg.Client
let billingUsage: typeof import('./billing-usage')
let tier: typeof import('./tier-enforcement')
let purgeCompletedApprovals: () => Promise<{ deleted: number; byPlan: Record<string, number> }>
let withTenant: <T>(workspaceId: string, fn: () => Promise<T>) => Promise<T>
let requireDb: () => import('./tenant').TenantDatabase

const ago = (days: number) => new Date(Date.now() - days * DAY)

/**
 * Pin `new Date()` for the duration of a call. `purgeCompletedApprovals` takes
 * its own reading of the clock, so without this a row placed at the retention
 * cutoff could sit a few ms either side of it and the edge be untestable. The
 * warning takes its date as an argument, so one instant drives both.
 */
async function withFrozenClock<T>(at: Date, fn: () => Promise<T>): Promise<T> {
  const real = globalThis.Date
  const frozen = new Proxy(real, {
    construct(target, args) {
      return args.length === 0 ? new target(at.getTime()) : Reflect.construct(target, args)
    },
    get(target, prop, receiver) {
      if (prop === 'now') return () => at.getTime()
      return Reflect.get(target, prop, receiver)
    },
  })
  globalThis.Date = frozen
  try {
    return await fn()
  } finally {
    globalThis.Date = real
  }
}

async function seed(): Promise<void> {
  await client.query(
    `INSERT INTO workspaces (id, name, slug, plan, created_at, updated_at)
     VALUES ('ws_bu', 'Warning Co', 'ws-bu', 'solo', now(), now())`,
  )
  // Two members, one pending invite (counts), one expired invite and one
  // already-accepted invite (neither counts): seats = 3.
  await client.query(
    `INSERT INTO users (id, name, email, created_at, updated_at)
     VALUES ('usr_bu_1', 'One', 'one@example.test', now(), now()),
            ('usr_bu_2', 'Two', 'two@example.test', now(), now())`,
  )
  await client.query(
    `INSERT INTO memberships (id, workspace_id, user_id, role, created_at)
     VALUES ('mb_bu_1', 'ws_bu', 'usr_bu_1', 'owner', now()),
            ('mb_bu_2', 'ws_bu', 'usr_bu_2', 'member', now())`,
  )
  await client.query(
    `INSERT INTO invites (id, workspace_id, email, role, token_hash, accepted_at, expires_at, created_at)
     VALUES ('inv_pending', 'ws_bu', 'pending@example.test', 'member', 'h1', NULL, now() + interval '7 days', now()),
            ('inv_expired', 'ws_bu', 'expired@example.test', 'member', 'h2', NULL, now() - interval '1 day', now()),
            ('inv_accepted', 'ws_bu', 'accepted@example.test', 'member', 'h3', now(), now() + interval '7 days', now())`,
  )
  // One live project, one paused: live_projects = 1.
  await client.query(
    `INSERT INTO projects (id, workspace_id, name, plugin, status, credentials, created_at, updated_at)
     VALUES ('prj_live', 'ws_bu', 'Live', 'http', 'live', '{}'::jsonb, now(), now()),
            ('prj_paused', 'ws_bu', 'Paused', 'http', 'paused', '{}'::jsonb, now(), now())`,
  )
  // Two keys workspace-wide (one on the paused project, to prove the count is
  // not per-project): api_keys = 2.
  await client.query(
    `INSERT INTO project_api_keys (id, workspace_id, project_id, name, hashed_key, prefix, created_at)
     VALUES ('key_bu_1', 'ws_bu', 'prj_live', 'one', 'hash-one', 'hitly_one', now()),
            ('key_bu_2', 'ws_bu', 'prj_paused', 'two', 'hash-two', 'hitly_two', now())`,
  )
  // Decisions this month: two created now (any status counts, the gate counts
  // creation). Older rows are for the retention count below.
  await client.query(
    `INSERT INTO approvals (id, workspace_id, project_id, plugin, status, action_name, envelope, origin, created_at, updated_at)
     VALUES ('apr_month_1', 'ws_bu', 'prj_live', 'http', 'pending', 'bu.action', '{}'::jsonb, '{}'::jsonb, now(), now()),
            ('apr_month_2', 'ws_bu', 'prj_live', 'http', 'decided', 'bu.action', '{}'::jsonb, '{}'::jsonb, now(), now()),
            ('apr_old_closed', 'ws_bu', 'prj_live', 'http', 'decided', 'bu.action', '{}'::jsonb, '{}'::jsonb, $1, $1),
            ('apr_old_cancelled', 'ws_bu', 'prj_live', 'http', 'cancelled', 'bu.action', '{}'::jsonb, '{}'::jsonb, $2, $2),
            ('apr_fresh_closed', 'ws_bu', 'prj_live', 'http', 'decided', 'bu.action', '{}'::jsonb, '{}'::jsonb, $3, now())`,
    [ago(45), ago(45), ago(45)],
  )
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
    timeout: 180_000,
  })

  // Set the database before importing anything that opens a pool.
  process.env.DATABASE_URL = TARGET_URL
  billingUsage = await import('./billing-usage')
  tier = await import('./tier-enforcement')
  purgeCompletedApprovals = (await import('./housekeeping/jobs')).purgeCompletedApprovals
  const tenantMod = await import('./tenant')
  withTenant = tenantMod.withTenant
  requireDb = tenantMod.requireDb

  client = new pg.Client({ connectionString: TARGET_URL })
  await client.connect()
  await seed()
})

after(async () => {
  await client?.end().catch(() => undefined)
  try {
    const { pool } = await import('./db')
    await pool?.end()
  } catch {
    // pool already gone
  }
  const admin = new pg.Client({ connectionString: BASE_URL })
  try {
    await admin.connect()
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
  } catch {
    // best-effort; the next run drops-if-exists first
  } finally {
    await admin.end().catch(() => undefined)
  }
})

describe('workspaceBillingUsage', () => {
  it('counts each capped dimension the way the gates count it', async () => {
    const snapshot = await billingUsage.workspaceBillingUsage('ws_bu')
    // Hand-counted fixtures, so a change to the shared helpers is caught even
    // if both sides of the equality below move together.
    assert.deepEqual(snapshot, { seats: 3, decisionsPerMonth: 2, liveProjects: 1, apiKeys: 2 })

    // Same source of truth as enforcement: the warning can never disagree with
    // the seat/decision/project/key gates.
    const direct = await withTenant('ws_bu', async () => {
      const database = requireDb()
      return {
        seats: await tier.seatUnits(database, 'ws_bu'),
        decisionsPerMonth: await tier.approvalsCreatedThisMonth(database, 'ws_bu'),
        liveProjects: await tier.liveProjectCount(database, 'ws_bu'),
        apiKeys: await tier.apiKeyCount(database, 'ws_bu'),
      }
    })
    assert.deepEqual(snapshot, direct)
  })
})

describe('closedItemsOutsideRetention', () => {
  it('counts exactly what housekeeping deletes once the export grace has passed', async () => {
    // An effective date 30 days back puts the first eligible sweep at `now`,
    // which is exactly when purgeCompletedApprovals runs below: same cutoff,
    // same closed statuses, same rows.
    const effectiveAt = ago(30).toISOString()
    const { count, purgeAfter } = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_RETENTION_DAYS,
      effectiveAt,
    })
    // Old closed rows only: the fresh decided row is inside the retention
    // window and the pending row is not closed at all.
    assert.equal(count, 2)
    assert.equal(new Date(purgeAfter).getTime(), new Date(effectiveAt).getTime() + 30 * DAY)

    const sweep = await purgeCompletedApprovals()
    assert.equal(sweep.deleted, count)

    const survivors = await client.query(
      `SELECT id FROM approvals WHERE workspace_id = 'ws_bu' ORDER BY id`,
    )
    assert.deepEqual(
      survivors.rows.map((row) => row.id),
      ['apr_fresh_closed', 'apr_month_1', 'apr_month_2'],
    )
  })

  it('reports the purge date one export grace after the downgrade takes effect', async () => {
    const effectiveAt = new Date('2026-12-01T00:00:00.000Z')
    const { purgeAfter } = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_RETENTION_DAYS,
      effectiveAt: effectiveAt.toISOString(),
    })
    assert.equal(purgeAfter, new Date(effectiveAt.getTime() + 30 * DAY).toISOString())
  })

  it('leaves an item closed exactly at the retention cutoff: not counted, not deleted', async () => {
    // One instant drives both sides. The warning derives its cutoff from the
    // effective date it is handed (`effectiveAt + grace - retention`), the sweep
    // derives its own from the clock (`now - retention`), so pinning the clock
    // is the only way a row can sit exactly on the line either side of which
    // items stop being the plan's to keep. The rule is exclusive, so a row ON it
    // is still inside the retention: the warning must not offer to delete it and
    // the sweep must not delete it. `apr_well_under` is the control that proves
    // the sweep is really deleting (and not a retention floor quietly keeping
    // everything, which would let an inclusive comparison pass unnoticed).
    const at = new Date()
    const cutoff = new Date(at.getTime() - SOLO_RETENTION_DAYS * DAY)
    const rowTimes = [cutoff, new Date(cutoff.getTime() - 1), new Date(cutoff.getTime() - DAY)]
    await client.query(
      `INSERT INTO approvals (id, workspace_id, project_id, plugin, status, action_name, envelope, origin, created_at, updated_at)
       VALUES ('apr_at_cutoff', 'ws_bu', 'prj_live', 'http', 'decided', 'bu.action', '{}'::jsonb, '{}'::jsonb, $1, $1),
              ('apr_one_ms_under', 'ws_bu', 'prj_live', 'http', 'decided', 'bu.action', '{}'::jsonb, '{}'::jsonb, $2, $2),
              ('apr_well_under', 'ws_bu', 'prj_live', 'http', 'decided', 'bu.action', '{}'::jsonb, '{}'::jsonb, $3, $3)`,
      rowTimes.map((when) => when.toISOString()),
    )

    const counted = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_RETENTION_DAYS,
      effectiveAt: new Date(at.getTime() - 30 * DAY).toISOString(),
    })
    assert.equal(counted.count, 2, 'under the cutoff only — the row on the line is still inside the retention')

    const swept = await withFrozenClock(at, () => purgeCompletedApprovals())
    assert.equal(swept.deleted, counted.count, 'what the warning offered to delete is what housekeeping deletes')

    const survivors = await client.query(
      `SELECT id FROM approvals
        WHERE id IN ('apr_at_cutoff', 'apr_one_ms_under', 'apr_well_under')
        ORDER BY id`,
    )
    assert.deepEqual(
      survivors.rows.map((row) => row.id),
      ['apr_at_cutoff'],
    )
  })
})
