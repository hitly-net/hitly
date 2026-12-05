import { NextRequest, NextResponse } from 'next/server'
import { handleAdminReauth } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { auth } from '@/lib/auth'
import { isJsonContentType, isSameOrigin } from '../../../session/sign-out/route'

/**
 * Proof-of-password step for a staff action
 * (POST /api/v1/admin/reauth). Same request policy as sign-out; the slot
 * decides whether the caller is staff and what still needs proving.
 *
 * The only thing this wrapper contributes is the password check: better-auth
 * lives with the app, not with the slot, so the verification runs here against
 * the caller's own session headers. The slot stays in-process code from the
 * same package rather than a trust boundary, so the request and its JSON body
 * are forwarded unchanged and every decision — who may, what still needs
 * proving, rate limiting, the audit entry — stays with it. Neither side stores,
 * logs, or echoes the password back.
 */
async function verifyPassword(headers: Headers, password: string): Promise<boolean> {
  if (!auth) return false
  try {
    const result = (await auth.api.verifyPassword({
      headers,
      body: { password },
      asResponse: true,
    })) as unknown as Response
    return result.status === 200
  } catch {
    return false
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 })
  }
  return handleAdminReauth(request, await adminContext(), {
    verifyPassword: (password) => verifyPassword(request.headers, password),
  })
}
