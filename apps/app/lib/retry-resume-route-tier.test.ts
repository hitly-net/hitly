/**
 * REST-path proof for the tier gates (hitly-net/hitly-cloud#45): the retry
 * of a closed item past the plan's retention window is NEW use, `retryResume`
 * refuses it with the stable tier code (lib/tier-enforcement.live.test.ts
 * pins that at the library level), and THIS route must hand that refusal to
 * the API caller intact — 402 + `tier_limit_reached`, not a flattened 500.
 *
 * Imports the real route module and mocks only the edges (tenant, rbac,
 * approvals), so dropping the `code`/`status` pass-through in route.ts fails
 * here even though every layer below still behaves.
 */
import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'
import { NextResponse } from 'next/server'

const state: {
  approval: { id: string; projectId: string; workspaceId: string } | null
  canDecide: boolean
  retryResult: unknown
  retryCalls: Array<{ approvalId: string; workspaceId?: string }>
} = {
  approval: { id: 'apr_1', projectId: 'prj_1', workspaceId: 'ws_rr' },
  canDecide: true,
  retryResult: null,
  retryCalls: [],
}

beforeEach(() => {
  state.approval = { id: 'apr_1', projectId: 'prj_1', workspaceId: 'ws_rr' }
  state.canDecide = true
  state.retryResult = null
  state.retryCalls = []
})

// The route reads the row itself before delegating; the stub answers that one
// query and nothing else.
mock.module(new URL('./tenant.ts', import.meta.url).href, {
  namedExports: {
    requireDb: () => ({
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (state.approval ? [state.approval] : []) }),
        }),
      }),
    }),
  },
})

mock.module(new URL('./api-session.ts', import.meta.url).href, {
  namedExports: {
    withApiTenant: async (fn: (ctx: unknown) => Promise<NextResponse>) =>
      fn({ workspace: { id: 'ws_rr' }, session: { user: { id: 'usr_rr' } }, role: 'admin' }),
  },
})

mock.module(new URL('./rbac.ts', import.meta.url).href, {
  namedExports: {
    getProjectAccess: async () => ({ project: { id: 'prj_1' } }),
    canDecide: () => state.canDecide,
  },
})

mock.module(new URL('./approvals.ts', import.meta.url).href, {
  namedExports: {
    retryResume: async (args: { approvalId: string; workspaceId?: string }) => {
      state.retryCalls.push(args)
      return state.retryResult
    },
  },
})

let POST: typeof import('../app/api/v1/approvals/[id]/retry-resume/route').POST

before(async () => {
  // Imported after the mocks above so the route picks up the stubbed edges.
  POST = (await import('../app/api/v1/approvals/[id]/retry-resume/route')).POST
})

const call = () => POST(new Request('http://localhost:3001/api/v1/approvals/apr_1/retry-resume'), {
  params: Promise.resolve({ id: 'apr_1' }),
})

describe('POST /api/v1/approvals/[id]/retry-resume keeps the tier refusal (REST)', () => {
  it('an over-retention retry reaches the caller as 402 + tier_limit_reached', async () => {
    // Exactly what retryResume returns when gateRetentionBound refuses (its
    // message names the limit and the usage).
    state.retryResult = {
      error: 'This item is older than the 10 days this plan keeps closed items for.',
      code: 'tier_limit_reached',
      status: 402,
    }
    const response = await call()
    assert.equal(response.status, 402, 'the 402 must survive the route, never a 500')
    assert.deepEqual(await response.json(), {
      error: 'This item is older than the 10 days this plan keeps closed items for.',
      code: 'tier_limit_reached',
    })
    assert.deepEqual(state.retryCalls, [{ approvalId: 'apr_1', workspaceId: 'ws_rr' }])
  })

  it('a non-tier refusal keeps its own status and code', async () => {
    state.retryResult = { error: 'Approval is not in failed_resume', status: 409 }
    const response = await call()
    assert.equal(response.status, 409)
    const body = (await response.json()) as Record<string, unknown>
    assert.equal(body.error, 'Approval is not in failed_resume')
    assert.equal('code' in body, false, 'only the tier refusal carries the stable tier code here')
  })

  it('an unknown status would be a 500, so the gate must set one (402 is what it sets)', async () => {
    state.retryResult = { error: 'boom' }
    const response = await call()
    assert.equal(response.status, 500)
  })

  it('a successful retry passes the resume result through', async () => {
    state.retryResult = {
      approval: { id: 'apr_1' },
      status: 'decided',
      resumeError: null,
      resumeResponse: { ok: true },
    }
    const response = await call()
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      id: 'apr_1',
      status: 'decided',
      resumeError: null,
      resumeResponse: { ok: true },
    })
  })

  it('reads stay allowed: a missing item is 404 and a non-decider is 403, without reaching the gate', async () => {
    state.approval = null
    assert.equal((await call()).status, 404)
    assert.deepEqual(state.retryCalls, [])

    state.approval = { id: 'apr_1', projectId: 'prj_1', workspaceId: 'ws_rr' }
    state.canDecide = false
    assert.equal((await call()).status, 403)
    assert.deepEqual(state.retryCalls, [], 'a caller who cannot decide must not trigger a resume')
  })
})
