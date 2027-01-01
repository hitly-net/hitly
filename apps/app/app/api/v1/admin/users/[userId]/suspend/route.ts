import { NextRequest, NextResponse } from 'next/server'
import { handleUserSuspend } from '@hitly/cloud/admin/routes'
import { adminContext } from '@/lib/admin-context'
import { userOpsOverrides } from '@/lib/admin-user-ops'
import { isJsonContentType, isSameOrigin } from '../../../../../session/sign-out/route'

/**
 * Suspend one account (POST /api/v1/admin/users/:userId/suspend).
 *
 * The body carries `{ reason }`; whether the caller may act — and the audit
 * row — belong to the slot. In the open-source edition the slot answers 404,
 * indistinguishable from a path that does not exist.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ userId: string }> }) {
  if (!isSameOrigin(request.headers.get('origin'))) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return NextResponse.json({ error: 'unsupported_media_type' }, { status: 415 })
  }
  const { userId } = await context.params
  return handleUserSuspend(request, await adminContext(), userOpsOverrides, { userId })
}
