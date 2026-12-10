/**
 * App-side bindings for the staff user-operations slots (issue #336).
 *
 * The wrappers under `app/api/v1/admin/users/[userId]/*` hand these overrides
 * to the `@hitly/cloud` slot handlers; the slot decides who may act, then
 * calls back here to run the work against the app's own database. No policy
 * lives in this file — it only wires the shared cores (suspension, deletion)
 * to the app's db, mail, and HMAC-key configuration, and maps their results
 * onto the slot contract.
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

export const userOpsOverrides: UserOpsOverrides = {
  suspendUser: (userId, input) => {
    const audit = input.audit
    return suspendUserById(input.actorUserId, userId, input.reasonCode, {
      database: db ?? undefined,
      audit: audit ? (tx, entry) => audit(tx, entry) : undefined,
    })
  },

  unsuspendUser: (userId, input) => {
    const audit = input.audit
    return unsuspendUserById(input.actorUserId, userId, input.reasonCode, {
      database: db ?? undefined,
      audit: audit ? (tx, entry) => audit(tx, entry) : undefined,
    })
  },

  deleteUserById: async (userId, input) => {
    // Same rule as self-service: never store a security event without the
    // HMAC key, so deletion refuses to run rather than write a plain id.
    const hmacKey = resolveSecurityEventHmacKey(process.env)
    if (!hmacKey) return { ok: false, error: 'failed' }

    const audit = input.audit
    const result = await deleteUserByIdForOps(userId, {
      database: db ?? undefined,
      actorUserId: input.actorUserId,
      reasonCode: input.reasonCode,
      resolutions: input.resolutions,
      hmacKey,
      ipAddress: input.ipAddress,
      audit: audit ? (tx, entry) => audit(tx, entry) : undefined,
    })

    if (result.ok) {
      // Same post-commit notices as self-service; mail must never fail the call.
      void notifyDeleted({ to: result.email }).catch(() => {})
      for (const recipient of result.recipients) {
        void notifyApiKeyReview({ to: recipient.email, workspaceName: recipient.workspaceName }).catch(() => {})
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
