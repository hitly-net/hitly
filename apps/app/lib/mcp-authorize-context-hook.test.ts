/**
 * Hook-level tests for createHttpProjectForConsent (hitly#374 / M1).
 * Leaf helpers are covered in mcp-authorize-context.test.ts; these exercise
 * the factory against mocked workspace / tenant / insertNewProject so a
 * missing admin check or plugin force would fail the suite.
 */

import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test'

const state = {
  memberships: [] as Array<{ id: string; name: string; role: string }>,
  insertCalls: [] as Array<{ userId: string; name: string; description: string; plugin: string }>,
  insertFailure: null as Error | null,
}

beforeEach(() => {
  state.memberships = [{ id: 'ws_1', name: 'Acme', role: 'owner' }]
  state.insertCalls = []
  state.insertFailure = null
})

mock.module(new URL('./workspace.ts', import.meta.url).href, {
  namedExports: {
    listUserWorkspaces: async () => state.memberships,
  },
})

mock.module(new URL('./tenant.ts', import.meta.url).href, {
  namedExports: {
    requireDb: () => ({
      execute: async () => [],
    }),
    withTenant: async (_workspaceId: string, fn: () => Promise<unknown>) => fn(),
  },
})

mock.module(new URL('./project-create.ts', import.meta.url).href, {
  namedExports: {
    insertNewProject: async (args: {
      userId: string
      name: string
      description: string
      plugin: string
    }) => {
      state.insertCalls.push(args)
      if (state.insertFailure) throw state.insertFailure
      // Prove the hook forced HTTP even if a future caller tried to pass mastra:
      // the mock records whatever plugin the hook supplied.
      return 'pr_hook_1'
    },
  },
})

let createHttpProjectForConsent: typeof import('./mcp-authorize-context').createHttpProjectForConsent
let clearConsentCreateMemo: typeof import('./mcp-authorize-context').clearConsentCreateMemo
let MCP_CONSENT_CREATE_PLUGIN: typeof import('./mcp-authorize-context').MCP_CONSENT_CREATE_PLUGIN

before(async () => {
  const mod = await import('./mcp-authorize-context')
  createHttpProjectForConsent = mod.createHttpProjectForConsent
  clearConsentCreateMemo = mod.clearConsentCreateMemo
  MCP_CONSENT_CREATE_PLUGIN = mod.MCP_CONSENT_CREATE_PLUGIN
})

afterEach(() => clearConsentCreateMemo())

describe('createHttpProjectForConsent (hook)', () => {
  it('refuses a non-admin member without calling insertNewProject', async () => {
    state.memberships = [{ id: 'ws_1', name: 'Acme', role: 'member' }]
    const hook = createHttpProjectForConsent()
    const result = await hook({
      userId: 'us_member',
      workspaceId: 'ws_1',
      name: 'Should Not Exist',
      idempotencyKey: 'nonce_member',
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.reason, 'forbidden')
    assert.match(result.message, /Only workspace admins/)
    assert.equal(state.insertCalls.length, 0, 'mutant without admin check would insert')
  })

  it('forces plugin to HTTP even when the caller context would prefer mastra', async () => {
    assert.equal(MCP_CONSENT_CREATE_PLUGIN, 'http')
    const hook = createHttpProjectForConsent()
    const result = await hook({
      userId: 'us_owner',
      workspaceId: 'ws_1',
      name: 'From Consent',
      // Hook API has no plugin arg; insert must still receive HTTP, never mastra.
      idempotencyKey: 'nonce_http',
    })
    assert.equal(result.ok, true)
    assert.equal(state.insertCalls.length, 1)
    assert.equal(state.insertCalls[0]?.plugin, 'http')
    assert.notEqual(state.insertCalls[0]?.plugin, 'mastra')
  })

  it('returns the generic message for unknown errors, not the raw detail', async () => {
    state.insertFailure = new Error('relation "projects" does not exist — internal detail')
    const hook = createHttpProjectForConsent()
    const result = await hook({
      userId: 'us_owner',
      workspaceId: 'ws_1',
      name: 'Boom',
      idempotencyKey: 'nonce_err',
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.reason, 'unavailable')
    assert.equal(result.message, 'Could not create the project, please try again')
    assert.doesNotMatch(result.message, /relation|projects|internal detail/i)
  })
})
