/**
 * LIVE suspension-core tests against real Postgres and the real Better Auth
 * instance: the flag, the session revocation, the audit row, their atomicity,
 * and idempotency.
 *
 * Run with: yarn db:up && yarn db:migrate && yarn workspace @hitly/app test
 */

process.env.HITLY_MAIL_TRANSPORT = 'memory'
process.env.HITLY_SIGNUP_ENABLED = '1'
process.env.HITLY_MFA_ENCRYPTION_KEY ??= 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE='
process.env.HITLY_SECURITY_EVENT_HMAC_KEY ??= 'hg5b-test-hmac-key-0123456789abcdef'

import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { eq } from 'drizzle-orm'
import { sessions, users } from '@hitly/db/schema'
import { auth } from './auth'
import { db } from './db'
import { signUpEmail } from './test-signup-email'
import { newId } from './ids'
import {
  readSuspension,
  suspendUserById,
  unsuspendUserById,
  type UserOpsAuditEntry,
} from './user-suspension'

if (!db || !auth) throw new Error('DATABASE_URL and BETTER_AUTH_SECRET required for tests')
const database = db
const authApi = auth.api

const PASSWORD = 'correct-horse-battery'
const run = newId('t').slice(-10)
const emailDomain = `suspend-${run}.example.com`

const createdEmails: string[] = []

async function makeUser(label: string): Promise<{ id: string; email: string; cookie: string }> {
  const email = `${label}-${run}@${emailDomain}`
  createdEmails.push(email)
  await signUpEmail(authApi, { body: { email, password: PASSWORD, name: `User ${label}`, ageConfirmed: true } })
  const { headers } = await authApi.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true })
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
  const rows = await database.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  const user = rows[0]
  if (!user) throw new Error(`sign-up did not store ${email}`)
  return { id: user.id, email, cookie }
}

async function sessionCount(userId: string): Promise<number> {
  const rows = await database.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))
  return rows.length
}

after(async () => {
  // Leave no test users behind; sessions/accounts cascade.
  for (const email of createdEmails) {
    const rows = await database.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
    if (rows[0]) await database.delete(users).where(eq(users.id, rows[0].id))
  }
})

function auditSink(entries: UserOpsAuditEntry[], fail = false) {
  return async (_tx: unknown, entry: UserOpsAuditEntry) => {
    if (fail) throw new Error('audit write failed')
    entries.push(entry)
  }
}

describe('suspendUserById', () => {
  it('flags the user, revokes every session, and audits — atomically', async () => {
    const target = await makeUser('susp1')
    const actor = await makeUser('susp-actor')
    assert.ok((await sessionCount(target.id)) >= 1, 'sign-in must have stored a session')

    const entries: UserOpsAuditEntry[] = []
    const fixedNow = Date.UTC(2026, 11, 10, 12, 0, 0)
    const result = await suspendUserById(actor.id, target.id, 'child_safety', {
      database,
      now: () => fixedNow,
      audit: auditSink(entries),
    })
    assert.deepEqual(result, { ok: true, changed: true })

    const stored = await readSuspension(target.id, { database })
    assert.ok(stored)
    assert.equal(stored.suspendedAt?.getTime(), fixedNow)
    assert.equal(stored.suspensionReason, 'child_safety')
    assert.equal(await sessionCount(target.id), 0, 'suspend must revoke existing sessions')

    // The revoked cookie no longer resolves to a session.
    const session = await authApi.getSession({
      headers: new Headers({ cookie: target.cookie }),
    })
    assert.equal(session, null, 'the revoked session cookie must not resolve')

    assert.equal(entries.length, 1)
    const entry = entries[0]!
    assert.equal(entry.actorUserId, actor.id)
    assert.equal(entry.action, 'user.suspend')
    assert.equal(entry.targetType, 'user')
    assert.equal(entry.targetId, target.id)
    assert.deepEqual(entry.detail, { reasonCode: 'child_safety' })
  })

  it('rolls the whole operation back when the audit write fails', async () => {
    const target = await makeUser('susp2')
    const actor = await makeUser('susp-actor2')
    await assert.rejects(
      suspendUserById(actor.id, target.id, 'abuse', { database, audit: auditSink([], true) }),
      /audit write failed/,
    )
    const stored = await readSuspension(target.id, { database })
    assert.ok(stored)
    assert.equal(stored.suspendedAt, null, 'a failed audit must roll the flag back')
    assert.ok((await sessionCount(target.id)) >= 1, 'a failed audit must keep sessions alive')
  })

  it('is idempotent: a second suspend changes nothing on the users row but still audits', async () => {
    const target = await makeUser('susp3')
    const actor = await makeUser('susp-actor3')
    const entries: UserOpsAuditEntry[] = []
    const first = await suspendUserById(actor.id, target.id, 'tos_violation', { database, audit: auditSink(entries) })
    assert.deepEqual(first, { ok: true, changed: true })
    const before = await readSuspension(target.id, { database })

    const second = await suspendUserById(actor.id, target.id, 'legal', { database, audit: auditSink(entries) })
    assert.deepEqual(second, { ok: true, changed: false })
    const after = await readSuspension(target.id, { database })
    assert.equal(after?.suspendedAt?.getTime(), before?.suspendedAt?.getTime(), 'the first stamp survives')
    assert.equal(after?.suspensionReason, 'tos_violation', 'the first reason survives')
    // Cloud's MCP revoke rides the audit sink: a repeat suspend must still
    // call it (changed: false) so any post-suspend grant is cut.
    assert.equal(entries.length, 2, 'a repeat suspend still audits so MCP revoke can re-run')
    assert.equal(entries[1]?.detail?.changed, false)
  })

  it('404s an unknown id without touching anything', async () => {
    const actor = await makeUser('susp-actor4')
    const result = await suspendUserById(actor.id, newId('nope'), 'child_safety', {
      database,
      audit: auditSink([]),
    })
    assert.deepEqual(result, { ok: false, error: 'not_found' })
  })

  it('refuses to run without an audit writer, changing nothing', async () => {
    const target = await makeUser('susp-noaudit')
    const actor = await makeUser('susp-actor-noaudit')
    // Cast: audit is required in the type; this case proves the runtime refusal.
    const result = await suspendUserById(actor.id, target.id, 'child_safety', { database } as never)
    assert.deepEqual(result, { ok: false, error: 'failed' }, 'no trail, no action')
    const stored = await readSuspension(target.id, { database })
    assert.ok(stored)
    assert.equal(stored.suspendedAt, null, 'the flag must stay unset')
    assert.ok((await sessionCount(target.id)) >= 1, 'sessions must stay alive')

    // Sign-in still works: nothing happened.
    const { headers } = await authApi.signInEmail({
      body: { email: target.email, password: PASSWORD },
      returnHeaders: true,
    })
    assert.ok(headers.getSetCookie().some((c) => /better-auth\.session_token=/.test(c)))
  })
})

