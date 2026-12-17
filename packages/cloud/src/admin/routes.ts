/**
 * Route-ready handlers for the hosted staff area.
 *
 * Thin OSS wrappers own Next.js specifics (the request, the caller's session)
 * and delegate every decision here. In the open-source edition there is no
 * staff area, so each handler answers the same 404 as an unknown path.
 */
import { adminUnavailable, type AdminContext } from './guard'

/** GET /api/v1/admin/staff-roles */
export function handleStaffList(_ctx: AdminContext): Response {
  return adminUnavailable()
}

/** POST /api/v1/admin/staff-roles */
export function handleStaffGrant(_request: Request, _ctx: AdminContext): Response {
  return adminUnavailable()
}

/** DELETE /api/v1/admin/staff-roles/:userId */
export function handleStaffRevoke(_request: Request, _ctx: AdminContext, _params: { userId: string }): Response {
  return adminUnavailable()
}

/** GET /api/v1/admin/audit */
export function handleAuditList(_request: Request, _ctx: AdminContext): Response {
  return adminUnavailable()
}

/**
 * What the app supplies when it calls the reauth handler: the ability to
 * check the caller's password, which only the app's auth stack can do.
 */
export type AdminReauthOverrides = {
  verifyPassword?: (password: string) => Promise<boolean>
}

/** POST /api/v1/admin/reauth */
export function handleAdminReauth(_request: Request, _ctx: AdminContext, _overrides?: AdminReauthOverrides): Response {
  return adminUnavailable()
}

// ---------------------------------------------------------------------------
// Staff user operations (suspend / unsuspend / delete-by-id).
//
// The contract below is what the thin app wrappers and the hosted slot speak
// to each other with. The wrappers supply the capability (the overrides) that
// runs the real work against the app's database; the slot owns the request:
// who may call it, the step-up check, and the audit row. In the open-source
// edition there is no staff area, so these handlers answer 404 like the rest.
// ---------------------------------------------------------------------------

/** Policy codes an operator must give for any of these actions. */
export type UserOpsReasonCode = 'child_safety' | 'tos_violation' | 'abuse' | 'legal' | 'support_other'

/**
 * The database transaction an audit writer is handed. Declared in method
 * form, structurally, so the app's drizzle transaction satisfies it without
 * this package depending on drizzle: `execute` receives the SQL fragment the
 * writer builds.
 */
export type UserOpsAuditTx = {
  execute(query: unknown): Promise<unknown>
}

export type UserOpsAuditEntry = {
  actorUserId: string
  action: 'user.suspend' | 'user.unsuspend' | 'user.delete'
  targetType: 'user'
  targetId: string
  detail: Record<string, unknown>
  ipAddress?: string | null
}

/** Audit writer supplied by the slot, called inside the core's transaction. */
export type UserOpsAuditWriter = (tx: UserOpsAuditTx, entry: UserOpsAuditEntry) => Promise<void>

export type UserOpsSuspendInput = {
  actorUserId: string
  reasonCode: UserOpsReasonCode
  ipAddress?: string | null
  /** Audit row to write in the same transaction as the mutation. */
  audit?: UserOpsAuditWriter
}

/** Operator resolutions for the deletion blockers, keyed by workspace id. */
export type UserOpsDeleteResolutions = {
  /** workspace id -> user id that becomes owner instead of deleting. */
  transferOwnership?: Record<string, string>
  /** Delete shared workspaces this user sole-owns (true = all blocked ones). */
  deleteBlockedWorkspaces?: boolean | string[]
  /**
   * Recorded acknowledgement that billing for the workspace has ended. A
   * boolean is accepted only when exactly one workspace is on a live paid
   * plan; otherwise pass the workspace ids this ruling covers.
   */
  billingEnded?: boolean | string[]
  /**
   * Recorded acknowledgement that billing was moved to the new owner (used
   * with transferOwnership). Same boolean/list rules as billingEnded.
   */
  billingTransferred?: boolean | string[]
}

export type UserOpsDeleteInput = UserOpsSuspendInput & {
  resolutions?: UserOpsDeleteResolutions
}

export type UserOpsOutcome =
  | { ok: true; changed: boolean }
  | { ok: false; error: 'not_found' | 'self_action' | 'invalid_reason' | 'failed' }

export type UserOpsBlockedWorkspace = {
  id: string
  name: string
  reason: 'sole_owner_of_shared' | 'active_subscription'
}

export type UserOpsDeleteOutcome =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'self_action' | 'invalid_reason' | 'failed' }
  | { ok: false; error: 'blocked'; blockedWorkspaces: UserOpsBlockedWorkspace[] }
  | { ok: false; error: 'invalid_resolution'; message: string }

/** What the app supplies when it calls the user-ops handlers. */
export type UserOpsOverrides = {
  suspendUser?: (userId: string, input: UserOpsSuspendInput) => Promise<UserOpsOutcome>
  unsuspendUser?: (userId: string, input: UserOpsSuspendInput) => Promise<UserOpsOutcome>
  deleteUserById?: (userId: string, input: UserOpsDeleteInput) => Promise<UserOpsDeleteOutcome>
}

/** POST /api/v1/admin/users/:userId/suspend */
export function handleUserSuspend(
  _request: Request,
  _ctx: AdminContext,
  _overrides?: UserOpsOverrides,
  _params?: { userId: string },
): Response {
  return adminUnavailable()
}

/** POST /api/v1/admin/users/:userId/unsuspend */
export function handleUserUnsuspend(
  _request: Request,
  _ctx: AdminContext,
  _overrides?: UserOpsOverrides,
  _params?: { userId: string },
): Response {
  return adminUnavailable()
}

/** POST /api/v1/admin/users/:userId/delete */
export function handleUserDelete(
  _request: Request,
  _ctx: AdminContext,
  _overrides?: UserOpsOverrides,
  _params?: { userId: string },
): Response {
  return adminUnavailable()
}
