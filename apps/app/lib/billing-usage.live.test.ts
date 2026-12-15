/**
 * LIVE Postgres, own throwaway database: pins what the Cloud pre-downgrade
 * warning (hitly-cloud#45) tells the admin, against the real tenant tables.
 *
 * The promises that matter here, none of them visible from the Cloud side:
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
 *     driven off one frozen instant so "exactly at the cutoff" is exact;
 *  4. "closed" means CLOSED: items past the cutoff that are still open
 *     (`pending`, `failed_resume`) are neither counted nor deleted, so a
 *     downgrade never warns about — nor takes — work a human has not finished;
 *  5. the count and the sweep are scoped to the warned workspace: another
 *     workspace's closed-and-past-our-retention item is neither offered for
 *     deletion nor swept by our workspace's purge.
 *
 * `purgeCompletedApprovals()` sweeps EVERY workspace in this database, so a
 * leaf that asserts on its total owns the whole deletable universe at that
 * instant: each one starts with `clearApprovals()` and seeds its own rows.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { after, before, describe, it } from 'node:test'
import path from 'node:path'
import pg from 'pg'
import { COMPLETED_RETENTION_DAYS, type ApprovalStatus } from '@hitly/core'

const BASE_URL = process.env.DATABASE_URL ?? ['postgres://', 'hitly:hitly@localhost:5432/', 'hitly'].join('')
const REPO_ROOT = path.join(__dirname, '../..')
const DB = 'hitly_billing_usage'
const DAY = 24 * 60 * 60 * 1000
/** The enforcement values (core COMPLETED_RETENTION_DAYS) — what housekeeping uses. */
const SOLO_DAYS = COMPLETED_RETENTION_DAYS.solo
const PRO_DAYS = COMPLETED_RETENTION_DAYS.pro
/** Hand-counted: housekeeping's DOWNGRADE_EXPORT_GRACE_DAYS, as the warning must read it. */
const GRACE_DAYS = 30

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

