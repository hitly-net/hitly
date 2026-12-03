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
 * The only thing this wrapper contributes is the ability to check a password,
 * which lives here with better-auth rather than in the slot. It is checked
 * against the caller's own session headers, and the password stops here — it
 * is never forwarded, stored, or logged.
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
