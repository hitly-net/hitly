/**
 * LIVE ops delete-by-id tests (issue #336) against real Postgres: the same
 * cascade as self-service, blocker refusals, the audited resolutions
 * (transferOwnership, deleteBlockedWorkspaces, billingEnded), and the
 * audit-in-transaction guarantee.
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
import {
  accountSecurityEvents,
  invites,
  memberships,
  pendingEmailChanges,
  projectApiKeys,
  projects,
  sessions,
  users,
  workspaces,
} from '@hitly/db/schema'
import { auth } from './auth'
import { db } from './db'
import { signUpEmail } from './test-signup-email'
import { newId } from './ids'
import { deleteUserByIdForOps } from './account-deletion-core'
import { securityEventHmac } from './account-deletion-plan'
import type { UserOpsAuditEntry } from './user-suspension'

if (!db || !auth) throw new Error('DATABASE_URL and BETTER_AUTH_SECRET required for tests')
const database = db
const authApi = auth.api

const PASSWORD = 'correct-horse-battery'
const run = newId('t').slice(-10)
const emailDomain = `ops-delete-${run}.example.com`
const HMAC_KEY = 'ops-delete-test-hmac-key-0123456789'
const ACTOR = 'staff-actor-1'

const createdUserIds: string[] = []
const createdWorkspaceIds: string[] = []

after(async () => {
  // Deleting users cascades their sessions, memberships and security events.
  for (const id of createdUserIds) await database.delete(users).where(eq(users.id, id))
  for (const id of createdWorkspaceIds) await database.delete(workspaces).where(eq(workspaces.id, id))
})

async function makeUser(label: string) {
  const email = `${label}-${run}@${emailDomain}`
  await signUpEmail(authApi, { body: { email, password: PASSWORD, name: `Ops ${label}`, ageConfirmed: true } })
  const { headers } = await authApi.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const rows = await database.select().from(users).where(eq(users.email, email)).limit(1)
  const user = rows[0]
  if (!user) throw new Error(`sign-up did not store ${email}`)
  createdUserIds.push(user.id)
  return { id: user.id, email, cookie }
}

async function userRow(userId: string) {
  const rows = await database.select().from(users).where(eq(users.id, userId)).limit(1)
  return rows[0] ?? null
}

async function makeWorkspace(ownerId: string, name: string, extra: Partial<typeof workspaces.$inferInsert> = {}) {
  const id = newId('ws').slice(0, 36)
  await database.insert(workspaces).values({ id, name, slug: `${name}-${id.slice(-6)}`.toLowerCase(), ...extra })
  createdWorkspaceIds.push(id)
  await database.insert(memberships).values({ id: newId('mem').slice(0, 36), workspaceId: id, userId: ownerId, role: 'owner' })
  return id
}

async function addMember(workspaceId: string, userId: string, role: 'owner' | 'admin' | 'member') {
  await database.insert(memberships).values({ id: newId('mem').slice(0, 36), workspaceId, userId, role })
}

function opsDelete(
  targetUserId: string,
  options: {
    reasonCode?: string
    resolutions?: Parameters<typeof deleteUserByIdForOps>[1]['resolutions']
    auditEntries?: UserOpsAuditEntry[]
    failAudit?: boolean
    /** Omit the audit writer entirely to prove the core refuses without one. */
    noAudit?: boolean
  } = {},
) {
  const deps = {
    database,
    actorUserId: ACTOR,
    reasonCode: options.reasonCode ?? 'child_safety',
    resolutions: options.resolutions,
    hmacKey: HMAC_KEY,
    log: () => undefined,
    ipAddress: '203.0.113.9',
    audit: options.noAudit
      ? undefined
      : async (_tx: unknown, entry: UserOpsAuditEntry) => {
          if (options.failAudit) throw new Error('audit write failed')
          options.auditEntries?.push(entry)
        },
  }
  // Cast only when proving the runtime refusal for a missing audit writer.
  return deleteUserByIdForOps(targetUserId, options.noAudit ? (deps as never) : (deps as Parameters<typeof deleteUserByIdForOps>[1]))
}