describe('unsuspendUserById', () => {
  it('clears the flag and reason and audits the lift', async () => {
    const target = await makeUser('unsusp1')
    const actor = await makeUser('unsusp-actor1')
    await suspendUserById(actor.id, target.id, 'child_safety', { database, audit: auditSink([]) })

    const entries: UserOpsAuditEntry[] = []
    const result = await unsuspendUserById(actor.id, target.id, 'support_other', {
      database,
      audit: auditSink(entries),
    })
    assert.deepEqual(result, { ok: true, changed: true })
    const stored = await readSuspension(target.id, { database })
    assert.ok(stored)
    assert.equal(stored.suspendedAt, null)
    assert.equal(stored.suspensionReason, null)
    assert.equal(entries.length, 1)
    assert.equal(entries[0]!.action, 'user.unsuspend')
    assert.deepEqual(entries[0]!.detail, { reasonCode: 'support_other' })

    // Sign-in works again after the lift.
    const { headers } = await authApi.signInEmail({
      body: { email: target.email, password: PASSWORD },
      returnHeaders: true,
    })
    assert.ok(headers.getSetCookie().some((c) => /better-auth\.session_token=/.test(c)), 'sign-in must succeed')
  })

  it('is idempotent: unsuspending an active user is a no-op', async () => {
    const target = await makeUser('unsusp2')
    const actor = await makeUser('unsusp-actor2')
    const entries: UserOpsAuditEntry[] = []
    const result = await unsuspendUserById(actor.id, target.id, 'support_other', {
      database,
      audit: auditSink(entries),
    })
    assert.deepEqual(result, { ok: true, changed: false })
    assert.equal(entries.length, 0)
  })

  it('404s an unknown id', async () => {
    const actor = await makeUser('unsusp-actor3')
    const result = await unsuspendUserById(actor.id, newId('nope'), 'legal', {
      database,
      audit: auditSink([]),
    })
    assert.deepEqual(result, { ok: false, error: 'not_found' })
  })

  it('refuses to run without an audit writer, changing nothing', async () => {
    const target = await makeUser('unsusp-noaudit')
    const actor = await makeUser('unsusp-actor-noaudit')
    await suspendUserById(actor.id, target.id, 'child_safety', { database, audit: auditSink([]) })

    // Cast: audit is required in the type; this case proves the runtime refusal.
    const result = await unsuspendUserById(actor.id, target.id, 'support_other', { database } as never)
    assert.deepEqual(result, { ok: false, error: 'failed' }, 'no trail, no action')
    const stored = await readSuspension(target.id, { database })
    assert.ok(stored?.suspendedAt, 'the suspension must stay in place')
  })

  it('rolls back when the audit write fails, leaving the suspension in place', async () => {
    const target = await makeUser('unsusp-auditfail')
    const actor = await makeUser('unsusp-actor-auditfail')
    await suspendUserById(actor.id, target.id, 'child_safety', { database, audit: auditSink([]) })

    await assert.rejects(
      unsuspendUserById(actor.id, target.id, 'support_other', { database, audit: auditSink([], true) }),
      /audit write failed/,
    )
    const stored = await readSuspension(target.id, { database })
    assert.ok(stored?.suspendedAt, 'a failed audit must keep the account suspended')
    assert.equal(stored.suspensionReason, 'child_safety')
  })
})

describe('readSuspension', () => {
  it('answers null for a user that does not exist', async () => {
    assert.equal(await readSuspension(newId('nope'), { database }), null)
  })
})
