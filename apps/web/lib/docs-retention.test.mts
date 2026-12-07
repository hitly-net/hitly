import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

await import('./test/preload.mjs')

const { PRICING_LIMITS, PRICING_TIERS, TIER_LIMIT_SEED, retentionDisplayFor } = await import(
  '@hitly/core'
)

// Issue #266: completed-item retention must have one source of truth. The
// docs pages used to publish "team 365" for completed items (the *audit*
// figure), which contradicted the pricing page's Team 90. These tests derive
// every published figure from @hitly/core so docs and pricing cannot drift.
// (The legal privacy/DPA tables are pinned separately in legal.test.mts.)

const contentRoot = fileURLToPath(new URL('../content', import.meta.url))
const read = (...parts: string[]): string => readFileSync(join(contentRoot, ...parts), 'utf8')

/** Public pages that state completed-item retention for Cloud plans. */
const RETENTION_DOCS = [join('docs', 'inbox.mdx'), join('docs', 'self-host.mdx')] as const

function cloudNumber(value: number | null, name: string): number {
  assert.notEqual(value, null, `${name} must be a defined number on Cloud plans`)
  return value as number
}

const completed = TIER_LIMIT_SEED.completed_retention_days
const audit = TIER_LIMIT_SEED.audit_retention_days

const CLOUD_COMPLETED =
  `Cloud plans: solo ${cloudNumber(completed.solo, 'completed.solo')} days, ` +
  `pro ${cloudNumber(completed.pro, 'completed.pro')}, ` +
  `team ${cloudNumber(completed.team, 'completed.team')}, ` +
  `enterprise ${cloudNumber(completed.enterprise, 'completed.enterprise')}`

const AUDIT_LINE =
  `solo ${cloudNumber(audit.solo, 'audit.solo')} days, ` +
  `pro and team ${cloudNumber(audit.pro, 'audit.pro')}, ` +
  `enterprise ${cloudNumber(audit.enterprise, 'audit.enterprise')} (seven years)`

test('completed-item retention in the docs equals @hitly/core (#266)', () => {
  for (const file of RETENTION_DOCS) {
    const text = read(file)
    assert.ok(
      text.includes(CLOUD_COMPLETED),
      `${file}: completed-item retention must read exactly "${CLOUD_COMPLETED}" ` +
        '(figures come from PRICING_LIMITS / TIER_LIMIT_SEED, not from memory)',
    )
  }
})

test('docs never reuse the audit figure for completed items (#266)', () => {
  // The Team contradiction was "Cloud plans: ... team 365" — 365 is the
  // *audit* figure. The audit sentence is phrased "pro and team 365" without
  // the "Cloud plans:" prefix, so this guard stays specific to completed items.
  assert.notEqual(
    completed.team,
    audit.team,
    'if completed and audit retention ever converge, this guard is obsolete — delete it',
  )
  // The completed-items list ends at ")" or "." before the audit sentence
  // starts, so the guard stops at either boundary.
  const regression = new RegExp(`Cloud plans:[^).]*team ${audit.team}\\b`)
  for (const file of RETENTION_DOCS) {
    assert.doesNotMatch(read(file), regression, `${file}: completed items must not cite audit retention`)
  }
})

test('audit retention in the docs equals @hitly/core (#266)', () => {
  assert.equal(audit.pro, audit.team, 'docs merge Pro and Team into one figure; split the wording if they diverge')
  for (const file of RETENTION_DOCS) {
    assert.ok(
      read(file).includes(AUDIT_LINE),
      `${file}: audit retention must read exactly "Audit event retention is separate: ${AUDIT_LINE}" ` +
        'so the pricing page\'s Enterprise "up to 7 years" is clearly the audit figure, not completed items',
    )
  }
})

test('self-hosted completed-item retention is forever in docs and core (#266)', () => {
  assert.equal(completed['self-hosted'], null, 'core changed self-hosted retention; update the docs')
  assert.match(read(join('docs', 'inbox.mdx')), /Self-hosted keeps them forever/)
  assert.match(read(join('docs', 'self-host.mdx')), /Self-hosted workspaces keep completed items forever/)
})

test('the pricing page 7-year claim is audit retention, not completed items (#266)', () => {
  // Pricing renders retentionDisplayFor(enterprise) = "Custom, up to 7 years".
  // That is only truthful because it describes audit retention (2,555 days);
  // completed enterprise items live 1,000 days. Pin the relationship so the
  // pages can never tell two different stories about the same number.
  const enterprise = PRICING_TIERS.find((tier) => tier.id === 'enterprise')
  assert.ok(enterprise, 'enterprise pricing tier exists')
  assert.match(retentionDisplayFor(enterprise), /7 years/)
  assert.equal(audit.enterprise, 7 * 365, 'docs phrase the audit figure as seven years')
  const completedEnterprise = cloudNumber(completed.enterprise, 'completed.enterprise')
  assert.ok(
    completedEnterprise < audit.enterprise,
    'completed items must live no longer than audit events, or the docs wording is wrong',
  )
  assert.equal(PRICING_LIMITS.enterprise.retentionDays, completedEnterprise)
})