describe('deleteUserByIdForOps refusals', () => {
  it('rejects an unknown reason code, self-action, and unknown users without touching the database', async () => {
    const target = await makeUser('refusals')

    const badReason = await opsDelete(target.id, { reasonCode: 'vibes' })
    assert.deepEqual(badReason, { ok: false, error: 'invalid_reason' })

    const self = await deleteUserByIdForOps(ACTOR, {
      database,
      actorUserId: ACTOR,
      reasonCode: 'child_safety',
      hmacKey: HMAC_KEY,
      log: () => undefined,
      // Cast: self_action is checked before audit; audit is still required in the type.
      audit: undefined,
    } as never)
    assert.deepEqual(self, { ok: false, error: 'self_action' })

    const missing = await opsDelete('user-does-not-exist', { auditEntries: [] })
    assert.deepEqual(missing, { ok: false, error: 'not_found' })

    assert.ok(await userRow(target.id), 'the failed calls must not delete anything')
  })

  it('refuses an empty ops actor', async () => {
    const target = await makeUser('empty-actor')
    const result = await deleteUserByIdForOps(target.id, {
      database,
      actorUserId: '',
      reasonCode: 'child_safety',
      hmacKey: HMAC_KEY,
      log: () => undefined,
      audit: async () => {},
    })
    assert.deepEqual(result, { ok: false, error: 'self_action' })
    assert.ok(await userRow(target.id), 'an empty actor must not delete anything')
  })

  it('refuses to run without an audit writer, leaving everything in place', async () => {
    const target = await makeUser('noaudit')
    const other = await makeUser('noaudit-other')
    const workspaceId = await makeWorkspace(target.id, 'Kept')
    await addMember(workspaceId, other.id, 'member')

    const result = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: true },
      noAudit: true,
    })
    assert.deepEqual(result, { ok: false, error: 'failed' }, 'no trail, no action')
    assert.ok(await userRow(target.id), 'the account survives')
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 1, 'the workspace survives')
    const memberLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(memberLeft.length, 1, 'the membership survives')
    const ownerLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, target.id)))
    assert.equal(ownerLeft[0]?.role, 'owner', 'ownership is untouched')
  })
})

