/**
 * Cross-user isolation and SQL/JS order parity for /api/v1/workspaces
 * (issue #250), against real Postgres.
 *
 * lib/workspaces-route.test.ts injects the membership list, which pins the
 * statuses and the documented shapes but cannot prove the two things that live
 * in the query itself:
 *
 *  - GET answers with *this session's* memberships and nothing else. The
 *    handler never filters by user — it trusts listUserWorkspaces — so a leak
 *    there is a leak of another tenant's names, slugs, plans and roles;
 *  - POST refuses a workspace the session does not belong to, and a refused
 *    switch must not write to that membership either (a recency write on
 *    someone else's row would move their fallback pick);
 *  - MEMBERSHIP_ORDER (SQL) and compareWorkspaceMemberships (JS) agree all the
 *    way down to the tie-break, which both settle on the workspace id. The
 *    tie test inserts membership ids in the opposite order to the workspace
 *    ids, so the two orders would disagree if either sorted on the wrong key.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { NextResponse } from 'next/server'
import { and, eq, inArray } from 'drizzle-orm'
import { memberships, users, workspaces } from '@hitly/db/schema'
import { db, pool } from './db'
import { newId } from './ids'
import { listUserWorkspaces, touchWorkspaceUsed } from './workspace'
import { compareWorkspaceMemberships } from './workspace-selection'
import {
  handleWorkspacesGet,
  handleWorkspaceCurrentPost,
  type WorkspacesRouteDeps,
} from './workspaces-route'

if (!db) {
  throw new Error('DATABASE_URL required for tests')
}
const database = db

const userIds: string[] = []
const workspaceIds: string[] = []

async function makeUser(): Promise<string> {
  const id = newId('usr').slice(0, 36)
  userIds.push(id)
  await database.insert(users).values({
    id,
    name: id,
    email: `${id}@workspaces-route-test.hitly.invalid`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  return id
}

async function makeWorkspace(name: string, id = newId('ws').slice(0, 36)): Promise<string> {
  workspaceIds.push(id)
  await database.insert(workspaces).values({ id, name, slug: `${id}-${name.toLowerCase().replace(/\W+/g, '-')}` })
  return id
}

async function makeMembership(input: {
  workspaceId: string
  userId: string
  role: 'owner' | 'admin' | 'member'
  createdAt?: Date
  id?: string
}) {
  await database.insert(memberships).values({
    id: (input.id ?? newId('mem')).slice(0, 36),
    workspaceId: input.workspaceId,
    userId: input.userId,
    role: input.role,
    createdAt: input.createdAt ?? new Date(),
  })
}

/** The real dependencies — the database-backed half of the route wiring. */
function realDeps(userId: string): { deps: WorkspacesRouteDeps; cookies: string[] } {
  const cookies: string[] = []
  return {
    cookies,
    deps: {
      requireSession: async () => ({ ok: true as const, session: { user: { id: userId } } }),
      listMemberships: (id: string) => listUserWorkspaces(id),
      requestedWorkspaceId: async () => null,
      setWorkspaceCookie: async (workspaceId: string) => {
        cookies.push(workspaceId)
      },
      touchUsed: (id: string, workspaceId: string) => touchWorkspaceUsed(id, workspaceId),
    },
  }
}

async function lastUsedAt(userId: string, workspaceId: string): Promise<Date | null> {
  const rows = await database
    .select({ lastUsedAt: memberships.lastUsedAt })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.workspaceId, workspaceId)))
  assert.equal(rows.length, 1, 'exactly one membership row for that user and workspace')
  return rows[0]?.lastUsedAt ?? null
}

async function body(response: NextResponse): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>
}

