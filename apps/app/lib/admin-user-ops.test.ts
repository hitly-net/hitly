/**
 * Tests for the app-side user-ops bindings (issue #336): the override layer
 * must refuse every action when the slot supplies no audit writer, must
 * forward actor, reason, ip and resolutions verbatim to the shared cores, and
 * must run the slot's audit writer inside the mutation's transaction.
 *
 * Run with: yarn db:up && yarn db:migrate && yarn workspace @hitly/app test
 */

process.env.HITLY_MAIL_TRANSPORT = 'memory'
process.env.HITLY_SIGNUP_ENABLED = '1'
process.env.HITLY_MFA_ENCRYPTION_KEY ??= 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE='
process.env.HITLY_SECURITY_EVENT_HMAC_KEY ??= 'hg5b-test-hmac-key-0123456789abcdef'

import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { and, eq } from 'drizzle-orm'
import { memberships, users, workspaces } from '@hitly/db/schema'
import { auth } from './auth'
import { db } from './db'
import { signUpEmail } from './test-signup-email'
import { newId } from './ids'
import { readSuspension } from './user-suspension'
import type { UserOpsDeps, UserOpsOutcome } from './user-suspension'
import type { OpsDeleteDeps, OpsDeleteResult } from './account-deletion-core'
import type { AccountDeletionPlan } from './account-deletion-plan'
import { createUserOpsOverrides } from './admin-user-ops'
import type { UserOpsAuditEntry, UserOpsSuspendInput } from '@hitly/cloud/admin/routes'

if (!db || !auth) throw new Error('DATABASE_URL and BETTER_AUTH_SECRET required for tests')
const database = db
type Tx = Parameters<Parameters<NonNullable<typeof db>['transaction']>[0]>[0]
const authApi = auth.api

const PASSWORD = 'correct-horse-battery'
const run = newId('t').slice(-10)
const emailDomain = `user-ops-bind-${run}.example.com`
const HMAC_KEY = 'user-ops-bind-test-hmac-key-012345678'
const ACTOR = 'staff-actor-bind'

const createdUserIds: string[] = []
const createdWorkspaceIds: string[] = []

after(async () => {
  for (const id of createdUserIds) await database.delete(users).where(eq(users.id, id))
  for (const id of createdWorkspaceIds) await database.delete(workspaces).where(eq(workspaces.id, id))
})

async function makeUser(label: string) {
  const email = `${label}-${run}@${emailDomain}`
  await signUpEmail(authApi, { body: { email, password: PASSWORD, name: `Bind ${label}`, ageConfirmed: true } })
  const rows = await database.select().from(users).where(eq(users.email, email)).limit(1)
  const user = rows[0]
  if (!user) throw new Error(`sign-up did not store ${email}`)
  createdUserIds.push(user.id)
  return { id: user.id, email }
}

async function makeWorkspace(ownerId: string, name: string) {
  const id = newId('ws').slice(0, 36)
  await database.insert(workspaces).values({ id, name, slug: `${name}-${id.slice(-6)}`.toLowerCase() })
  createdWorkspaceIds.push(id)
  await database
    .insert(memberships)
    .values({ id: newId('mem').slice(0, 36), workspaceId: id, userId: ownerId, role: 'owner' })
  return id
}

async function addMember(workspaceId: string, userId: string, role: 'owner' | 'admin' | 'member') {
  await database
    .insert(memberships)
    .values({ id: newId('mem').slice(0, 36), workspaceId, userId, role })
}

describe('createUserOpsOverrides without an audit writer', () => {
  it('refuses suspend, unsuspend and delete, and never reaches a core', async () => {
    let coreCalls = 0
    const overrides = createUserOpsOverrides({
      suspendUser: async () => {
        coreCalls += 1
        return { ok: true, changed: true }
      },
      unsuspendUser: async () => {
        coreCalls += 1
        return { ok: true, changed: true }
      },
      deleteUserById: async () => {
        coreCalls += 1
        return { ok: true, plan: {} as AccountDeletionPlan, email: 'gone@example.test', recipients: [] }
      },
      resolveHmacKey: () => HMAC_KEY,
      notifyDeleted: async () => {},
      notifyApiKeyReview: async () => {},
    })

    // Deliberate omit: audit is required on UserOpsSuspendInput (cloud#129 /
    // MUST 2), so cast only here to exercise the binding's runtime refusal.
    const input = { actorUserId: ACTOR, reasonCode: 'child_safety' } as unknown as UserOpsSuspendInput
    assert.deepEqual(await overrides.suspendUser!('u_1', input), { ok: false, error: 'failed' })
    assert.deepEqual(await overrides.unsuspendUser!('u_1', input), { ok: false, error: 'failed' })
    assert.deepEqual(await overrides.deleteUserById!('u_1', input), { ok: false, error: 'failed' })
    assert.equal(coreCalls, 0, 'no trail means no action, not even a core call')
  })
})

