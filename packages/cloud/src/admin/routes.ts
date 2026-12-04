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
