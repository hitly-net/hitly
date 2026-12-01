/**
 * The self-hosted plan is the only unlimited plan (hitly-net/hitly#233).
 *
 * `isUnlimitedPlan` is what the tier read helpers use — together with the
 * OSS edition id — to short-circuit to allowed/unlimited without ever
 * reading the tier tables. Pin the membership exactly: self-hosted only;
 * every Cloud plan and every garbage string stays on the fail-closed path.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CLOUD_PLANS, UNLIMITED_PLANS, isUnlimitedPlan } from './index.ts'

test('UNLIMITED_PLANS is exactly the self-hosted plan', () => {
  assert.deepEqual([...UNLIMITED_PLANS], ['self-hosted'])
})

test('isUnlimitedPlan: true only for self-hosted', () => {
  assert.equal(isUnlimitedPlan('self-hosted'), true)
})

test('isUnlimitedPlan: false for every cloud plan', () => {
  for (const plan of CLOUD_PLANS) {
    assert.equal(isUnlimitedPlan(plan), false, plan)
  }
})

test('isUnlimitedPlan: false for unknown / empty / near-miss strings', () => {
  for (const plan of ['', 'Solo', 'SELF-HOSTED', 'self_hosted', 'self-host ', 'enterprise+', 'free']) {
    assert.equal(isUnlimitedPlan(plan), false, JSON.stringify(plan))
  }
})
