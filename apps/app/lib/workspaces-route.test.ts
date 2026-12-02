import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextResponse } from 'next/server'
import {
  handleWorkspacesGet,
  handleWorkspaceCurrentPost,
  type WorkspacesRouteDeps,
  type WorkspacesSessionCheck,
} from './workspaces-route'
import {
  compareWorkspaceMemberships,
  pickCurrentWorkspace,
  type WorkspaceMembership,
} from './workspace-selection'

/**
 * `GET /api/v1/workspaces` and `POST /api/v1/workspaces/current` (issue #250),
 * unit-tested against injected dependencies so the statuses and the documented
 * response shapes are pinned without a session or a database (pattern:
 * lib/registered-callbacks-route.test.ts).
 *
 * These endpoints are what the mobile workspace picker is built on. They did
 * not exist, so the picker rendered nothing, the app never sent a workspace
 * header, and every request fell through to an arbitrary membership — which is
 * how a reviewer who owned a team workspace kept landing in an empty personal
 * space. The tests below are the regression fence for exactly that:
 *
 *  - a user with no memberships gets `200 { workspaces: [], currentId: null }`,
 *    never the tenant `404` they would get inside `withApiTenant`;
 *  - the list is ordered most usable first and carries only documented fields;
 *  - an explicit selection wins only when the user is a member of it;
 *  - switching re-checks membership and records recency.
 */

function row(overrides: Partial<WorkspaceMembership> & { id: string }): WorkspaceMembership {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    slug: overrides.slug ?? overrides.id,
    plan: overrides.plan ?? 'self-hosted',
    role: overrides.role ?? 'member',
    lastUsedAt: overrides.lastUsedAt ?? null,
    createdAt: overrides.createdAt ?? new Date('2026-01-01T00:00:00.000Z'),
  }
}

const SESSION: WorkspacesSessionCheck = { ok: true, session: { user: { id: 'usr_1' } } }

function deps(
  overrides: Partial<WorkspacesRouteDeps> & { memberships?: WorkspaceMembership[] } = {},
): WorkspacesRouteDeps & { calls: { cookies: string[]; touched: string[] } } {
  const calls = { cookies: [] as string[], touched: [] as string[] }
  return {
    calls,
    requireSession: async () => overrides.requireSession ? await overrides.requireSession() : SESSION,
    listMemberships: async () => overrides.memberships ?? [],
    requestedWorkspaceId: async () => overrides.requestedWorkspaceId
      ? await overrides.requestedWorkspaceId()
      : null,
    setWorkspaceCookie: async (workspaceId: string) => {
      calls.cookies.push(workspaceId)
    },
    touchUsed: async (_userId: string, workspaceId: string) => {
      calls.touched.push(workspaceId)
    },
  }
}

async function json(response: NextResponse): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>
}

