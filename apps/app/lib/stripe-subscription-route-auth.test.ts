/**
 * Who may move the plan, and what that costs (hitly-net/hitly-cloud#45).
 *
 * The billing route hands the Cloud overlay a snapshot of live workspace usage
 * so it can warn about a downgrade that would exceed the target plan. That read
 * runs per plan-change POST, so two things have to hold and neither is visible
 * from the Cloud side:
 *  1. a caller who is not a workspace admin gets 403 BEFORE anything is read —
 *     a member must not be able to make the app count their workspace's seats,
 *     decisions, projects and keys just by posting a plan change, let alone
 *     schedule one;
 *  2. an admin's POST still does attach the snapshot, and a plain GET still
 *     does not — otherwise (1) could be satisfied by simply never reading.
 *
 * Imports the real route and mocks only the edges, so the ordering itself
 * (auth check before usage read) is what is under test.
 */
import assert from 'node:assert/strict'
import { before, beforeEach, describe, it, mock } from 'node:test'
import { NextResponse } from 'next/server'
import { WORKSPACE_ROLES, isWorkspaceAdmin } from '@hitly/core'

type SessionResult =
  | { ok: false; error: NextResponse }
  | {
      ok: true
      session: { user: { id: string } }
      workspaces: unknown[]
      workspace: { id: string } | null
      role: string | null
    }

const state: {
  sessionResult: SessionResult
  usageSnapshot: unknown
  usageCalls: string[]
  recordCalls: string[]
  cloudCalls: Array<{ method: 'GET' | 'POST'; ctx: Record<string, unknown> }>
} = {
  sessionResult: { ok: false, error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) },
  usageSnapshot: undefined,
  usageCalls: [],
  recordCalls: [],
  cloudCalls: [],
}

const REFUSALS = {
  signedOut: { ok: false, error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) } as SessionResult,
  asRole: (role: string) =>
    ({
      ok: true,
      session: { user: { id: 'usr_billing' } },
      workspaces: [{ id: 'ws_billing' }],
      workspace: { id: 'ws_billing' },
      role,
    }) as SessionResult,
  noWorkspace: {
    ok: true,
    session: { user: { id: 'usr_billing' } },
    workspaces: [],
    workspace: null,
    role: null,
  } as SessionResult,
}

beforeEach(() => {
  state.sessionResult = REFUSALS.signedOut
  state.usageSnapshot = undefined
  state.usageCalls = []
  state.recordCalls = []
  state.cloudCalls = []
})

mock.module(new URL('./api-session.ts', import.meta.url).href, {
  namedExports: {
    requireApiWorkspace: async () => state.sessionResult,
  },
})

mock.module(new URL('./context.ts', import.meta.url).href, {
  namedExports: {
    getWorkspaceRecord: async (workspaceId: string) => {
      state.recordCalls.push(workspaceId)
      return { stripeCustomerId: 'cus_billing', stripeSubscriptionId: 'sub_billing' }
    },
  },
})

mock.module(new URL('./billing-usage.ts', import.meta.url).href, {
  namedExports: {
    downgradeUsageSnapshot: async (workspaceId: string) => {
      state.usageCalls.push(workspaceId)
      return state.usageSnapshot
    },
  },
})

mock.module('@hitly/cloud/stripe/subscription', {
  namedExports: {
    GET: async (_request: Request, ctx: Record<string, unknown>) => {
      state.cloudCalls.push({ method: 'GET', ctx })
      return NextResponse.json({ ok: true })
    },
    POST: async (_request: Request, ctx: Record<string, unknown>) => {
      state.cloudCalls.push({ method: 'POST', ctx })
      return NextResponse.json({ ok: true })
    },
  },
})

let GET: typeof import('../app/api/stripe/subscription/route').GET
let POST: typeof import('../app/api/stripe/subscription/route').POST

before(async () => {
  // Imported after the mocks above so the route picks up the stubbed edges.
  ;({ GET, POST } = await import('../app/api/stripe/subscription/route'))
})

