import { headers } from 'next/headers'
import type { AdminContext } from '@hitly/cloud/admin/guard'
import { auth } from './auth'

/**
 * The caller's identity for the staff-area slots.
 *
 * Identity only, never a role: what (if anything) a caller may do in that area
 * is resolved server-side by the slot itself, so the app never has to be
 * updated when the rules there change. An unauthenticated or unavailable auth
 * instance yields `{ user: null }`, which the slot treats as "no caller".
 */
export async function adminContext(): Promise<AdminContext> {
  if (!auth) return { user: null }
  const session = await auth.api.getSession({ headers: await headers() })
  const user = session?.user
  if (!user) return { user: null }
  return { user: { id: user.id, email: user.email, name: user.name ?? null } }
}
