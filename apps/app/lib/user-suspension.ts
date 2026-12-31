/**
 * The server half of ops/admin user suspension (issue #336).
 *
 * Suspension is a users-row flag, not a session trick: every sign-in path —
 * email/password, social, passkey — is gated on it (lib/suspension-gate.ts),
 * and suspending revokes every existing session in the same transaction, so
 * the account is dark immediately and stays dark until an unsuspend.
 *
 * These operations are reachable only through the staff-guarded admin slots
 * (apps/app/app/api/v1/admin/users/*), which the open-source edition stubs to
 * 404 and which the Cloud overlay guards with the staff role check, the
 * step-up re-auth ticket and the audit writer. The core here therefore takes
 * the actor as a given and keeps its own guards minimal but real:
 * - the reason code must be one of the policy codes;
 * - an ops actor cannot suspend or unsuspend their own account;
 * - the mutation, the session revocation and the audit row share ONE
 *   transaction, so there is never a suspended user with live sessions and
 *   never a suspended user without an audit trail.
 *
 * Nothing here logs an email address: failures are logged as fixed lines.
 */

import { eq } from 'drizzle-orm'
import { sessions, users } from '@hitly/db/schema'
import { db } from './db'

type Database = NonNullable<typeof db>
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]

/** The policy codes an ops action must carry. Required on every mutation. */
export const SUSPENSION_REASON_CODES = [
  'child_safety',
  'tos_violation',
  'abuse',
  'legal',
  'support_other',
] as const
export type SuspensionReasonCode = (typeof SUSPENSION_REASON_CODES)[number]

export function isSuspensionReasonCode(value: unknown): value is SuspensionReasonCode {
  return typeof value === 'string' && (SUSPENSION_REASON_CODES as readonly string[]).includes(value)
}

/** Audit actions owned by this surface; the Cloud audit writer accepts these. */
export const USER_OPS_AUDIT_ACTIONS = ['user.suspend', 'user.unsuspend', 'user.delete'] as const
export type UserOpsAuditAction = (typeof USER_OPS_AUDIT_ACTIONS)[number]

/**
 * What the core hands the audit sink. The Cloud slot completes the entry with
 * the actor's email and staff role and writes it to the append-only audit log
 * inside the SAME transaction, so mutation and trail commit together.
 */
export type UserOpsAuditEntry = {
  actorUserId: string
  action: UserOpsAuditAction
  targetType: 'user'
  targetId: string
  detail: Record<string, unknown>
  ipAddress?: string | null
}
export type UserOpsAuditSink = (tx: Tx, entry: UserOpsAuditEntry) => Promise<void>

export interface UserOpsDeps {
  database?: Database
  now?: () => number
  /**
   * Writes the audit row inside the mutation's transaction (Cloud supplies
   * this). Required at the type level and at runtime: an action that cannot
   * leave a trail does not run.
   */
  audit: UserOpsAuditSink
  log?: (line: string) => void
}

export type UserOpsOutcome =
  | { ok: true; changed: boolean }
  | {
      ok: false
      error: 'not_found' | 'self_action' | 'invalid_reason' | 'failed'
    }

const SUSPENDED_LOG = '[hitly user-ops] user_suspended'
const UNSUSPENDED_LOG = '[hitly user-ops] user_unsuspended'

function requireDatabase(database: Database | undefined): Database {
  const resolved = database ?? db
  if (!resolved) throw new Error('DATABASE_URL is not set')
  return resolved
}

async function loadTarget(database: Database, targetUserId: string) {
  const rows = await database
    .select({ id: users.id, suspendedAt: users.suspendedAt, suspensionReason: users.suspensionReason })
    .from(users)
    .where(eq(users.id, targetUserId))
    .limit(1)
  return rows[0] ?? null
}