describe('createUserOpsOverrides forwarding', () => {
  it('forwards actor, reason and ip, and routes the core audit through the slot writer', async () => {
    let captured: { args: unknown[]; deps: UserOpsDeps } | null = null
    const fakeSuspend = async (
      actorUserId: string,
      targetUserId: string,
      reasonCode: unknown,
      deps: UserOpsDeps,
    ): Promise<UserOpsOutcome> => {
      captured = { args: [actorUserId, targetUserId, reasonCode], deps }
      return { ok: true, changed: true }
    }

    const overrides = createUserOpsOverrides({
      suspendUser: fakeSuspend,
      notifyDeleted: async () => {},
      notifyApiKeyReview: async () => {},
    })

    const slotEntries: UserOpsAuditEntry[] = []
    const txSentinel = { execute: async () => null } as unknown as Tx
    const result = await overrides.suspendUser!('u_target', {
      actorUserId: ACTOR,
      reasonCode: 'abuse',
      ipAddress: '203.0.113.9',
      audit: async (tx, entry) => {
        assert.equal(tx, txSentinel, 'the core must call the slot writer with its transaction')
        slotEntries.push(entry)
      },
    })
    assert.deepEqual(result, { ok: true, changed: true })
    const seenSuspend = captured as { args: unknown[]; deps: UserOpsDeps } | null
    assert.ok(seenSuspend)
    assert.deepEqual(seenSuspend.args, [ACTOR, 'u_target', 'abuse'])
    assert.equal(seenSuspend.deps.database, database)

    // The core hands its audit entry to the override, which hands it verbatim
    // to the slot writer inside the transaction.
    const entry: UserOpsAuditEntry = {
      actorUserId: ACTOR,
      action: 'user.suspend',
      targetType: 'user',
      targetId: 'u_target',
      detail: { reasonCode: 'abuse' },
      ipAddress: '203.0.113.9',
    }
    await seenSuspend.deps.audit!(txSentinel, entry)
    assert.equal(slotEntries.length, 1)
    assert.deepEqual(slotEntries[0], entry)
  })

  it('forwards unsuspend actor and reason, and routes the core audit through the slot writer', async () => {
    // Pins WIRE-UNSUSPEND-AUDIT-DROPPED: dropping the audit adapter at the
    // unsuspend override leaves deps.audit undefined and this leaf fails.
    let captured: { args: unknown[]; deps: UserOpsDeps } | null = null
    const fakeUnsuspend = async (
      actorUserId: string,
      targetUserId: string,
      reasonCode: unknown,
      deps: UserOpsDeps,
    ): Promise<UserOpsOutcome> => {
      captured = { args: [actorUserId, targetUserId, reasonCode], deps }
      return { ok: true, changed: true }
    }

    const overrides = createUserOpsOverrides({
      unsuspendUser: fakeUnsuspend,
      notifyDeleted: async () => {},
      notifyApiKeyReview: async () => {},
    })

    const slotEntries: UserOpsAuditEntry[] = []
    const txSentinel = { execute: async () => null } as unknown as Tx
    const result = await overrides.unsuspendUser!('u_target', {
      actorUserId: ACTOR,
      reasonCode: 'support_other',
      ipAddress: '203.0.113.9',
      audit: async (tx, entry) => {
        assert.equal(tx, txSentinel, 'the core must call the slot writer with its transaction')
        slotEntries.push(entry)
      },
    })
    assert.deepEqual(result, { ok: true, changed: true })
    const seen = captured as { args: unknown[]; deps: UserOpsDeps } | null
    assert.ok(seen)
    assert.deepEqual(seen.args, [ACTOR, 'u_target', 'support_other'])
    assert.equal(seen.deps.database, database)
    assert.equal(typeof seen.deps.audit, 'function', 'the unsuspend override must forward the slot audit writer')

    const entry: UserOpsAuditEntry = {
      actorUserId: ACTOR,
      action: 'user.unsuspend',
      targetType: 'user',
      targetId: 'u_target',
      detail: { reasonCode: 'support_other' },
      ipAddress: '203.0.113.9',
    }
    await seen.deps.audit(txSentinel, entry)
    assert.equal(slotEntries.length, 1, 'the slot writer must receive the audit row')
    assert.deepEqual(slotEntries[0], entry)
  })

  it('forwards delete resolutions verbatim and the email notices after commit', async () => {
    let captured: { userId: string; deps: OpsDeleteDeps } | null = null
    const fakeDelete = async (userId: string, deps: OpsDeleteDeps): Promise<OpsDeleteResult> => {
      captured = { userId, deps }
      return { ok: true, plan: {} as AccountDeletionPlan, email: 'target@example.test', recipients: [] }
    }

    const notified: string[] = []
    const overrides = createUserOpsOverrides({
      deleteUserById: fakeDelete,
      resolveHmacKey: () => HMAC_KEY,
      notifyDeleted: async ({ to }) => {
        notified.push(`deleted:${to}`)
      },
      notifyApiKeyReview: async () => {},
    })

    const resolutions = {
      transferOwnership: { ws_1: 'u_new_owner' },
      deleteBlockedWorkspaces: ['ws_2'],
      billingEnded: true,
    }
    const slotEntries: UserOpsAuditEntry[] = []
    const result = await overrides.deleteUserById!('u_target', {
      actorUserId: ACTOR,
      reasonCode: 'child_safety',
      ipAddress: '203.0.113.9',
      resolutions,
      audit: async (_tx, entry) => {
        slotEntries.push(entry)
      },
    })
    assert.deepEqual(result, { ok: true })
    const seen = captured as { userId: string; deps: OpsDeleteDeps } | null
    assert.ok(seen)
    assert.equal(seen.userId, 'u_target')
    assert.equal(seen.deps.actorUserId, ACTOR)
    assert.equal(seen.deps.reasonCode, 'child_safety')
    assert.equal(seen.deps.hmacKey, HMAC_KEY)
    assert.deepEqual(seen.deps.resolutions, resolutions, 'resolutions must reach the core verbatim')
    assert.deepEqual(notified, ['deleted:target@example.test'])

    // The delete core's audit entry (via the override adapter) carries the
    // reason and the resolutions for the trail.
    const entry: UserOpsAuditEntry = {
      actorUserId: ACTOR,
      action: 'user.delete',
      targetType: 'user',
      targetId: 'u_target',
      detail: { reasonCode: 'child_safety', resolutions },
      ipAddress: '203.0.113.9',
    }
    await seen.deps.audit!({ execute: async () => null } as unknown as Tx, entry)
    assert.deepEqual(slotEntries, [entry])
  })

  it('delete fails closed when the security-event HMAC key is missing', async () => {
    let reachedCore = false
    const overrides = createUserOpsOverrides({
      deleteUserById: async () => {
        reachedCore = true
        return { ok: true, plan: {} as AccountDeletionPlan, email: 'gone@example.test', recipients: [] }
      },
      resolveHmacKey: () => null,
      notifyDeleted: async () => {},
      notifyApiKeyReview: async () => {},
    })
    const result = await overrides.deleteUserById!('u_1', {
      actorUserId: ACTOR,
      reasonCode: 'child_safety',
      audit: async () => {},
    })
    assert.deepEqual(result, { ok: false, error: 'failed' })
    assert.equal(reachedCore, false)
  })
})

