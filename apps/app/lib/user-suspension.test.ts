/**
 * Unit tests for the suspension core's pure rules: the policy reason codes
 * and the audit action list. The DB behaviour (flag + session revocation +
 * audit atomicity, idempotency) is covered live in user-suspension.live.test.ts.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  SUSPENSION_REASON_CODES,
  USER_OPS_AUDIT_ACTIONS,
  isSuspensionReasonCode,
  suspendUserById,
  unsuspendUserById,
} from './user-suspension'

describe('suspension reason codes', () => {
  it('accepts exactly the policy codes', () => {
    for (const code of SUSPENSION_REASON_CODES) {
      assert.equal(isSuspensionReasonCode(code), true, code)
    }
    assert.deepEqual([...SUSPENSION_REASON_CODES], ['child_safety', 'tos_violation', 'abuse', 'legal', 'support_other'])
  })

  it('rejects anything else', () => {
    for (const value of ['CHILD_SAFETY', '', 'because', '   ', 'support-other', null, undefined, 42, {}]) {
      assert.equal(isSuspensionReasonCode(value), false, String(value))
    }
  })
})

describe('ops audit actions', () => {
  it('are the three user actions the Cloud audit writer must accept', () => {
    assert.deepEqual([...USER_OPS_AUDIT_ACTIONS], ['user.suspend', 'user.unsuspend', 'user.delete'])
  })
})

/**
 * A malformed request must be refused before ANY database touch: with no
 * DATABASE_URL-resolved database and no deps, an invalid reason still answers
 * invalid_reason rather than throwing or reaching Postgres.
 */
describe('ops guards run before the database', () => {
  const unreachable = () => {
    throw new Error('the database must not be touched')
  }

  it('suspend refuses a bad reason code without touching the database', async () => {
    const result = await suspendUserById('actor', 'target', 'nope', {
      database: { select: unreachable } as never,
      // Cast: this case proves the runtime refusal when audit is omitted.
      audit: undefined,
    } as never)
    assert.deepEqual(result, { ok: false, error: 'invalid_reason' })
  })

  it('unsuspend refuses a bad reason code without touching the database', async () => {
    const result = await unsuspendUserById('actor', 'target', 7, {
      database: { select: unreachable } as never,
      audit: undefined,
    } as never)
    assert.deepEqual(result, { ok: false, error: 'invalid_reason' })
  })

  it('an actor cannot suspend or unsuspend their own account', async () => {
    for (const op of [suspendUserById, unsuspendUserById]) {
      const result = await op('same-user', 'same-user', 'child_safety', {
        database: { select: unreachable } as never,
        audit: undefined,
      } as never)
      assert.deepEqual(result, { ok: false, error: 'self_action' })
    }
  })

  it('refuses at runtime when the audit writer is omitted (cast past the required type)', async () => {
    for (const op of [suspendUserById, unsuspendUserById]) {
      const result = await op('actor', 'target', 'child_safety', {
        database: { select: unreachable } as never,
      } as never)
      assert.deepEqual(result, { ok: false, error: 'failed' })
    }
  })
})