describe('deleteUserByIdForOps cascade', () => {
  it('runs the same single-transaction deletion as self-service and audits inside it', async () => {
    const target = await makeUser('cascade')
    const workspaceId = await makeWorkspace(target.id, 'Cascade')
    const projectId = newId('prj').slice(0, 36)
    await database.insert(projects).values({
      id: projectId,
      workspaceId,
      name: 'P',
      plugin: 'http',
      credentials: { baseUrl: 'https://origin.example.test', token: 'secret' },
    })
    const keyId = newId('key').slice(0, 36)
    await database.insert(projectApiKeys).values({
      id: keyId,
      workspaceId,
      projectId,
      name: 'k',
      hashedKey: `hashed-${keyId}`,
      prefix: 'hitly_ab',
    })
    await database.insert(pendingEmailChanges).values({
      id: newId('pec').slice(0, 36),
      userId: target.id,
      pendingEmail: `new-${run}@${emailDomain}`,
      tokenHash: 'a'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    })
    await database.insert(invites).values({
      id: newId('inv').slice(0, 36),
      workspaceId,
      email: target.email,
      role: 'member',
      expiresAt: new Date(Date.now() + 60_000),
    })
    await database.insert(accountSecurityEvents).values({
      id: newId('sec').slice(0, 36),
      userId: target.id,
      type: 'sign_in',
      createdAt: new Date(),
    })

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, { auditEntries: entries })

    assert.equal(result.ok, true, `expected success, got ${JSON.stringify(result)}`)
    if (!result.ok) return
    assert.equal(result.email, target.email)

    assert.equal(await userRow(target.id), null, 'the account is gone')
    const keys = await database.select().from(projectApiKeys).where(eq(projectApiKeys.id, keyId))
    assert.equal(keys.length, 0)
    const projectsLeft = await database.select().from(projects).where(eq(projects.workspaceId, workspaceId))
    assert.equal(projectsLeft.length, 0)
    const pending = await database
      .select()
      .from(pendingEmailChanges)
      .where(eq(pendingEmailChanges.userId, target.id))
    assert.equal(pending.length, 0)
    const invitesLeft = await database.select().from(invites).where(eq(invites.email, target.email))
    assert.equal(invitesLeft.length, 0, 'the pending invite to the deleted address is gone')
    const sessionsLeft = await database.select().from(sessions).where(eq(sessions.userId, target.id))
    assert.equal(sessionsLeft.length, 0, 'sessions cascade with the account')
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 0, 'the sole-member workspace goes with the account')

    // Security events survive anonymised, plus the account_deleted event.
    const events = await database
      .select()
      .from(accountSecurityEvents)
      .where(eq(accountSecurityEvents.userIdHmac, securityEventHmac(HMAC_KEY, target.id)))
    assert.ok(events.some((event) => event.type === 'sign_in'), 'the sign-in event was rewritten, not deleted')
    assert.ok(events.some((event) => event.type === 'account_deleted'), 'the deletion itself is recorded')

    assert.equal(entries.length, 1)
    const entry = entries[0]!
    assert.equal(entry.actorUserId, ACTOR)
    assert.equal(entry.action, 'user.delete')
    assert.equal(entry.targetType, 'user')
    assert.equal(entry.targetId, target.id)
    assert.deepEqual(entry.detail, { reasonCode: 'child_safety', resolutions: {} })
  })

  it('rolls the whole delete back when the audit write fails', async () => {
    const target = await makeUser('audit-rollback')
    const workspaceId = await makeWorkspace(target.id, 'KeepMe')
    const sessionsBefore = (await database.select().from(sessions).where(eq(sessions.userId, target.id))).length
    assert.ok(sessionsBefore > 0, 'the target has a live session')

    const result = await opsDelete(target.id, { failAudit: true })
    assert.deepEqual(result, { ok: false, error: 'failed' })

    assert.ok(await userRow(target.id), 'the account survived the rollback')
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 1, 'the workspace survived the rollback')
    const sessionsLeft = await database.select().from(sessions).where(eq(sessions.userId, target.id))
    assert.equal(sessionsLeft.length, sessionsBefore, 'the sessions survived the rollback')
  })
})