async function seedWorkspace(
  id: string,
  name: string,
  slug: string,
  plan: string,
  projectId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO workspaces (id, name, slug, plan, created_at, updated_at)
     VALUES ($1, $2, $3, $4, now(), now())
     ON CONFLICT (id) DO UPDATE SET plan = EXCLUDED.plan`,
    [id, name, slug, plan],
  )
  // approvals.project_id is NOT NULL, so every workspace holding an item needs
  // a project of its own.
  await client.query(
    `INSERT INTO projects (id, workspace_id, name, plugin, status, credentials, created_at, updated_at)
     VALUES ($1, $2, $3, 'http', 'live', '{}'::jsonb, now(), now())
     ON CONFLICT (id) DO UPDATE SET workspace_id = EXCLUDED.workspace_id`,
    [projectId, id, name],
  )
}

type ApprovalFixture = {
  id: string
  status: ApprovalStatus
  /** created_at and updated_at; omit for `now()`. */
  at?: Date
  /** Override created_at alone: an item created long ago and settled later. */
  createdAt?: Date
  workspaceId?: string
  projectId?: string
}

async function seedApprovals(rows: ApprovalFixture[]): Promise<void> {
  for (const row of rows) {
    await client.query(
      `INSERT INTO approvals (id, workspace_id, project_id, plugin, status, action_name, envelope, origin, created_at, updated_at)
       VALUES ($1, $2, $3, 'http', $4, 'bu.action', '{}'::jsonb, '{}'::jsonb, COALESCE($6, $5, now()), COALESCE($5, now()))
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status,
         created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at`,
      [
        row.id,
        row.workspaceId ?? 'ws_bu',
        row.projectId ?? 'prj_live',
        row.status,
        row.at?.toISOString() ?? null,
        row.createdAt?.toISOString() ?? null,
      ],
    )
  }
}

/**
 * Wipe this file's rows. The sweep is database-wide, so a leaf that asserts on
 * its total must be the only thing in the database that can be swept.
 */
async function clearApprovals(): Promise<void> {
  await client.query(`DELETE FROM approvals WHERE id LIKE 'apr_%'`)
}

async function survivingIds(): Promise<string[]> {
  const rows = await client.query(`SELECT id FROM approvals ORDER BY id`)
  return rows.rows.map((row) => row.id)
}

async function seed(): Promise<void> {
  await seedWorkspace('ws_bu', 'Warning Co', 'ws-bu', 'solo', 'prj_live')
  // Two members, one pending invite (counts), one expired invite and one
  // already-accepted invite (neither counts): seats = 3.
  await client.query(
    `INSERT INTO users (id, name, email, created_at, updated_at)
     VALUES ('usr_bu_1', 'One', 'one@example.test', now(), now()),
            ('usr_bu_2', 'Two', 'two@example.test', now(), now())
     ON CONFLICT (id) DO NOTHING`,
  )
  await client.query(
    `INSERT INTO memberships (id, workspace_id, user_id, role, created_at)
     VALUES ('mb_bu_1', 'ws_bu', 'usr_bu_1', 'owner', now()),
            ('mb_bu_2', 'ws_bu', 'usr_bu_2', 'member', now())
     ON CONFLICT (id) DO NOTHING`,
  )
  await client.query(
    `INSERT INTO invites (id, workspace_id, email, role, token_hash, accepted_at, expires_at, created_at)
     VALUES ('inv_pending', 'ws_bu', 'pending@example.test', 'member', 'h1', NULL, now() + interval '7 days', now()),
            ('inv_expired', 'ws_bu', 'expired@example.test', 'member', 'h2', NULL, now() - interval '1 day', now()),
            ('inv_accepted', 'ws_bu', 'accepted@example.test', 'member', 'h3', now(), now() + interval '7 days', now())
     ON CONFLICT (id) DO NOTHING`,
  )
  // One live project (`prj_live`, from seedWorkspace), one paused: live_projects = 1.
  await client.query(
    `INSERT INTO projects (id, workspace_id, name, plugin, status, credentials, created_at, updated_at)
     VALUES ('prj_paused', 'ws_bu', 'Paused', 'http', 'paused', '{}'::jsonb, now(), now())
     ON CONFLICT (id) DO NOTHING`,
  )
  // Two keys workspace-wide (one on the paused project, to prove the count is
  // not per-project): api_keys = 2.
  await client.query(
    `INSERT INTO project_api_keys (id, workspace_id, project_id, name, hashed_key, prefix, created_at)
     VALUES ('key_bu_1', 'ws_bu', 'prj_live', 'one', 'hash-one', 'hitly_one', now()),
            ('key_bu_2', 'ws_bu', 'prj_paused', 'two', 'hash-two', 'hitly_two', now())
     ON CONFLICT (id) DO NOTHING`,
  )
  // Approval rows are seeded per leaf: see clearApprovals().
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
  before(async () => {
    // Decisions this month: two created now (any status counts, the gate counts
    // creation). Seeded here, not in the shared seed, so this leaf owns its own
    // count no matter what the retention leaves leave behind.
    await clearApprovals()
    await seedApprovals([
      { id: 'apr_month_1', status: 'pending' },
      { id: 'apr_month_2', status: 'decided' },
    ])
  })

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
    await clearApprovals()
    const old = ago(SOLO_DAYS + 30)
    await seedApprovals([
      // One row per closed status, all past the target plan's retention.
      { id: 'apr_old_decided', status: 'decided', at: old },
      { id: 'apr_old_cancelled', status: 'cancelled', at: old },
      { id: 'apr_old_expired', status: 'expired', at: old },
      // Created long ago but settled now: inside the retention, so it stays.
      { id: 'apr_fresh_closed', status: 'decided', createdAt: old },
      // Open past the cutoff: the warning's count must not see these, and the
      // sweep must not take them. The literal `3` below is what kills a
      // warning that counts everything past the cutoff regardless of status.
      { id: 'apr_old_pending', status: 'pending', at: old },
      { id: 'apr_old_failed_resume', status: 'failed_resume', at: old },
    ])

    // An effective date one export grace back puts the first eligible sweep at
    // `now`, which is exactly when purgeCompletedApprovals runs below: same
    // cutoff, same closed statuses, same rows.
    const effectiveAt = ago(GRACE_DAYS).toISOString()
    const { count, purgeAfter } = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_DAYS,
      effectiveAt,
    })
    // Old closed rows only: the fresh decided row is inside the retention
    // window and the two open rows are not closed at all.
    assert.equal(count, 3)
    assert.equal(new Date(purgeAfter).getTime(), new Date(effectiveAt).getTime() + GRACE_DAYS * DAY)

    const sweep = await purgeCompletedApprovals()
    assert.equal(sweep.deleted, count)

    assert.deepEqual(await survivingIds(), ['apr_fresh_closed', 'apr_old_failed_resume', 'apr_old_pending'])
  })

  it('reports the purge date one export grace after the downgrade takes effect', async () => {
    const effectiveAt = new Date('2026-12-01T00:00:00.000Z')
    const { purgeAfter } = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_DAYS,
      effectiveAt: effectiveAt.toISOString(),
    })
    assert.equal(purgeAfter, new Date(effectiveAt.getTime() + GRACE_DAYS * DAY).toISOString())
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
    await clearApprovals()
    const at = new Date()
    const cutoff = new Date(at.getTime() - SOLO_DAYS * DAY)
    await seedApprovals([
      { id: 'apr_at_cutoff', status: 'decided', at: cutoff },
      { id: 'apr_one_ms_under', status: 'decided', at: new Date(cutoff.getTime() - 1) },
      { id: 'apr_well_under', status: 'decided', at: new Date(cutoff.getTime() - DAY) },
    ])

    const counted = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_DAYS,
      effectiveAt: new Date(at.getTime() - GRACE_DAYS * DAY).toISOString(),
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

  it('leaves open items past the cutoff: not counted, not deleted', async () => {
    // A `pending` row and a `failed_resume` row are the two statuses a human
    // has not finished with (`failed_resume` already carries a decision, only
    // its resume delivery failed), and neither is in CLOSED_APPROVAL_STATUSES.
    // Aged past the cutoff on purpose: age alone must never make an open item
    // look purgeable. `apr_open_control_decided` is the same age and closed, so
    // the leaf cannot pass because the cutoff quietly swallowed everything.
    await clearApprovals()
    const old = ago(SOLO_DAYS + 30)
    await seedApprovals([
      { id: 'apr_open_control_decided', status: 'decided', at: old },
      { id: 'apr_open_pending', status: 'pending', at: old },
      { id: 'apr_open_failed_resume', status: 'failed_resume', at: old },
    ])

    const counted = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_DAYS,
      effectiveAt: ago(GRACE_DAYS).toISOString(),
    })
    assert.equal(
      counted.count,
      1,
      'closed items only — a pending and a failed_resume item past the cutoff stay the workspace to keep',
    )

    const swept = await purgeCompletedApprovals()
    assert.equal(swept.deleted, counted.count, 'what the warning offered to delete is what housekeeping deletes')

    assert.deepEqual(await survivingIds(), ['apr_open_failed_resume', 'apr_open_pending'])
  })

  it('counts and sweeps only the warned workspace', async () => {
    // The neighbour's row is deliberately old enough to fall outside ws_bu's
    // TARGET retention (so a warning that ignores workspace scoping would count
    // it) and young enough to sit inside its own plan's retention (so its own
    // sweep must never take it). There is no tenant RLS on this path in the OSS
    // edition — withTenant applies a context only when the edition supplies one
    // — so the workspace predicate is the only thing keeping these rows apart.
    await clearApprovals()
    await seedWorkspace('ws_bu_other', 'Other Co', 'ws-bu-other', 'pro', 'prj_bu_other')
    const theirs = ago(SOLO_DAYS + 5)
    assert.ok(
      theirs.getTime() > Date.now() - PRO_DAYS * DAY,
      `the neighbour fixture must stay inside pro's ${PRO_DAYS}-day retention for this pin to mean anything`,
    )
    await seedApprovals([
      { id: 'apr_mine_old', status: 'decided', at: ago(SOLO_DAYS + 30) },
      {
        id: 'apr_theirs_old',
        status: 'decided',
        at: theirs,
        workspaceId: 'ws_bu_other',
        projectId: 'prj_bu_other',
      },
    ])

    const effectiveAt = ago(GRACE_DAYS).toISOString()
    const mine = await billingUsage.closedItemsOutsideRetention('ws_bu', {
      retentionDays: SOLO_DAYS,
      effectiveAt,
    })
    assert.equal(mine.count, 1, "the other workspace's closed item is not ours to warn about")

    // The same row IS countable for its own workspace: the exclusion above is
    // workspace scoping, not a property of the row.
    const theirsCount = await billingUsage.closedItemsOutsideRetention('ws_bu_other', {
      retentionDays: SOLO_DAYS,
      effectiveAt,
    })
    assert.equal(theirsCount.count, 1, 'the neighbour row is a real closed item past the cutoff')

    const swept = await purgeCompletedApprovals()
    assert.equal(swept.deleted, 1, 'housekeeping sweeps only the warned workspace')
    // Attribution, not just a total: the one deletion belongs to ws_bu's plan
    // and the pro workspace contributes nothing.
    assert.deepEqual(swept.byPlan, { solo: 1 })

    assert.deepEqual(await survivingIds(), ['apr_theirs_old'], 'the neighbour keeps its own closed item')
  })
})