describe('createUserOpsOverrides against the real cores', () => {
  it('runs the suspend audit writer inside the transaction: a writer failure rolls back', async () => {
    const target = await makeUser('bind-susp')
    const overrides = createUserOpsOverrides()

    const seen: UserOpsAuditEntry[] = []
    await assert.rejects(
      overrides.suspendUser!(target.id, {
        actorUserId: ACTOR,
        reasonCode: 'child_safety',
        audit: async (tx, entry) => {
          assert.notEqual(tx, database, 'the writer must receive the transaction, not the db handle')
          seen.push(entry)
          throw new Error('audit boom')
        },
      }),
      /audit boom/,
    )
    const stored = await readSuspension(target.id, { database })
    assert.ok(stored)
    assert.equal(stored.suspendedAt, null, 'a failed audit must roll the suspension back')
    assert.equal(seen[0]?.actorUserId, ACTOR)
    assert.equal(seen[0]?.action, 'user.suspend')
    assert.equal(seen[0]?.targetId, target.id)
    assert.deepEqual(seen[0]?.detail, { reasonCode: 'child_safety' })
  })

  it('delete reports a shared workspace as blocked when no resolutions are supplied', async () => {
    const target = await makeUser('bind-blocked')
    const other = await makeUser('bind-blocked-other')
    const workspaceId = await makeWorkspace(target.id, 'Blocked')
    await addMember(workspaceId, other.id, 'member')

    const overrides = createUserOpsOverrides({
      notifyDeleted: async () => {},
      notifyApiKeyReview: async () => {},
    })
    const result = await overrides.deleteUserById!(target.id, {
      actorUserId: ACTOR,
      reasonCode: 'child_safety',
      audit: async () => {},
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'blocked')
    if (result.error !== 'blocked') return
    assert.deepEqual(result.blockedWorkspaces, [{ id: workspaceId, name: 'Blocked', reason: 'sole_owner_of_shared' }])

    const rows = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, target.id)))
    assert.equal(rows[0]?.role, 'owner', 'the blocked attempt changed nothing')
  })
})
