/**
 * Leaf tests for MCP consent create helpers (hitly#374 review).
 * Run with: yarn workspace @hitly/app test lib/mcp-authorize-context.test.ts
 */

import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  MCP_CONSENT_CREATE_PLUGIN,
  clearConsentCreateMemo,
  consentCreateAdminAllowed,
  mapConsentCreateError,
} from './mcp-authorize-context'
import { TierLimitError } from './tier-enforcement'
import { VerifiedEmailRequiredError } from './verified-gate'

afterEach(() => clearConsentCreateMemo())

describe('consentCreateAdminAllowed', () => {
  it('allows workspace owner and admin only', () => {
    assert.equal(consentCreateAdminAllowed({ role: 'owner' }), true)
    assert.equal(consentCreateAdminAllowed({ role: 'admin' }), true)
    assert.equal(consentCreateAdminAllowed({ role: 'member' }), false)
    assert.equal(consentCreateAdminAllowed(undefined), false)
  })
})

describe('MCP_CONSENT_CREATE_PLUGIN', () => {
  it('forces the HTTP plugin on consent creates', () => {
    assert.equal(MCP_CONSENT_CREATE_PLUGIN, 'http')
  })
})

describe('mapConsentCreateError', () => {
  it('maps known validation messages', () => {
    const named = mapConsentCreateError(new Error('Name is required'))
    assert.equal(named.result.ok, false)
    if (named.result.ok) return
    assert.equal(named.result.reason, 'validation')
    assert.equal(named.result.message, 'Name is required')
  })

  it('maps tier and email-gate refusals', () => {
    const tier = mapConsentCreateError(
      new TierLimitError({
        code: 'tier_limit_reached',
        limitKey: 'live_projects',
        message: 'Live project limit reached (2 of 2).',
        limit: 2,
        usage: 2,
      }),
    )
    assert.equal(tier.result.ok, false)
    if (tier.result.ok) return
    assert.equal(tier.result.reason, 'limit_reached')

    const gate = mapConsentCreateError(new VerifiedEmailRequiredError())
    assert.equal(gate.result.ok, false)
    if (gate.result.ok) return
    assert.equal(gate.result.reason, 'forbidden')
    assert.match(gate.result.message, /Verify your email/)
  })

  it('maps unknown errors to a generic message and keeps detail for logs only', () => {
    const mapped = mapConsentCreateError(new Error('relation "projects" does not exist'))
    assert.equal(mapped.result.ok, false)
    if (mapped.result.ok) return
    assert.equal(mapped.result.reason, 'unavailable')
    assert.equal(mapped.result.message, 'Could not create the project, please try again')
    assert.match(mapped.logDetail, /relation "projects"/)
    assert.doesNotMatch(mapped.result.message, /relation/)
  })
})