/**
 * Suspend a user by id: set the flag with the policy reason and revoke every
 * existing session, atomically, with an audit row. Idempotent on the users
 * row: suspending an already-suspended user leaves the flag/reason alone and
 * answers { changed: false }, but still runs the audit sink so Cloud can
 * re-apply MCP revoke for any grants that appeared after the first suspend.
 */
export async function suspendUserById(
  actorUserId: string,
  targetUserId: string,
  reasonCode: unknown,
  deps: UserOpsDeps,
): Promise<UserOpsOutcome> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  if (!isSuspensionReasonCode(reasonCode)) return { ok: false, error: 'invalid_reason' }
  if (targetUserId === actorUserId) return { ok: false, error: 'self_action' }
  // No trail, no action: without an audit writer the mutation must not run.
  const audit = deps.audit
  if (!audit) return { ok: false, error: 'failed' }
  const database = requireDatabase(deps.database)
  const now = deps.now ?? Date.now

  const target = await loadTarget(database, targetUserId)
  if (!target) return { ok: false, error: 'not_found' }
  if (target.suspendedAt) {
    await database.transaction(async (tx) => {
      await audit(tx, {
        actorUserId,
        action: 'user.suspend',
        targetType: 'user',
        targetId: targetUserId,
        detail: { reasonCode, changed: false },
      })
    })
    return { ok: true, changed: false }
  }

  const suspendedAt = new Date(now())
  await database.transaction(async (tx) => {
    await tx.update(users).set({ suspendedAt, suspensionReason: reasonCode }).where(eq(users.id, targetUserId))
    // Sessions die with the suspension: cookie sessions, bearer sessions and
    // anything else that reads the sessions table. (Workspace API keys are
    // machine credentials, not user sessions, and are intentionally untouched.)
    await tx.delete(sessions).where(eq(sessions.userId, targetUserId))
    await audit(tx, {
      actorUserId,
      action: 'user.suspend',
      targetType: 'user',
      targetId: targetUserId,
      detail: { reasonCode },
    })
  })
  log(`${SUSPENDED_LOG} target=${targetUserId} actor=${actorUserId} reason=${reasonCode}`)
  return { ok: true, changed: true }
}

/**
 * Lift a suspension by id: clear the flag and reason, with an audit row.
 * Idempotent: unsuspending a user who is not suspended answers
 * { changed: false }. Sessions are NOT restored — the user signs in again.
 */
export async function unsuspendUserById(
  actorUserId: string,
  targetUserId: string,
  reasonCode: unknown,
  deps: UserOpsDeps,
): Promise<UserOpsOutcome> {
  const log = deps.log ?? ((line: string) => console.warn(line))
  if (!isSuspensionReasonCode(reasonCode)) return { ok: false, error: 'invalid_reason' }
  if (targetUserId === actorUserId) return { ok: false, error: 'self_action' }
  // No trail, no action: without an audit writer the mutation must not run.
  const audit = deps.audit
  if (!audit) return { ok: false, error: 'failed' }
  const database = requireDatabase(deps.database)

  const target = await loadTarget(database, targetUserId)
  if (!target) return { ok: false, error: 'not_found' }
  if (!target.suspendedAt) return { ok: true, changed: false }

  await database.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ suspendedAt: null, suspensionReason: null })
      .where(eq(users.id, targetUserId))
    await audit(tx, {
      actorUserId,
      action: 'user.unsuspend',
      targetType: 'user',
      targetId: targetUserId,
      detail: { reasonCode },
    })
  })
  log(`${UNSUSPENDED_LOG} target=${targetUserId} actor=${actorUserId} reason=${reasonCode}`)
  return { ok: true, changed: true }
}

/** The suspension state of one user, for staff reads. Null when the user does not exist. */
export async function readSuspension(
  targetUserId: string,
  deps: Pick<UserOpsDeps, 'database'> = {},
): Promise<{ suspendedAt: Date | null; suspensionReason: string | null } | null> {
  const database = requireDatabase(deps.database)
  return await loadTarget(database, targetUserId)
}