describe('GET /api/v1/workspaces', () => {
  it('lists memberships ordered most usable first, with only the documented fields', async () => {
    const depsWith = deps({
      memberships: [
        row({ id: 'ws_personal', name: 'Derek’s Space', role: 'member' }),
        row({ id: 'ws_acme', name: 'Acme', slug: 'acme', plan: 'cloud', role: 'owner' }),
        row({ id: 'ws_other', name: 'Other', role: 'admin' }),
      ],
    })

    const response = await handleWorkspacesGet(depsWith)
    assert.equal(response.status, 200)
    const body = await json(response)
    assert.deepEqual(Object.keys(body).sort(), ['currentId', 'workspaces'])
    const list = body.workspaces as Array<Record<string, unknown>>
    assert.deepEqual(list.map((w) => w.id), ['ws_acme', 'ws_other', 'ws_personal'],
      'owner/admin first so the default is a workspace the reviewer can act in')
    assert.deepEqual(list[0], {
      id: 'ws_acme',
      name: 'Acme',
      slug: 'acme',
      plan: 'cloud',
      role: 'owner',
    })
    assert.equal(body.currentId, 'ws_acme')
  })

  it('answers an explicit selection the user belongs to', async () => {
    const depsWith = deps({
      memberships: [
        row({ id: 'ws_acme', role: 'owner' }),
        row({ id: 'ws_personal', role: 'member' }),
      ],
      requestedWorkspaceId: async () => 'ws_personal',
    })

    const body = await json(await handleWorkspacesGet(depsWith))
    assert.equal(body.currentId, 'ws_personal', 'the header/cookie pick survives the fallback')
  })

  it('ignores a selection the user is not a member of', async () => {
    const depsWith = deps({
      memberships: [row({ id: 'ws_acme', role: 'owner' })],
      requestedWorkspaceId: async () => 'ws_someone_elses',
    })

    const body = await json(await handleWorkspacesGet(depsWith))
    assert.equal(body.currentId, 'ws_acme')
  })

  it('treats a blank selection as no selection', async () => {
    const depsWith = deps({
      memberships: [row({ id: 'ws_acme', role: 'owner' })],
      requestedWorkspaceId: async () => '   ',
    })

    const body = await json(await handleWorkspacesGet(depsWith))
    assert.equal(body.currentId, 'ws_acme')
  })

  it('returns an empty list, not a 404, for a user with no memberships', async () => {
    const response = await handleWorkspacesGet(deps({ memberships: [] }))
    assert.equal(response.status, 200, 'no workspace is a sign-in state, not a missing resource')
    assert.deepEqual(await json(response), { workspaces: [], currentId: null })
  })

  it('passes the session refusal straight through without touching the database', async () => {
    let listed = false
    const depsWith = deps({
      requireSession: async () => ({
        ok: false,
        error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
      }),
    })
    depsWith.listMemberships = async () => {
      listed = true
      return []
    }

    const response = await handleWorkspacesGet(depsWith)
    assert.equal(response.status, 401)
    assert.equal(listed, false)
  })
})

describe('POST /api/v1/workspaces/current', () => {
  it('accepts a workspace the user belongs to, mirrors the cookie, records recency', async () => {
    const depsWith = deps({
      memberships: [row({ id: 'ws_acme', role: 'owner' }), row({ id: 'ws_personal' })],
    })

    const response = await handleWorkspaceCurrentPost({ workspaceId: 'ws_personal' }, depsWith)
    assert.equal(response.status, 200)
    assert.deepEqual(await json(response), { currentId: 'ws_personal' })
    assert.deepEqual(depsWith.calls.cookies, ['ws_personal'], 'web and mobile agree on the pick')
    assert.deepEqual(depsWith.calls.touched, ['ws_personal'])
  })

  it('refuses a workspace the user is not a member of, without switching anything', async () => {
    const depsWith = deps({ memberships: [row({ id: 'ws_acme', role: 'owner' })] })

    const response = await handleWorkspaceCurrentPost({ workspaceId: 'ws_other' }, depsWith)
    assert.equal(response.status, 403)
    assert.deepEqual(await json(response), { error: 'Not a member of that workspace' })
    assert.deepEqual(depsWith.calls.cookies, [])
    assert.deepEqual(depsWith.calls.touched, [])
  })

  it('refuses a missing or blank workspace id', async () => {
    const depsWith = deps({ memberships: [row({ id: 'ws_acme', role: 'owner' })] })

    for (const body of [{}, { workspaceId: '' }, { workspaceId: '   ' }, { workspaceId: 42 }]) {
      const response = await handleWorkspaceCurrentPost(body, depsWith)
      assert.equal(response.status, 400, `${JSON.stringify(body)} must be refused`)
    }
    assert.deepEqual(depsWith.calls.cookies, [])
  })

  it('trims the id before checking membership', async () => {
    const depsWith = deps({ memberships: [row({ id: 'ws_acme', role: 'owner' })] })

    const response = await handleWorkspaceCurrentPost({ workspaceId: '  ws_acme  ' }, depsWith)
    assert.equal(response.status, 200)
    assert.deepEqual(await json(response), { currentId: 'ws_acme' })
  })

  it('still switches when recording recency fails', async () => {
    const depsWith = deps({ memberships: [row({ id: 'ws_acme', role: 'owner' })] })
    depsWith.touchUsed = async () => {
      throw new Error('database unavailable')
    }

    const response = await handleWorkspaceCurrentPost({ workspaceId: 'ws_acme' }, depsWith)
    assert.equal(response.status, 200, 'recency only tunes the fallback; it never blocks a switch')
    assert.deepEqual(await json(response), { currentId: 'ws_acme' })
    assert.deepEqual(depsWith.calls.cookies, ['ws_acme'])
  })

  it('passes the session refusal straight through', async () => {
    const depsWith = deps({
      memberships: [row({ id: 'ws_acme', role: 'owner' })],
      requireSession: async () => ({
        ok: false,
        error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
      }),
    })

    const response = await handleWorkspaceCurrentPost({ workspaceId: 'ws_acme' }, depsWith)
    assert.equal(response.status, 401)
    assert.deepEqual(depsWith.calls.cookies, [])
  })
})