describe('deleteUserByIdForOps blockers and resolutions', () => {
  it('refuses a sole owner of a shared workspace until the blocker is resolved', async () => {
    const target = await makeUser('block-sole')
    const other = await makeUser('block-sole-other')
    const workspaceId = await makeWorkspace(target.id, 'Shared')
    await addMember(workspaceId, other.id, 'member')

    const refused = await opsDelete(target.id)
    assert.equal(refused.ok, false)
    if (refused.ok) return
    assert.equal(refused.error, 'blocked')
    if (refused.error !== 'blocked') return
    assert.deepEqual(refused.blockedWorkspaces, [{ id: workspaceId, name: 'Shared', reason: 'sole_owner_of_shared' }])
    assert.ok(await userRow(target.id), 'nothing is deleted while blocked')

    // A resolution must name a real blocker; a stale id is a mistake, not a no-op.
    const stale = await opsDelete(target.id, { resolutions: { transferOwnership: { 'ws-stale': other.id } } })
    assert.equal(stale.ok, false)
    if (stale.ok) return
    assert.equal(stale.error, 'invalid_resolution')
    assert.ok(await userRow(target.id), 'an invalid resolution deletes nothing')

    // A transfer target must be a member.
    const stranger = await makeUser('block-sole-stranger')
    const notMember = await opsDelete(target.id, { resolutions: { transferOwnership: { [workspaceId]: stranger.id } } })
    assert.equal(notMember.ok, false)
    if (notMember.ok) return
    assert.equal(notMember.error, 'invalid_resolution')
    assert.ok(await userRow(target.id))

    // Transfer ownership to the existing member: the workspace survives, the
    // named member becomes owner, the audit records the resolution.
    const entries: UserOpsAuditEntry[] = []
    const transferred = await opsDelete(target.id, {
      resolutions: { transferOwnership: { [workspaceId]: other.id } },
      auditEntries: entries,
    })
    assert.equal(transferred.ok, true, JSON.stringify(transferred))
    assert.equal(await userRow(target.id), null)
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 1, 'the shared workspace survives')
    const newOwner = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(newOwner[0]?.role, 'owner')
    const gone = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, target.id)))
    assert.equal(gone.length, 0)
    assert.deepEqual(entries[0]?.detail, {
      reasonCode: 'child_safety',
      resolutions: { transferOwnership: { [workspaceId]: other.id } },
    })
  })

  it('deleteBlockedWorkspaces takes the blocked workspace with the account', async () => {
    const target = await makeUser('block-delete')
    const other = await makeUser('block-delete-other')
    const workspaceId = await makeWorkspace(target.id, 'Doomed')
    await addMember(workspaceId, other.id, 'member')

    const result = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: true },
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await userRow(target.id), null)
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 0, 'the ops-ruled delete took the shared workspace too')
    const otherLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(otherLeft.length, 0)
  })

  it('an owned workspace with a live subscription blocks until billingEnded is explicit', async () => {
    const target = await makeUser('block-billing')
    const workspaceId = await makeWorkspace(target.id, 'Paid', {
      plan: 'pro',
      stripeSubscriptionId: 'sub_test_123',
    })

    const refused = await opsDelete(target.id)
    assert.equal(refused.ok, false)
    if (refused.ok) return
    assert.equal(refused.error, 'blocked')
    if (refused.error !== 'blocked') return
    assert.deepEqual(refused.blockedWorkspaces, [{ id: workspaceId, name: 'Paid', reason: 'active_subscription' }])
    assert.ok(await userRow(target.id))

    // deleteBlockedWorkspaces does NOT clear a subscription blocker.
    const notEnough = await opsDelete(target.id, { resolutions: { deleteBlockedWorkspaces: true } })
    assert.equal(notEnough.ok, false)
    assert.ok(await userRow(target.id), 'force-delete is not a billing ruling')

    const result = await opsDelete(target.id, {
      reasonCode: 'tos_violation',
      resolutions: { billingEnded: true },
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await userRow(target.id), null)
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 0, 'with billing ended the sole-member workspace goes as usual')
  })
})