describe('workspace endpoints against a real database', { concurrency: false }, () => {
  let userA = ''
  let userB = ''
  let userAlone = ''
  let wsAcme = ''
  let wsPersonal = ''
  let wsOther = ''

  before(async () => {
    userA = await makeUser()
    userB = await makeUser()
    userAlone = await makeUser()
    wsAcme = await makeWorkspace('Acme')
    wsPersonal = await makeWorkspace('Personal')
    wsOther = await makeWorkspace('Other Team')
    await makeMembership({ workspaceId: wsAcme, userId: userA, role: 'owner' })
    await makeMembership({ workspaceId: wsPersonal, userId: userA, role: 'member' })
    await makeMembership({ workspaceId: wsOther, userId: userB, role: 'owner' })
  })

  after(async () => {
    if (userIds.length) {
      await database.delete(memberships).where(inArray(memberships.userId, userIds)).catch(() => undefined)
      await database.delete(users).where(inArray(users.id, userIds)).catch(() => undefined)
    }
    if (workspaceIds.length) {
      await database.delete(workspaces).where(inArray(workspaces.id, workspaceIds)).catch(() => undefined)
    }
    await pool?.end().catch(() => undefined)
  })

  it('GET lists exactly the caller’s memberships, never another user’s', async () => {
    const { deps } = realDeps(userA)
    const response = await handleWorkspacesGet(deps)
    assert.equal(response.status, 200)
    const parsed = await body(response)
    const list = parsed.workspaces as Array<Record<string, unknown>>

    assert.deepEqual(
      list.map((w) => w.id).sort(),
      [wsAcme, wsPersonal].sort(),
      'the list is the caller’s memberships — no more, no less',
    )
    assert.equal(
      list.some((w) => w.id === wsOther || w.name === 'Other Team'),
      false,
      'another user’s workspace must not appear by id or by name',
    )
    assert.equal(typeof parsed.currentId, 'string')
  })

  it('GET for a user with no memberships is empty, not another user’s list', async () => {
    const { deps } = realDeps(userAlone)
    const parsed = await body(await handleWorkspacesGet(deps))
    assert.deepEqual(parsed, { workspaces: [], currentId: null })
  })

  it('POST refuses another user’s workspace and leaves their membership untouched', async () => {
    const before = await lastUsedAt(userB, wsOther)
    assert.equal(before, null, 'fixture starts untouched')

    const { deps, cookies } = realDeps(userA)
    const response = await handleWorkspaceCurrentPost({ workspaceId: wsOther }, deps)
    assert.equal(response.status, 403)
    assert.deepEqual(await body(response), { error: 'Not a member of that workspace' })
    assert.deepEqual(cookies, [], 'a refused switch must not change the session cookie')
    assert.equal(await lastUsedAt(userB, wsOther), null, 'a refused switch must not write to their membership')
  })

  it('POST to a membership of the caller persists the recency it records', async () => {
    const { deps, cookies } = realDeps(userA)
    const startedAt = Date.now()
    const response = await handleWorkspaceCurrentPost({ workspaceId: wsPersonal }, deps)
    assert.equal(response.status, 200)
    assert.deepEqual(await body(response), { currentId: wsPersonal })
    assert.deepEqual(cookies, [wsPersonal])

    const rows = await database
      .select({ lastUsedAt: memberships.lastUsedAt })
      .from(memberships)
      .where(inArray(memberships.workspaceId, [wsPersonal]))
    assert.equal(rows.length, 1)
    assert.ok(rows[0].lastUsedAt instanceof Date)
    assert.ok(rows[0].lastUsedAt!.getTime() >= startedAt - 1000)
  })

  it('SQL and JavaScript orders agree on the tie-break: the workspace id', async () => {
    // Membership ids run opposite to the workspace ids, so an order that
    // settles on the membership id produces the reverse of the JS order.
    const userTie = await makeUser()
    const nonce = Math.random().toString(36).slice(2, 8)
    const wsFirst = await makeWorkspace('Tie Aaa', `ws_tie_aaa_${nonce}`)
    const wsSecond = await makeWorkspace('Tie Zzz', `ws_tie_zzz_${nonce}`)
    const sameDay = new Date('2026-01-01T00:00:00.000Z')
    await makeMembership({ workspaceId: wsSecond, userId: userTie, role: 'member', createdAt: sameDay, id: `mem_aaa_${nonce}` })
    await makeMembership({ workspaceId: wsFirst, userId: userTie, role: 'member', createdAt: sameDay, id: `mem_zzz_${nonce}` })

    const rows = await listUserWorkspaces(userTie)
    assert.deepEqual(rows.map((r) => r.id), [wsFirst, wsSecond], 'Postgres order settles on the workspace id')
    assert.deepEqual(
      [...rows].sort(compareWorkspaceMemberships).map((r) => r.id),
      rows.map((r) => r.id),
      'the JS comparator and the SQL ORDER BY agree key for key',
    )

    const { deps } = realDeps(userTie)
    const parsed = await body(await handleWorkspacesGet(deps))
    const list = parsed.workspaces as Array<{ id: string }>
    assert.deepEqual(list.map((w) => w.id), [wsFirst, wsSecond])
    assert.equal(parsed.currentId, wsFirst)
  })
})
