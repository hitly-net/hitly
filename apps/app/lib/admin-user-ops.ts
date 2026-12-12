/**
 * App-side bindings for the staff user-operations slots (issue #336).
 *
 * The wrappers under `app/api/v1/admin/users/[userId]/*` hand these overrides
 * to the `@hitly/cloud` slot handlers; the slot decides who may act, then
 * calls back here to run the work against the app's own database. No policy
 * lives in this file — it only wires the shared cores (suspension, deletion)
 * to the app's db, mail, and HMAC-key configuration, and maps their results
 * onto the slot contract.
 *
 * Every action needs the slot's audit writer: an operation that cannot leave
 * a trail does not run, and answers { ok: false, error: 'failed' }.
 */
import { db } from './db'
import { sendMail } from './mail'
import { suspendUserById, unsuspendUserById } from './user-suspension'
import { deleteUserByIdForOps } from './account-deletion-core'
import { resolveSecurityEventHmacKey } from './account-deletion-plan'
import { createSendAccountDeletedEmail, createSendApiKeyReviewNotice } from './account-deletion-emails'
import type { UserOpsOverrides } from '@hitly/cloud/admin/routes'

const notifyDeleted = createSendAccountDeletedEmail(sendMail)
const notifyApiKeyReview = createSendApiKeyReviewNotice(sendMail)

/** Injectables for tests; production uses the defaults via `userOpsOverrides`. */
export interface UserOpsBindingDeps {
  suspendUser?: typeof suspendUserById
  unsuspendUser?: typeof unsuspendUserById
  deleteUserById?: typeof deleteUserByIdForOps
  resolveHmacKey?: () => string | null
  notifyDeleted?: (args: { to: string }) => Promise<unknown>
  notifyApiKeyReview?: (args: { to: string; workspaceName: string }) => Promise<unknown>
}

export function createUserOpsOverrides(deps: UserOpsBindingDeps = {}): UserOpsOverrides {
  const suspend = deps.suspendUser ?? suspendUserById
  const unsuspend = deps.unsuspendUser ?? unsuspendUserById
  const remove = deps.deleteUserById ?? deleteUserByIdForOps
  const hmacKeyOf = deps.resolveHmacKey ?? (() => resolveSecurityEventHmacKey(process.env))
  const notifyDelete = deps.notifyDeleted ?? notifyDeleted
  const notifyKeys = deps.notifyApiKeyReview ?? notifyApiKeyReview

  return {
    suspendUser: (userId, input) => {
      const audit = input.audit
      // No trail, no action.
      if (!audit) return Promise.resolve({ ok: false, error: 'failed' as const })
      return suspend(input.actorUserId, userId, input.reasonCode, {
        database: db ?? undefined,
        audit: (tx, entry) => audit(tx, entry),
      })
    },

    unsuspendUser: (userId, input) => {
      const audit = input.audit
      if (!audit) return Promise.resolve({ ok: false, error: 'failed' as const })
      return unsuspend(input.actorUserId, userId, input.reasonCode, {
        database: db ?? undefined,
        audit: (tx, entry) => audit(tx, entry),
      })
    },

    deleteUserById: async (userId, input) => {
      const audit = input.audit
      if (!audit) return { ok: false, error: 'failed' as const }

      // Same rule as self-service: never store a security event without the
      // HMAC key, so deletion refuses to run rather than write a plain id.
      const hmacKey = hmacKeyOf()
      if (!hmacKey) return { ok: false, error: 'failed' as const }

      const result = await remove(userId, {
        database: db ?? undefined,
        actorUserId: input.actorUserId,
        reasonCode: input.reasonCode,
        resolutions: input.resolutions,
        hmacKey,
        ipAddress: input.ipAddress,
        audit: (tx, entry) => audit(tx, entry),
      })

      if (result.ok) {
        // Same post-commit notices as self-service; mail must never fail the call.
        void notifyDelete({ to: result.email }).catch(() => {})
        for (const recipient of result.recipients) {
          void notifyKeys({ to: recipient.email, workspaceName: recipient.workspaceName }).catch(() => {})
        }
        return { ok: true }
      }
      if (result.error === 'blocked') {
        return { ok: false, error: 'blocked', blockedWorkspaces: result.blockedWorkspaces }
      }
      if (result.error === 'invalid_resolution') {
        return { ok: false, error: 'invalid_resolution', message: result.message }
      }
      return { ok: false, error: result.error }
    },
  }
}

export const userOpsOverrides: UserOpsOverrides = createUserOpsOverrides()