describe('deleteUserByIdForOps paid-plan rulings', () => {
  const PAID = { plan: 'pro', stripeSubscriptionId: 'sub_test_fake_1' } as const

  async function paidShared(label: string) {
    const target = await makeUser(label)
    const other = await makeUser(`${label}-other`)
    const workspaceId = await makeWorkspace(target.id, `Paid-${label}`, PAID)
    await addMember(workspaceId, other.id, 'member')
    return { target, other, workspaceId }
  }

  it('a force-delete or an id-list delete does not clear a shared paid workspace (B1, B2)', async () => {
    const { target, workspaceId } = await paidShared('bill-force')

    const entries: UserOpsAuditEntry[] = []
    const forced = await opsDelete(target.id, { resolutions: { deleteBlockedWorkspaces: true }, auditEntries: entries })
    assert.equal(forced.ok, false)
    if (forced.ok) return
    assert.equal(forced.error, 'blocked')

    const listed = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: [workspaceId] },
      auditEntries: entries,
    })
    assert.equal(listed.ok, false)
    if (listed.ok) return
    assert.equal(listed.error, 'blocked')

    assert.ok(await userRow(target.id), 'nothing changed while blocked')
    assert.equal(entries.length, 0, 'a blocked attempt writes no audit row')
  })

  it('a billing ruling on its own does not clear a sole-ownership blocker (B3)', async () => {
    const paid = await paidShared('bill-sole')
    const paidAttempt = await opsDelete(paid.target.id, { resolutions: { billingEnded: true } })
    assert.equal(paidAttempt.ok, false)
    if (paidAttempt.ok) return
    assert.equal(paidAttempt.error, 'blocked', 'the hand-over blocker still needs transfer or delete')
    assert.ok(await userRow(paid.target.id))

    const unpaid = await paidShared('bill-sole-unpaid')
    await database.update(workspaces).set({ plan: 'free', stripeSubscriptionId: null }).where(eq(workspaces.id, unpaid.workspaceId))
    const unpaidAttempt = await opsDelete(unpaid.target.id, { resolutions: { billingEnded: true } })
    assert.equal(unpaidAttempt.ok, false)
    if (unpaidAttempt.ok) return
    assert.equal(unpaidAttempt.error, 'blocked')
    assert.ok(await userRow(unpaid.target.id))
  })

  it('a transfer without a billing ruling leaves the paid workspace blocked (B4)', async () => {
    const { target, other, workspaceId } = await paidShared('bill-transfer')

    const entries: UserOpsAuditEntry[] = []
    const refused = await opsDelete(target.id, {
      resolutions: { transferOwnership: { [workspaceId]: other.id } },
      auditEntries: entries,
    })
    assert.equal(refused.ok, false)
    if (refused.ok) return
    assert.equal(refused.error, 'blocked', 'a bare transfer does not move the bill')
    assert.ok(await userRow(target.id))
    const owner = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(owner[0]?.role, 'member', 'the transfer was not applied')
    assert.equal(entries.length, 0)
  })

  it('deleteBlockedWorkspaces plus billingEnded takes the shared paid workspace (B5)', async () => {
    const { target, other, workspaceId } = await paidShared('bill-delete')

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: true, billingEnded: true },
      auditEntries: entries,
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await userRow(target.id), null)
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 0)
    const otherLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(otherLeft.length, 0)
    assert.deepEqual(entries[0]?.detail, {
      reasonCode: 'child_safety',
      resolutions: { deleteBlockedWorkspaces: true, billingEnded: true },
    })
  })

  it('a paid workspace survives a transfer when its billing is ruled, ended or transferred (B6)', async () => {
    const transferred = await paidShared('bill-xfer-ok')
    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(transferred.target.id, {
      resolutions: {
        transferOwnership: { [transferred.workspaceId]: transferred.other.id },
        billingTransferred: true,
      },
      auditEntries: entries,
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await userRow(transferred.target.id), null)
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, transferred.workspaceId))
    assert.equal(wsLeft.length, 1, 'the workspace survives the account')
    assert.equal(wsLeft[0]?.plan, 'pro', 'the paid plan is left in place for the new owner')
    const newOwner = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, transferred.workspaceId), eq(memberships.userId, transferred.other.id)))
    assert.equal(newOwner[0]?.role, 'owner')
    assert.deepEqual(entries[0]?.detail, {
      reasonCode: 'child_safety',
      resolutions: {
        transferOwnership: { [transferred.workspaceId]: transferred.other.id },
        billingTransferred: true,
      },
    })

    // An ended-billing ruling clears a transferred paid workspace just the same.
    const ended = await paidShared('bill-xfer-ended')
    const endedResult = await opsDelete(ended.target.id, {
      resolutions: {
        transferOwnership: { [ended.workspaceId]: ended.other.id },
        billingEnded: true,
      },
    })
    assert.equal(endedResult.ok, true, JSON.stringify(endedResult))
    assert.equal(await userRow(ended.target.id), null)
  })

  it('every owned paid workspace needs its own ruling; partial cover blocks the whole delete (B7)', async () => {
    const target = await makeUser('bill-two')
    const other = await makeUser('bill-two-other')
    const sharedPaid = await makeWorkspace(target.id, 'Paid-shared', PAID)
    await addMember(sharedPaid, other.id, 'member')
    const soloPaid = await makeWorkspace(target.id, 'Paid-solo', PAID)

    // Cover only the shared one for the delete — the solo paid one is uncovered.
    const entries: UserOpsAuditEntry[] = []
    const deletePartial = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: [sharedPaid], billingEnded: [sharedPaid] },
      auditEntries: entries,
    })
    assert.equal(deletePartial.ok, false)
    if (deletePartial.ok) return
    assert.equal(deletePartial.error, 'blocked')

    // Cover only the shared one for a transfer — same refusal.
    const transferPartial = await opsDelete(target.id, {
      resolutions: { transferOwnership: { [sharedPaid]: other.id }, billingTransferred: [sharedPaid] },
      auditEntries: entries,
    })
    assert.equal(transferPartial.ok, false)
    if (transferPartial.ok) return
    assert.equal(transferPartial.error, 'blocked')

    // A blanket boolean is ambiguous with more than one paid workspace.
    const blanket = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: true, billingEnded: true },
      auditEntries: entries,
    })
    assert.equal(blanket.ok, false)
    if (blanket.ok) return
    assert.equal(blanket.error, 'blocked')

    assert.ok(await userRow(target.id), 'a partial ruling deletes nothing')
    assert.equal(entries.length, 0, 'no audit row for blocked attempts')

    // Naming both paid workspaces clears everything.
    const full = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: [sharedPaid], billingEnded: [sharedPaid, soloPaid] },
      auditEntries: entries,
    })
    assert.equal(full.ok, true, JSON.stringify(full))
    assert.equal(await userRow(target.id), null)
    for (const id of [sharedPaid, soloPaid]) {
      const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, id))
      assert.equal(wsLeft.length, 0, `workspace ${id} goes with the account`)
    }
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0]?.detail, {
      reasonCode: 'child_safety',
      resolutions: { deleteBlockedWorkspaces: [sharedPaid], billingEnded: [sharedPaid, soloPaid] },
    })
  })

  it('a billing ruling naming a workspace that is not paid is an invalid resolution', async () => {
    const { target, workspaceId } = await paidShared('bill-name-unpaid')
    await database
      .update(workspaces)
      .set({ plan: 'free', stripeSubscriptionId: null })
      .where(eq(workspaces.id, workspaceId))

    const result = await opsDelete(target.id, {
      resolutions: { deleteBlockedWorkspaces: [workspaceId], billingEnded: [workspaceId] },
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'invalid_resolution')
    assert.ok(await userRow(target.id))
  })

  it('ownership cannot be transferred to the user being deleted', async () => {
    const { target, workspaceId } = await paidShared('bill-selftransfer')

    const result = await opsDelete(target.id, {
      resolutions: { transferOwnership: { [workspaceId]: target.id } },
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'invalid_resolution')
    assert.ok(await userRow(target.id))
  })

  /** Target owns a paid workspace together with another owner. */
  async function coOwnedPaid(label: string) {
    const target = await makeUser(label)
    const other = await makeUser(`${label}-other`)
    const workspaceId = await makeWorkspace(target.id, `Paid-co-${label}`, PAID)
    await addMember(workspaceId, other.id, 'owner')
    return { target, other, workspaceId }
  }

  it('a co-owned paid workspace stays with its other owners, ungated by billing (B9)', async () => {
    const { target, other, workspaceId } = await coOwnedPaid('bill-coown')

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, { auditEntries: entries })
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(await userRow(target.id), null, 'the user is gone')

    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft.length, 1)
    assert.equal(wsLeft[0]?.plan, 'pro', 'the workspace keeps its paid plan')
    assert.equal(wsLeft[0]?.stripeSubscriptionId, PAID.stripeSubscriptionId, 'the subscription is untouched')
    const otherLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(otherLeft[0]?.role, 'owner', 'the other owner remains')
    const targetLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, target.id)))
    assert.equal(targetLeft.length, 0, 'only the deleted user’s membership is gone')
    assert.equal(entries.length, 1)
  })

  it('billingTransferred never clears a delete: solo and shared paid stay blocked (B10)', async () => {
    const solo = await makeUser('bill-xfer-only-solo')
    await makeWorkspace(solo.id, 'Paid-solo-xferonly', PAID)

    const entries: UserOpsAuditEntry[] = []
    const soloAttempt = await opsDelete(solo.id, { resolutions: { billingTransferred: true }, auditEntries: entries })
    assert.equal(soloAttempt.ok, false)
    if (soloAttempt.ok) return
    assert.equal(soloAttempt.error, 'blocked', 'a transfer ruling on a deleted workspace clears nothing')
    assert.ok(await userRow(solo.id))

    const shared = await paidShared('bill-xfer-only-shared')
    const sharedAttempt = await opsDelete(shared.target.id, {
      resolutions: { deleteBlockedWorkspaces: true, billingTransferred: true },
      auditEntries: entries,
    })
    assert.equal(sharedAttempt.ok, false)
    if (sharedAttempt.ok) return
    assert.equal(sharedAttempt.error, 'blocked')
    assert.ok(await userRow(shared.target.id))

    assert.equal(entries.length, 0, 'blocked attempts write no audit row')
  })

  it('billingTransferred naming a workspace that is not being transferred is an invalid resolution (B11)', async () => {
    const { target, other, workspaceId } = await coOwnedPaid('bill-xfer-misnamed')

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, {
      resolutions: { billingTransferred: [workspaceId] },
      auditEntries: entries,
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'invalid_resolution', 'its other owners keep it — nothing is being transferred')

    assert.ok(await userRow(target.id), 'nothing changed')
    const wsLeft = await database.select().from(workspaces).where(eq(workspaces.id, workspaceId))
    assert.equal(wsLeft[0]?.plan, 'pro')
    assert.equal(wsLeft[0]?.stripeSubscriptionId, PAID.stripeSubscriptionId)
    const otherLeft = await database
      .select()
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, other.id)))
    assert.equal(otherLeft[0]?.role, 'owner')
    assert.equal(entries.length, 0)
  })

  it('billingTransferred naming a workspace being deleted (not transferred) is an invalid resolution (BILLXFER-NOT-TRANSFERRING)', async () => {
    // deleteBlockedWorkspaces + billingEnded would clear the shared paid
    // workspace on its own; billingTransferred: [thatId] must still be
    // refused — the workspace is not in transferOwnership.
    const { target, workspaceId } = await paidShared('bill-xfer-on-delete')

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, {
      resolutions: {
        deleteBlockedWorkspaces: true,
        billingEnded: true,
        billingTransferred: [workspaceId],
      },
      auditEntries: entries,
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'invalid_resolution', 'a deleted workspace is not being transferred')
    assert.ok(await userRow(target.id), 'the account must stay intact')
    assert.equal(entries.length, 0, 'no audit row on an invalid resolution')
  })

  it('boolean billingTransferred with a sole-owned paid and a co-owned paid is refused', async () => {
    // paidIds covers only the sole-owned shared workspace, so a blanket
    // billingTransferred: true is unambiguous for that one — but the same
    // boolean also covers the co-owned workspace under rulingCovers, and
    // that workspace is not being transferred.
    const target = await makeUser('bill-bool-mix')
    const member = await makeUser('bill-bool-mix-member')
    const coOwner = await makeUser('bill-bool-mix-co')
    const soleShared = await makeWorkspace(target.id, 'Paid-sole-shared', PAID)
    await addMember(soleShared, member.id, 'member')
    const coOwned = await makeWorkspace(target.id, 'Paid-co-bool', PAID)
    await addMember(coOwned, coOwner.id, 'owner')

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, {
      resolutions: {
        transferOwnership: { [soleShared]: member.id },
        billingTransferred: true,
      },
      auditEntries: entries,
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'invalid_resolution', 'billingTransferred: true names the co-owned workspace too')
    assert.ok(await userRow(target.id), 'nothing changed')
    assert.equal(entries.length, 0)
  })

  it('billingEnded naming a co-owned paid workspace is an invalid resolution', async () => {
    // paidIds excludes co-owned paid workspaces — a ruling spent on one is a
    // mistake in the request, not a no-op that lets the delete through.
    const { target, workspaceId } = await coOwnedPaid('bill-ended-co')

    const entries: UserOpsAuditEntry[] = []
    const result = await opsDelete(target.id, {
      resolutions: { billingEnded: [workspaceId] },
      auditEntries: entries,
    })
    assert.equal(result.ok, false)
    if (result.ok) return
    assert.equal(result.error, 'invalid_resolution')
    assert.ok(await userRow(target.id), 'the account must stay intact')
    assert.equal(entries.length, 0)
  })
})