const post = () =>
  POST(
    new Request('http://localhost:3001/api/stripe/subscription', {
      method: 'POST',
      body: JSON.stringify({ plan: 'solo', preview: true }),
    }),
  )

const get = () => GET(new Request('http://localhost:3001/api/stripe/subscription'))

describe('POST /api/stripe/subscription authorises before it reads usage', () => {
  it('a non-admin gets 403 and the workspace usage is never read', async () => {
    state.sessionResult = REFUSALS.asRole('member')
    const response = await post()

    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'Forbidden' })
    assert.deepEqual(state.usageCalls, [], 'a member must not be able to trigger the usage counts')
    assert.deepEqual(state.recordCalls, [], 'not even the billing row is looked up')
    assert.deepEqual(state.cloudCalls, [], 'and the plan change never reaches the billing handler')
  })

  it('a signed-out caller gets 401 with the same nothing-read guarantee', async () => {
    state.sessionResult = REFUSALS.signedOut
    assert.equal((await post()).status, 401)
    assert.deepEqual(state.usageCalls, [])
    assert.deepEqual(state.cloudCalls, [])
  })

  it('a caller with no workspace gets 400, still without reading usage', async () => {
    state.sessionResult = REFUSALS.noWorkspace
    const response = await post()
    assert.equal(response.status, 400)
    assert.deepEqual(state.usageCalls, [])
    assert.deepEqual(state.cloudCalls, [])
  })

  it('an owner may change the plan, and the usage snapshot rides along', async () => {
    // The other half: the refusals above must come from the auth check, not
    // from a route that simply stopped reading for everyone.
    state.sessionResult = REFUSALS.asRole('owner')
    state.usageSnapshot = { usage: { seats: 3, decisionsPerMonth: 1, liveProjects: 1, apiKeys: 0 } }

    const response = await post()
    assert.equal(response.status, 200)
    assert.deepEqual(state.usageCalls, ['ws_billing'])
    assert.deepEqual(state.recordCalls, ['ws_billing'])

    const [call] = state.cloudCalls
    assert.equal(call?.method, 'POST')
    assert.equal(call?.ctx.workspaceId, 'ws_billing')
    assert.equal(call?.ctx.stripeCustomerId, 'cus_billing')
    assert.deepEqual(
      call?.ctx.billingUsage,
      { usage: { seats: 3, decisionsPerMonth: 1, liveProjects: 1, apiKeys: 0 } },
      'the overlay only warns when the route handed it the numbers',
    )
  })

  it('every workspace role is allowed or refused by the admin rule, and usage follows it', async () => {
    // Driven off the real role list rather than a hand-picked pair, so adding a
    // role to core cannot quietly make the usage counts readable.
    for (const role of WORKSPACE_ROLES) {
      const admin = isWorkspaceAdmin(role)
      state.sessionResult = REFUSALS.asRole(role)
      state.usageCalls = []
      state.cloudCalls = []
      assert.equal(
        (await post()).status,
        admin ? 200 : 403,
        `${admin ? 'admin' : 'non-admin'} role ${role} must be ${admin ? 'allowed' : 'refused'}`,
      )
      assert.deepEqual(state.usageCalls, admin ? ['ws_billing'] : [], `${role} must not read usage`)
    }
  })

  it('GET reads billing state without any usage counts at all', async () => {
    state.sessionResult = REFUSALS.asRole('owner')
    state.usageSnapshot = { usage: { seats: 9, decisionsPerMonth: 9, liveProjects: 9, apiKeys: 9 } }

    assert.equal((await get()).status, 200)
    assert.deepEqual(state.usageCalls, [], 'the billing page loads on every sign-in; it must not count')
    const [call] = state.cloudCalls
    assert.equal(call?.method, 'GET')
    assert.equal('billingUsage' in call!.ctx, false, 'GET context carries no snapshot to warn with')

    state.sessionResult = REFUSALS.asRole('member')
    assert.equal((await get()).status, 403)
  })
})