describe('workspace fallback order (the pick behind currentId)', () => {
  const rows = [
    row({ id: 'ws_d', role: 'member', createdAt: new Date('2026-01-01T00:00:00.000Z') }),
    row({ id: 'ws_c', role: 'member', createdAt: new Date('2026-01-02T00:00:00.000Z') }),
    row({ id: 'ws_b', role: 'member', createdAt: new Date('2026-01-03T00:00:00.000Z') }),
    row({ id: 'ws_a', role: 'owner', createdAt: new Date('2026-05-01T00:00:00.000Z') }),
  ]

  it('prefers a workspace the user can act in', () => {
    assert.equal(pickCurrentWorkspace(rows)?.id, 'ws_a')
  })

  it('prefers the most recently used within the same rank', () => {
    const members = rows.filter((r) => r.role === 'member')
    const used = members.map((r) => (r.id === 'ws_c' ? row({ ...r, lastUsedAt: new Date() }) : r))
    assert.equal(pickCurrentWorkspace(used)?.id, 'ws_c')
  })

  it('orders two used memberships newest-first, ahead of the id tie-break', () => {
    // The longer-used row wins the id tie-break (ws_aaa < ws_zzz) and both
    // were created the same day, so only the recency key can decide this
    // order: inverting the comparator (usedB - usedA) reverses both asserts.
    const longerUsed = row({ id: 'ws_aaa', role: 'member', lastUsedAt: new Date('2026-02-01T00:00:00.000Z') })
    const recentlyUsed = row({ id: 'ws_zzz', role: 'member', lastUsedAt: new Date('2026-03-01T00:00:00.000Z') })
    assert.deepEqual(
      [longerUsed, recentlyUsed].sort(compareWorkspaceMemberships).map((r) => r.id),
      ['ws_zzz', 'ws_aaa'],
    )
    assert.equal(pickCurrentWorkspace([longerUsed, recentlyUsed])?.id, 'ws_zzz',
      'the most recently used membership is the default workspace')
  })

  it('keeps a workspace the user can act in ahead of a recently used one', () => {
    const used = rows.map((r) => (r.role === 'member' ? row({ ...r, lastUsedAt: new Date() }) : r))
    assert.equal(pickCurrentWorkspace(used)?.id, 'ws_a')
  })

  it('falls back to the oldest membership when nothing has been used', () => {
    const members = rows.filter((r) => r.role === 'member')
    assert.equal(pickCurrentWorkspace(members)?.id, 'ws_d')
  })

  it('breaks ties on id so the pick is stable', () => {
    const tied = [row({ id: 'ws_z' }), row({ id: 'ws_a' })]
    assert.equal(pickCurrentWorkspace(tied)?.id, 'ws_a')
  })

  it('returns null for no memberships rather than throwing', () => {
    assert.equal(pickCurrentWorkspace([]), null)
  })

  it('sorts the same way the SQL order does', () => {
    const sorted = [...rows].sort(compareWorkspaceMemberships).map((r) => r.id)
    assert.deepEqual(sorted, ['ws_a', 'ws_d', 'ws_c', 'ws_b'])
  })
})
